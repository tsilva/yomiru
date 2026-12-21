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
