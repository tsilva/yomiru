"""Dispatch and verify an approved Yomiru release, or check sync reuse in Actions."""

import argparse
import fcntl
import json
import os
import re
import subprocess
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import Request, urlopen

REPO = "tsilva/yomiru"
REPO_ID = 1462854175
OWNER_ID = 26742
API = f"repos/{REPO}/actions"
WORKFLOW = "production-delivery.yml"
SITE = "https://yomiru.tsilva.eu"
SHA = re.compile(r"[a-f0-9]{40}")
HUB_REPO = "tsilva/.github"
HUB_WORKFLOWS = f"{HUB_REPO}/.github/workflows"
LOCAL_SCANNER = ".github/workflows/secret-scanning.yml"
SCANNER_SHA = "f1e8a12df2d794978cba945da202128d858d5f94"
SCAN_ENTRY_POINT = f"{HUB_WORKFLOWS}/secret-scanning.yml@{SCANNER_SHA}"
SYNC_WRAPPER_SHA = "f1e8a12df2d794978cba945da202128d858d5f94"
SYNC_ENTRY_POINT = f"{HUB_WORKFLOWS}/vercel-fleet.yml@{SYNC_WRAPPER_SHA}"
SCAN_JOB = "Check committed secrets before Production sync / scan / Scan committed secrets"
SYNC_JOB = "Sync Yomiru configuration to Production / broker"
SYNC_STEP = "Perform the registered operation"
PUBLISH_JOB = "publish / promotion / broker"


class ReleaseError(Exception):
    pass


def run_url(run_id):
    return f"https://github.com/{REPO}/actions/runs/{run_id}"


def progress(message):
    print(message, file=sys.stderr, flush=True)


def command(args, operation, *, root=None, env=None, input=None, retry_read=False):
    # Only the read-only CLI calls below are safe to repeat after a timeout.
    # A lost dispatch response must go through the existing dispatch journal.
    for attempt in range(2):
        try:
            result = subprocess.run(args, cwd=root, env=env, input=input, capture_output=True,
                                    text=True, timeout=30)
            break
        except subprocess.TimeoutExpired as error:
            if not retry_read or attempt:
                raise ReleaseError(f"{operation} could not complete.") from error
            progress(f"{operation} timed out. Retrying the read once.")
        except OSError as error:
            raise ReleaseError(f"{operation} could not complete.") from error
    if result.returncode:
        raise ReleaseError(f"{operation} failed. Check the command and GitHub access.")
    return result.stdout


def api(path, env=None):
    return json.loads(command(["gh", "api", "--hostname", "github.com", path],
                              "Reading GitHub metadata", env=env, retry_read=True))


def list_runs(read, workflow, sha, event):
    path = f"{API}/workflows/{workflow}/runs?head_sha={sha}&branch=main&event={event}&per_page=20"
    return [run for run in read(path)["workflow_runs"]
            if matches_run(run, workflow, sha, event)]


def matches_run(run, workflow, sha, event):
    return (run["path"] == f".github/workflows/{workflow}" and run["head_sha"] == sha
            and run["head_branch"] == "main" and run["event"] == event
            and run["repository"]["id"] == REPO_ID and run["head_repository"]["id"] == REPO_ID)


def owner_dispatch(run, sha):
    return (matches_run(run, WORKFLOW, sha, "workflow_dispatch") and run["actor"]["id"] == OWNER_ID
            and run["display_title"] == f"Release Yomiru {sha}")


def run_jobs(read, run):
    return read(f"{API}/runs/{run['id']}/attempts/{run['run_attempt']}/jobs")["jobs"]


def successful_job(jobs, name):
    return next((job for job in jobs
                 if job["name"] == name and job["conclusion"] == "success"), None)


def sync_step(jobs):
    job = successful_job(jobs, SYNC_JOB)
    return next((step for step in (job or {}).get("steps", [])
                 if step["name"] == SYNC_STEP and step["conclusion"] == "success"), None)


def sync_proof(jobs):
    step = sync_step(jobs)
    return step if successful_job(jobs, SCAN_JOB) else None


