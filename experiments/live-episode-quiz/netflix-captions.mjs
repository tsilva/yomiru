import { cleanCue, parseCaptions } from "./cues.mjs";

const parameter = "http://www.w3.org/ns/ttml#parameter";
const styling = "http://www.w3.org/ns/ttml#styling";
const xml = "http://www.w3.org/XML/1998/namespace";
const annotations = new Set(["text", "textContainer", "delimiter"]);

export function ttmlSeconds(value, frameRate, tickRate) {
  if (!value) return NaN;
  const clock = /^(\d+):([0-5]\d):([0-5]\d)(?:\.(\d+)|:([0-5]\d)(?:\.(\d+))?)?$/u.exec(value);
  if (clock) {
    const [, hours, minutes, seconds, fraction, frames, subframes] = clock;
    return Number(hours) * 3600 + Number(minutes) * 60 + Number(seconds)
      + (fraction ? Number(`0.${fraction}`) : 0)
      + (frames ? (Number(frames) + (subframes ? Number(`0.${subframes}`) : 0)) / frameRate : 0);
  }
  const amount = /^(\d+(?:\.\d+)?)(ms|h|m|s|f|t)$/u.exec(value);
  if (!amount) return NaN;
  return Number(amount[1]) * { h: 3600, m: 60, s: 1, ms: 0.001, f: 1 / frameRate, t: 1 / tickRate }[amount[2]];
}

function rubyRoles(doc) {
  const styles = new Map([...doc.getElementsByTagNameNS("*", "style")]
    .map(node => [node.getAttributeNS(xml, "id"), node]).filter(([id]) => id));
  function role(node, resolving = new Set()) {
    if (node.localName === "rt") return "text";
    if (node.localName === "rp") return "delimiter";
    const inline = node.getAttributeNS(styling, "ruby");
    if (inline !== null) return inline;
    for (const id of (node.getAttribute("style") ?? "").trim().split(/\s+/u).reverse()) {
      if (!styles.has(id) || resolving.has(id)) continue;
      resolving.add(id);
      const inherited = role(styles.get(id), resolving);
      resolving.delete(id);
      if (inherited !== undefined) return inherited;
    }
    return undefined;
  }
  return role;
}

function dialog(paragraph, role) {
  let text = "";
  const ruby = [];
  function visit(node) {
    if (node.nodeType === 3 || node.nodeType === 4) { text += node.nodeValue; return; }
    if (node.nodeType !== 1) return;
    if (node.localName === "br") { text += "\n"; return; }
    const kind = role(node);
    if (annotations.has(kind)) return;
    if (kind !== "container") {
      for (const child of node.childNodes) visit(child);
      return;
    }

    const bases = [], readings = [];
    for (const child of node.children) {
      const childRole = role(child);
      if (childRole === "text") readings.push(child.textContent.trim());
      else if (childRole === "textContainer") {
        readings.push(...[...child.children].filter(part => role(part) === "text").map(part => part.textContent.trim()));
      } else if (childRole !== "delimiter") {
        const baseNodes = childRole === "baseContainer" ? child.children : [child];
        for (const part of baseNodes) {
          const start = text.length;
          visit(part);
          if (text.length > start) bases.push({ start, end: text.length });
        }
      }
    }
    if (readings.length === 1 && bases.length > 1) {
      bases.splice(0, bases.length, { start: bases[0].start, end: bases.at(-1).end });
    }
    if (readings.length === bases.length) {
      for (const [i, base] of bases.entries()) {
        if (readings[i]) ruby.push({ ...base, reading: readings[i] });
      }
    }
  }
  visit(paragraph);
  return cleanCue({ text, ruby }, true);
}

export function parseNetflixCaptions(raw, duration = Infinity) {
  if (typeof raw !== "string" || raw.length > 2 * 1024 * 1024) throw new Error("Invalid Netflix text track");
  if (/^\s*\uFEFF?WEBVTT/u.test(raw)) {
    const cues = parseCaptions(raw).filter(row => row.text.length <= 512 && row.end <= duration + 2);
    if (cues.length > 6000) throw new Error("Netflix subtitle track exceeds the preview limit");
    return cues;
  }
  if (/<!DOCTYPE/iu.test(raw)) throw new Error("Unsupported subtitle document");
  const doc = new DOMParser().parseFromString(raw, "application/xml");
  const root = doc.documentElement;
  if (root.localName !== "tt" || doc.getElementsByTagName("parsererror").length) throw new Error("Unsupported Netflix subtitle format");
  const baseRate = Number(root.getAttributeNS(parameter, "frameRate")) || 30;
  const [numerator, denominator] = (root.getAttributeNS(parameter, "frameRateMultiplier") ?? "1 1").split(/\s+/u).map(Number);
  const frameRate = numerator > 0 && denominator > 0 ? baseRate * numerator / denominator : baseRate;
  const tickRate = Number(root.getAttributeNS(parameter, "tickRate")) || frameRate;
  const parseTime = value => ttmlSeconds(value, frameRate, tickRate);
  const role = rubyRoles(doc);
  const cues = [];
  for (const paragraph of doc.getElementsByTagNameNS("*", "p")) {
    const start = parseTime(paragraph.getAttribute("begin"));
    const explicitEnd = parseTime(paragraph.getAttribute("end"));
    const end = Number.isFinite(explicitEnd) ? explicitEnd : start + parseTime(paragraph.getAttribute("dur"));
    const cue = dialog(paragraph, role);
    if (cue.text && cue.text.length <= 512 && start >= 0 && end > start && end <= duration + 2) cues.push({ start, end, ...cue });
    if (cues.length > 6000) throw new Error("Netflix subtitle track exceeds the preview limit");
  }
  return cues.sort((a, b) => a.start - b.start || a.end - b.end);
}
