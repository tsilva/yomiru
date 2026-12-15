import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createInterface } from "node:readline";
import { promisify } from "node:util";
import { gzip } from "node:zlib";
import { toRomaji } from "wanakana";
import { dictionaryAsset } from "../lib/jmdict-catalog.mjs";
import { addDictionaryFrequencies } from "./dictionary-frequency.mjs";

const version = "3.6.2%2B20261208010459";
const archiveUrl = `https://github.com/scriptin/jmdict-simplified/releases/download/${version}/jmdict-eng-${version}.json.tgz`;
const archiveSha = "e7c338cdec0beea69fc26d6274a41ad9db1a94719ad9b3285df9f2efd41419d0";
const archiveSize = 11589099;
const compress = promisify(gzip);
const digest = value => createHash("sha256").update(value).digest("hex");
const applies = (scope, value) => scope.includes("*") || scope.includes(value);
const hiragana = value => value.normalize("NFKC").replace(/[ァ-ヶ]/gu, char => String.fromCharCode(char.charCodeAt(0) - 96));

function partOfSpeech(tag) {
  if (/^v(?:[1245]|k$|n$|r$|s-|z$|-unspec$)/u.test(tag)) return "動詞";
  if (tag === "vs") return "名詞";
  if (tag === "pn") return "代名詞";
  if (tag.startsWith("n")) return "名詞";
  if (tag === "adj-na" || tag === "adj-t") return "形状詞";
  if (tag === "adj-pn") return "連体詞";
  if (tag === "aux-adj" || tag.startsWith("aux")) return "助動詞";
  if (tag.startsWith("adj-")) return "形容詞";
  return { adv: "副詞", "adv-to": "副詞", conj: "接続詞", exp: "表現", int: "感動詞",
    prt: "助詞", pref: "接頭辞", suf: "接尾辞", ctr: "名詞" }[tag];
}

function group(tags) {
  if (tags.some(tag => /^v(?:k$|n$|r$|s-[is]$|z$)/u.test(tag))) return "irregular";
  if (tags.some(tag => tag.startsWith("v5"))) return "godan";
  if (tags.some(tag => tag.startsWith("v1"))) return "ichidan";
  if (tags.some(tag => /^v[24]/u.test(tag))) return "classical";
  if (tags.includes("vs-c")) return "irregular";
}

export function dictionaryRows(entry) {
  let inherited = [];
  const senses = entry.sense.map(sense => {
    if (sense.partOfSpeech.length) inherited = sense.partOfSpeech;
    return { ...sense, tags: inherited };
  });
  const readings = new Map();
  for (const kana of entry.kana) {
    const reading = hiragana(kana.text);
    const forms = entry.kanji.filter(kanji => applies(kana.appliesToKanji, kanji.text));
    const spellings = [...forms, kana];
    for (const sense of senses) {
      if (!applies(sense.appliesToKana, kana.text)) continue;
      const glosses = sense.gloss.filter(gloss => gloss.lang === "eng").map(gloss => gloss.text);
      if (!glosses.length) continue;
      const written = spellings.filter(form => form === kana || applies(sense.appliesToKanji, form.text));
      if (!readings.has(reading)) readings.set(reading, { forms: new Map(), tags: new Set(), kanaPreferred: new Set() });
      const row = readings.get(reading);
      if (sense.misc.includes("uk")) row.kanaPreferred.add(kana.text);
      for (const tag of sense.tags) row.tags.add(tag);
      for (const form of written) {
        if (!row.forms.has(form.text)) row.forms.set(form.text, { kanji: form !== kana, form, meanings: new Set() });
        for (const gloss of glosses) row.forms.get(form.text).meanings.add(gloss);
      }
    }
  }
  return [...readings].map(([reading, row]) => {
    const spellings = [...row.forms.values()];
    const primary = spellings.find(({ form }) => row.kanaPreferred.has(form.text) && form.common)
      ?? spellings.find(({ kanji, form }) => kanji && form.common)
      ?? spellings.find(({ kanji, form }) => kanji && !form.tags.some(tag => ["rK", "sK", "oK"].includes(tag)))
      ?? spellings[0];
    const tags = [...row.tags];
    const categories = [...new Set(tags.map(partOfSpeech).filter(Boolean))];
    const otherSpellings = spellings.filter(item => item !== primary).map(({ form }) => form.text);
    const allMeanings = [...new Set(spellings.flatMap(item => [...item.meanings]))];
    return [Number(entry.id), primary.form.text, reading, toRomaji(reading), [...primary.meanings], categories, group(tags) || "",
      otherSpellings, allMeanings.length > primary.meanings.size ? allMeanings : []];
  });
}

async function archive() {
  if (process.env.YOMIRU_JMDICT_ARCHIVE) {
    const data = await readFile(process.env.YOMIRU_JMDICT_ARCHIVE);
    if (data.length === archiveSize && digest(data) === archiveSha) return data;
    throw new Error("YOMIRU_JMDICT_ARCHIVE must match the pinned JMdict release.");
  }
  const response = await fetch(archiveUrl, { signal: AbortSignal.timeout(90_000) });
  if (!response.ok || Number(response.headers.get("content-length")) !== archiveSize) {
    throw new Error(`Could not fetch the pinned JMdict archive (HTTP ${response.status}).`);
  }
  const data = Buffer.from(await response.arrayBuffer());
  if (data.length !== archiveSize || digest(data) !== archiveSha) throw new Error("JMdict archive checksum mismatch.");
  return data;
}

export async function buildCatalog() {
  const data = await archive();
  const tar = spawn("tar", ["-xOzf", "-", "jmdict-eng-3.6.2.json"], { stdio: ["pipe", "pipe", "inherit"] });
  const complete = new Promise((resolve, reject) => {
    tar.on("error", reject);
    tar.stdin.on("error", reject);
    tar.on("close", code => code === 0 ? resolve() : reject(new Error("Could not unpack the pinned JMdict archive.")));
  });
  const rows = [];
  const commonKanaRows = [];
  const parse = async () => {
    const lines = createInterface({ input: tar.stdout, crlfDelay: Infinity });
    for await (const line of lines) {
      if (!line.startsWith('{"id":')) continue;
      const entry = JSON.parse(line.replace(/[,\]]$/u, ""));
      const commonKana = entry.kanji.length ? [] : entry.kana.filter(kana => kana.common).map(kana => kana.text);
      for (const row of dictionaryRows(entry)) {
        rows.push(row);
        if (commonKana.includes(row[1])) commonKanaRows.push(row);
      }
    }
  };
  const finished = Promise.all([complete, parse()]);
  tar.stdin.end(data);
  await finished;
  if (rows.length < 200_000) throw new Error("JMdict catalog is incomplete.");
  await addDictionaryFrequencies(rows, commonKanaRows);
  return compress(JSON.stringify(rows));
}

export function jmdictCatalog(prepared) {
  let pending = prepared;
  const load = () => pending ??= buildCatalog().catch(error => {
    pending = undefined;
    throw error;
  });
  return {
    name: "yomiru-jmdict-catalog",
    async generateBundle() {
      this.emitFile({ type: "asset", fileName: dictionaryAsset.slice(1), source: await load() });
    },
    configureServer(server) {
      server.middlewares.use(dictionaryAsset, async (_request, response, next) => {
        try {
          const content = await load();
          response.setHeader("Content-Type", "application/gzip");
          response.end(content);
        } catch (error) {
          next(error);
        }
      });
    },
  };
}
