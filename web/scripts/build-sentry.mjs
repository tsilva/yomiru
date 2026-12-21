import { build } from "vite";

// Keep the Node SDK out of the browser and ship one module per function
// instead of tracing the entire pnpm dependency tree twice.
const commit = process.env.VITE_VERCEL_GIT_COMMIT_SHA || process.env.GITHUB_SHA;
await build({
  configFile: false,
  envFile: false,
  publicDir: false,
  define: { __SERVER_RELEASE__: /^[a-f0-9]{40}$/.test(commit ?? "") ? JSON.stringify(commit) : "undefined" },
  ssr: { noExternal: true },
  build: {
    ssr: "lib/sentry-node.mjs",
    outDir: "server-build",
    emptyOutDir: true,
    rollupOptions: { output: { entryFileNames: "sentry-node.mjs", inlineDynamicImports: true } },
  },
});
