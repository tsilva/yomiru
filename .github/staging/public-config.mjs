import { execFileSync } from "node:child_process";

execFileSync("bash", ["-c", String.raw`
  source .github/scripts/publish-yomiru.sh
  cd "$archive"
  prepare_artifact
  printf 'VITE_GA_MEASUREMENT_ID=%s\nVITE_SENTRY_DSN=%s\n' \
    "$VITE_GA_MEASUREMENT_ID" "$VITE_SENTRY_DSN" >> "$GITHUB_ENV"
`], { stdio: "inherit", env: { ...process.env, YOMIRU_RELEASE_SHA: process.env.GITHUB_SHA } });