def wait_sync_step(read, run, polls=30):
    for poll in range(polls):
        jobs = run_jobs(read, run)
        step = sync_proof(jobs)
        if step:
            return step
        if any(job["name"] in (SCAN_JOB, SYNC_JOB) and
               job["conclusion"] not in (None, "success") for job in jobs):
            return None
        if poll + 1 < polls:
            time.sleep(4)
    return None


def find_reusable_sync(read, automatic):
    """Only automatic runs may defer to a fresh owner sync, never the reverse."""
    sha = automatic["head_sha"]
    if (not SHA.fullmatch(sha) or not matches_run(automatic, WORKFLOW, sha, "workflow_run")
            or automatic["run_attempt"] != 1):
        return None
    dispatch = existing_dispatch(read, sha)
    if not dispatch:
        # The owner command polls CI. Its dispatch may appear just after us.
        time.sleep(4)
        dispatch = existing_dispatch(read, sha)
    if (not dispatch or dispatch["triggering_actor"]["id"] != OWNER_ID
            or dispatch["run_attempt"] != 1
            or dispatch["status"] not in ("queued", "in_progress", "completed")
            or dispatch["conclusion"] not in (None, "success")):
        return None
    scanner_branch = read(f"repos/{HUB_REPO}/branches/main")
    scanner_sha = SCANNER_SHA
    if not scanner_branch["protected"] or not SHA.fullmatch(scanner_sha):
        return None
    required = {(f"{REPO}/{LOCAL_SCANNER}@{sha}", sha),
                (SCAN_ENTRY_POINT, scanner_sha), (SYNC_ENTRY_POINT, SYNC_WRAPPER_SHA)}
    pinned = {(ref["path"], ref["sha"]) for ref in dispatch.get("referenced_workflows") or []}
    if not required <= pinned:
        return None
    step = wait_sync_step(read, dispatch, 1 if dispatch["status"] == "completed" else 30)
    earliest = max(datetime.fromisoformat(run["created_at"]) for run in (dispatch, automatic))
    if step and datetime.fromisoformat(step["started_at"]) >= earliest:
        return dispatch["id"]
    return None


def verified_sync(run, read):
    # A release must have its own successful scan and sync in this attempt.
    return bool(sync_proof(run_jobs(read, run)))


def check_reuse():
    try:
        automatic = api(f"{API}/runs/{int(os.environ['GITHUB_RUN_ID'])}")
        reused = find_reusable_sync(api, automatic)
    except (ReleaseError, ValueError, KeyError, TypeError):
        reused = None
    if reused:
        print(f"Confirmed the owner's scan and sync from {run_url(reused)}.")
    else:
        print("No qualifying owner sync. Running the standard scan and sync.")
    with Path(os.environ["GITHUB_OUTPUT"]).open("a", encoding="utf-8") as output:
        print(f"reusable={'true' if reused else 'false'}", file=output)


def verified_push_checks(read, sha):
    """Allow only predecessor inspection while dispatch checks run again."""
    def latest(workflow):
        return max(list_runs(read, workflow, sha, "push"),
                   key=lambda r: r["run_number"], default=None)

    with ThreadPoolExecutor(max_workers=3) as pool:
        ci = pool.submit(latest, "ci.yml")
        scan = pool.submit(latest, "secret-scanning.yml")
        branch = pool.submit(read, f"repos/{HUB_REPO}/branches/main")
        ci, scan, branch = ci.result(), scan.result(), branch.result()
    if not all(r and r["status"] == "completed" and r["conclusion"] == "success"
               for r in (ci, scan)):
        return False
    revision = SCANNER_SHA
    return bool(branch["protected"] and SHA.fullmatch(revision)
                and any(ref["path"] == SCAN_ENTRY_POINT and ref["sha"] == revision
                        for ref in scan.get("referenced_workflows") or [])
                and successful_job(run_jobs(read, scan), "scan / Scan committed secrets"))


def verify_inspection():
    if int(os.environ["GITHUB_RUN_ATTEMPT"]) == 1:
        try:
            if verified_push_checks(api, os.environ["GITHUB_SHA"]):
                print("Verified exact push CI and scan for predecessor inspection.")
                return
        except (ReleaseError, KeyError, TypeError, ValueError):
            pass
    # Inconclusive push metadata and retries take the sequential path.
    verify_retry_sync()


