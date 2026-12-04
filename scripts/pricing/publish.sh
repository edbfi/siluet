#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
# Runs on the Ubuntu Actions runners; local runs need GNU date and bash 4 or later.
set -euo pipefail
export LC_ALL=C GIT_TERMINAL_PROMPT=0

fail() {
  printf '%s\n' "$1" >&2
  exit 1
}

# Select fixed destinations independently of the candidate data.
provider=${1:-}
case "$#:$provider" in
  2:poyo)
    data_ref=refs/heads/pricing-data
    label=PoYo
    feed_name=poyo.json
    feed_limit=65536
    ;;
  1:toapis)
    data_ref=refs/heads/pricing-data-toapis
    label=ToAPIs
    feed_name=toapis.json
    feed_limit=16384
    ;;
  *) fail "Usage: publish.sh poyo LICENSE.poyo < handoff.json | publish.sh toapis < toapis.json" ;;
esac

script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
# Feeds stay in files so no feed passes through argv or the environment.
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT

# Record the outcome as a run annotation and a summary line.
report() {
  printf '::notice title=%s::%s\n' "$1" "$2"
  if [[ -n ${GITHUB_STEP_SUMMARY:-} ]]; then
    printf -- '- %s\n' "$2" >>"$GITHUB_STEP_SUMMARY"
  fi
}

skip() {
  report "Pricing not published" "$1"
  exit 0
}

