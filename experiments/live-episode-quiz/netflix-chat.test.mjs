import assert from "node:assert/strict";
import test from "node:test";
import { createNetflixChat, createSubtitleToolHandler } from "./netflix-chat.mjs";
import { netflixChatListener } from "./netflix-chat-worker.mjs";

const extensionId = "abcdefghijklmnopabcdefghijklmnop";
const current = { at: 15, question: "What did they just say?" };
const track = [
  { start: 9, end: 13, text: "明日までに返して。" },
  { start: 16, end: 21, text: "わかった。" },
];

test("the extension looks up the previous cue only on request and keeps prior turns", async () => {
  const history = [{ at: 2, question: "Hi!", reply: "Hello!" }];
  const chat = createNetflixChat(async (type, value) => {
    if (type === "load") return history;
    if (type === "save") return [...history, value.turn];
    assert.deepEqual(value.history, history);
    if (!value.lookups.length) return { call: { id: "lookup-1", args: { mode: "near", atSeconds: current.at } } };
    assert.deepEqual(value.lookups[0].result.cues, [{ ...track[0], language: "ja", position: "previous" }]);
    return { reply: "Return it by tomorrow." };
  }, async () => ({ japanese: track }), new AbortController().signal);
  assert.deepEqual(await chat.send(current), [...history, { ...current, reply: "Return it by tomorrow." }]);
});

test("the subtitle tool exposes active lines, explicit ranges, and unavailable tracks", async () => {
  const tool = createSubtitleToolHandler(async () => ({ japanese: track }));
  const invoke = args => ({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "read_subtitles", arguments: args } });
  const active = await tool(invoke({ mode: "near", atSeconds: 12 }));
  assert.deepEqual(active.result.structuredContent.cues.map(cue => cue.text), [track[0].text]);
  const range = await tool(invoke({ mode: "range", startSeconds: 14, endSeconds: 30 }));
  assert.deepEqual(range.result.structuredContent.cues.map(cue => cue.text), [track[1].text]);
  const unavailable = createSubtitleToolHandler(async () => { throw new Error("No timed text"); });
  assert.equal((await unavailable(invoke({ mode: "near", atSeconds: 12 }))).result.structuredContent.available, false);
});

test("extension storage preserves separate episode conversations across worker restarts", async () => {
  let values = {};
  const storage = {
    async get() { return structuredClone(values); },
    async set(item) { values = structuredClone(item); },
  };
  const sender = { id: extensionId, frameId: 0, tab: { id: 1 }, origin: "https://www.netflix.com" };
  let listener = netflixChatListener(extensionId, storage, "https://yomiru.tsilva.eu");
  const request = (watchId, type, value) => new Promise(resolve => {
    assert.equal(listener({ watchId, type, value, channel: "yomiru-netflix-chat" }, sender, resolve), true);
  });
  const saved = { turn: { ...current, reply: "By tomorrow." }, id: "00000000-0000-0000-0000-000000000001" };
  const results = await Promise.all([request("123", "save", saved), request("123", "save", saved)]);
  assert.equal(results[1].result.length, 1);
  listener = netflixChatListener(extensionId, storage, "https://yomiru.tsilva.eu");
  assert.equal((await request("123", "load")).result[0].at, 15);
  assert.deepEqual((await request("456", "load")).result, []);
});
