#!/usr/bin/env bash
set -euo pipefail

site=yomiru.tsilva.eu
project=prj_XOoHoudrOS7bHy5wrqPSGJivsKXM
team=team_eE2Iv7IMqPOx8ZVN2xNfR2f0
sha="${YOMIRU_RELEASE_SHA:-}"

fail() { printf '%s\n' "$*" >&2; exit 1; }

[[ "${GITHUB_EVENT_NAME:-}" == workflow_dispatch && "${GITHUB_REF:-}" == refs/heads/main &&
   "${GITHUB_REPOSITORY_ID:-}" == 1462854175 && "${GITHUB_ACTOR_ID:-}" == 26742 &&
   "${GITHUB_TRIGGERING_ACTOR:-}" == tsilva && "$sha" =~ ^[0-9a-f]{40}$ &&
   "$sha" == "${GITHUB_SHA:-}" && "$(git rev-parse HEAD)" == "$sha" ]] ||
  fail 'Dispatch this workflow as the owner with the exact approved main commit.'
[[ -n "${VERCEL_TOKEN:-}" ]] || fail 'Missing the GitHub Production VERCEL_TOKEN.'

[[ "${GITHUB_RUN_ID:-}" =~ ^[1-9][0-9]{0,17}$ &&
   "${GITHUB_RUN_ATTEMPT:-}" =~ ^[1-9][0-9]{0,2}$ ]] || fail 'Missing the GitHub workflow run or attempt.'
archive="${RUNNER_TEMP:?}/yomiru-web-$GITHUB_RUN_ID-$GITHUB_RUN_ATTEMPT"
version="${sha:0:12}"

verify_main() {
  local current_sha
  current_sha="$(gh api repos/tsilva/yomiru/git/ref/heads/main --jq .object.sha)"
  [[ "$current_sha" == "$sha" ]] || fail 'GitHub main changed during release.'
}

vercel_json() {
  printf 'Authorization: Bearer %s\n' "$VERCEL_TOKEN" |
    curl --silent --show-error --fail --max-time 25 -H @- --request "${2:-GET}" "https://api.vercel.com$1"
}

public_build_setting() {
  local key="$1" pattern="$2" env_id
  env_id="$(jq -er --arg key "$key" '
    .envs
    | map(select(.key == $key and .gitBranch == null
        and (.target | if type == "array" then index("production") != null else . == "production" end)))
    | if length == 0 then ""
      elif length == 1 and (.[0].visibility // "config") == "config" and (.[0].type | IN("plain", "encrypted"))
        then .[0].id | strings | select(test("^[a-zA-Z0-9_-]+$"))
      else error("Ambiguous or unreadable public build setting") end
  ')" || return 1
  [[ -n "$env_id" ]] || return 0
  vercel_json "/v1/projects/$project/env/$env_id?teamId=$team" |
    jq -er --arg key "$key" --arg pattern "$pattern" '
      select(.key == $key and (.visibility // "config") == "config" and (.type | IN("plain", "encrypted")))
      | .value | strings | select(. == "" or test($pattern))
    '
}

prepare_artifact() {
  mkdir .vercel
  vercel_json "/v9/projects/$project?teamId=$team" |
    jq -e --arg project "$project" --arg team "$team" '
      select(.id == $project and .accountId == $team and .name == "yomiru" and .rootDirectory == null
        and .framework == "vite" and (.link.repoId | tostring) == "1462854175"
        and .link.org == "tsilva" and .link.repo == "yomiru")
      | {projectId: .id, orgId: .accountId, projectName: .name,
         settings: {framework, nodeVersion, buildCommand, installCommand, outputDirectory, rootDirectory}}
    ' > .vercel/project.json || fail 'Cannot verify the linked Yomiru Vercel project.'

  local env_metadata
  env_metadata="$(vercel_json "/v10/projects/$project/env?teamId=$team&decrypt=false" |
    jq -ce '{envs: (.envs | arrays | map(select(.key | IN("VITE_GA_MEASUREMENT_ID", "VITE_SENTRY_DSN"))
      | {id, key, target, gitBranch, type, visibility}))}')" ||
    fail 'Cannot read Yomiru Production build configuration metadata.'
  VITE_GA_MEASUREMENT_ID="$(public_build_setting VITE_GA_MEASUREMENT_ID '^G-[A-Z0-9]+$' <<< "$env_metadata")" ||
    fail 'Cannot read a valid Production VITE_GA_MEASUREMENT_ID.'
  VITE_SENTRY_DSN="$(public_build_setting VITE_SENTRY_DSN '^https://[a-fA-F0-9]+@[a-zA-Z0-9.-]+(/[a-zA-Z0-9._~-]+)*/[0-9]+$' <<< "$env_metadata")" ||
    fail 'Cannot read a valid Production VITE_SENTRY_DSN.'
  export VITE_GA_MEASUREMENT_ID VITE_SENTRY_DSN VITE_VERCEL_GIT_COMMIT_SHA="$sha"
  export VERCEL_ENV=production VERCEL_TARGET_ENV=production
  unset VERCEL_TOKEN GH_TOKEN
}

