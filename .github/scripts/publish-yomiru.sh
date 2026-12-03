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
sentry_build_token="${SENTRY_AUTH_TOKEN:-}"
unset SENTRY_AUTH_TOKEN

verify_main() {
  local current_sha
  current_sha="$(gh api repos/tsilva/yomiru/git/ref/heads/main --jq .object.sha)"
  [[ "$current_sha" == "$sha" ]] || fail 'GitHub main changed during release.'
}

vercel_json() { vercel api "$1" 2>/dev/null; }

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

build_artifact() (
  cd "$archive"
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

  [[ -n "$sentry_build_token" ]] || fail 'Missing the GitHub Production SENTRY_AUTH_TOKEN.'
  REQUIRE_SOURCE_MAPS=true SENTRY_AUTH_TOKEN="$sentry_build_token" \
    vercel build --prod --non-interactive 2>&1 | awk '
      { print }
      /Successfully uploaded source maps to Sentry/ { uploaded=1 }
      END { if (!uploaded) { print "Sentry source-map upload was not confirmed" > "/dev/stderr"; exit 1 } }
    '
  local output=.vercel/output
  if [[ ! -s "$output/config.json" || ! -s "$output/static/index.html" ||
        ! -s "$output/functions/api/library.func/.vc-config.json" ||
        ! -s "$output/functions/api/subtitles.func/.vc-config.json" ]] ||
     ! cmp -s "$manifest" "$output/static/manifest.json"; then
    fail 'The prebuilt output is missing the site, Vercel Functions, or the approved manifest.'
  fi
)

deployment_is() {
  jq -e --arg id "$1" --arg project "$project" --arg sha "$sha" --arg version "$version" '
    .id == $id and .projectId == $project and .target == "production"
    and .meta.yomiruReleaseCommit == $sha and .meta.yomiruReleaseVersion == $version
  ' >/dev/null
}

public_manifest() { curl -fsS --max-time 15 "https://$site/manifest.json"; }

check_manifest() {
  public_manifest | python3 .github/scripts/release_yomiru.py check-manifest "$manifest"
}

check_release() {
  local base
  base="$(jq -er '.meta.yomiruReleaseCommit | strings | select(test("^[a-f0-9]{40}$"))' <<< "$1")" ||
    fail 'Cannot verify the source commit of the live deployment.'
  public_manifest | python3 .github/scripts/release_yomiru.py check-release "$base" "$sha" \
    --summary "$GITHUB_STEP_SUMMARY"
}

report_release() {
  printf 'Yomiru is live at https://%s/ (%s, Stremio add-on %s)\n' "$site" "$1" "$version" |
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
  for _ in {1..24}; do
    if [[ "$(live_deployment)" == "$id" ]] && check_manifest 2>/dev/null; then
      report_release "$id"
      return
    fi
    sleep 5
  done
  fail 'The release is not confirmed on the public domain. Inspect the deployment before retrying.'
}

verify_main
archive="$(mktemp -d "$RUNNER_TEMP/yomiru-web.XXXXXXXX")"
trap 'rm -rf -- "$archive"' EXIT
git archive --format=tar "$sha:web" | tar -xf - -C "$archive"
manifest="$archive/public/manifest.json"
version="$(jq -er 'select(.id == "community.yomiru.published") | .version | strings' "$manifest")"
current_id="$(live_deployment)" || fail 'Cannot verify the current Vercel production domain.'
current_release="$(live_release "$current_id")" || fail 'Cannot verify the live release metadata.'
if deployment_is "$current_id" <<< "$current_release"; then
  printf '## Release classification\n\nAlready deployed. This retry verifies the existing release.\n\n' \
    >> "$GITHUB_STEP_SUMMARY"
  verify_public_release "$current_id"
  exit 0
fi
check_release "$current_release"

# Use deployment metadata to find a prebuilt candidate on reruns, then verify its artifact type below.
deployments="$(vercel_json "/v6/deployments?teamId=$team&projectId=$project&target=production&limit=20&meta-yomiruReleaseCommit=$sha")" ||
  fail 'Cannot check for an existing deployment before submitting.'
id="$(jq -r --arg sha "$sha" --arg version "$version" '
  [.deployments[] | select(.meta.yomiruReleaseCommit == $sha and .meta.yomiruReleaseVersion == $version
     and .meta.yomiruBuildMode == "prebuilt"
     and (.readyState | IN("QUEUED", "INITIALIZING", "BUILDING", "READY")))]
    | first | .uid // ""
' <<< "$deployments")"
if [[ -z "$id" ]]; then
  build_artifact
  verify_main
  result="$(cd "$archive" && vercel deploy --prebuilt --prod --skip-domain --archive=tgz --yes --non-interactive \
    --meta "yomiruReleaseCommit=$sha" --meta "yomiruReleaseVersion=$version" --meta yomiruBuildMode=prebuilt)"
  id="$(jq -er 'select(.status == "ok") | .deployment.id' <<< "$result")"
fi
[[ "$id" =~ ^dpl_[A-Za-z0-9]+$ ]] || fail 'Vercel did not return a recognized deployment ID.'
printf 'Vercel deployment %s for %s\n' "$id" "$sha"

for _ in {1..45}; do
  deployment="$(vercel_json "/v13/deployments/$id?teamId=$team")" || fail 'Cannot read the staged deployment.'
  deployment_is "$id" <<< "$deployment" || fail 'The staged deployment does not match the approved release.'
  state="$(jq -r .readyState <<< "$deployment")"
  case "$state" in
    READY)
      jq -e '.prebuilt == true' <<< "$deployment" >/dev/null || fail 'The staged deployment is missing its prebuilt flag.'
      break ;;
    QUEUED|INITIALIZING|BUILDING) sleep 10 ;;
    ERROR|CANCELED) fail "Vercel build stopped in state $state." ;;
    *) fail 'Vercel returned an unknown build state.' ;;
  esac
done
[[ "$state" == READY ]] || fail 'Timed out waiting for the staged build.'

current_id="$(live_deployment)" || fail 'Cannot verify the current Vercel production domain.'
if [[ "$current_id" != "$id" ]]; then
  current_release="$(live_release "$current_id")" || fail 'Cannot verify the live release metadata.'
  check_release "$current_release"
  verify_main
  [[ "$(live_deployment)" == "$current_id" ]] || fail 'The live deployment changed before promotion.'
  vercel api "/v10/projects/$project/promote/$id?teamId=$team" --method POST >/dev/null
fi

verify_public_release "$id"
