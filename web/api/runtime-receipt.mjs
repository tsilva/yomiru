import { verify } from "node:crypto";
import { reportServerError } from "../lib/sentry-server.mjs";

// Temporary production receipt check. Only the ephemeral operator key can
// authorize this fixed error. A signature is valid for one host and 45 seconds.
const host = "yomiru.tsilva.eu";
const expires = Date.parse("2026-12-21T14:30:00Z");
const publicKey = { kty: "OKP", crv: "Ed25519", x: "eSBaKhN6VzWGqMq1VbjEMMRXPgKXls41iTkbB-ybUz4" };

function authorized(headers, path) {
  const now = Date.now();
  if (process.env.VERCEL_ENV !== "production" || now >= expires ||
      headers.get("host") !== host || path !== "/api/runtime-receipt" ||
      headers.has("transfer-encoding") || (headers.get("content-length") ?? "0") !== "0") return false;
  const match = /^Receipt ([0-9]{13})\.([A-Za-z0-9_-]{86})$/.exec(headers.get("authorization") ?? "");
  if (!match || Math.abs(now - Number(match[1])) > 45_000) return false;
  const message = Buffer.from(`sentry-receipt-v1\n${host}\n${path}\n${match[1]}`);
  return verify(null, message, { key: publicKey, format: "jwk" }, Buffer.from(match[2], "base64url"));
}

export default async function handler(request, response) {
  response.setHeader("Cache-Control", "no-store");
  if (request.method !== "POST" || !authorized(new Headers(request.headers), request.url)) {
    return response.status(404).end();
  }
  const id = await reportServerError("ServerReceiptCheck20261221", "server-receipt-20261221");
  return response.status(id ? 200 : 502).json({ id });
}
