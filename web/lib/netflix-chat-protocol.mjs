export const maxQuestionLength = 1200;
export const maxReplyLength = 1800;
export const maxHistory = 8;
export const maxLookups = 2;
export const maxChatBytes = 128 * 1024;
const maxCueText = 320;
const maxCues = 16;

export const subtitleTool = {
  name: "read_subtitles",
  description: "Read a small excerpt of timed Netflix subtitles for the current episode. Use near mode at the learner's timestamp for what they just saw, or range mode for a specific scene. Times are in seconds. Returned lines have their original times.",
  inputSchema: {
    type: "object",
    properties: {
      mode: { type: "string", enum: ["near", "range"] },
      atSeconds: { type: "number", description: "Near mode anchor. Defaults to the latest learner's playback timestamp." },
      includeFollowing: { type: "boolean", description: "Include lines after the anchor when needed. Defaults to false." },
      startSeconds: { type: "number", description: "Range mode start time." },
      endSeconds: { type: "number", description: "Range mode end time, at most 120 seconds after start." },
    },
    required: ["mode"],
    additionalProperties: false,
  },
};

export function isTime(value) {
  return Number.isFinite(value) && value >= 0 && value <= 86400;
}

function readText(value, limit) {
  return typeof value === "string" && value.length <= limit ? value.trim() || null : null;
}

export function readTurn(turn, completed = true) {
  const question = readText(turn?.question, maxQuestionLength);
  const reply = completed ? readText(turn?.reply, maxReplyLength) : null;
  if (!question || !isTime(turn.at) || (completed && !reply)) return null;
  return { question, at: turn.at, ...(completed && { reply }) };
}

export function readSubtitleArguments(value, at) {
  if (value?.mode === "near") {
    const atSeconds = value.atSeconds ?? at;
    if (!isTime(atSeconds) || (value.includeFollowing !== undefined && typeof value.includeFollowing !== "boolean")) return null;
    return { mode: "near", atSeconds, includeFollowing: value.includeFollowing === true };
  }
  if (value?.mode === "range") {
    const { startSeconds, endSeconds } = value;
    if (isTime(startSeconds) && isTime(endSeconds) && endSeconds > startSeconds && endSeconds - startSeconds <= 120) {
      return { mode: "range", startSeconds, endSeconds };
    }
  }
  return null;
}

export function readLookup(entry, at) {
  const { call, result } = entry ?? {};
  const args = readSubtitleArguments(call?.args, at);
  if (!args || typeof call.id !== "string" || !/^[\w-]{1,128}$/u.test(call.id)
      || (call.continuation !== undefined && (typeof call.continuation !== "string"
        || call.continuation.length > 32 * 1024 || !/^[\w-]+$/u.test(call.continuation)))
      || !Array.isArray(result?.cues) || result.cues.length > maxCues
      || typeof result.available !== "boolean" || typeof result.truncated !== "boolean") return null;
  const cues = result.cues.map(cue => {
    const text = readText(cue?.text, maxCueText);
    if (!text || !["ja", "en"].includes(cue.language) || !isTime(cue.start) || !isTime(cue.end) || cue.end <= cue.start) return null;
    const position = args.mode === "range" ? "in range"
      : cue.end <= args.atSeconds ? "previous" : cue.start > args.atSeconds ? "following" : "active";
    return { text, language: cue.language, start: cue.start, end: cue.end, position };
  });
  if (cues.some(cue => !cue)) return null;
  return {
    call: { id: call.id, args, ...(call.continuation && { continuation: call.continuation }) },
    result: { available: result.available, truncated: result.truncated, cues },
  };
}

export { maxCues, maxCueText };