# Write the canonical compact JSON and its trailing LF. Reject input over the byte limit, and
# output whose published blob (LF included) would exceed it. LC_ALL=C makes ${#feed} a byte count.
canonical_feed() {
  local filter=$1 limit=$2 feed
  feed=$(head -c "$((limit + 1))" | jq -RsceS -L "$script_dir" -f "$script_dir/$filter")
  ((${#feed} + 1 <= limit)) || fail "The pricing feed exceeds the size limit."
  printf '%s\n' "$feed"
}

# The PoYo price basis: the same canonical form, checked by the basis rule.
canonical_basis() {
  local feed
  feed=$(head -c "$((32768 + 1))" | jq -RsceS -L "$script_dir" '
    include "publish-validation";
    read_feed(32768)
    | if basis then . else error("Invalid PoYo price basis handoff") end')
  ((${#feed} + 1 <= 32768)) || fail "The price basis exceeds the size limit."
  printf '%s\n' "$feed"
}

field() {
  jq -r --arg field "$1" '.[$field]' "$2"
}

# The SHA-256 of a canonical file without its trailing LF, as the basis records it.
sha256_body() {
  local body
  body=$(<"$1")
  printf '%s' "$body" | sha256sum | cut -d' ' -f1
}

# Construct the exact data-only tree, pricing/v1/<feed> with the PoYo license and price basis
# beside the PoYo feed, without checking out the branch.
# https://git-scm.com/docs/git-mktree
build_tree() {
  local feed=$1 license=${2:-} basis=${3:-} v1_tree pricing_tree
  v1_tree=$({
    if [[ -n $license ]]; then
      printf '100644 blob %s\tLICENSE.poyo\n' "$license"
    fi
    printf '100644 blob %s\t%s\n' "$feed" "$feed_name"
    if [[ -n $basis ]]; then
      printf '100644 blob %s\tpoyo-basis.json\n' "$basis"
    fi
  } | git mktree) || return
  pricing_tree=$(printf '040000 tree %s\tv1\n' "$v1_tree" | git mktree) || return
  printf '040000 tree %s\tpricing\n' "$pricing_tree" | git mktree
}

now=$(date -u '+%Y-%m-%dT%H:%M:%SZ')
now_seconds=$(date -u -d "$now" '+%s')

if [[ $provider == poyo ]]; then
  # The collector hands off {feed, basis} in one environment string, which Linux caps at
  # 128 KiB, so 120 KiB leaves room for the variable name. Split it, then check each member.
  head -c "$((122880 + 1))" >"$work/handoff.json"
  (($(wc -c <"$work/handoff.json") <= 122880)) || fail "The pricing handoff exceeds the size limit."
  jq -se 'length == 1 and (.[0] | type == "object" and keys == ["basis", "feed"])' \
    "$work/handoff.json" >/dev/null 2>&1 || fail "Invalid PoYo pricing handoff"
  jq -c '.feed' "$work/handoff.json" |
    canonical_feed providers/poyo/publish.jq "$feed_limit" >"$work/candidate.json"
  jq -c '.basis' "$work/handoff.json" | canonical_basis >"$work/basis.json"
  [[ $(field revision "$work/basis.json") == "$(field revision "$work/candidate.json")" ]] ||
    fail "The PoYo price basis names another revision."
  # publish.jq accepts only feeds that decode unchanged, so this is the reader's digest.
  [[ $(field feedSha256 "$work/basis.json") == "$(sha256_body "$work/candidate.json")" ]] ||
    fail "The PoYo price basis does not match the feed."
  source_date=$(field sourceDate "$work/candidate.json")
  confirmed_at=$(field confirmedAt "$work/candidate.json")
  license_blob=$(git hash-object --no-filters -w -- "$2")
else
  canonical_feed providers/toapis/publish.jq "$feed_limit" >"$work/candidate.json"
  source_date=$(field observedAt "$work/candidate.json")
  license_blob=''
fi
[[ "$source_date" > "$now" ]] && fail "The pricing candidate source date is in the future."

# The branch holds nothing yet, or exactly the files this publisher writes. Anything else, such
# as a feed in another format, stops the run until the branch is emptied.
parents=()
old_feed=''
old_basis=''
old_license=''
if git ls-remote --exit-code --refs origin "$data_ref" >/dev/null; then
  git fetch --no-tags --depth=1 origin "$data_ref"
  parent=$(git rev-parse FETCH_HEAD)
  parents=(-p "$parent")
  empty_tree=$(git mktree </dev/null)
  if [[ $(git rev-parse "$parent^{tree}") != "$empty_tree" ]]; then
    old_feed=$(git rev-parse --verify --quiet "$parent:pricing/v1/$feed_name" || true)
    if [[ $provider == poyo ]]; then
      old_license=$(git rev-parse --verify --quiet "$parent:pricing/v1/LICENSE.poyo" || true)
      old_basis=$(git rev-parse --verify --quiet "$parent:pricing/v1/poyo-basis.json" || true)
      [[ -n $old_license && -n $old_basis ]] || fail "Unexpected contents in the $data_ref branch."
    fi
    [[ -n $old_feed &&
      $(git rev-parse "$parent^{tree}") == "$(build_tree "$old_feed" "$old_license" "$old_basis")" ]] ||
      fail "Unexpected contents in the $data_ref branch."
    git cat-file blob "$old_feed" |
      canonical_feed "providers/$provider/publish.jq" "$feed_limit" >"$work/previous.json"
    if [[ -n $old_basis ]]; then
      git cat-file blob "$old_basis" | canonical_basis >"$work/previous-basis.json"
    fi
  fi
else
  [[ $? == 2 ]] || fail "Could not determine whether the $data_ref branch exists."
fi

if [[ $provider == poyo && -n $old_feed ]]; then
  # Readers refuse a revision that loses or changes a rate. At the same revision, while the
  # published basis pairs with the published feed, keep each published rate that
  # - its basis binds and the candidate dropped (main no longer derives it), with its digest, or
  # - neither basis binds and the candidate only extends: the same kind, every leaf kept with its
  #   value, keys only added (h3-max's 1080p waits for the next revision).
  # Anything else still fails order.jq.
  carried=$(jq -c --slurpfile old "$work/previous.json" \
    --slurpfile old_basis "$work/previous-basis.json" --slurpfile basis "$work/basis.json" \
    --arg old_sha "$(sha256_body "$work/previous.json")" '
    def extends($old):
      . as $new
      | .kind == $old.kind and . != $old
        and ($old | [paths(scalars)] | all(. as $path
          | (try ($new | getpath($path)) catch null) == ($old | getpath($path))));
    if .revision == $old[0].revision and $old_basis[0].revision == .revision
      and $old_basis[0].feedSha256 == $old_sha then
      .rates as $rates | $old[0].rates as $published
      | $old_basis[0].digests as $bound | $basis[0].digests as $digests
      | {
          dropped: [$bound | keys[]
            | select(. as $key | ($rates | has($key) | not) and ($published | has($key)))],
          extended: [$published | keys[]
            | select(. as $key | ($bound | has($key) | not) and ($digests | has($key) | not)
              and ($rates | has($key)) and ($rates[$key] | extends($published[$key])))]
        }
    else {dropped: [], extended: []} end' "$work/candidate.json")
  keys=$(jq -c '.dropped + .extended' <<<"$carried")
  if [[ $keys != '[]' ]]; then
    # Both carries merge before the one feed digest the basis records.
    jq -c --slurpfile old "$work/previous.json" --argjson keys "$keys" \
      '.rates += ($old[0].rates | with_entries(select(.key as $key | $keys | index($key))))' \
      "$work/candidate.json" | canonical_feed providers/poyo/publish.jq "$feed_limit" >"$work/merged.json"
    mv "$work/merged.json" "$work/candidate.json"
    jq -c --slurpfile old_basis "$work/previous-basis.json" --argjson carried "$carried" \
      --arg sha "$(sha256_body "$work/candidate.json")" '
      .digests += ($old_basis[0].digests
        | with_entries(select(.key as $key | $carried.dropped | index($key))))
      | .feedSha256 = $sha' "$work/basis.json" | canonical_basis >"$work/merged.json"
    mv "$work/merged.json" "$work/basis.json"
    report "Pricing carried" "PoYo rates kept at the same revision: $(jq -r 'join(", ")' <<<"$keys")."
  fi
fi

if [[ $provider == poyo ]]; then
  # A rerun of the same collection publishes nothing. Both files must be unchanged.
  if [[ -n $old_feed && $license_blob == "$old_license" ]] &&
    cmp -s "$work/candidate.json" "$work/previous.json" &&
    cmp -s "$work/basis.json" "$work/previous-basis.json"; then
    skip "PoYo pricing is unchanged."
  fi
  # Only this run's history check mints a confirmation, so it must be current.
  confirmed_seconds=$(date -u -d "$confirmed_at" '+%s')
  ((confirmed_seconds <= now_seconds)) || fail "The PoYo confirmation is in the future."
  ((confirmed_seconds + 30 * 86400 > now_seconds)) || fail "The PoYo confirmation has expired."
  ((now_seconds - confirmed_seconds <= 3600)) ||
    fail "The PoYo confirmation is more than one hour older than the publisher's clock."
  if [[ -n $old_feed ]]; then
    license_state=same
    [[ $license_blob == "$old_license" ]] || license_state=changed
    update=$(jq -r --slurpfile previous "$work/previous.json" --arg license "$license_state" \
      -f "$script_dir/providers/poyo/order.jq" "$work/candidate.json") ||
      fail "PoYo pricing ordering validation failed."
    # The feed digest follows confirmedAt, so only the revision and rate digests count here.
    basis_changed=true
    if jq -ne --slurpfile new "$work/basis.json" --slurpfile old "$work/previous-basis.json" \
      '($new[0] | del(.feedSha256)) == ($old[0] | del(.feedSha256))' >/dev/null; then
      basis_changed=false
    fi
    # Publish at most one confirmation-only update per UTC day.
    if [[ $update == confirmation && $basis_changed == false &&
      ${confirmed_at:0:10} == "$(field confirmedAt "$work/previous.json" | cut -c1-10)" ]]; then
      skip "PoYo pricing was already confirmed today."
    fi
  fi
  feed_blob=$(git hash-object -w -- "$work/candidate.json")
  basis_blob=$(git hash-object -w -- "$work/basis.json")
  revision=$(field revision "$work/candidate.json")
  outcome="PoYo pricing published: revision ${revision:0:12}, source $source_date, confirmed $confirmed_at."
else
  previous="$work/previous.json"
  [[ -n $old_feed ]] || : >"$previous"
  jq -en --slurpfile candidate "$work/candidate.json" --slurpfile previous "$previous" \
    --arg now "$now" -f "$script_dir/providers/toapis/freshness.jq" >/dev/null ||
    fail "ToAPIs source freshness validation failed."
  if [[ -n $old_feed ]]; then
    cmp -s "$work/candidate.json" "$previous" && skip "ToAPIs pricing is unchanged."
    old_date=$(field observedAt "$previous")
    [[ "$source_date" > "$old_date" ]] ||
      fail "The ToAPIs candidate does not have a newer observation."
    [[ ${source_date:0:10} == "${old_date:0:10}" ]] && skip "ToAPIs pricing was already published today."
  fi
  feed_blob=$(git hash-object -w -- "$work/candidate.json")
  basis_blob=''
  outcome="ToAPIs pricing published: observed $source_date."
fi

# https://git-scm.com/docs/git-commit-tree
# The feed and its basis land in this one commit, or neither does.
tree=$(build_tree "$feed_blob" "$license_blob" "$basis_blob")
export GIT_AUTHOR_NAME='github-actions[bot]' GIT_COMMITTER_NAME='github-actions[bot]'
export GIT_AUTHOR_EMAIL='41898282+github-actions[bot]@users.noreply.github.com'
export GIT_COMMITTER_EMAIL="$GIT_AUTHOR_EMAIL"
commit=$(git -c commit.gpgSign=false commit-tree "$tree" "${parents[@]}" \
  -m "chore(pricing): publish $label feed" \
  -m "Signed-off-by: $GIT_AUTHOR_NAME <$GIT_AUTHOR_EMAIL>")

# A normal push rejects a concurrently advanced branch or competing bootstrap.
# https://git-scm.com/docs/git-push#_note_about_fast_forwards
if [[ -n ${PRICING_PUSH_TOKEN:-} ]]; then
  auth=$(printf 'x-access-token:%s' "$PRICING_PUSH_TOKEN" | base64 -w0)
  printf '::add-mask::%s\n' "$auth"
  PRICING_AUTH_HEADER="Authorization: Basic $auth" \
    git --config-env=http.https://github.com/.extraheader=PRICING_AUTH_HEADER \
      push origin "$commit:$data_ref"
else
  git push origin "$commit:$data_ref"
fi
report "Pricing published" "$outcome"
