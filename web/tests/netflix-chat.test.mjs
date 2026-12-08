import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import { createNetflixChatHandler } from "../api/netflix-chat.mjs";

const extensionId = "abcdefghijklmnopabcdefghijklmnop";
const origin = `chrome-extension://${extensionId}`;
const current = { at: 15, question: "What did they just say?" };
const previous = { start: 9, end: 13, text: "明日までに返して。", language: "ja" };
const call = (id, args) => ({ id, type: "function", function: { name: "read_subtitles", arguments: JSON.stringify(args) } });
const upstream = message => Response.json({ choices: [{ message }] });

async function post(handler, body, requestOrigin = origin) {
  const response = Object.assign(new EventEmitter(), {
    setHeader() {},
    status(code) { this.code = code; return this; },
    json(value) { this.value = value; return this; },
  });
  await handler({ method: "POST", headers: { origin: requestOrigin, "content-type": "application/json" }, body }, response);
  return { status: response.code, data: response.value };
}

test("the hosted tutor asks for an excerpt and preserves timestamped history and the sealed continuation", async () => {
  const apiRequests = [];
  const reasoning = [{ type: "reasoning.encrypted", data: "synthetic-provider-signature" }];
  const handler = createNetflixChatHandler({
    env: { OPENROUTER_API_KEY: "synthetic", YOMIRU_OPENROUTER_CHAT_MODEL: "test/model" },
    async fetcher(_, { body }) {
      const request = JSON.parse(body);
      apiRequests.push(request);
      if (request.messages.at(-1).role === "tool") {
        assert.deepEqual(request.messages.at(-2).reasoning_details, reasoning);
        assert.deepEqual(JSON.parse(request.messages.at(-1).content).cues, [
          { ...previous, position: "previous" },
        ]);
        return upstream({ content: "Return it by tomorrow." });
      }
      return upstream({ tool_calls: [call("lookup-1", { mode: "near" })], reasoning_details: reasoning });
    },
  });
  const history = [{ at: 2, question: "Hi!", reply: "Hello!" }];
  const first = await post(handler, { current, history, lookups: [] });
  assert.equal(first.status, 200);
  assert.deepEqual(first.data.call.args, { mode: "near", atSeconds: 15, includeFollowing: false });
  assert.doesNotMatch(JSON.stringify(first.data), /synthetic-provider-signature/u);
  const result = { available: true, truncated: false, cues: [previous] };
  const reply = await post(handler, { current, history, lookups: [{ call: first.data.call, result }] });
  assert.deepEqual(reply, { status: 200, data: { reply: "Return it by tomorrow." } });
  assert.equal(apiRequests.length, 2);
  assert.deepEqual(JSON.parse(apiRequests[0].messages[1].content), { playbackSeconds: 2, question: "Hi!" });
  assert.deepEqual(JSON.parse(apiRequests[0].messages.at(-1).content), { playbackSeconds: 15, question: current.question });
  assert.doesNotMatch(JSON.stringify(apiRequests[0].messages), /明日/u);
});

test("local tutor runs without recording model sessions and can reply without using subtitles", async () => {
  const handler = createNetflixChatHandler({ local: true, async fetcher(url, { body }) {
    assert.equal(url, "http://127.0.0.1:8082/api/v1/chat/completions");
    const request = JSON.parse(body);
    assert.equal(request.store, false);
    assert.deepEqual(request.tools.map(tool => tool.function.name), ["read_subtitles", "reply_to_viewer"]);
    return upstream({ tool_calls: [{
      id: "reply-1", type: "function", function: { name: "reply_to_viewer", arguments: '{"reply":"Hello!"}' },
    }] });
  } });
  assert.equal((await post(handler, { current, history: [], lookups: [] }, "https://www.netflix.com")).status, 403);
  assert.deepEqual(await post(handler, { current, history: [], lookups: [] }), { status: 200, data: { reply: "Hello!" } });
});

test("local tutor receives no tools after two lookups so AgentBridge returns a final reply", async () => {
  const handler = createNetflixChatHandler({ local: true, async fetcher(_, { body }) {
    const request = JSON.parse(body);
    assert.equal(request.tools, undefined);
    assert.equal(request.messages.at(-1).role, "tool");
    return upstream({ content: "Return it by tomorrow." });
  } });
  const lookups = [1, 2].map(n => ({
    call: { id: `lookup-${n}`, args: { mode: "near", atSeconds: current.at } },
    result: { available: true, truncated: false, cues: [previous] },
  }));
  assert.deepEqual(await post(handler, { current, history: [], lookups }), {
    status: 200, data: { reply: "Return it by tomorrow." },
  });
});
