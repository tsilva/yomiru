import { isIP } from "node:net";

const requestWindowMs = 60_000;

export async function readBody(request, limit) {
  if (Number(request.headers["content-length"]) > limit) return null;
  if (request.body !== undefined) {
    const json = typeof request.body === "string" ? request.body : JSON.stringify(request.body);
    return Buffer.byteLength(json) <= limit ? JSON.parse(json) : null;
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > limit) return null;
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

export function createLimiter(perClient = 8, total = 48) {
  let resetsAt = 0;
  let count = 0;
  const clients = new Map();
  return request => {
    const now = Date.now();
    if (now >= resetsAt) {
      resetsAt = now + requestWindowMs;
      count = 0;
      clients.clear();
    }
    const forwarded = request.headers["x-vercel-forwarded-for"];
    const client = typeof forwarded === "string" && isIP(forwarded) ? forwarded : "unknown";
    const sent = clients.get(client) ?? 0;
    if (sent >= perClient || count >= total) return false;
    clients.set(client, sent + 1);
    count++;
    return true;
  };
}

export function chatProvider(env, local) {
  if (local) {
    const port = env.YOMIRU_AGENTBRIDGE_PORT ?? "8082";
    if (!/^\d{1,5}$/.test(port) || Number(port) < 1 || Number(port) > 65_535) return null;
    return { url: `http://127.0.0.1:${port}/api/v1/agent/batch-runs`,
      options: { model: "codex/gpt-6.2-sol", reasoning_effort: "low", timeout_seconds: 40 } };
  }
  const key = env.OPENROUTER_API_KEY?.trim();
  const model = env.YOMIRU_OPENROUTER_CHAT_MODEL?.trim();
  if (!key || !model) return null;

  const options = { model, max_tokens: 480, provider: { data_collection: "deny" } };
  if (model === "google/gemini-4-hydrogen") {
    // Hydrogen counts reasoning toward the same limit as the visible reply.
    options.max_tokens = 1536;
    options.reasoning = { effort: "low", exclude: true };
  }
  return { url: "https://openrouter.ai/api/v1/chat/completions", key, options };
}
