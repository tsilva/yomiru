import {
  maxChatBytes, maxCues, maxCueText, maxHistory, maxLookups, readLookup, readSubtitleArguments, readTurn, subtitleTool,
} from "./netflix-chat-protocol.mjs";

const protocolVersion = "2025-11-25";

function subtitleExcerpt(tracks, args) {
  const cues = [];
  let available = false;
  for (const [language, track] of [["ja", tracks?.japanese], ["en", tracks?.english]]) {
    if (!track?.length) continue;
    available = true;
    let rows;
    if (args.mode === "range") {
      rows = track.filter(cue => cue.end > args.startSeconds && cue.start < args.endSeconds);
    } else {
      const { atSeconds, includeFollowing } = args;
      const active = track.filter(cue => cue.start <= atSeconds && cue.end > atSeconds).slice(-3);
      const previous = track.filter(cue => cue.end <= atSeconds).sort((a, b) => a.end - b.end).slice(-3);
      const following = includeFollowing ? track.filter(cue => cue.start > atSeconds).slice(0, 2) : [];
      rows = [...previous, ...active, ...following];
    }
    for (const { start, end, text } of rows) {
      cues.push({ language, start, end, text: text.slice(0, maxCueText) });
    }
  }
  cues.sort((a, b) => a.start - b.start);
  return { available, truncated: cues.length > maxCues, cues: cues.slice(0, maxCues) };
}

// MCP tool messages stay inside the extension. The server receives only the
// bounded tool output selected for the current turn.
export function createSubtitleToolHandler(loadTracks) {
  return async request => {
    const base = { jsonrpc: "2.0", id: request.id };
    if (request.method === "initialize") {
      return { ...base, result: { protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "yomiru-subtitles", version: "1.0.0" } } };
    }
    if (request.method === "notifications/initialized") return undefined;
    if (request.method === "tools/list") return { ...base, result: { tools: [subtitleTool] } };
    if (request.method !== "tools/call") return { ...base, error: { code: -32601, message: "Method not found" } };
    const args = readSubtitleArguments(request.params?.arguments);
    if (request.params?.name !== subtitleTool.name || !args) {
      return { ...base, error: { code: -32602, message: "Invalid subtitle tool request" } };
    }
    const tracks = await loadTracks().catch(() => null);
    const structuredContent = subtitleExcerpt(tracks, args);
    return { ...base, result: { structuredContent, content: [{ type: "text", text: JSON.stringify(structuredContent) }] } };
  };
}

const currentLineQuestion = /^(?:what did (?:they|he|she|the character) just say|what was just said|what does (?:this|the current) (?:line|subtitle|caption) mean|(?:please |(?:can|could) you )?(?:translate|explain) (?:this|the current) (?:line|subtitle|caption))(?: please)?[?.!]*$/iu;

export const linePrompts = [
  ["Explain this line", "What does this line mean?"],
  ["Break down the grammar", "Break down the grammar in this line."],
  ["Key vocabulary", "Which words in this line are worth learning, and why?"],
];

async function currentLineExcerpt(loadTracks, at) {
  const tracks = await loadTracks().catch(() => null);
  const excerpt = subtitleExcerpt(tracks, { mode: "near", atSeconds: at, includeFollowing: false });
  const cues = ["ja", "en"].flatMap(language => {
    const candidates = excerpt.cues.filter(cue => cue.language === language);
    const cue = candidates.findLast(cue => cue.end > at) ?? candidates.sort((a, b) => b.end - a.end)[0];
    return cue ? [cue] : [];
  });
  return { ...excerpt, cues };
}

export function createNetflixChat(request, loadTracks, signal, history = []) {
  const tool = createSubtitleToolHandler(loadTracks);
  const sessionId = crypto.randomUUID();
  let subtitleToolName;

  async function discoverSubtitleTool() {
    await tool({ jsonrpc: "2.0", id: "init", method: "initialize", params: {
      protocolVersion, capabilities: {}, clientInfo: { name: "yomiru-netflix-chat", version: "1.0.0" },
    } });
    await tool({ jsonrpc: "2.0", method: "notifications/initialized" });
    const listed = await tool({ jsonrpc: "2.0", id: "list", method: "tools/list" });
    return listed.result.tools[0].name;
  }

  return {
    load: () => history.slice(),
    async send(current, onReply = () => {}) {
      const full = "This chat is full. Reload Netflix to start a new one.";
      if (history.length >= maxHistory) throw new Error(full);
      const currentLine = currentLineQuestion.test(current.question) || linePrompts.some(([, question]) => question === current.question)
        ? await currentLineExcerpt(loadTracks, current.at) : undefined;
      const lookups = [];
      const encoder = new TextEncoder();
      while (lookups.length <= maxLookups) {
        signal.throwIfAborted();
        const value = { history, current, currentLine, lookups, stream: true, sessionId };
        if (encoder.encode(JSON.stringify(value)).length > maxChatBytes) throw new Error(full);
        let preview = "";
        const action = await request(value, delta => onReply(preview += delta));
        signal.throwIfAborted();
        if (typeof action?.reply === "string") {
          const turn = readTurn({ ...current, reply: action.reply });
          if (!turn) break;
          history.push(turn);
          return history.slice();
        }
        if (!action?.call || lookups.length === maxLookups) break;
        if (preview) onReply("");
        const call = action.call;
        subtitleToolName ??= await discoverSubtitleTool();
        const result = await tool({
          jsonrpc: "2.0", id: crypto.randomUUID(), method: "tools/call", params: { name: subtitleToolName, arguments: call.args },
        });
        const lookup = readLookup({ call, result: result.result?.structuredContent }, current.at);
        if (!lookup) break;
        lookups.push(lookup);
      }
      throw new Error("Yomiru couldn’t finish that lookup. Try again.");
    },
  };
}
