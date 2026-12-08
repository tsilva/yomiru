import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, join } from "node:path";

if (process.argv.slice(2).join(" ") !== "--port auto") throw new Error("Use npm run dev -- --port auto");
const types = new Map([[".html", "text/html"], [".mjs", "text/javascript"], [".css", "text/css"],
  [".js", "text/javascript"], [".json", "application/json"], [".png", "image/png"],
  [".srt", "text/plain"], [".wasm", "application/wasm"], [".webp", "image/webp"]]);
const allowed = /^\/(?:quiz\/(?:preview\.(?:html|css|mjs)|cues\.mjs|player\.mjs|io\.mjs|morphology\.mjs|reader\.mjs|reading-worker\.mjs|peek-recovery\.mjs|quiz\.css)|live-spans\/(?:lexicon|matcher|ranker)\.mjs|assets\/(?:artwork\.webp|fox\.png|wanakana\.min\.js|conjugation-english\.mjs|(?:ja|en)\.srt|(?:ranker|span-index)\.json|gloss\/[a-f0-9]+\.json|ipadic\/(?:metadata\.json|dict\.(?:trie|valsidx|vals|wordsidx|words)|matrix\.mtx|char_def\.bin|unk\.bin)|wasm\/lindera_wasm(?:\.js|_bg\.wasm)))$/u;
const server = createServer(async (request, response) => {
  const { pathname } = new URL(request.url, "http://127.0.0.1");
  if (request.method === "GET" && pathname === "/") { response.writeHead(302, { Location: "/quiz/preview.html" }).end(); return; }
  const path = pathname;
  if (request.method !== "GET" || !allowed.test(path)) { response.writeHead(404).end(); return; }
  const filename = join(process.cwd(), path.slice(1));
  try {
    const { size } = await stat(filename);
    const type = types.get(extname(filename)) ?? "application/octet-stream";
    response.writeHead(200, { "Content-Type": type, "Content-Length": size,
      "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
    const stream = createReadStream(filename);
    stream.on("error", () => response.destroy());
    stream.pipe(response);
  } catch { response.writeHead(404).end(); }
});
server.listen(0, "127.0.0.1", () => console.log(`http://127.0.0.1:${server.address().port}/ (pid ${process.pid})`));
