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

test("the current-line request streams a one-call reply before the provider finishes", async () => {
  const { promise: firstChunk, resolve: sawFirstChunk } = Promise.withResolvers();
  const { promise: finalChunk, resolve: allowFinalChunk } = Promise.withResolvers();
  const output = [];
  const encoder = new TextEncoder();
  const chunk = (delta, finish_reason, usage) => encoder.encode(`data: ${JSON.stringify({ choices: [{ delta, finish_reason }], usage })}\n\n`);
  let calls = 0;
  const handler = createNetflixChatHandler({
    env: { OPENROUTER_API_KEY: "synthetic", YOMIRU_OPENROUTER_CHAT_MODEL: "test/model" },
    async fetcher(_, { body }) {
      calls++;
      const request = JSON.parse(body);
      assert.equal(request.stream, true);
      assert.equal(request.tools, undefined);
      assert.equal(request.session_id, "00000000-0000-0000-0000-000000000001");
      assert.deepEqual(JSON.parse(request.messages.at(-1).content).currentLine.cues, [{ ...previous, position: "previous" }]);
      return new Response(new ReadableStream({
        async start(controller) {
          controller.enqueue(chunk({ content: "By " }));
          await finalChunk;
          controller.enqueue(chunk({ content: "tomorrow." }, "stop"));
          controller.close();
        },
      }), { headers: { "Content-Type": "text/event-stream" } });
    },
  });
  const response = Object.assign(new EventEmitter(), {
    setHeader() {},
    status() { return this; },
    json(value) { output.push(value); sawFirstChunk(); },
    write(line) { output.push(JSON.parse(line)); sawFirstChunk(); },
    end() {},
  });
  const request = {
    method: "POST", headers: { origin, "content-type": "application/json" },
    body: { current, history: [], lookups: [], stream: true, sessionId: "00000000-0000-0000-0000-000000000001",
      currentLine: { available: true, truncated: false, cues: [previous] } },
  };
  const complete = handler(request, response);
  await firstChunk;
  allowFinalChunk();
  assert.deepEqual(output, [{ delta: "By " }]);
  await complete;
  assert.deepEqual(output, [{ delta: "By " }, { delta: "tomorrow." }, { action: { reply: "By tomorrow." } }]);
  assert.equal(calls, 1);
});

test("a streamed lookup carries its reconstructed tool arguments and private provider signature", async () => {
  const signature = { type: "reasoning.encrypted", data: "synthetic-signature", index: 0 };
  const response = Object.assign(new EventEmitter(), {
    events: [], setHeader() {}, status() { return this; }, json(value) { this.events.push(value); },
    write(line) { this.events.push(JSON.parse(line)); }, end() {},
  });
  let requests = 0;
  const handler = createNetflixChatHandler({
    env: { OPENROUTER_API_KEY: "synthetic", YOMIRU_OPENROUTER_CHAT_MODEL: "test/model" },
    fetcher(_, { body }) {
      if (requests++) {
        assert.deepEqual(JSON.parse(body).messages.at(-2).reasoning_details, [signature]);
        return upstream({ content: "By tomorrow." });
      }
      const events = [
        { delta: { tool_calls: [{ index: 0, id: "lookup-stream", function: { name: "read_subtitles", arguments: '{"mode":' } }] } },
        { delta: { tool_calls: [{ index: 0, function: { arguments: '"near"}' } }], reasoning_details: [signature] }, finish_reason: "tool_calls" },
      ].map(choice => `data: ${JSON.stringify({ choices: [choice] })}\n\n`);
      return new Response(events.join("") + "data: [DONE]\n\n", { headers: { "Content-Type": "text/event-stream" } });
    },
  });
  const headers = { origin, "content-type": "application/json" };
  await handler({ method: "POST", headers, body: { current, history: [], lookups: [], stream: true } }, response);
  const [{ action }] = response.events;
  assert.equal(action.call.id, "lookup-stream");
  assert.deepEqual(action.call.args, { mode: "near", atSeconds: current.at, includeFollowing: false });
  assert.ok(action.call.continuation);
  assert.doesNotMatch(JSON.stringify(action), /synthetic-signature/u);
  await handler({ method: "POST", headers, body: { current, history: [], stream: true,
    lookups: [{ call: action.call, result: { available: true, truncated: false, cues: [previous] } }] } }, response);
  assert.deepEqual(response.events.at(-1), { action: { reply: "By tomorrow." } });
});