def verify_retry_sync():
    run_id = int(os.environ["GITHUB_RUN_ID"])
    attempt = int(os.environ["GITHUB_RUN_ATTEMPT"])
    if not wait_sync_step(api, {"id": run_id, "run_attempt": attempt}):
        raise ReleaseError("This attempt needs a fresh scan and sync. Re-run all jobs.")


def wait_for(operation, timeout, description):
    deadline = time.monotonic() + timeout
    while True:
        result = operation()
        if result is not None:
            return result
        if time.monotonic() >= deadline:
            raise ReleaseError(
                f"Timed out waiting for {description}. Check GitHub and resume the same SHA.")
        time.sleep(5)


def completed(run):
    return run if run["status"] == "completed" else None


def require_success(run, stage):
    if run["conclusion"] != "success":
        raise ReleaseError(f"{stage} ended with {run['conclusion']}. See {run_url(run['id'])}.")


def existing_dispatch(read, sha):
    return next((run for run in list_runs(read, WORKFLOW, sha, "workflow_dispatch")
                 if owner_dispatch(run, sha)), None)


def verify_public():
    paths = (
        "/", "/manifest.json", "/catalog/series/published-series.json",
        "/meta/series/tt0112159.json", "/subtitles/series/tt0112159:1:1.json",
        "/library/index.json", "/api/catalogue", "/evangelion-tt0112159/s01e01/practice",
    )

    def probe(path):
        request = Request(f"{SITE}{path}", headers={
            "User-Agent": "Yomiru-Release-Verification/1.0 (+https://github.com/tsilva/yomiru)",
            "Cache-Control": "no-cache",
        })
        try:
            with urlopen(request, timeout=15) as response:
                status = response.status
                served_url = response.geturl()
        except HTTPError as error:
            status = error.code
            served_url = error.geturl()
            error.close()
        except OSError as error:
            raise ReleaseError(f"Could not verify the public route {path}.") from error
        if served_url != request.full_url:
            raise ReleaseError(f"Public route {path} redirected.")
        expected = 200 if path == "/" else 410
        if status != expected:
            raise ReleaseError(f"Public route {path} returned {status}. Expected {expected}.")
        return path, status

    # Bound origin concurrency and preserve deterministic route and error order.
    with ThreadPoolExecutor(max_workers=3) as pool:
        return dict(pool.map(probe, paths))


def deployment_receipt(log, sha, version):
    pattern = rf"\bYOMIRU_RELEASE={sha} {re.escape(version)} (dpl_[a-zA-Z0-9]+)$"
    matches = set(re.findall(pattern, log, re.M))
    if version == sha[:12] and SHA.fullmatch(sha):
        alias = rf"\byomiru\.tsilva\.eu is serving (dpl_[a-zA-Z0-9]+) for commit {sha}\.$"
        matches.update(re.findall(alias, log, re.M))
    if len(matches) != 1:
        raise ReleaseError("Could not verify the exact deployment ID in the publish job log.")
    return matches.pop()


def dispatch_release(read, sha, env, journal, *, full_handoff=False):
    previous = existing_dispatch(read, sha)
    if previous:
        return previous
    journal.seek(0)
    if journal.read():
        progress("Checking GitHub for the previous dispatch attempt.")
    else:
        if read(f"repos/{REPO}/git/ref/heads/main")["object"]["sha"] != sha:
            raise ReleaseError("GitHub main changed before dispatch.")
        journal.write("Dispatch attempted\n")
        journal.flush()
        os.fsync(journal.fileno())
        try:
            response = command(["gh", "workflow", "run", WORKFLOW, "--repo", f"github.com/{REPO}",
                                "--ref", "main", "-f", f"release_sha={sha}",
                                *(["-f", "full_handoff=true"] if full_handoff else [])],
                               "Dispatching Production delivery", env=env)
            match = re.fullmatch(rf"{re.escape(run_url(''))}(\d+)", response.strip())
            if match:
                run = read(f"{API}/runs/{match[1]}")
                if owner_dispatch(run, sha):
                    return run
        except ReleaseError:
            progress("Dispatch response was inconclusive. Checking GitHub for the run.")
    return wait_for(lambda: existing_dispatch(read, sha), 45, "the single Production dispatch")


