import { createLocalIO } from "./io.mjs";

addEventListener("message", event => {
  const stremio = event.origin === "https://web.stremio.com";
  if (event.source !== parent || !(stremio || event.origin === "https://www.netflix.com")
      || event.data !== "yomiru-live-quiz-bridge" || !event.ports[0]) return;
  const port = event.ports[0];
  const local = createLocalIO();
  port.onmessage = async ({ data: { id, type, value } }) => {
    try {
      const operations = { ...(stremio && { tracks: local.tracks }), analyze: local.analyze, hint: local.hint };
      if (!Object.hasOwn(operations, type)) throw new Error("Unknown subtitle request");
      const result = await operations[type](value);
      port.postMessage({ id, result });
    } catch (error) { port.postMessage({ id, error: error.message }); }
  };
}, { once: true });
