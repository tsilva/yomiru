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

export function createNetflixChat(request, loadTracks, signal) {
  const tool = createSubtitleToolHandler(loadTracks);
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
    async load() {
      return request("load");
    },
    async send(current) {
      const id = crypto.randomUUID();
      let history = (await request("load")).slice(-maxHistory);
      const lookups = [];
      const encoder = new TextEncoder();
      while (lookups.length <= maxLookups) {
        signal.throwIfAborted();
        while (history.length && encoder.encode(JSON.stringify({ history, current, lookups })).length > maxChatBytes) {
          history = history.slice(1);
        }
        const action = await request("step", { history, current, lookups });
        signal.throwIfAborted();
        if (typeof action?.reply === "string") {
          const turn = readTurn({ ...current, reply: action.reply });
          if (!turn) break;
          return request("save", { turn, id });
        }
        if (!action?.call || lookups.length === maxLookups) break;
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
