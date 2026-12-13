import assert from "node:assert/strict";
import test from "node:test";
import { activityChannel } from "../lib/netflix-activity-protocol.mjs";
import { listenForNetflix, lookupDictionaryWord } from "../src/use-netflix-activity.mjs";

function site() {
  const origin = "https://yomiru.tsilva.eu";
  const requests = [];
  let timer;
  const browser = Object.assign(new EventTarget(), {
    location: { origin }, document: new EventTarget(), crypto,
    setTimeout(callback) { timer = callback; return 1; },
    clearTimeout() { timer = null; },
    postMessage(data, target) {
      assert.equal(target, origin);
      assert.equal(data.channel, activityChannel);
      assert.equal(data.type, "request");
      requests.push(data.id);
    },
  });
  function send(data, overrides) {
    browser.dispatchEvent(Object.assign(new Event("message"), {
      source: browser, origin, data: { channel: activityChannel, ...data }, ...overrides,
    }));
  }
  return { browser, requests, send, probe: () => timer?.() };
}

test("spelling checks accept only matching local replies and release slow or cancelled lookups", async () => {
  const { browser, send, probe } = site();
  const controller = new AbortController();
  let request;
  browser.postMessage = (data, origin) => {
    assert.equal(origin, browser.location.origin);
    assert.equal(data.type, "lookup");
    request = data;
  };
  const term = { word: "青い", reading: "あおい", id: "ja-" + "a".repeat(64), meanings: ["blue"] };
  const lookup = () => lookupDictionaryWord(browser, term.word, controller.signal);
  const pending = lookup();
  const response = { type: "entries", id: request.id, rows: [] };
  send(response, { origin: "https://example.org" });
  send({ ...response, id: "other-request" });
  send({ ...response, rows: [term, { ...term, word: "葵" }, { ...term, id: "malformed" }] });
  assert.deepEqual(await pending, [term]);
  const slow = lookup();
  probe();
  assert.deepEqual(await slow, []);
  const cancelled = lookup();
  controller.abort();
  assert.deepEqual(await cancelled, []);
});

test("only this profile's site bridge enables Practice, without requiring activity", () => {
  const { browser, requests, send, probe } = site();
  let ready = false;
  const stop = listenForNetflix(browser, () => { ready = true; });
  send({ type: "ready" }, { source: {} });
  send({ type: "ready" }, { origin: "https://example.org" });
  send({ type: "ready", channel: "unrelated" });
  send({ type: "snapshot", rows: [] });
  assert.equal(ready, false);
  send({ type: "ready" });
  assert.equal(ready, true);
  stop();
  probe();
  assert.deepEqual(requests, []);
});

test("a missed ready message can be recovered with a matching empty snapshot", () => {
  const { browser, requests, send, probe } = site();
  let connected = 0;
  const stop = listenForNetflix(browser, () => connected++);
  probe();
  assert.equal(requests.length, 1);
  send({ type: "snapshot", id: "stale", rows: [] });
  send({ type: "snapshot", id: requests[0], rows: null });
  assert.equal(connected, 0);
  send({ type: "snapshot", id: requests[0], rows: [] });
  stop();
  send({ type: "ready" });
  assert.equal(connected, 1);
});

test("Practice requests current activity when the tab becomes visible", () => {
  const { browser, requests, send } = site();
  browser.document.hidden = true;
  let snapshot;
  const stop = listenForNetflix(browser, () => {}, data => { snapshot = data; });
  assert.equal(requests.length, 0);
  browser.document.hidden = false;
  browser.document.dispatchEvent(new Event("visibilitychange"));
  assert.equal(requests.length, 1);
  send({ type: "snapshot", id: requests[0], rows: [], lookup: true });
  assert.equal(snapshot.activity.size, 0);
  assert.equal(snapshot.lookup, true);
  stop();
  browser.dispatchEvent(new Event("focus"));
  assert.equal(requests.length, 1);
});
