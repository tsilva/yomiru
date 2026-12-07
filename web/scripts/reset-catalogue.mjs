import { fileURLToPath } from "node:url";
import { mapBatches } from "../lib/publication-io.mjs";
import { reviewedPracticeKey } from "../lib/source-archive.mjs";
import { canonicalSubtitleKey, subtitleCleanupBatchSize } from "../lib/subtitle-cleanup.mjs";
import { resetAudience } from "../lib/subtitle-cleanup-identity.mjs";
import { workflowRequest } from "./workflow-request.mjs";

const origin = "https://yomiru.tsilva.eu";
const hash = /^[a-f0-9]{64}$/;

const sorted = values => [...values].sort().join("\n");

export async function verifyReset({ revision, keep, titles }, fetcher = fetch) {
  const read = async path => {
    const response = await fetcher(origin + path, { signal: AbortSignal.timeout(12000), cache: "no-store" });
    if (!response.ok) throw new Error(`Public catalogue check failed (${response.status})`);
    return { data: await response.json(), revision: response.headers.get("X-Yomiru-Publication") };
  };
  const live = await read(`/library/index.json?check=${Date.now()}`);
  if ((live.revision ?? live.data.revision) !== revision) throw new Error("The reset revision is not visible yet");
  const active = new Set(live.data.tracks.filter(track => !track.superseded).flatMap(track => track.videoIds));
  if (sorted(active) !== sorted(keep)) throw new Error("Live playback contains the wrong title set");

  const remaining = new Set(titles.map(({ id }) => id));
  const retained = new Set(keep);
  const cursors = new Set();
  let cursor;
  do {
    const query = new URLSearchParams({ fresh: "1", ...(cursor && { cursor }) });
    const page = await read(`/api/browse?${query}`);
    if (page.revision !== revision) throw new Error("The live catalogue changed during verification");
    for (const row of page.data.rows) {
      if (remaining.has(row.id)) {
        if (!row.preview || row.practiceSupported || row.translations.length) throw new Error(`Title ${row.id} is still available`);
        remaining.delete(row.id);
      }
      if (retained.has(row.id)) {
        if (row.preview || row.practiceSupported !== true) throw new Error(`Retained title ${row.id} is not practiceable`);
        retained.delete(row.id);
      }
    }
    cursor = page.data.nextCursor;
    if (cursor && cursors.has(cursor)) throw new Error("Catalogue pagination repeated a cursor");
    cursors.add(cursor);
  } while (cursor && (remaining.size || retained.size));
  if (remaining.size || retained.size) throw new Error("Some expected title cards are missing");

  await mapBatches([...keep, ...titles.map(({ id }) => id)], async id => {
    const type = id.includes(":") ? "series" : "movie";
    const { data } = await read(`/subtitles/${type}/${encodeURIComponent(id)}.json?check=${revision}`);
    if (Boolean(data.subtitles?.length) !== keep.includes(id)) {
      throw new Error(`Stremio discovery differs from the reset for ${id}`);
    }
  });
  return { verified: true, revision, playable: keep, grayedOut: titles.length };
}

export async function runCatalogueReset(admin, previous, fingerprint, report = console.log) {
  if (!hash.test(previous ?? "") || (fingerprint && !hash.test(fingerprint))) {
    throw new Error("Supply the current publication and the reviewed plan fingerprint to apply");
  }
  if (!fingerprint) {
    const plan = await admin({ action: "plan", previous });
    report(JSON.stringify({ previous: plan.previous, fingerprint: plan.fingerprint, keep: plan.keep,
      titles: plan.titles, subtitleFiles: plan.keys.length,
      reviewRecords: plan.reviews.length, historicalReviewRecords: plan.revisions.length,
      archivedReviewFiles: plan.privateKeys.length }));
    return;
  }
  const receipt = await admin({ action: "apply", previous, fingerprint });
  if (!hash.test(receipt.revision) || receipt.fingerprint !== fingerprint || !Array.isArray(receipt.keep)
    || !Array.isArray(receipt.titles) || !Array.isArray(receipt.keys)
    || !Array.isArray(receipt.privateKeys)
    || receipt.keys.some(key => typeof key !== "string" || !canonicalSubtitleKey.test(key))
    || receipt.privateKeys.some(key => typeof key !== "string" || !reviewedPracticeKey.test(key))) {
    throw new Error("Invalid catalogue reset receipt");
  }
  report(JSON.stringify({ revision: receipt.revision, playable: receipt.keep, grayedOut: receipt.titles.length }));
  const allKeys = [...receipt.privateKeys, ...receipt.keys];
  for (let start = 0; start < allKeys.length; start += subtitleCleanupBatchSize) {
    const keys = allKeys.slice(start, start + subtitleCleanupBatchSize);
    const result = await admin({ action: "finalize", revision: receipt.revision, keys });
    if (result.revision !== receipt.revision || !Array.isArray(result.removed) || sorted(result.removed) !== sorted(keys)) {
      throw new Error("Reset storage cleanup batch was not confirmed");
    }
  }
  report(JSON.stringify({ removedFiles: receipt.keys.length, removedPrivateReviews: receipt.privateKeys.length }));
  return receipt;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { YOMIRU_RESET_PREVIOUS: previous, YOMIRU_RESET_FINGERPRINT: fingerprint } = process.env;
  try {
    const receipt = await runCatalogueReset(body => workflowRequest(resetAudience, body), previous, fingerprint);
    if (receipt) console.log(JSON.stringify(await verifyReset(receipt)));
  } catch (error) {
    console.error(error?.cause ? "The catalogue reset transport failed" : error.message);
    process.exitCode = 1;
  }
}
