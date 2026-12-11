import { createHash } from "node:crypto";
import { link, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { loadReview, reviewedCases, reviewCoverage, sourceRows } from "./span-audit.mjs";

const tagNames = ["colloquial", "quotation", "expression"];
const axes = ["cues", "short", "medium", "long", "tagged", ...tagNames];
const mediaTypes = ["animation", "live-action", "mixed"];
const holdoutShare = 0.25;
const searchLimit = 50_000;
const sha = value => createHash("sha256").update(value).digest("hex");
const readJson = async path => JSON.parse(await readFile(path, "utf8"));
const sum = (groups, axis) => groups.reduce((total, group) => total + group.counts[axis], 0);

function normalized(text) {
  return text.normalize("NFKC").replace(/[\p{White_Space}\p{Punctuation}]/gu, "");
}

export async function readHistoricalHoldout(rounds, reference) {
  if (reference === null) return null;
  if (!reference || typeof reference.round !== "string" || typeof reference.sha256 !== "string"
      || !/^[a-z0-9][a-z0-9-]{0,62}$/u.test(reference.round) || !/^[a-f0-9]{64}$/u.test(reference.sha256)) {
    throw new Error("Specify a frozen historical holdout or explicitly set historicalHoldout to null");
  }
  const bytes = await readFile(join(rounds, reference.round, "private", "validation.json"));
  if (sha(bytes) !== reference.sha256) throw new Error("Historical holdout digest changed");
  const records = JSON.parse(bytes);
  if (!Array.isArray(records) || !records.length || records.some(item => typeof item?.row?.text !== "string")) {
    throw new Error("Historical holdout has no valid cue records");
  }
  return { bytes, records };
}

export function excludeHistorical(cases, records) {
  const reserved = new Set(records.map(item => normalized(item.row.text)).filter(Boolean));
  return cases.filter(item => !reserved.has(normalized(item.row.text)));
}

function distribution(cases, media) {
  const counts = Object.fromEntries([...axes, ...(media ? mediaTypes : [])].map(axis => [axis, 0]));
  for (const { row, tags } of cases) {
    counts.cues++;
    const length = [...row.text.replace(/\s/gu, "")].length;
    counts[length <= 12 ? "short" : length <= 30 ? "medium" : "long"]++;
    if (tags) counts.tagged++;
    for (const tag of tags ?? []) counts[tag]++;
    if (media) counts[media]++;
  }
  return counts;
}

function chooseValidation(groups, eligible, count) {
  const totals = Object.fromEntries(axes.map(axis => [axis, sum(groups, axis)]));
  const observed = axes.filter(axis => totals[axis] > 0);
  const distance = selected => observed.reduce((cost, axis) => {
    const share = sum(selected, axis) / totals[axis];
    // Missing all examples of an observed feature matters more than a modest imbalance.
    return cost + Math.abs(share - holdoutShare)
      + Number(share === 0 || share === 1) * holdoutShare;
  }, 0) / observed.length;

  let combinations = 1;
  for (let i = 1; i <= count && combinations <= searchLimit; i++) {
    combinations *= (eligible.length - i + 1) / i;
  }
  let best, loss = Infinity;
  if (combinations <= searchLimit) {
    const visit = (selected, start) => {
      if (selected.length === count) {
        const cost = distance(selected);
        if (cost < loss) { best = [...selected]; loss = cost; }
        return;
      }
      for (let i = start; i <= eligible.length - (count - selected.length); i++) {
        selected.push(eligible[i]);
        visit(selected, i + 1);
        selected.pop();
      }
    };
    visit([], 0);
    return { selected: best, method: "exhaustive", loss };
  }

  best = [];
  while (best.length < count) {
    let addition;
    loss = Infinity;
    for (const group of eligible) {
      if (best.includes(group)) continue;
      const cost = distance([...best, group]);
      if (cost < loss) { addition = group; loss = cost; }
    }
    best.push(addition);
  }
  // Bounded swaps improve large corpora without unbounded combinatorial search.
  for (let pass = 0; pass < 5; pass++) {
    let better = best;
    for (const group of eligible) {
      if (best.includes(group)) continue;
      for (const replaced of best) {
        const trial = best.map(item => item === replaced ? group : item);
        const cost = distance(trial);
        if (cost < loss) { better = trial; loss = cost; }
      }
    }
    if (better === best) break;
    best = better;
  }
  return { selected: best, method: "greedy-with-swaps", loss };
}

function* combinations(groups, count, start = 0, selected = []) {
  if (selected.length === count) {
    yield selected;
    return;
  }
  for (let i = start; i <= groups.length - (count - selected.length); i++) {
    yield* combinations(groups, count, i + 1, [...selected, groups[i]]);
  }
}

function chooseThreeWay(groups, eligible, fresh, recentShows, protectedTests, count) {
  const splits = ["development", "validation", "test"];
  const target = 0.2;
  const dimensions = [...axes.filter(axis => axis !== "tagged"), ...mediaTypes]
    .filter(axis => sum(groups, axis) > 0);
  const total = Object.fromEntries(dimensions.map(axis => [axis, sum(groups, axis)]));
  const recent = new Set(recentShows);
  const gapsCost = (selected, share) => dimensions.reduce((cost, axis) => {
    const observed = sum(selected, axis);
    return cost + Math.abs(observed / total[axis] - share)
      + (observed === 0 && axis !== "long" ? target : 0);
  }, 0);
  let best, loss = Infinity, tried = 0, exhaustive = true;
  search:
  for (const test of combinations(fresh, count)) {
    if ([...protectedTests].some(show => !test.some(group => group.show === show))) continue;
    for (const validation of combinations(eligible.filter(group => !test.includes(group)), count)) {
      const development = groups.filter(group => !test.includes(group) && !validation.includes(group));
      if (!development.length || !development.some(group => recent.has(group.show))) continue;
      if (tried === searchLimit) {
        exhaustive = false;
        break search;
      }
      tried++;
      const cost = gapsCost(development, 1 - 2 * target)
        + gapsCost(validation, target) + gapsCost(test, target);
      if (cost < loss) { best = { development, validation, test }; loss = cost; }
    }
  }
  return { splits, target, best, loss, tried, method: exhaustive ? "exhaustive" : "bounded-enumeration" };
}

async function seenExposures(rounds, catalog) {
  const seen = new Set();
  const tests = new Set();
  const watchIds = new Set(catalog.developmentOnlyWatchIds);
  const names = await readdir(rounds).catch(error => error.code === "ENOENT" ? [] : Promise.reject(error));
  for (const name of names.sort()) {
    const directory = join(rounds, name, "private");
    const inputs = await readJson(join(directory, "inputs.json"))
      .catch(error => error.code === "ENOENT" ? null : Promise.reject(error));
    for (const id of inputs?.legacyWatchIds ?? []) watchIds.add(id);
    if (!inputs?.benchmark) continue;
    const bytes = await readFile(join(directory, "benchmark.json"));
    if (sha(bytes) !== inputs.benchmark) throw new Error(`Benchmark exposure manifest changed in ${name}`);
    const manifest = JSON.parse(bytes);
    const development = new Set(manifest.groups.filter(group => group.split === "development").map(group => group.show));
    for (const show of development) seen.add(show);
    for (const source of manifest.sources) if (development.has(source.show)) watchIds.add(source.id);
    if (inputs.test) {
      for (const group of manifest.groups.filter(group => group.split === "test")) {
        const ids = manifest.sources.filter(source => source.show === group.show).map(source => source.id);
        for (const show of ids.map(id => catalog.captures[id] ?? group.show)) tests.add(show);
      }
    }
  }
  for (const id of watchIds) if (catalog.captures[id]) seen.add(catalog.captures[id]);
  return { seen, tests };
}

export async function assertUnseenValidation(report, rounds) {
  const captures = Object.fromEntries(report.sources.map(source => [source.id, source.show]));
  const { seen, tests } = await seenExposures(rounds, { captures, developmentOnlyWatchIds: [] });
  const exposed = report.groups.filter(group =>
    (["validation", "test"].includes(group.split) && seen.has(group.show))
    || (group.split !== "test" && tests.has(group.show)));
  if (exposed.length) throw new Error(`Protected show assignments conflict with prior exposure: ${exposed.map(group => group.show).join(", ")}. Build a new revision.`);
}

export async function buildBenchmark(captures, reviews, catalogPath, rounds) {
  const catalog = await readJson(catalogPath);
  if (!catalog.captures || !Array.isArray(catalog.developmentOnlyWatchIds)
      || catalog.developmentOnlyWatchIds.some(id => !/^\d+$/u.test(id))) {
    throw new Error("Expected captures and developmentOnlyWatchIds in the private show catalog");
  }
  const { seen: pastShows, tests: protectedTests } = await seenExposures(rounds, catalog);
  const policy = catalog.threeWay;
  if (policy !== undefined && (!policy || !Array.isArray(policy.freshShows)
      || !policy.freshShows.length || !policy.media
      || policy.freshShows.some(show => !Object.hasOwn(policy.media, show))
      || Object.values(catalog.captures).some(show => !mediaTypes.includes(policy.media[show])))) {
    throw new Error("Three-way catalog needs fresh show keys and verified media types");
  }
  if (!policy && protectedTests.size) throw new Error("Use a three-way catalog to preserve the sealed test shows");
  const historical = await readHistoricalHoldout(rounds, catalog.historicalHoldout);

  const groups = new Map(), owners = new Map();
  const skipped = { unmapped: [], awaitingReview: [], uncertain: 0, unsupported: 0, crossShowDuplicate: 0,
    historicalHoldout: 0, empty: 0 };
  const sources = [];
  for (const file of (await readdir(captures)).filter(name => /^netflix-\d+-ja-annotated\.json$/u.test(name)).sort()) {
    const capture = await readJson(join(captures, file));
    const { rows, digest } = sourceRows(capture);
    const id = capture.source.watchId;
    if (file !== `netflix-${id}-ja-annotated.json`) throw new Error("Capture filename disagrees with ID");
    const show = catalog.captures[id];
    if (show === undefined) { skipped.unmapped.push(id); continue; }
    if (typeof show !== "string" || !/^[a-z0-9][a-z0-9-]*$/u.test(show)) throw new Error(`Invalid show key for ${id}`);
    const data = await loadReview(join(reviews, `netflix-${id}-review.json`), rows, digest)
      .catch(error => error.code === "ENOENT" ? null : Promise.reject(error));
    if (!data || data.review.cues.some(cue => cue.status === "pending")) {
      skipped.awaitingReview.push(id);
      continue;
    }
    if (policy && reviewCoverage(rows, data.review).issues.length) {
      throw new Error(`Three-way review failed spoken coverage for capture ${id}`);
    }
    const group = groups.get(show) ?? { show, cases: [] };
    groups.set(show, group);
    sources.push({ id, show, capture: digest, review: data.reviewDigest });
    for (const { row, labels, status } of reviewedCases(rows, data.review)) {
      if (status === "uncertain") { skipped.uncertain++; continue; }
      if (row.text.length > 512) { skipped.unsupported++; continue; }
      const textKey = normalized(row.text);
      if (!textKey) { skipped.empty++; continue; }
      const tags = data.review.cues[row.id - 1].benchmarkTags;
      if (tags !== undefined && (!Array.isArray(tags) || tags.some(tag => !tagNames.includes(tag))
          || new Set(tags).size !== tags.length)) throw new Error(`Invalid benchmark tags on ${id}/${row.id}`);
      group.cases.push({ row: { text: row.text }, status, labels: [...labels.values()], tags, textKey });
      if (!owners.has(textKey)) owners.set(textKey, show);
      else if (owners.get(textKey) !== show) owners.set(textKey, null);
    }
  }

  const usable = [];
  const withoutTargets = [];
  for (const group of [...groups.values()].sort((a, b) => a.show.localeCompare(b.show, "en"))) {
    const distinct = group.cases.filter(item => owners.get(item.textKey) !== null);
    skipped.crossShowDuplicate += group.cases.length - distinct.length;
    const retained = historical ? excludeHistorical(distinct, historical.records) : distinct;
    skipped.historicalHoldout += distinct.length - retained.length;
    if (!retained.some(item => item.labels.some(label => label.priority === "required"))) {
      withoutTargets.push(group.show);
      continue;
    }
    usable.push({ ...group, cases: retained, counts: distribution(retained, policy?.media[group.show]) });
  }

  const eligible = usable.filter(group => !pastShows.has(group.show));
  if (policy) {
    // A rebase must review all its source captures before the show mix is selected.
    const count = Math.max(1, Math.round(usable.length * 0.2));
    const fresh = eligible.filter(group => policy.freshShows.includes(group.show));
    const { best, loss, splits, target, tried, method } =
      chooseThreeWay(usable, eligible, fresh, policy.freshShows, protectedTests, count);
    const gaps = [];
    if (skipped.unmapped.length) gaps.push("Some captures have no verified show mapping");
    if (skipped.awaitingReview.length) gaps.push("Some captures await completed span review");
    if (withoutTargets.length) gaps.push("Some shows have no evaluable required targets");
    if (!best) gaps.push("Too few independent shows for separate validation and test with new material in development");
    const report = { targetShare: target, targetShows: count, eligibleShows: eligible.map(group => group.show),
      testEligibleShows: fresh.map(group => group.show), sources, skipped, withoutTargets, gaps,
      historicalHoldout: catalog.historicalHoldout, balance: { method, assignments: tried, loss: best ? loss : null } };
    if (!best || skipped.awaitingReview.length || skipped.unmapped.length || withoutTargets.length) {
      report.groups = usable.map(({ show, counts }) => ({ show, counts, priorDevelopment: pastShows.has(show) }));
      return { report, dataset: null };
    }
    const dimensions = [...axes, ...mediaTypes];
    const data = Object.fromEntries(splits.map(split => [split, []]));
    report.groups = [];
    report.distribution = {};
    for (const split of splits) {
      const selected = best[split];
      report.distribution[split] = { shows: selected.length,
        ...Object.fromEntries(dimensions.map(axis => [axis, sum(selected, axis)])) };
      if (sum(selected, "tagged") < sum(selected, "cues")) gaps.push(`${split} has cues without dialogue feature labels`);
      for (const axis of [...axes.slice(1, 4), ...tagNames, ...mediaTypes.filter(axis => sum(usable, axis))]) {
        if (!sum(selected, axis)) gaps.push(`${split} has no confirmed ${axis} cues`);
      }
      for (const { show, counts, cases } of selected) {
        report.groups.push({ show, split, counts });
        for (const { row, status, labels } of cases) data[split].push({
          row: { id: data[split].length + 1, text: row.text }, status, labels,
          ...(split !== "development" && { show }),
        });
      }
    }
    return { report, dataset: { version: 2, report, ...data } };
  }
  const targetShows = Math.max(1, Math.round(usable.length * holdoutShare));
  const count = Math.max(0, Math.min(eligible.length, usable.length - 1, targetShows));
  const gaps = [];
  if (skipped.unmapped.length) gaps.push("Some captures have no verified show mapping");
  if (skipped.awaitingReview.length) gaps.push("Some captures await completed span review");
  if (withoutTargets.length) gaps.push("Some shows have no evaluable required targets");
  if (sum(usable, "tagged") < sum(usable, "cues")) gaps.push("Some reviewed cues lack dialogue feature labels");
  if (count < targetShows) gaps.push("Too few eligible unseen shows for the target holdout size");
  if (count === 1) gaps.push("Validation contains only one independent show");
  const report = { targetShare: holdoutShare, targetShows, eligibleShows: eligible.map(group => group.show),
    sources, skipped, withoutTargets, gaps, historicalHoldout: catalog.historicalHoldout };
  if (count < 1) {
    report.groups = usable.map(({ show, counts }) => ({ show, counts, priorDevelopment: pastShows.has(show) }));
    return { report, dataset: null };
  }

  const { selected, method, loss } = chooseValidation(usable, eligible, count);
  const data = { development: [], validation: [] };
  report.balance = { method, loss };
  report.groups = usable.map(group => {
    const split = selected.includes(group) ? "validation" : "development";
    for (const { row, status, labels } of group.cases) {
      const entry = { row: { id: data[split].length + 1, text: row.text }, status, labels };
      data[split].push(split === "validation" ? { ...entry, show: group.show } : entry);
    }
    return { show: group.show, split, counts: group.counts };
  });
  for (const split of ["development", "validation"]) {
    const selectedGroups = report.groups.filter(group => group.split === split);
    if (sum(selectedGroups, "tagged") < sum(selectedGroups, "cues")) gaps.push(`${split} has cues without dialogue feature labels`);
    for (const axis of [...axes.slice(1, 4), ...tagNames]) {
      if (!sum(selectedGroups, axis)) gaps.push(`${split} has no confirmed ${axis} cues`);
      else if (split === "validation" && Math.abs(sum(selectedGroups, axis) / sum(usable, axis) - holdoutShare) > 0.15) {
        gaps.push(`validation share of ${axis} cues differs materially from the target`);
      }
    }
  }
  report.distribution = Object.fromEntries(["development", "validation"].map(split => {
    const groups = report.groups.filter(group => group.split === split);
    return [split, { shows: groups.length, ...Object.fromEntries(axes.map(axis => [axis, sum(groups, axis)])) }];
  }));
  const dataset = { version: 1, report, ...data };
  return { report, dataset };
}

export async function freezeBenchmark(dataset, directory) {
  const revision = sha(JSON.stringify(dataset));
  const path = join(directory, `${revision}.json`);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const bytes = JSON.stringify({ revision, ...dataset }) + "\n";
  const temporary = await mkdtemp(join(directory, ".revision-"));
  const payload = join(temporary, "dataset.json");
  try {
    await writeFile(payload, bytes, { flag: "wx", mode: 0o600 });
    try { await link(payload, path); }
    catch (error) {
      if (error.code !== "EEXIST" || await readFile(path, "utf8") !== bytes) throw error;
    }
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
  return { revision, path };
}

export async function loadBenchmark(path) {
  const { revision, ...dataset } = await readJson(path);
  if (![1, 2].includes(dataset.version) || sha(JSON.stringify(dataset)) !== revision
      || !dataset.validation?.length || !dataset.development?.length
      || (dataset.version === 2 && !dataset.test?.length)) throw new Error("Benchmark revision failed verification");
  return { revision, ...dataset };
}
