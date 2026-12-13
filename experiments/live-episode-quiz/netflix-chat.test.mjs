import assert from "node:assert/strict";
import test from "node:test";
import { createNetflixChat, createSubtitleToolHandler, linePrompts } from "./netflix-chat.mjs";
import { netflixChatListener } from "./netflix-chat-worker.mjs";

const extensionId = "abcdefghijklmnopabcdefghijklmnop";
const current = { at: 15, question: "What did they just say?" };
const track = [
  { start: 9, end: 13, text: "明日までに返して。" },
  { start: 16, end: 21, text: "わかった。" },
];

test("an ambiguous question looks up the cue only when the model asks and keeps the full page history", async () => {
  const history = [{ at: 2, question: "Hi!", reply: "Hello!" }];
  const question = { ...current, question: "Can you explain what happened there?" };
  const chat = createNetflixChat(async value => {
    assert.deepEqual(value.history, history);
    assert.equal(value.currentLine, undefined);
    if (!value.lookups.length) return { call: { id: "lookup-1", args: { mode: "near", atSeconds: current.at } } };
    assert.deepEqual(value.lookups[0].result.cues, [{ ...track[0], language: "ja", position: "previous" }]);
    return { reply: "Return it by tomorrow." };
  }, async () => ({ japanese: track }), new AbortController().signal, history);
  const opening = chat.load();
  assert.deepEqual(await chat.send(question), [...opening, { ...question, reply: "Return it by tomorrow." }]);
  assert.equal(chat.load().length, 2);
  assert.deepEqual(createNetflixChat(null, null, new AbortController().signal).load(), []);
});

test("the current-line request sends only the nearby excerpt and displays partial replies on one call", async () => {
  let calls = 0;
  const previews = [];
  const history = Array.from({ length: 10 }, (_, at) => ({ at, question: "Hi!", reply: "Hello!" }));
  const chat = createNetflixChat(async (value, delta) => {
    calls++;
    assert.equal(value.stream, true);
    assert.equal(value.history.length, 10);
    assert.deepEqual(value.lookups, []);
    assert.deepEqual(value.currentLine.cues, [{ ...track[0], language: "ja" }]);
    delta("Return it");
    delta(" by tomorrow.");
    return { reply: "Return it by tomorrow." };
  }, async () => ({ japanese: track }), new AbortController().signal, history);
  assert.equal((await chat.send(current, reply => previews.push(reply))).at(-1).reply, "Return it by tomorrow.");
  assert.equal(calls, 1);
  assert.deepEqual(previews, ["Return it", "Return it by tomorrow."]);
});

test("each chat starter uses only the submitted line and no future dialogue", async () => {
  for (const [, question] of linePrompts) {
    let calls = 0;
    const chat = createNetflixChat(async value => {
      calls++;
      assert.deepEqual(value.currentLine.cues, [{ ...track[0], language: "ja" }]);
      assert.deepEqual(value.lookups, []);
      return { reply: "A test answer." };
    }, async () => ({ japanese: track }), new AbortController().signal);
    await chat.send({ question, at: 12 });
    assert.equal(calls, 1);
  }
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

test("the worker forwards streamed deltas and a final action through an authorized port", async () => {
  const sender = { id: extensionId, frameId: 0, tab: { id: 1 }, origin: "https://www.netflix.com" };
  const listener = netflixChatListener(extensionId, "https://yomiru.tsilva.eu", async (url, options) => {
    assert.equal(url, "https://yomiru.tsilva.eu/api/netflix-chat");
    assert.equal(JSON.parse(options.body).stream, true);
    return new Response('{"delta":"By "}\n{"action":{"reply":"By tomorrow."}}\n', {
      headers: { "Content-Type": "application/x-ndjson" },
    });
  });
  const events = [];
  await new Promise(resolve => {
    listener({
      name: "yomiru-netflix-chat", sender,
      onDisconnect: { addListener() {} },
      onMessage: { addListener: fn => fn({ watchId: "123", value: { stream: true } }), removeListener() {} },
      postMessage(event) { events.push(event); if (event.action || event.error) resolve(); },
    });
  });
  assert.deepEqual(events, [{ delta: "By " }, { action: { reply: "By tomorrow." } }]);
});
