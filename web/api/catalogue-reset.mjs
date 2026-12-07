import { applyCatalogueReset, finalizeCatalogueReset, planCatalogueReset } from "../lib/catalogue-reset.mjs";
import { database } from "../lib/database.mjs";
import { createPrivateSourceStore, createR2Store } from "../lib/r2.mjs";
import { authorizedResetIdentity } from "../lib/subtitle-cleanup-identity.mjs";

const keep = ["tt0112159:1:1", "tt4083422:1:1", "tt8086718:1:1"];
const legacy = ["tt0112159:1:1"];

export function createResetHandler({ authorize = authorizedResetIdentity, getDatabase = database,
  getObjects = createR2Store, getPrivateObjects = createPrivateSourceStore, environment = process.env } = {}) {
  return async function handler(request, response) {
    response.setHeader("Cache-Control", "no-store");
    if (environment.VERCEL_ENV !== "production" || request.headers.host !== "yomiru.tsilva.eu"
      || request.method !== "POST") return response.status(404).end();
    try {
      if (!await authorize(request.headers.authorization)) return response.status(401).end();
      const { action, previous, fingerprint, revision, keys } =
        typeof request.body === "string" ? JSON.parse(request.body) : request.body ?? {};
      if (action === "plan") return response.status(200).json(
        await planCatalogueReset(getDatabase(), { previous, keep, legacy }));
      if (action === "apply") return response.status(200).json(
        await applyCatalogueReset(getDatabase(), { previous, keep, legacy, fingerprint }));
      if (action === "finalize") return response.status(200).json(
        await finalizeCatalogueReset(getDatabase(), getObjects(), getPrivateObjects, { revision, keys }));
      return response.status(400).end();
    } catch (error) {
      const messages = ["Active publication changed; review a new reset plan",
        "Catalogue reset candidates changed; review a new plan",
        "An upload still protects a subtitle in the reset plan",
        "Reset storage cleanup incomplete; retry the same keys"];
      const detail = error instanceof Error ? error.message : "";
      const message = messages.includes(detail) || detail.startsWith("Checked Practice is required")
        || detail.startsWith("The retained title ") ? detail : "The catalogue reset could not be confirmed";
      return response.status(409).json({ error: message });
    }
  };
}

export default createResetHandler();
