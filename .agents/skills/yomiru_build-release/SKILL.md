---
name: yomiru_build-release
description: Build, release, or verify the Yomiru Chrome setup website and hosted Netflix tutor.
---

# Yomiru Build Release

Use the canonical `tsilva/yomiru` checkout. Read [AGENTS.md](../../../AGENTS.md)
and the shared `$private-skills_release-workflow` skill. Use
[yomiru_build-chrome-release](../yomiru_build-chrome-release/SKILL.md) for the
Chrome extension itself.

For a local build, run `pnpm run build` in `web/`. For a status check, identify
the current deployment, commit, and CI run. Production publication requires an
explicit owner request.

1. Review the current branch, upstream, worktree, and active releases. The
   publisher requires the exact GitHub `main` tip. Isolate the requested change
   from unrelated work and verify the scoped candidate with the web tests and CI.
2. Commit only the requested change and push via `$private-skills_push`.
   Ordinary pushes run CI and sync Production configuration.
3. After explicit push-live approval, run
   `python3 .github/scripts/release_yomiru.py publish FULL_SHA`. The command
   waits for CI and dispatches or resumes the matching GitHub Actions run. Use
   the same SHA after an interruption.
4. Verify the served commit and deployment, the public landing page, and the
   retired route responses. Exercise the requested change in Production.

Report the Git push, description reconciliation, live commit, and workflow link.
