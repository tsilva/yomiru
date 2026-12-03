import { sentryVitePlugin } from "@sentry/vite-plugin";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import postgres from "postgres";
import path from "node:path";
import browse, { createHandler as createBrowseHandler } from "./api/browse.mjs";
import vocabulary, { createHandler as createVocabularyHandler } from "./api/vocabulary.mjs";
import selection, { createSelectionHandler } from "./api/vocabulary-selection.mjs";
import { createChatHandler } from "./api/practice-chat.mjs";
import { createBlobVocabularyReader } from "./lib/episode-vocabulary.mjs";
import { publicCatalogueOrigin, publicVocabularyPreview } from "./scripts/public-vocabulary-preview.mjs";
import { addLocalPracticeExamples, readLocalPracticeTranslation } from "./lib/practice-context.mjs";
import { readLocalPracticePhrases } from "./lib/practice-phrases.mjs";
import { readPostgresDictionary } from "./lib/postgres-dictionary.mjs";
import { readLibrarySnapshot } from "./src/library-snapshot.mjs";

const usePublicCatalogue = process.env.YOMIRU_PUBLIC_CATALOGUE === "1" && !process.env.YOMIRU_LIBRARY_DIR;
let shipCatalogue = false;

const bundledCatalogue = {
  name: "yomiru-bundled-catalogue",
  configResolved({ command }) {
    shipCatalogue = command === "build" || usePublicCatalogue;
  },
  resolveId(id) {
    if (id === "virtual:yomiru-catalogue") return "\0" + id;
  },
  async load(id) {
    if (id !== "\0virtual:yomiru-catalogue") return;
    const snapshot = shipCatalogue
      ? await readLibrarySnapshot({ origin: publicCatalogueOrigin, signal: AbortSignal.timeout(20_000) })
      : null;
    return `export default ${JSON.stringify(snapshot)};`;
  },
};

const publicCatalogueProxy = {
  "^(?:/api/(?:browse|vocabulary)|/library/[a-f0-9]{64}\\.webp)(?:\\?|$)": {
    target: publicCatalogueOrigin,
    changeOrigin: true,
    configure(proxy) {
      proxy.on("proxyReq", request => {
        request.removeHeader("cookie");
        request.removeHeader("authorization");
        request.removeHeader("proxy-authorization");
      });
    },
  },
};

