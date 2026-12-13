import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const release = "https://github.com/Olexify/JitenKitsumi/releases/download/v2026.10.09";
const archives = [
  ["anime", 3_358_549, "15f5dad63b297e3ccac9ad31394237125b348fd5d39e6c2fc28eeb1d81af4858"],
  ["drama", 3_478_353, "f13577eec55f8dd748c575e3f6ba2fb9bf73796e799a84c704deda7532383229"],
];
const unzip = promisify(execFile);
const pairKey = (word, reading) => `${word.normalize("NFKC")}\t${reading}`;
const hiragana = reading => reading.normalize("NFKC")
  .replace(/[ァ-ヶ]/gu, kana => String.fromCharCode(kana.charCodeAt(0) - 96));

export function frequencySpellings(rows) {
  const spellings = new Map();
  for (const row of rows) {
    const [, word, reading, , , , , aliases] = row;
    for (const form of [word, ...aliases]) {
      const key = pairKey(form, reading);
      if (!spellings.has(key)) spellings.set(key, row);
      // A shared spelling and reading cannot identify the intended entry.
      else if (spellings.get(key) !== row) spellings.set(key, null);
    }
  }
  return spellings;
}

export function addFrequencyRanks(spellings, commonKana, terms, column) {
  let matches = 0;
  for (const [word, mode, data] of terms) {
    if (mode !== "freq") continue;
    const reading = hiragana(data.reading ?? word);
    const rank = data.frequency?.value ?? data.value;
    if (!Number.isSafeInteger(rank) || rank < 1) continue;
    const key = pairKey(word, reading);
    // A kana-only term can belong to a common kana-only entry even if other
    // entries list the same kana as an alternate spelling of their kanji.
    const row = spellings.get(key) ?? (data.reading == null ? commonKana.get(key) : undefined);
    if (row && (row[column] == null || rank < row[column])) {
      if (row[column] == null) matches++;
      row[column] = rank;
    }
  }
  return matches;
}

async function loadArchive(name, size, hash) {
  const file = `jiten_freq_${name}.zip`;
  const local = process.env.YOMIRU_JITEN_FREQUENCY_DIR;
  let data;
  if (local) {
    data = await readFile(join(local, file));
  } else {
    const response = await fetch(`${release}/${file}`, { signal: AbortSignal.timeout(90_000) });
    if (!response.ok) throw new Error(`Could not fetch Jiten ${name} frequency data (HTTP ${response.status}).`);
    data = Buffer.from(await response.arrayBuffer());
  }
  if (data.length !== size || createHash("sha256").update(data).digest("hex") !== hash) {
    throw new Error(`Jiten ${name} frequency archive does not match the pinned release.`);
  }
  return data;
}

export async function addDictionaryFrequencies(rows, commonKanaRows) {
  const spellings = frequencySpellings(rows);
  const commonKana = frequencySpellings(commonKanaRows);
  const directory = await mkdtemp(join(tmpdir(), "yomiru-jiten-"));
  const path = join(directory, "frequency.zip");
  try {
    for (const [index, [name, size, hash]] of archives.entries()) {
      await writeFile(path, await loadArchive(name, size, hash));
      const { stdout } = await unzip("unzip", ["-p", path, "term_meta_bank_1.json"], { maxBuffer: 32 * 1024 * 1024 });
      if (addFrequencyRanks(spellings, commonKana, JSON.parse(stdout), 9 + index) < 10_000) {
        throw new Error(`Jiten ${name} frequency data has too few dictionary matches.`);
      }
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
