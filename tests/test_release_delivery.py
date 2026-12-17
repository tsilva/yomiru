import hashlib
import importlib.util
import io
import json
import os
import shutil
import subprocess
import tempfile
import textwrap
import unittest
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path
from unittest.mock import patch
from urllib.error import HTTPError
from urllib.response import addinfourl

script = Path(__file__).resolve().parents[1] / ".github/scripts/release_yomiru.py"
spec = importlib.util.spec_from_file_location("release_yomiru", script)
release = importlib.util.module_from_spec(spec)
spec.loader.exec_module(release)

SHA = "1" * 40
REPO = {"id": release.REPO_ID}
VERSION = SHA[:12]


def run(event, **changes):
    return {
        "id": 1, "run_attempt": 1, "path": ".github/workflows/production-delivery.yml",
        "head_branch": "main", "head_sha": SHA, "event": event, "repository": REPO,
        "head_repository": REPO, "actor": {"id": release.OWNER_ID},
        "triggering_actor": {"id": release.OWNER_ID}, "conclusion": "success",
        "created_at": "2026-11-23T12:00:00Z", "display_title": f"Release Yomiru {SHA}",
        **changes,
    }


class ReleaseDeliveryTests(unittest.TestCase):
    def test_public_verification_requires_the_homepage_and_retired_routes(self):
        def response(request, *, timeout):
            url = request.full_url
            if request.selector == "/":
                return addinfourl(io.BytesIO(), {}, url, 200)
            raise HTTPError(url, 410, "Gone", {}, io.BytesIO())

        with patch.object(release, "urlopen", side_effect=response):
            results = release.verify_public()
        self.assertEqual(results["/"], 200)
        self.assertEqual(results["/manifest.json"], 410)

        with patch.object(release, "urlopen", side_effect=lambda request, **kwargs:
                          addinfourl(io.BytesIO(), {}, request.full_url, 200)):
            with self.assertRaisesRegex(release.ReleaseError, "/manifest.json returned 200"):
                release.verify_public()

    def test_public_checks_reject_redirects_and_identify_the_release_probe(self):
        def redirect(request, *, timeout):
            if request.get_header("User-agent", "").startswith("Yomiru-Release-Verification/"):
                return addinfourl(io.BytesIO(), {}, "https://example.invalid/", 200)
            raise AssertionError("Missing release identification")

        with patch.object(release, "urlopen", side_effect=redirect):
            with self.assertRaisesRegex(release.ReleaseError, "Public route / redirected"):
                release.verify_public()

    def test_promotion_requires_full_verification_after_storage(self):
        workflows = script.parents[1] / "workflows"
        publisher = (workflows / "public-asset-publish.yml").read_text(encoding="utf-8")
        # The independent verifier locates this exact step in the active attempt.
        store = publisher.index("- name: Publish and verify immutable storage")
        verify = publisher.index("/publish-r2-assets/verify-vite@")
        self.assertLess(store, verify)
        self.assertIn("storage: ${{ steps.store.outputs.receipt }}", publisher[verify:])
        self.assertIn("receipt: ${{ steps.publish.outputs.receipt }}", publisher)
        self.assertNotIn("continue-on-error", publisher)
        promotion = (workflows / "prebuilt-delivery.yml").read_text(encoding="utf-8")
        self.assertIn('.mode == "full" and .manifestSha256 == $digest', promotion)
        self.assertIn('.publicChecks == .assets', promotion)

    @unittest.skipUnless(shutil.which("bash") and shutil.which("jq"), "requires Bash and jq")
    def test_only_a_successful_matching_staging_revision_enables_incremental_delivery(self):
        root = script.parents[2]
        prefix = release.HUB_WORKFLOWS + "/r2-prebuilt.yml@"
        config = (root / ".github/workflows/prebuilt-delivery.yml").read_text()
        workflow, = (line.split()[-1] for line in config.splitlines() if prefix in line)
        reference = {"path": workflow, "sha": workflow.split("@")[1]}
        previous = "2" * 40
        deployed = {"prebuilt": True, "meta": {"yomiruReleaseCommit": previous,
                    "prebuiltCommit": previous, "prebuiltRun": "37"}}
        for refs, conclusion, reuse in (
            ([reference], "success", True),
            ([reference], "failure", False),
            ([], "success", False),
            ([{**reference, "sha": "3" * 40}], "success", False),
            ([{**reference, "path": prefix + "main"}], "success", False),
        ):
            with self.subTest(refs=refs, state=conclusion), tempfile.TemporaryDirectory() as temp:
                result = run("workflow_dispatch", head_sha=previous, conclusion=conclusion,
                             referenced_workflows=refs)
                out = Path(temp, "out")
                subprocess.run(["bash", "-c", """
                    git() { echo "$GITHUB_SHA"; }
                    source "$1"
                    verify_main() { :; }
                    live_deployment() { echo dpl_fixture; }
                    live_release() { echo "$LIVE"; }
                    gh() { echo "$PRIOR"; }
                    prepare_release
                """, "test", str(script.with_name("publish-yomiru.sh"))], cwd=root,
                    env={"PATH": os.environ["PATH"], "RUNNER_TEMP": temp,
                         "GITHUB_EVENT_NAME": "workflow_dispatch", "GITHUB_REF": "refs/heads/main",
                         "GITHUB_REPOSITORY_ID": str(release.REPO_ID),
                         "GITHUB_ACTOR_ID": str(release.OWNER_ID),
                         "GITHUB_TRIGGERING_ACTOR": "tsilva",
                         "GITHUB_RUN_ID": "42", "GITHUB_RUN_ATTEMPT": "1",
                         "GITHUB_SHA": SHA, "YOMIRU_RELEASE_SHA": SHA, "VERCEL_TOKEN": "fixture",
                         "GITHUB_OUTPUT": str(out), "LIVE": json.dumps(deployed),
                         "PRIOR": json.dumps(result)}, check=True, timeout=5)
                lines = out.read_text().splitlines()
                self.assertIn("already_live=false", lines)
                self.assertEqual("previous=" + previous in lines, reuse)

    def test_live_retry_requires_owner_receipt_and_digest_even_without_artifact(self):
        workflow = (script.parents[1] / "workflows/verify-pages.yml").read_text()
        self.assertIn("key: yomiru-public-index-v1-" + "${{ github.sha }}", workflow)
        self.assertIn("await waitForReceipt(process.env.DIGEST", workflow)
        start = workflow.index('          if [[ ! -f "$RUNNER_TEMP/release.json"')
        end = workflow.index("      - name: Verify the canonical", start)
        fallback = textwrap.dedent(workflow[start:end])
        harness = """set -euo pipefail
        node() { cat >/dev/null; test "$RECEIPT" = yes; }
        gh() { return 1; }
        """
        for receipt, index, restored, original, ok in [
            ("yes", b"match", "true", "gha-42-1", True),
            ("no", b"match", "true", "gha-42-1", False),
            ("yes", b"wrong", "true", "gha-42-1", False),
            ("yes", b"match", "false", "gha-42-1", False),
            ("yes", b"match", "true", "", False),
        ]:
            with self.subTest(receipt=receipt, index=index, restored=restored, original=original), \
                    tempfile.TemporaryDirectory() as temp:
                path = Path(temp, "yomiru-release-assets/publication.json")
                path.parent.mkdir()
                path.write_bytes(index)
                env = dict(os.environ, RECEIPT=receipt, RESTORED=restored, ORIGINAL=original,
                           DIGEST=hashlib.sha256(b"match").hexdigest(), GITHUB_SHA=SHA,
                           GITHUB_RUN_ID="42", GITHUB_RUN_ATTEMPT="2", RUNNER_TEMP=temp)
                result = subprocess.run(["bash", "-c", harness + fallback],
                                        env=env, capture_output=True)
                self.assertEqual(result.returncode == 0, ok, result.stderr)
                if ok:
                    self.assertEqual(Path(temp, "release.json").read_bytes(), b"match")

    def test_cache_audits_cannot_be_owner_releases(self):
        audit = run("workflow_dispatch", display_title="Audit public HTML cache")
        self.assertFalse(release.owner_dispatch(audit, SHA))
        workflows = script.parents[1] / "workflows"
        prebuilt = (workflows / "prebuilt-delivery.yml").read_text()
        self.assertLess(prebuilt.index("mode: cache-gate"), prebuilt.index("Promote only this run"))
        caller = (workflows / "production-delivery.yml").read_text()
        self.assertIn("github.event_name == 'workflow_dispatch' && !inputs.cache_audit", caller)

    def test_release_checks_share_the_audited_publisher_revision(self):
        workflows = script.parents[1] / "workflows"

        def revision(file, component):
            contents = (workflows / (file + ".yml")).read_text(encoding="utf-8")
            refs = [line.split("@")[-1] for line in contents.splitlines()
                    if f"/{component}@" in line]
            self.assertEqual(len(refs), 1)
            self.assertRegex(refs[0], r"^[0-9a-f]{40}$")
            return refs[0]

        shared = revision("prebuilt-delivery", "r2-prebuilt.yml")
        for file, component in (
            ("ci", "node-pnpm-ci.yml"),
            ("secret-scanning", "secret-scanning.yml"),
            ("production-delivery", "production-ci-check.yml"),
            ("production-delivery", "cache-contract.yml"),
            ("prebuilt-delivery", "release-audit"),
            ("verify-pages", "hosted-node"),
            ("prebuilt-delivery", "r2-prebuilt/observe"),
            ("prebuilt-delivery", "r2-prebuilt/verify"),
            ("public-asset-publish", "publish-r2-assets"),
            ("public-asset-publish", "publish-r2-assets/verify-vite"),
            ("lighthouse-ci", "daily-lighthouse.yml"),
        ):
            self.assertEqual(revision(file, component), shared)
        browser = (workflows / "verify-pages.yml").read_text(encoding="utf-8")
        self.assertIn(f"ref: {shared}\n", browser)
        for file in ("prebuilt-delivery", "production-delivery"):
            caller = (workflows / (file + ".yml")).read_text(encoding="utf-8")
            self.assertIn("uses: ./.github/workflows/verify-pages.yml", caller)
        self.assertEqual(revision("production-delivery", "refresh-pages.yml"),
                         revision("prebuilt-delivery", "refresh-pages.yml"))

    def test_reuse_checks_match_the_shared_scanner_and_sync_job(self):
        workflow = script.parents[1] / "workflows" / release.WORKFLOW
        source = workflow.read_text(encoding="utf-8")
        scanner = workflow.parents[1].parent / release.LOCAL_SCANNER
        self.assertIn(f"uses: ./{release.LOCAL_SCANNER}\n", source)
        self.assertIn(f"uses: {release.SCAN_ENTRY_POINT}\n", scanner.read_text(encoding="utf-8"))
        self.assertIn(f"name: {release.SCAN_JOB.split(' / ', 1)[0]}\n", source)
        self.assertIn(f"uses: {release.SYNC_ENTRY_POINT}\n", source)
        self.assertIn(f"name: {release.SYNC_JOB.removesuffix(' / sync / deliver')}\n", source)

    @unittest.skipUnless(shutil.which("bash") and shutil.which("jq"), "requires Bash and jq")
    def test_promotion_checks_the_originating_upload_attempt(self):
        project = "prj_XOoHoudrOS7bHy5wrqPSGJivsKXM"
        deployment = {
            "id": "dpl_fixture", "projectId": project, "target": "production",
            "readyState": "READY", "prebuilt": True,
            "meta": {"yomiruReleaseCommit": SHA, "yomiruReleaseVersion": VERSION,
                     "yomiruBuildMode": "prebuilt", "prebuiltCommit": SHA,
                     "yomiruPublicManifest": "b" * 64,
                     "prebuiltRun": "42", "prebuiltRunAttempt": "1"},
        }
        with tempfile.TemporaryDirectory() as temp:
            env = {
                "PATH": os.environ["PATH"], "RUNNER_TEMP": temp,
                "GITHUB_EVENT_NAME": "workflow_dispatch", "GITHUB_REF": "refs/heads/main",
                "GITHUB_REPOSITORY_ID": str(release.REPO_ID),
                "GITHUB_ACTOR_ID": str(release.OWNER_ID), "GITHUB_TRIGGERING_ACTOR": "tsilva",
                "GITHUB_RUN_ID": "42", "GITHUB_RUN_ATTEMPT": "2",
                "GITHUB_SHA": SHA, "YOMIRU_RELEASE_SHA": SHA, "VERCEL_TOKEN": "fixture",
            }
            # A post-promotion retry needs the original HTML marker, even
            # when the retry has a new attempt number.
            subprocess.run(
                ["bash", "-c", """
                    git() { echo "$GITHUB_SHA"; }
                    source "$1"
                    verify_main() { :; }
                    live_deployment() { echo dpl_fixture; }
                    live_release() { echo "$FIXTURE"; }
                    verify_public_release() { :; }
                    prepare_release
                """, "test", str(script.with_name("publish-yomiru.sh"))],
                env={**env, "FIXTURE": json.dumps(deployment),
                     "GITHUB_STEP_SUMMARY": temp + "/summary", "GITHUB_OUTPUT": temp + "/out"},
                check=True,
            )
            self.assertIn("version=gha-42-1", Path(temp, "out").read_text().splitlines())
            self.assertIn("manifest=" + "b" * 64, Path(temp, "out").read_text().splitlines())
            for name, run_id, attempt, uploaded, succeeds in (
                ("reused from another run", "41", "1", "", False),
                ("new upload", "42", "2", "dpl_fixture", True),
                ("wrong attempt on new upload", "42", "1", "dpl_fixture", False),
                ("wrong deployment from upload", "42", "2", "dpl_other", False),
            ):
                with self.subTest(name=name):
                    deployment["meta"].update(prebuiltRun=run_id, prebuiltRunAttempt=attempt)
                    result = subprocess.run(
                        ["bash", "-c", """
                            git() {
                                case "$1" in
                                  rev-parse) printf '%s\n' "$GITHUB_SHA" ;;
                                esac
                            }
                            source "$1"
                            vercel_json() { printf '%s\n' "$FIXTURE"; }
                            live_deployment() { printf '%s\n' dpl_fixture; }
                            verify_public_release() { printf 'verified %s\n' "$1"; }
                            promote_release dpl_fixture false "$2"
                            """, "test", str(script.with_name("publish-yomiru.sh")), uploaded],
                        env={
                            **env,
                            "FIXTURE": json.dumps(deployment),
                        },
                        capture_output=True, text=True, timeout=5,
                    )
                    if succeeds:
                        self.assertEqual(result.returncode, 0, result.stderr)
                        self.assertIn("verified dpl_fixture", result.stdout)
                    else:
                        self.assertEqual(result.returncode, 1, result.stderr)
                        self.assertIn("missing verified prebuilt provenance", result.stderr)

    def test_reuse_requires_the_current_shared_scanner_and_a_fresh_owner_sync(self):
        scanner_sha = release.SCANNER_SHA
        scanner_branch = {"protected": True, "commit": {"sha": scanner_sha}}
        sync_path, sync_sha = release.TRUSTED_SYNC
        trusted = [
            {"path": f"{release.REPO}/{release.LOCAL_SCANNER}@{SHA}", "sha": SHA},
            {"path": release.SCAN_ENTRY_POINT, "sha": scanner_sha},
            {"path": sync_path, "sha": sync_sha},
        ]
        entry_point = {"path": release.SYNC_ENTRY_POINT, "sha": release.SYNC_WRAPPER_SHA}
        owner = run("workflow_dispatch", id=2, status="completed",
                    referenced_workflows=[*trusted, entry_point])
        automatic = run("workflow_run")
        step = {"name": release.SYNC_STEP, "conclusion": "success",
                "started_at": "2026-11-23T12:00:01Z"}
        jobs = [{"name": release.SCAN_JOB, "conclusion": "success"},
                {"name": release.SYNC_JOB, "conclusion": "success", "steps": [step]}]

        def read(path):
            if "/workflows/" in path:
                return {"workflow_runs": [owner]}
            if path == f"repos/{release.HUB_REPO}/branches/main":
                return scanner_branch
            self.assertTrue(path.endswith("/runs/2/attempts/1/jobs"))
            return {"jobs": jobs}

        self.assertEqual(release.find_reusable_sync(read, automatic), 2)
        with (patch.dict(owner, status="queued", conclusion=None),
              patch.object(release.time, "sleep")):
            self.assertEqual(release.find_reusable_sync(read, automatic), 2)
            with patch.dict(step, conclusion="skipped"):
                self.assertIsNone(release.find_reusable_sync(read, automatic))
        for entry in (
            {"head_sha": "2" * 40}, {"conclusion": "failure"}, {"head_repository": {"id": 0}},
            {"referenced_workflows": trusted},
            {"referenced_workflows": [*trusted, {**entry_point, "sha": "main"}]},
            {"referenced_workflows": [*trusted[1:], entry_point]},
            {"referenced_workflows": [trusted[0], *trusted[2:], entry_point]},
            {"referenced_workflows": [*trusted[:-1], entry_point]},
            {"event": "workflow_run"}, {"actor": {"id": 0}}, {"triggering_actor": {"id": 0}},
            {"run_attempt": 2},
            {"referenced_workflows": [*trusted, {**entry_point, "sha": "3" * 40}]},
        ):
            with (self.subTest(entry=entry), patch.dict(owner, entry),
                  patch.object(release.time, "sleep")):
                self.assertIsNone(release.find_reusable_sync(read, automatic))
        with patch.dict(automatic, {"run_attempt": 2}):
            self.assertIsNone(release.find_reusable_sync(read, automatic))
        with patch.dict(scanner_branch, {"protected": False}):
            self.assertIsNone(release.find_reusable_sync(read, automatic))
        with patch.dict(scanner_branch["commit"], {"sha": "5" * 40}):
            self.assertEqual(release.find_reusable_sync(read, automatic), 2)
        with patch.dict(trusted[1], {"sha": "5" * 40}):
            self.assertIsNone(release.find_reusable_sync(read, automatic))
        with patch.dict(step, {"started_at": "2026-11-23T11:59:59Z"}):
            self.assertIsNone(release.find_reusable_sync(read, automatic))
        with patch.dict(step, {"conclusion": "skipped"}):
            self.assertIsNone(release.find_reusable_sync(read, automatic))
        with patch.dict(jobs[0], {"conclusion": "failure"}):
            self.assertIsNone(release.find_reusable_sync(read, automatic))

    def test_inspection_requires_latest_exact_push_ci_and_pinned_scan(self):
        revision = release.SCANNER_SHA
        ci = run("push", path=".github/workflows/ci.yml", status="completed", run_number=2)
        scan = run("push", path=release.LOCAL_SCANNER, status="completed", run_number=3,
                   referenced_workflows=[{"path": release.SCAN_ENTRY_POINT, "sha": revision}])
        branch = {"protected": True, "commit": {"sha": revision}}
        job = {"name": "scan / Scan committed secrets", "conclusion": "success"}

        def read(path):
            if "/workflows/" in path:
                current = ci if "ci.yml" in path else scan
                return {"workflow_runs": [{**current, "run_number": 1, "conclusion": "success"},
                                          current]}
            if path.endswith("/branches/main"):
                return branch
            return {"jobs": [job]}

        self.assertTrue(release.verified_push_checks(read, SHA))
        self.assertFalse(release.verified_push_checks(read, "2" * 40))
        for record, changes in ((ci, {"conclusion": "failure"}), (scan, {"status": "queued"}),
                                (scan, {"referenced_workflows": []}),
                                (branch, {"protected": False}),
                                (job, {"conclusion": "skipped"})):
            with self.subTest(changes=changes), patch.dict(record, changes):
                self.assertFalse(release.verified_push_checks(read, SHA))

    def test_inconclusive_inspection_and_retries_require_current_sync(self):
        for attempt, evidence in (("1", False), ("1", release.ReleaseError("unavailable")),
                                  ("2", True)):
            with (self.subTest(attempt=attempt, evidence=evidence),
                  patch.dict(os.environ, GITHUB_RUN_ATTEMPT=attempt, GITHUB_SHA=SHA),
                  patch.object(release, "verified_push_checks", side_effect=[evidence]) as checks,
                  patch.object(release, "verify_retry_sync",
                               side_effect=release.ReleaseError("no sync")) as wait):
                with self.assertRaisesRegex(release.ReleaseError, "no sync"):
                    release.verify_inspection()
                wait.assert_called_once_with()
                self.assertEqual(checks.call_count, int(attempt == "1"))

    def test_dispatch_recovers_a_lost_response_without_a_second_write(self):
        found = run("workflow_dispatch", id=9)
        checks = iter([[], [found], [found]])

        def read(path):
            if "/workflows/" in path:
                return {"workflow_runs": next(checks)}
            return {"object": {"sha": SHA}}

        with tempfile.TemporaryFile(mode="w+") as journal, patch.object(
            release, "command", side_effect=release.ReleaseError("ambiguous dispatch"),
        ) as command:
            for _ in range(2):
                actual = release.dispatch_release(read, SHA, {}, journal)
                self.assertEqual(actual, found)
            command.assert_called_once()
            self.assertEqual(command.call_args.args[0][-2:], ["-f", f"release_sha={SHA}"])

    def test_only_read_timeouts_get_one_retry(self):
        timeout = subprocess.TimeoutExpired(["gh"], 30)
        success = subprocess.CompletedProcess(["gh"], 0, '{"id":42}')
        with (patch.object(subprocess, "run", side_effect=[timeout, success]) as execute,
              redirect_stderr(io.StringIO())):
            self.assertEqual(release.api("user"), {"id": 42})
            self.assertEqual(execute.call_count, 2)
        with (patch.object(subprocess, "run", side_effect=timeout) as execute,
              redirect_stderr(io.StringIO())):
            with self.assertRaises(release.ReleaseError):
                release.api("user")
            self.assertEqual(execute.call_count, 2)
            execute.reset_mock()
            with self.assertRaises(release.ReleaseError):
                release.command(["gh", "workflow", "run"], "Dispatch")
            execute.assert_called_once()
        with patch.object(subprocess, "run", return_value=subprocess.CompletedProcess(
                ["gh"], 1, "")) as execute:
            with self.assertRaises(release.ReleaseError):
                release.api("user")
            execute.assert_called_once()

    def test_full_handoff_only_changes_a_new_dispatch(self):
        found = run("workflow_dispatch", id=9)
        def read(path):
            if "/workflows/" in path:
                return {"workflow_runs": []}
            if path.endswith("/runs/9"):
                return found
            return {"object": {"sha": SHA}}

        with tempfile.TemporaryFile(mode="w+") as journal, patch.object(
            release, "command", return_value=release.run_url(9),
        ) as command:
            actual = release.dispatch_release(read, SHA, {}, journal, full_handoff=True)
            self.assertEqual(actual, found)
            self.assertEqual(command.call_args.args[0][-2:], ["-f", "full_handoff=true"])
            command.reset_mock()
            def prior(_):
                return {"workflow_runs": [found]}
            self.assertEqual(release.dispatch_release(prior, SHA, {}, journal), found)
            command.assert_not_called()

    def test_sync_evidence_cannot_be_combined_across_runs(self):
        current = run("workflow_dispatch")
        scan = {"name": release.SCAN_JOB, "conclusion": "success"}
        sync = {"name": release.SYNC_JOB, "conclusion": "success", "steps": [
            {"name": release.SYNC_STEP, "conclusion": "success"}]}
        for jobs, accepted in (([scan, sync], True), ([scan], False), ([sync], False), ([], False)):
            with (patch.object(release, "run_jobs", return_value=jobs),
                  patch.object(release, "find_reusable_sync", side_effect=AssertionError)):
                self.assertEqual(release.verified_sync(current, None), accepted)

    def test_sync_wait_needs_both_completed_jobs_in_one_snapshot(self):
        scan = {"name": release.SCAN_JOB, "conclusion": "success"}
        step = {"name": release.SYNC_STEP, "conclusion": "success"}
        sync = {"name": release.SYNC_JOB, "conclusion": "success", "steps": [step]}
        for snapshots, expected in (([[scan], [sync]], None), ([[scan], [scan, sync]], step),
                                    ([[{**scan, "conclusion": "failure"}], [scan, sync]], None)):
            with (patch.object(release, "run_jobs", side_effect=snapshots),
                  patch.object(release.time, "sleep")):
                actual = release.wait_sync_step(None, run("workflow_dispatch"), 2)
                self.assertEqual(actual, expected)

    def test_recorded_dispatch_attempt_is_looked_up_without_resubmitting(self):
        found = run("workflow_dispatch", id=9)
        checks = iter([[], [found]])
        def read(_):
            return {"workflow_runs": next(checks)}

        with (tempfile.TemporaryFile(mode="w+") as journal,
              patch.object(release, "command") as command):
            journal.write("Dispatch attempted\n")
            result = release.dispatch_release(read, SHA, {}, journal)
            self.assertEqual(result, found)
            command.assert_not_called()

    def test_deployment_receipt_requires_the_exact_commit_and_version(self):
        marker = f"publish\tYOMIRU_RELEASE={SHA} 0.65.1 dpl_123\n"
        self.assertEqual(release.deployment_receipt(marker, SHA, "0.65.1"), "dpl_123")
        bad_logs = ("", marker.replace("0.65.1", "0.65.2"),
                    marker + marker.replace("dpl_123", "dpl_456"))
        for log in bad_logs:
            with self.subTest(log=log), self.assertRaises(release.ReleaseError):
                release.deployment_receipt(log, SHA, "0.65.1")

    def test_command_resumes_an_existing_dispatch_and_returns_a_verified_receipt(self):
        ci = run("push", id=2, path=".github/workflows/ci.yml", status="completed")
        dispatch = run("workflow_dispatch", id=3, status="completed")
        public = {"/": 200, "/manifest.json": 410}

        def read(path, env=None):
            if path == "user":
                return {"id": release.OWNER_ID}
            if path.endswith("/git/ref/heads/main"):
                return {"object": {"sha": SHA}}
            if "/workflows/ci.yml/runs?" in path:
                return {"workflow_runs": [ci]}
            if "/workflows/production-delivery.yml/runs?" in path:
                return {"workflow_runs": [dispatch]}
            if path.endswith("/runs/2"):
                return ci
            if path.endswith("/runs/3"):
                return dispatch
            self.assertTrue(path.endswith("/runs/3/attempts/1/jobs"))
            return {"jobs": [{"id": 4, "name": release.PUBLISH_JOB, "conclusion": "success"}]}

        def command(args, operation, **kwargs):
            if args[:2] == ["git", "symbolic-ref"]:
                return "main\n"
            self.assertEqual(args[:7], ["gh", "run", "view", "3", "--job", "4", "--log"])
            return f"YOMIRU_RELEASE={SHA} {VERSION} dpl_123\n"

        output = io.StringIO()
        with (tempfile.TemporaryDirectory() as root,
              patch.object(
                  release, "__file__", str(Path(root) / ".github" / "scripts" / script.name)),
              patch.object(release, "api", side_effect=read),
              patch.object(release, "command", side_effect=command),
              patch.object(release, "verify_public", return_value=public),
              redirect_stdout(output),
              redirect_stderr(io.StringIO())):
            release.release(SHA)
        self.assertEqual(json.loads(output.getvalue()), {
            "version": VERSION, "sha": SHA, "deployment": "dpl_123",
            "ci": release.run_url(2), "release": release.run_url(3),
            "public": public,
        })