def release(sha, *, full_handoff=False):
    if not SHA.fullmatch(sha):
        raise ReleaseError("Supply the full approved 40-character main commit SHA.")
    root = Path(__file__).resolve().parents[2]
    branch = command(["git", "symbolic-ref", "--short", "HEAD"], "Checking local branch", root=root)
    if branch.strip() != "main":
        raise ReleaseError("Start the release from the canonical checkout on main.")
    version = sha[:12]
    token_variables = {"GH_TOKEN", "GITHUB_TOKEN", "GH_ENTERPRISE_TOKEN", "GITHUB_ENTERPRISE_TOKEN"}
    env = {key: value for key, value in os.environ.items() if key not in token_variables}

    def read(path):
        return api(path, env)

    if read("user")["id"] != OWNER_ID:
        raise ReleaseError("The stored GitHub login must be the Yomiru repository owner.")
    remote_sha = read(f"repos/{REPO}/git/ref/heads/main")["object"]["sha"]
    if remote_sha != sha and not existing_dispatch(read, sha):
        raise ReleaseError("Push the approved commit to GitHub main before starting its release.")

    directory = root / ".local" / "release"
    directory.mkdir(parents=True, exist_ok=True)
    with (directory / f"dispatch-{sha}").open("a+", encoding="utf-8") as journal:
        try:
            fcntl.flock(journal, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError as error:
            raise ReleaseError("Another local process is already handling this SHA.") from error
        progress(f"Waiting for exact-commit CI for {sha[:7]}.")
        ci = wait_for(lambda: next(iter(list_runs(read, "ci.yml", sha, "push")), None),
                      120, "the main push CI run")
        ci = wait_for(lambda: completed(read(f"{API}/runs/{ci['id']}")), 1200, "CI")
        require_success(ci, "CI")
        progress(f"CI passed. {run_url(ci['id'])}")
        run = dispatch_release(read, sha, env, journal, full_handoff=full_handoff)
        progress(f"Waiting for Production delivery. {run_url(run['id'])}")
        run = wait_for(lambda: completed(read(f"{API}/runs/{run['id']}")),
                       5400, "Production delivery")
        require_success(run, "Production delivery")
        try:
            jobs = run_jobs(read, run)
            job = successful_job(jobs, PUBLISH_JOB) or successful_job(jobs, "inspect")
            if not job:
                raise ReleaseError("The publish job did not run successfully.")
            log = command(["gh", "run", "view", str(run["id"]), "--job", str(job["id"]),
                           "--log", "--repo", f"github.com/{REPO}"],
                          "Reading the final publish job log", env=env, retry_read=True)
            deployment = deployment_receipt(log, sha, version)
            public = verify_public()
        except ReleaseError as error:
            raise ReleaseError(f"{error} See {run_url(run['id'])}.") from error
        print(json.dumps({
            "version": version, "sha": sha, "deployment": deployment, "public": public,
            "ci": run_url(ci["id"]), "release": run_url(run["id"]),
        }))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    subcommands = parser.add_subparsers(dest="mode", required=True)
    publish = subcommands.add_parser("publish", help="Publish an approved main commit")
    publish.add_argument("sha")
    publish.add_argument("--full-handoff", action="store_true",
                         help="Send every public file when dispatching a new release")
    subcommands.add_parser("verify-public", help="Verify Chrome support and retired routes")
    subcommands.add_parser("reuse-sync", help="Check owner sync evidence in GitHub Actions")
    subcommands.add_parser("verify-inspection", help="Verify checks before reading live metadata")
    subcommands.add_parser("verify-retry-sync", help="Check the current GitHub Actions retry")
    args = parser.parse_args()
    try:
        if args.mode == "publish":
            release(args.sha, full_handoff=args.full_handoff)
        elif args.mode == "verify-public":
            print(json.dumps(verify_public()))
        elif args.mode == "reuse-sync":
            check_reuse()
        elif args.mode == "verify-inspection":
            verify_inspection()
        else:
            verify_retry_sync()
    except ReleaseError as error:
        parser.exit(1, f"{error}\n")
    except (KeyError, ValueError, TypeError):
        parser.exit(1, "Invalid release metadata. Inspect the matching GitHub run.\n")


if __name__ == "__main__":
    main()
