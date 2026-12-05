# SPDX-License-Identifier: AGPL-3.0-or-later

# When each page was observed, keyed by conversion URL or model ID.
def effective_observations:
  (.observedAt | fromdateiso8601) as $observed
  | {"https://toapis.com/pricing": .conversion} + .models
  | map_values($observed - .receiptDelaySeconds - (.cacheAgeSeconds // 0));

# The publisher passes each feed as a file, so both arrive slurped. A model absent from either
# feed is a gap, not a rollback.
$candidate[0] as $candidate
| $previous[0] as $previous
| ($candidate | effective_observations) as $current
| if ([$current[]] | min) + (30 * 86400) <= ($now | fromdateiso8601) then
    error("The ToAPIs candidate has expired source evidence.")
  elif $previous != null then
    ($previous | effective_observations) as $prior
    | if any($prior | keys[]; $current[.] != null and $current[.] < $prior[.]) then
        error("The ToAPIs candidate would roll back a source observation (rollback).")
      else true end
  else true end
