import { dictionaryAsset } from "../lib/jmdict-catalog.mjs";
import { readCatalog } from "./dictionary-catalog.mjs";

async function load() {
  const response = await fetch(import.meta.env.YOMIRU_PUBLIC?.[dictionaryAsset.slice(1)]?.url ?? new URL(dictionaryAsset, self.location.origin), { credentials: "omit" });
  if (!response.ok || !response.body) throw new Error("Couldn’t load the JMdict catalog.");
  const json = response.body.pipeThrough(new DecompressionStream("gzip"));
  return readCatalog(await new Response(json).json());
}

let dataSource, catalog, personalEntries;
self.onmessage = async ({ data: { id, personal, request } }) => {
  try {
    if (personal) {
      personalEntries = personal;
      catalog = undefined;
    }
    dataSource ??= load().catch(error => {
      dataSource = undefined;
      throw error;
    });
    const packed = await dataSource;
    catalog ??= packed(personalEntries);
    self.postMessage({ id, result: await (await catalog)(request) });
  } catch {
    self.postMessage({ id, error: "Couldn’t load the JMdict catalog." });
  }
};
