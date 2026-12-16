import { execFileSync } from "node:child_process";

// Never carry sync evidence across dispatches or run attempts.
execFileSync("python3", ["-B", "-c", `
import sys
sys.path.insert(0, ".github/scripts")
import release_yomiru as release
import os
run = release.api(f"{release.API}/runs/{int(os.environ['GITHUB_RUN_ID'])}")
if not (release.owner_dispatch(run, os.environ["GITHUB_SHA"])
        and run["triggering_actor"]["id"] == release.OWNER_ID
        and run["run_attempt"] == int(os.environ["GITHUB_RUN_ATTEMPT"])):
    sys.exit("Unexpected release dispatch")
if not release.verified_sync(run, release.api):
    sys.exit("Missing verified production configuration")
`], { stdio: "inherit" });
