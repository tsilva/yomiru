import { versionedFonts, preparedCatalog, releaseAssets, releaseHtml } from "./scripts/release-assets.mjs";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { jmdictCatalog } from "./scripts/jmdict-catalog.mjs";
import { createNetflixChatHandler } from "./api/netflix-chat.mjs";

const netflixTutor = {
  name: "yomiru-netflix-tutor",
  configureServer(server) {
    const handler = createNetflixChatHandler({ local: true });
    server.middlewares.use("/api/netflix-chat", (request, response) => {
      response.status = code => { response.statusCode = code; return response; };
      response.json = body => {
        response.setHeader("Content-Type", "application/json");
        response.end(JSON.stringify(body));
      };
      void handler(request, response);
    });
  },
};

export default defineConfig(async ({ command }) => {
  const mode = process.env.YOMIRU_ASSET_MODE || "";
  const catalog = command === "build" ? await preparedCatalog(process.env.YOMIRU_CATALOG_CACHE) : undefined;
  const assets = await releaseAssets(mode, process.env.YOMIRU_ASSET_DIR, catalog);
  return {
    base: mode === "all" ? "./" : "/",
    define: { "import.meta.env.YOMIRU_PUBLIC": JSON.stringify(assets) },
    build: {
      outDir: "dist/client",
      sourcemap: process.env.SENTRY_MAP_HANDOFF === "true",
    },
    optimizeDeps: {
      include: ["react", "react-dom/client"],
    },
    server: {
      host: "0.0.0.0",
      allowedHosts: ["terminal.local"],
      warmup: {
        clientFiles: ["./src/main.jsx"],
      },
    },
    plugins: [versionedFonts(), netflixTutor, jmdictCatalog(catalog), react(), releaseHtml(assets, process.env.YOMIRU_RELEASE_ID)],
  };
});
