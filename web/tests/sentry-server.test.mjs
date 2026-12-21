import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import { createNetflixChatHandler } from "../api/netflix-chat.mjs";
import { monitorHandler, reportServerError } from "../lib/sentry-server.mjs";

test("the tutor reports fixed categories only for operational failures", async () => {
  const reported = [];
  const env = { OPENROUTER_API_KEY: "synthetic", YOMIRU_OPENROUTER_CHAT_MODEL: "test/model" };
  let failure = new Error("private provider reply");
  const handler = createNetflixChatHandler({
    env, reportFailure: (...args) => reported.push(args),
    fetcher: async () => { throw failure; },
  });
  const request = {
    method: "POST",
    headers: { origin: "chrome-extension://" + "a".repeat(32), "content-type": "application/json" },
    body: { current: { at: 1, question: "private question" }, history: [], lookups: [] },
  };
  const response = Object.assign(new EventEmitter(), {
    setHeader() {}, status(code) { this.code = code; return this; }, json() {},
  });
  await handler({ ...request, body: {} }, response);
  assert.equal(response.code, 400);
  assert.deepEqual(reported, []);
  await handler(request, response);
  assert.equal(response.code, 502);
  failure = new DOMException("private", "TimeoutError");
  await handler(request, response);
  assert.equal(response.code, 504);
  delete env.OPENROUTER_API_KEY;
  await handler(request, response);
  assert.equal(response.code, 503);
  assert.deepEqual(reported, [["ChatProviderError"], ["ChatProviderTimeout"], ["ChatConfigurationError"]]);
});

test("no reporting outside production and unexpected errors still propagate", async () => {
  assert.equal(await reportServerError("Test", "test", { VERCEL_ENV: "preview", SENTRY_DSN: "unused" }), undefined);
  assert.equal(await reportServerError("Test", "test", { VERCEL_ENV: "production" }), undefined);
  const failure = new Error("private");
  const handler = monitorHandler("test", () => { throw failure; }, {});
  await assert.rejects(handler({}, {}), error => error === failure);
});

test("the built server SDK sends a filtered failure and returns the matching ID", async () => {
  const { createServer } = await import("node:http");
  const { gunzipSync } = await import("node:zlib");
  let envelope;
  const receiver = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const bytes = Buffer.concat(chunks);
    envelope = request.headers["content-encoding"] === "gzip" ? gunzipSync(bytes) : bytes;
    response.writeHead(200).end("{}");
  });
  await new Promise((resolve, reject) => receiver.once("error", reject).listen(0, "127.0.0.1", resolve));
  try {
    const id = await reportServerError("ChatProviderError", "netflix-chat", {
      VERCEL_ENV: "production",
      SENTRY_DSN: `http://synthetic@127.0.0.1:${receiver.address().port}/1`,
    });
    assert.ok(id && envelope);
    const event = JSON.parse(envelope.toString().split("\n")[2]);
    assert.equal(event.event_id, id);
    assert.equal(event.environment, "production");
    assert.equal(event.tags.endpoint, "netflix-chat");
    assert.equal(event.exception.values[0].type, "ChatProviderError");
    assert.ok(event.exception.values[0].stacktrace.frames.length);
    assert.equal(event.exception.values[0].value, undefined);
    for (const key of ["request", "user", "contexts", "extra", "breadcrumbs"]) assert.equal(event[key], undefined);
  } finally {
    receiver.close();
    receiver.closeAllConnections();
  }
});