// Match the public Vercel route during local development without credentials.
const browseApi = {
  name: "yomiru-library-api",
  async configureServer(server) {
    const chatHandler = createChatHandler({ local: true });
    let browseHandler = usePublicCatalogue ? null : browse;
    let vocabularyHandler = usePublicCatalogue ? null : vocabulary;
    let selectionHandler = usePublicCatalogue ? publicVocabularyPreview : selection;
    let localAssets;
    const socket = process.env.YOMIRU_PRACTICE_CONTEXT_SOCKET;
    if (socket) {
      const revision = process.env.YOMIRU_PRACTICE_CONTEXT_REVISION;
      if (!usePublicCatalogue || !socket.startsWith("/") || (revision && !/^[0-9a-f]{64}$/.test(revision))) {
        throw new Error("Practice context preview requires the public catalogue and a local database socket");
      }
      const sql = postgres({ host: socket, database: "postgres", max: 1 });
      server.httpServer?.once("close", () => void sql.end());
      const localDictionary = createSelectionHandler({ readDictionary: request => readPostgresDictionary(sql, request) });
      selectionHandler = (request, response) => {
        if (request.method === "POST") {
          let input;
          try { input = JSON.parse(request.body); }
          catch { return response.status(400).json({ error: "Invalid vocabulary selection." }); }
          if (input?.mode === "dictionary") return localDictionary(request, response);
        }
        return publicVocabularyPreview(request, response,
          (page, selection, cues, roster) => addLocalPracticeExamples(sql, page, selection, revision, cues, roster),
          selection => readLocalPracticeTranslation(sql, selection),
          (selection, cards) => readLocalPracticePhrases(sql, selection, cards));
      };
    }
    // Administrator preview only: validate a complete local candidate, with no upload.
    if (process.env.YOMIRU_LIBRARY_DIR) {
      const directory = path.resolve(process.env.YOMIRU_LIBRARY_DIR);
      const { preparePublication } = await import("./scripts/upload-library.mjs");
      const prepared = await preparePublication(directory, fetch, { artwork: process.env.YOMIRU_EPISODE_ARTWORK });
      localAssets = prepared.assets;
      const readLibrary = async () => ({ ...prepared, publication: prepared.pointer.sha256 });
      const fetcher = async url => {
        const pathname = new URL(url).pathname;
        return new Response(localAssets.get(pathname) ?? null, { status: localAssets.has(pathname) ? 200 : 404 });
      };
      const store = () => null;
      browseHandler = createBrowseHandler({ readLibrary, store });
      vocabularyHandler = createVocabularyHandler({ readLibrary, fetcher, store });
      selectionHandler = createSelectionHandler({ readLibrary, store, readVocabulary: createBlobVocabularyReader(fetcher) });
    }
    server.middlewares.use(async (request, response, next) => {
      const url = new URL(request.url, "http://localhost");
      if (localAssets && /^\/library\/[a-f0-9]{64}\.webp$/.test(url.pathname)
        && ["GET", "HEAD"].includes(request.method)) {
        const image = localAssets.get(url.pathname);
        response.statusCode = image ? 200 : 404;
        if (image) response.setHeader("Content-Type", "image/webp");
        return response.end(request.method === "GET" ? image : undefined);
      }
      const handler = {
        "/api/browse": browseHandler, "/api/vocabulary": vocabularyHandler,
        "/api/vocabulary-selection": selectionHandler, "/api/practice-chat": chatHandler,
      }[url.pathname];
      if (!handler) return next();
      request.query = Object.fromEntries([...url.searchParams.keys()].map(key => {
        const values = url.searchParams.getAll(key);
        return [key, values.length > 1 ? values : values[0]];
      }));
      response.status = code => { response.statusCode = code; return response; };
      response.json = body => { response.setHeader("Content-Type", "application/json"); response.end(JSON.stringify(body)); };
      if (handler === selectionHandler && request.method === "POST") {
        try {
          const chunks = [];
          let size = 0;
          for await (const chunk of request.iterator({ destroyOnReturn: false })) {
            size += chunk.length;
            if (size > 4 * 1024 * 1024) return response.status(413).end();
            chunks.push(chunk);
          }
          request.body = Buffer.concat(chunks).toString();
        } catch { return response.status(400).end(); }
      }
      void handler(request, response);
    });
  },
};

export default defineConfig(({ command }) => {
  const { REQUIRE_SOURCE_MAPS, SENTRY_AUTH_TOKEN, VITE_VERCEL_GIT_COMMIT_SHA } = process.env;
  const uploadSourceMaps = command === "build" && REQUIRE_SOURCE_MAPS === "true";
  if (uploadSourceMaps && (!SENTRY_AUTH_TOKEN || !process.env.VITE_SENTRY_DSN || !VITE_VERCEL_GIT_COMMIT_SHA)) {
    throw new Error("Missing Sentry build token, public DSN, or release commit");
  }
  const sourceMaps = uploadSourceMaps && sentryVitePlugin({
    authToken: SENTRY_AUTH_TOKEN,
    org: "tsilva",
    project: "yomiru",
    release: { name: VITE_VERCEL_GIT_COMMIT_SHA, setCommits: false },
    sourcemaps: { filesToDeleteAfterUpload: ["dist/client/**/*.map"] },
  });
  return {
    build: {
      outDir: "dist/client",
      sourcemap: uploadSourceMaps ? "hidden" : false,
    },
    optimizeDeps: {
      include: ["react", "react-dom/client"],
    },
    server: {
      host: "0.0.0.0",
      allowedHosts: ["terminal.local"],
      proxy: usePublicCatalogue ? publicCatalogueProxy : undefined,
      warmup: {
        clientFiles: ["./src/main.jsx"],
      },
    },
    plugins: [bundledCatalogue, browseApi, react(), sourceMaps],
  };
});
