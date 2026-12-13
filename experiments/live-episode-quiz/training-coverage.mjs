// Use the original JS digest and UTF-16 coverage rules on development captures only.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { loadReview, reviewCoverage, sourceRows } from "./span-audit.mjs";

let input = "";
process.stdin.setEncoding("utf8");
for await (const chunk of process.stdin) input += chunk;
const { captures, reviews, sources, rows } = JSON.parse(input);
const episodes = {};
let checked = 0;
for (const source of sources) {
  const name = "netflix-" + source.id;
  const capture = JSON.parse(await readFile(join(captures, name + "-ja-annotated.json")));
  const original = sourceRows(capture);
  const { review, reviewDigest } = await loadReview(
    join(reviews, name + "-review.json"), original.rows, original.digest);
  if (capture.source.watchId !== source.id || original.digest !== source.capture ||
      reviewDigest !== source.review) throw new Error("Changed capture or review for " + name);

  if (rows) {
    const seen = new Set();
    for (const row of rows.filter(r => r.watchId === source.id)) {
      const cue = review.cues[row.cue - 1];
      const raw = original.rows[row.cue - 1];
      if (!cue || seen.has(row.cue) || row.show !== source.show || cue.status !== "reviewed" ||
          !["start", "end", "text", "ruby"].every(k => isDeepStrictEqual(row[k], raw[k])) ||
          !isDeepStrictEqual(row.nonSpoken, cue.nonSpoken ?? [])) {
        throw new Error("Changed or repeated source cue in " + name);
      }
      seen.add(row.cue);
      cue.spans = row.targets;
      checked++;
    }
  }
  const report = reviewCoverage(original.rows, review);
  if (report.pending || report.issues.length) throw new Error("Invalid spoken coverage in " + name);
  if (!rows) episodes[source.id] = review.cues.map((cue, i) => ({
    ...cue, ruby: original.rows[i].ruby,
  }));
}
if (rows && checked !== rows.length) throw new Error("Unknown development source");
process.stdout.write(JSON.stringify(episodes));
