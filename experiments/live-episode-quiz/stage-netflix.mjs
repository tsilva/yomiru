import { execFileSync } from "node:child_process";
import { constants } from "node:fs";
import { access, copyFile, cp, lstat, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { stageBrowserModule, stageEnglishGloss } from "./stage-gloss.mjs";
import { chromeVersion } from "./chrome-version.mjs";
import { stageReferences } from "./stage-reference.mjs";

const args = process.argv.slice(2);
const store = args.includes("--store");
if (store && args.length !== 1) throw new Error("--store cannot be combined with local build options.");
const options = new Map();
for (let index = 0; !store && index < args.length; index += 2) {
  const [flag, value] = args.slice(index, index + 2);
  if (!["--research-stage", "--chat-origin"].includes(flag) || !value || options.has(flag)) {
    throw new Error("Usage: node experiments/live-episode-quiz/stage-netflix.mjs [--research-stage NAME] [--chat-origin http://127.0.0.1:PORT]");
  }
  options.set(flag, value);
}
const researchName = options.get("--research-stage");
if (researchName && !/^[a-z0-9][a-z0-9-]{0,62}$/u.test(researchName)) throw new Error("Invalid research stage name.");
const localChat = options.get("--chat-origin");
const port = localChat && /^http:\/\/127\.0\.0\.1:(\d{1,5})$/u.exec(localChat)?.[1];
if (localChat && (!port || Number(port) < 1 || Number(port) > 65535)) throw new Error("Use a loopback chat origin with an explicit port.");
const chatOrigin = localChat ?? "https://yomiru.tsilva.eu";
const root = dirname(fileURLToPath(import.meta.url));
const local = resolve(root, "../../.local");
const manifest = JSON.parse(await readFile(resolve(root, "netflix-manifest.json"), "utf8"));
const version = chromeVersion(manifest.version);
// Keep the unpacked path stable because Chrome derives its ID from that path.
const output = store ? resolve(local, "chrome-web-store", `yomiru-${version}.zip`)
  : researchName ? resolve(local, "parser-research/stages", researchName) : resolve(local, "chrome-extension");
const shared = resolve(local, "netflix-extension-assets");
const build = store ? resolve(local, ".chrome-web-store-build")
  : researchName ? resolve(dirname(output), `.${researchName}-build`) : resolve(local, ".chrome-extension-build");
const candidate = resolve(build, "candidate");
const previous = resolve(build, "previous");
const copyOptions = { recursive: true, mode: constants.COPYFILE_FICLONE };
const jobs = [[resolve(root, "fox-outline.svg"), "assets/fox-outline.svg"],
  [resolve(root, "fox-sad.svg"), "assets/fox-sad.svg"],
  [resolve(root, "../../web/src/practice-chat-fox.webp"), "assets/practice-chat-fox.webp"],
  [resolve(root, "../../web/src/practice-chat-student.webp"), "assets/practice-chat-student.webp"],
  [resolve(root, "../../web/src/icons/send-fill.svg"), "assets/send-fill.svg"],
  [resolve(root, "../../web/node_modules/marked/LICENSE"), "assets/marked.LICENSE"],
  [resolve(root, "../../web/lib/netflix-activity-protocol.mjs"), "quiz/netflix-activity-protocol.mjs"],
  [resolve(root, "../../web/lib/study-forms.mjs"), "quiz/study-forms.mjs"],
  [resolve(root, "../../web/lib/furigana.mjs"), "quiz/furigana.mjs"],
  [resolve(root, "../../web/lib/netflix-chat-protocol.mjs"), "quiz/netflix-chat-protocol.mjs"]];
for (const name of ["quiz.css", "netflix.css", "netflix-source.js", "netflix.js", "netflix-worker.mjs", "netflix-dictionary.mjs",
  "netflix-adapter.mjs", "netflix-captions.mjs", "cues.mjs", "player.mjs", "io.mjs", "dictionary-senses.mjs", "tooltip-meanings.mjs",
  "morphology.mjs", "reader.mjs",
  "peek-recovery.mjs", "netflix-chat.mjs", "netflix-chat-worker.mjs", "netflix-activity.mjs", "study-review.mjs"]) {
  jobs.push([resolve(root, name), `quiz/${name}`]);
}
if (!store) {
  const player = manifest.content_scripts.find(script => script.js.includes("quiz/netflix.js"));
  player.js.unshift("quiz/netflix-local.js");
  if (!researchName) player.js.unshift("quiz/reference-data.js", "quiz/netflix-reference.js");
  player.css.push("quiz/netflix-local.css");
  manifest.background.service_worker = "quiz/netflix-local-worker.mjs";
  for (const name of ["netflix-local.js", "netflix-local.css", "netflix-local-worker.mjs", "netflix-capture.mjs"]) {
    jobs.push([resolve(root, name), `quiz/${name}`]);
  }
}
for (const name of ["matcher.mjs", "lexicon.mjs", "ranker.mjs"]) {
  jobs.push([resolve(root, "../live-spans", name), `live-spans/${name}`]);
}
for (const name of ["span-index.json", "ranker.json"]) {
  jobs.push([resolve(shared, name), `assets/${name}`]);
}
for (const name of ["wanakana.min.js", "wanakana.LICENSE"]) {
  jobs.push([resolve(root, "assets/vendor", name), `assets/${name}`]);
}

await mkdir(dirname(output), { recursive: true });
try {
  await mkdir(build);
} catch (error) {
  if (error.code !== "EEXIST") throw error;
  throw new Error(`Another build is using ${build}, or a previous build was interrupted. Check that directory before retrying.`);
}

let keepRecoveryFiles = false;
try {
  const installed = !store && await lstat(output).catch(error => {
    if (error.code !== "ENOENT") throw error;
    return undefined;
  });
  if (researchName && installed) throw new Error(`Research stage already exists: ${output}`);
  if (installed && (!installed.isDirectory() ||
      JSON.parse(await readFile(resolve(output, "manifest.json"), "utf8")).name !== "Yomiru")) {
    throw new Error(`Expected a Yomiru build at ${output}`);
  }
  await access(resolve(shared, "gloss/mastery")).catch(() => {
    throw new Error(`Build ${resolve(shared, "gloss")} with build-glosses.py to include mastery identities.`);
  });
  await access(resolve(shared, "gloss/senses/manifest.json")).catch(() => {
    throw new Error("Generate the context lookup index with build-glosses.py --lookup-senses-only.");
  });
  await mkdir(candidate);
  for (const name of ["quiz", "live-spans", "assets"]) await mkdir(resolve(candidate, name));
  if (localChat) manifest.host_permissions = ["http://127.0.0.1/*"];
  // Wait for every copy and bundle to finish before publishing or cleaning up.
  const results = await Promise.allSettled([
    ...jobs.map(([source, destination]) => copyFile(source, resolve(candidate, destination), constants.COPYFILE_FICLONE)),
    cp(resolve(root, "assets/icons"), resolve(candidate, "icons"), copyOptions),
    ...["ipadic", "wasm", "gloss"].map(name => cp(resolve(shared, name), resolve(candidate, `assets/${name}`), copyOptions)),
    stageEnglishGloss(resolve(candidate, "assets")),
    stageBrowserModule(new URL("./netflix-chat-drawer.mjs", import.meta.url), resolve(candidate, "quiz/netflix-chat-drawer.mjs")),
    stageBrowserModule(new URL("./mastery.mjs", import.meta.url), resolve(candidate, "quiz/mastery.mjs")),
    stageBrowserModule(new URL("./site-mastery.mjs", import.meta.url), resolve(candidate, "quiz/site-mastery.js"), "iife"),
    !store && !researchName && stageReferences(resolve(local, "parser-research"), resolve(candidate, "quiz/reference-data.js")),
    !store && !researchName && stageBrowserModule(new URL("./netflix-reference.mjs", import.meta.url),
      resolve(candidate, "quiz/netflix-reference.js"), "iife"),
    !store && writeFile(resolve(candidate, "package.json"), '{"private":true,"type":"module"}\n'),
    writeFile(resolve(candidate, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n"),
    writeFile(resolve(candidate, "quiz/netflix-chat-config.mjs"), `export const chatOrigin = ${JSON.stringify(chatOrigin)};\n`),
  ]);
  const failures = results.filter(result => result.status === "rejected");
  if (failures.length) throw new AggregateError(failures.map(result => result.reason), "Could not build Yomiru for Chrome");

  await Promise.all([
    manifest.background.service_worker, ...Object.values(manifest.icons),
    ...manifest.content_scripts.flatMap(({ js, css }) => [...(js ?? []), ...(css ?? [])]),
    ...manifest.web_accessible_resources.flatMap(({ resources }) => resources),
  ].map(path => access(resolve(candidate, path))));

  if (store) {
    const archive = resolve(build, "candidate.zip");
    execFileSync("python3", [resolve(root, "package-chrome.py"), candidate, archive], { stdio: "inherit" });
    await rename(archive, output);
  } else {
    if (installed) await rename(output, previous);
    try {
      await rename(candidate, output);
    } catch (error) {
      if (installed) {
        keepRecoveryFiles = true;
        await rename(previous, output);
        keepRecoveryFiles = false;
      }
      throw error;
    }
  }
  console.log(`Yomiru ${manifest.version} built to ${output}`);
} finally {
  if (!keepRecoveryFiles) await rm(build, { recursive: true });
}
