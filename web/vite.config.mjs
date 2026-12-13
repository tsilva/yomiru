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

export default defineConfig({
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
  plugins: [netflixTutor, jmdictCatalog(), react()],
});
