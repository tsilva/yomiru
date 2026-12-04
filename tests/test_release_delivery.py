import importlib.util
import io
import json
import os
import shutil
import subprocess
import tempfile
import unittest
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path
from unittest.mock import patch

script = Path(__file__).resolve().parents[1] / ".github/scripts/release_yomiru.py"
spec = importlib.util.spec_from_file_location("release_yomiru", script)
release = importlib.util.module_from_spec(spec)
spec.loader.exec_module(release)

SHA = "1" * 40
REPO = {"id": release.REPO_ID}
MANIFEST = {"id": release.ADDON, "version": "0.74.0", "resources": ["catalog", "subtitles"]}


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
            "meta": {"yomiruReleaseCommit": SHA, "yomiruReleaseVersion": MANIFEST["version"],
                     "yomiruBuildMode": "prebuilt", "prebuiltCommit": SHA,
                     "prebuiltRun": "42", "prebuiltRunAttempt": "1"},
        }
        with tempfile.TemporaryDirectory() as temp:
            manifest = Path(temp, "fixture-manifest.json")
            manifest.write_text(json.dumps(MANIFEST), encoding="utf-8")
            env = {
                "PATH": os.environ["PATH"], "RUNNER_TEMP": temp,
                "GITHUB_EVENT_NAME": "workflow_dispatch", "GITHUB_REF": "refs/heads/main",
                "GITHUB_REPOSITORY_ID": str(release.REPO_ID),
                "GITHUB_ACTOR_ID": str(release.OWNER_ID), "GITHUB_TRIGGERING_ACTOR": "tsilva",
                "GITHUB_RUN_ID": "42", "GITHUB_RUN_ATTEMPT": "2",
                "GITHUB_SHA": SHA, "YOMIRU_RELEASE_SHA": SHA, "VERCEL_TOKEN": "fixture",
            }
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
                                  show) cat "$FIXTURE_MANIFEST" ;;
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
                            "FIXTURE_MANIFEST": str(manifest),
                        },
                        capture_output=True, text=True, timeout=5,
                    )
                    if succeeds:
                        self.assertEqual(result.returncode, 0, result.stderr)
                        self.assertIn("verified dpl_fixture", result.stdout)
                    else:
                        self.assertEqual(result.returncode, 1, result.stderr)
                        self.assertIn("missing verified prebuilt provenance", result.stderr)

    def test_reuse_requires_the_current_shared_scanner_and_a_settings_fetch_after_dispatch(self):
        scanner_sha = "4" * 40
        scanner_branch = {"protected": True, "commit": {"sha": scanner_sha}}
        sync_path, sync_sha = release.TRUSTED_SYNC
        trusted = [
            {"path": f"{release.REPO}/{release.LOCAL_SCANNER}@{SHA}", "sha": SHA},
            {"path": release.SCAN_ENTRY_POINT, "sha": scanner_sha},
            {"path": sync_path, "sha": sync_sha},
        ]
        entry_point = {"path": release.SYNC_ENTRY_POINT, "sha": "3" * 40}
        automatic = run("workflow_run", id=2, referenced_workflows=[*trusted, entry_point])
        dispatch = run("workflow_dispatch")
        step = {"name": release.SYNC_STEP, "conclusion": "success",
                "started_at": "2026-11-23T12:00:01Z"}
        jobs = [{"name": release.SCAN_JOB, "conclusion": "success"},
                {"name": release.SYNC_JOB, "conclusion": "success", "steps": [step]}]

        def read(path):
            if "/workflows/" in path:
                return {"workflow_runs": [automatic]}
            if path == f"repos/{release.HUB_REPO}/branches/main":
                return scanner_branch
            self.assertTrue(path.endswith("/runs/2/attempts/1/jobs"))
            return {"jobs": jobs}

        self.assertEqual(release.find_reusable_sync(read, dispatch), 2)
        for entry in (
            {"head_sha": "2" * 40}, {"conclusion": "failure"}, {"head_repository": {"id": 0}},
            {"referenced_workflows": trusted},
            {"referenced_workflows": [*trusted, {**entry_point, "sha": "main"}]},
            {"referenced_workflows": [*trusted[1:], entry_point]},
            {"referenced_workflows": [trusted[0], *trusted[2:], entry_point]},
            {"referenced_workflows": [*trusted[:-1], entry_point]},
            {"event": "workflow_dispatch"},
        ):
            with self.subTest(entry=entry), patch.dict(automatic, entry):
                self.assertIsNone(release.find_reusable_sync(read, dispatch))
        with patch.dict(dispatch, {"run_attempt": 2}):
            self.assertIsNone(release.find_reusable_sync(read, dispatch))
        with patch.dict(scanner_branch, {"protected": False}):
            self.assertIsNone(release.find_reusable_sync(read, dispatch))
        with patch.dict(scanner_branch["commit"], {"sha": "5" * 40}):
            self.assertIsNone(release.find_reusable_sync(read, dispatch))
        with patch.dict(step, {"started_at": "2026-11-23T11:59:59Z"}):
            self.assertIsNone(release.find_reusable_sync(read, dispatch))
        with patch.dict(step, {"conclusion": "skipped"}):
            self.assertIsNone(release.find_reusable_sync(read, dispatch))
        with patch.dict(jobs[0], {"conclusion": "failure"}):
            self.assertIsNone(release.find_reusable_sync(read, dispatch))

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

    def test_release_kind_controls_manifest_changes(self):
        release.check_manifest(MANIFEST, MANIFEST, "website")
        newer = {**MANIFEST, "version": "0.75.0"}
        release.check_manifest(newer, MANIFEST, "addon")
        for kind, manifest in (
            ("website", newer), ("website", {**MANIFEST, "name": "Edited"}),
            ("addon", MANIFEST), ("addon", {**MANIFEST, "version": "0.73.0"}),
            ("addon", {**newer, "id": "different.addon"}),
        ):
            with (self.subTest(kind=kind, manifest=manifest),
                  self.assertRaises(release.ReleaseError)):
                release.check_manifest(manifest, MANIFEST, kind)

    def test_classification_detects_addon_changes_since_the_deployed_commit(self):
        with tempfile.TemporaryDirectory() as root:
            def git(*args):
                return release.command(["git", *args], "Preparing test commits", root=root).strip()

            def commit(**files):
                for path, content in files.items():
                    target = Path(root) / path
                    target.parent.mkdir(parents=True, exist_ok=True)
                    target.write_text(content, encoding="utf-8")
                git("add", ".")
                git("-c", "commit.gpgsign=false", "commit", "-m", "Fixture")
                return git("rev-parse", "HEAD")

            def classify(base, candidate, live=None):
                output = io.StringIO()
                with redirect_stdout(output):
                    release.classify_release(base, candidate, root, live)
                return output.getvalue()

            git("init", "--quiet")
            git("config", "user.name", "Yomiru test")
            git("config", "user.email", "test@example.test")
            routing = {"rewrites": [
                {"source": "/subtitles/:id", "destination": "/api/subtitles"},
                {"source": "/episode/practice", "destination": "/index.html"},
            ]}
            base = commit(**{release.MANIFEST_PATH: json.dumps(MANIFEST),
                             release.ROUTING_PATH: json.dumps(routing)})
            routing["rewrites"][1]["source"] = "/lesson/practice"
            website = commit(**{release.ROUTING_PATH: json.dumps(routing),
                                "web/src/WordDrill.jsx": "// Website-only edit"})
            self.assertIn("Detected website", classify(base, website, MANIFEST))
            with self.assertRaisesRegex(release.ReleaseError, "public manifest does not match"):
                classify(base, website, {**MANIFEST, "version": "0.73.0"})

            bumped = {**MANIFEST, "version": "0.75.0"}
            version_only = commit(**{release.MANIFEST_PATH: json.dumps(bumped)})
            with self.assertRaisesRegex(release.ReleaseError, "website release must keep"):
                classify(base, version_only, MANIFEST)
            addon = commit(**{"web/api/subtitles.mjs": "export default function serve() {}"})
            mixed = commit(**{"web/src/WordDrill.jsx": "// Follow-up website-only edit"})
            self.assertIn("web/api/subtitles.mjs", classify(base, mixed, MANIFEST))
            self.assertIn("Detected website", classify(addon, mixed, bumped))
            with self.assertRaisesRegex(release.ReleaseError, "must be newer"):
                classify(addon, commit(**{"web/lib/library.mjs": "// Shared runtime"}), bumped)

            routing["rewrites"][0]["destination"] = "/api/new-subtitles"
            revised = {**bumped, "name": "Yomiru subtitles"}
            candidate = commit(**{release.ROUTING_PATH: json.dumps(routing),
                                  release.MANIFEST_PATH: json.dumps(revised)})
            output = classify(base, candidate, MANIFEST)
            self.assertIn(release.MANIFEST_PATH, output)
            self.assertIn(release.ROUTING_PATH, output)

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

    def test_dependency_details_are_reported_before_an_unchanged_manifest_is_rejected(self):
        output = io.StringIO()
        detail = "Direct dependency postgres · postgres@3.4.8 → postgres@3.4.9"
        with (tempfile.TemporaryDirectory() as temp,
              patch.object(release, "committed_json", return_value=MANIFEST),
              patch.object(release, "command", return_value=f"M\0{release.LOCKFILE_PATH}\0"),
              patch.object(release, "stremio_dependency_changes", return_value={
                  "changed": True, "details": [detail],
              }), redirect_stdout(output)):
            summary = Path(temp) / "summary.md"
            with self.assertRaisesRegex(release.ReleaseError, "must be newer"):
                release.classify_release(SHA, "2" * 40, Path.cwd(), MANIFEST, summary=summary)
            markdown = summary.read_text(encoding="utf-8")
        self.assertIn("Detected addon release", output.getvalue())
        self.assertIn(detail, output.getvalue())
        self.assertIn("**Type** Stremio add-on", markdown)
        self.assertIn("**Manifest check** Blocked.", markdown)
        self.assertIn("### Stremio dependency changes", markdown)
        self.assertIn(f"    {detail}", markdown)

    def test_website_summary_keeps_only_the_latest_comparison(self):
        with (tempfile.TemporaryDirectory() as temp,
              patch.object(release, "committed_json", return_value=MANIFEST),
              patch.object(release, "command", return_value=""),
              redirect_stdout(io.StringIO()) as log):
            summary = Path(temp) / "summary.md"
            candidate = "3" * 40
            for base in (SHA, "2" * 40):
                release.classify_release(base, candidate, Path.cwd(), MANIFEST, summary=summary)
            markdown = summary.read_text(encoding="utf-8")
        self.assertEqual(markdown.count("## Release classification"), 1)
        self.assertNotIn("1111111", markdown)
        self.assertIn("`2222222` → `3333333`", markdown)
        self.assertIn("**Type** Website-only", markdown)
        self.assertIn("**Stremio version** `0.74.0` → `0.74.0`", markdown)
        self.assertIn("**Manifest check** Passed", markdown)
        self.assertNotIn("### Stremio dependency changes", markdown)
        self.assertEqual(log.getvalue().count("Detected website release"), 2)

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
        manifest = {"id": release.ADDON, "version": "0.65.1"}
        public_data = {
            "/manifest.json": manifest,
            "/catalog/series/published-series.json": {"metas": [{"id": "tt0112159"}]},
            "/subtitles/series/tt0112159:1:1.json": {"subtitles": [{"url": "https://example.test/a.ass"}]},
        }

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
            if args[:2] == ["git", "show"]:
                return json.dumps(manifest)
            self.assertEqual(args[:7], ["gh", "run", "view", "3", "--job", "4", "--log"])
            return f"YOMIRU_RELEASE={SHA} 0.65.1 dpl_123\n"

        output = io.StringIO()
        with (tempfile.TemporaryDirectory() as root,
              patch.object(
                  release, "__file__", str(Path(root) / ".github" / "scripts" / script.name)),
              patch.object(release, "api", side_effect=read),
              patch.object(release, "command", side_effect=command),
              patch.object(release, "public_json", side_effect=public_data.__getitem__),
              redirect_stdout(output),
              redirect_stderr(io.StringIO())):
            release.release(SHA)
        self.assertEqual(json.loads(output.getvalue()), {
            "version": "0.65.1", "sha": SHA, "deployment": "dpl_123",
            "ci": release.run_url(2), "release": release.run_url(3),
            "public": {"manifest": "0.65.1", "series": "tt0112159", "subtitleCount": 1},
        })