deployment_is() {
  jq -e --arg id "$1" --arg project "$project" --arg sha "$sha" --arg version "$version" '
    .id == $id and .projectId == $project and .target == "production"
    and .meta.yomiruReleaseCommit == $sha and .meta.yomiruReleaseVersion == $version
  ' >/dev/null
}

report_release() {
  printf 'Yomiru is live at https://%s/ (%s, revision %s)\n' "$site" "$1" "$version" |
    tee -a "$GITHUB_STEP_SUMMARY"
  printf 'YOMIRU_RELEASE=%s %s %s\n' "$sha" "$version" "$1"
}

live_deployment() {
  vercel_json "/v4/aliases/$site?teamId=$team" |
    jq -er --arg project "$project" 'select(.projectId == $project) | .deploymentId |
      select(test("^dpl_[A-Za-z0-9]+$"))'
}

live_release() {
  vercel_json "/v13/deployments/$1?teamId=$team" |
    jq -e --arg id "$1" --arg project "$project" '
      select(.id == $id and .projectId == $project and .target == "production"
        and .readyState == "READY" and (.aliasError | not))'
}

verify_public_release() {
  local id="$1"
  for delay in 1 2 3 4 $(printf '5 %.0s' {1..22}); do
    if [[ "$(live_deployment)" == "$id" ]] && python3 .github/scripts/release_yomiru.py verify-public >/dev/null 2>&1; then
      report_release "$id"
      return
    fi
    sleep "$delay"
  done
  fail 'The release is not confirmed on the public domain. Inspect the deployment before retrying.'
}


# jq binds $sha through --arg.
# shellcheck disable=SC2016
release_provenance='
  def release_provenance:
    .meta.yomiruBuildMode == "prebuilt" and .meta.prebuiltCommit == $sha
    and (.meta.prebuiltRun | strings | test("^[1-9][0-9]{0,17}$"))
    and (.meta.prebuiltRunAttempt | strings | test("^[1-9][0-9]{0,2}$"));
'

prepare_release() {
  local current_id current_release
  verify_main
  current_id="$(live_deployment)" || fail 'Cannot verify the current Vercel production domain.'
  current_release="$(live_release "$current_id")" || fail 'Cannot verify the live release metadata.'
  printf 'live_id=%s\n' "$current_id" >> "$GITHUB_OUTPUT"
  if deployment_is "$current_id" <<< "$current_release"; then
    jq -e '.prebuilt == true' <<< "$current_release" >/dev/null || fail 'The live deployment is missing its prebuilt flag.'
    local release_version
    release_version="$(jq -er --arg sha "$sha" "$release_provenance"'
      select(release_provenance) | "gha-\(.meta.prebuiltRun)-\(.meta.prebuiltRunAttempt)"
    ' <<< "$current_release")" || fail 'The live deployment lacks immutable release provenance.'
    printf 'version=%s\n' "$release_version" >> "$GITHUB_OUTPUT"
    jq -er '"manifest=" + (.meta.yomiruPublicManifest | strings | select(test("^[a-f0-9]{64}$")))' \
      <<< "$current_release" >> "$GITHUB_OUTPUT" || fail 'Missing live release manifest.'
    verify_public_release "$current_id"
    printf '## Release classification\n\nAlready deployed. This retry verifies the existing release.\n\n' \
      >> "$GITHUB_STEP_SUMMARY"
    printf 'deployment=%s\nalready_live=true\n' "$current_id" >> "$GITHUB_OUTPUT"
    return
  fi

  local previous
  previous="$(jq -r 'select(.prebuilt == true and .meta.prebuiltCommit == .meta.yomiruReleaseCommit) |
    .meta.yomiruReleaseCommit // empty' <<< "$current_release")"
  # Use an incremental hint only after a green delivery for this live commit.
  # A failed check after promotion must force the next handoff to be complete.
  local previous_run workflow
  workflow="$(awk '$1 == "uses:" && $2 ~ /\/r2-prebuilt\.yml@/ { print $2 }' .github/workflows/prebuilt-delivery.yml)"
  previous_run="$(jq -r '.meta.prebuiltRun // empty' <<< "$current_release")"
  # A staging revision change needs a full handoff before incremental reuse.
  if [[ "$workflow" =~ ^tsilva/\.github/\.github/workflows/r2-prebuilt\.yml@[0-9a-f]{40}$ &&
        "$previous" =~ ^[0-9a-f]{40}$ && "$previous_run" =~ ^[1-9][0-9]{0,17}$ ]] &&
      gh api "repos/tsilva/yomiru/actions/runs/$previous_run" |
        jq -e --arg sha "$previous" --arg workflow "$workflow" --arg pin "${workflow##*@}" '
          .head_sha == $sha and .head_branch == "main" and .conclusion == "success"
          and .path == ".github/workflows/production-delivery.yml"
          and any(.referenced_workflows[]?; .path == $workflow and .sha == $pin)
          and .event == "workflow_dispatch" and .actor.id == 26742' >/dev/null; then
    printf 'previous=%s\n' "$previous" >> "$GITHUB_OUTPUT"
  fi
  # A staged candidate can only be promoted with the upload from this attempt.
  printf 'already_live=false\n' >> "$GITHUB_OUTPUT"
}

promote_release() {
  local id="$1" already_live="$2" uploaded="$3" deployment state current_id
  [[ "$id" =~ ^dpl_[A-Za-z0-9]+$ ]] || fail 'Vercel did not return a recognized deployment ID.'
  printf 'Vercel deployment %s for %s\n' "$id" "$sha"

  if [[ "$already_live" == true ]]; then
    [[ "$(live_deployment)" == "$id" ]] || fail 'The live deployment changed during release verification.'
    deployment="$(live_release "$id")" || fail 'Cannot verify the live release metadata.'
    deployment_is "$id" <<< "$deployment" || fail 'The live deployment does not match the approved release.'
    jq -e '.prebuilt == true' <<< "$deployment" >/dev/null || fail 'The live deployment is missing its prebuilt flag.'
    verify_public_release "$id"
    return
  fi

  for _ in {1..45}; do
    deployment="$(vercel_json "/v13/deployments/$id?teamId=$team")" || fail 'Cannot read the staged deployment.'
    deployment_is "$id" <<< "$deployment" || fail 'The staged deployment does not match the approved release.'
    state="$(jq -r .readyState <<< "$deployment")"
    case "$state" in
      READY)
        jq -e --arg sha "$sha" --arg run "$GITHUB_RUN_ID" --arg attempt "$GITHUB_RUN_ATTEMPT" \
          --arg uploaded "$uploaded" --arg id "$id" "$release_provenance"'
            .prebuilt == true and release_provenance and $uploaded == $id
            and .meta.prebuiltRun == $run and .meta.prebuiltRunAttempt == $attempt
          ' <<< "$deployment" >/dev/null || fail 'The staged deployment is missing verified prebuilt provenance.'
        break ;;
      QUEUED|INITIALIZING|BUILDING) sleep 10 ;;
      ERROR|CANCELED) fail "Vercel build stopped in state $state." ;;
      *) fail 'Vercel returned an unknown build state.' ;;
    esac
  done
  [[ "$state" == READY ]] || fail 'Timed out waiting for the staged build.'

  current_id="$(live_deployment)" || fail 'Cannot verify the current Vercel production domain.'
  if [[ "$current_id" != "$id" ]]; then
    live_release "$current_id" >/dev/null || fail 'Cannot verify the live release metadata.'
    verify_main
    [[ "$(live_deployment)" == "$current_id" ]] || fail 'The live deployment changed before promotion.'
    [[ "$current_id" == "$EXPECTED_LIVE" ]] || fail 'The live deployment changed since inspection.'
    vercel_json "/v10/projects/$project/promote/$id?teamId=$team" POST >/dev/null
  fi
  verify_public_release "$id"
}
