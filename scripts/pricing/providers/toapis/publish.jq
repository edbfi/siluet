# SPDX-License-Identifier: AGPL-3.0-or-later
# Check the ToAPIs feed against the shape every reader decodes (toapis-feed.ts): one row per
# model and tier, with each model and tier written once in `tables` and named by index.

include "publish-validation";

def whole: type == "number" and floor == . and . >= 0;
def model_key: type == "string" and test("\\A[a-z0-9][a-z0-9._-]{0,63}\\z");

# A page's reported cache age and its receipt delay, together no older than the epoch.
def page_age($observed):
  type == "object" and keys == ["cacheAgeSeconds", "receiptDelaySeconds"]
  and (.receiptDelaySeconds | whole)
  and (.cacheAgeSeconds == null or (.cacheAgeSeconds | whole))
  and .receiptDelaySeconds + (.cacheAgeSeconds // 0) <= $observed;

def references:
  type == "object"
  and (keys == ["covered"] or (keys == ["covered", "usdEach"] and (.usdEach | positive_decimal)))
  and (.covered | whole and . <= 16);

def model($observed):
  type == "object"
  and (.source | type == "string" and test("\\A[a-z0-9][a-z0-9-]{0,63}\\z"))
  and ({cacheAgeSeconds, receiptDelaySeconds} | page_age($observed))
  and if .unit == "request" then
      keys == ["cacheAgeSeconds", "receiptDelaySeconds", "references", "source", "unit"]
      and (.references | references)
    elif .unit == "million-total-tokens" then
      keys == ["cacheAgeSeconds", "receiptDelaySeconds", "source", "unit"]
    else false end;

def tier:
  type == "object" and length <= 4
  and all(to_entries[]; (.key | test("\\A[a-z][a-z0-9_]{0,31}\\z"))
    and (.value | type == "string" and test("\\A[A-Za-z0-9.]{1,16}\\z")));

# A tier's identity: values match without regard to case.
def tier_name: to_entries | sort_by(.key) | map(.key + "=" + (.value | ascii_downcase)) | join("|");

# Approximate credits are the USD rate times 200, within 12 whole digits.
def priced_usd: positive_decimal and (split(".")[0] | tonumber) < 5000000000;

def row($models; $tiers):
  type == "object" and keys == ["model", "tier", "usd"]
  and (.model | whole and . < $models) and (.tier | whole and . < $tiers)
  and (.usd | priced_usd);

read_feed(16384)
| if type == "object"
  and keys == ["conversion", "creditsPerUsd", "gaps", "models", "observedAt", "provider", "rows", "tables"]
  and .provider == "toapis" and .creditsPerUsd == "200" and (.observedAt | timestamp)
  and ((.observedAt | fromdateiso8601) as $observed
    | (.conversion | page_age($observed))
    and (.models | type == "object" and length <= 64
      and has("doubao-seedream-5-5") and has("seedance-2-5")
      and all(to_entries[]; (.key | model_key) and (.value | model($observed)))))
  and (.gaps | type == "object" and length <= 64
    and all(to_entries[]; (.key | model_key) and (.value == "unavailable" or .value == "changed")))
  and ((.gaps | keys) - (.models | keys) == (.gaps | keys))
  and (.tables | type == "object" and keys == ["model", "tier"]
    and (.model | type == "array") and (.tier | type == "array" and all(.[]; tier)))
  # Each model with rows is described once, and each table entry is written once.
  and ((.tables.model | sort) == (.models | keys))
  and ((.tables.tier | unique | length) == (.tables.tier | length))
  and (.rows | type == "array" and length <= 512)
  and (.tables as $tables
    | all(.rows[]; row($tables.model | length; $tables.tier | length))
    and ([.rows[].model] | unique | length) == ($tables.model | length)
    and ([.rows[].tier] | unique | length) == ($tables.tier | length)
    # One rate per model and tier, and every tier of a model names the same parameters.
    and ([.rows[] | "\(.model) \($tables.tier[.tier] | tier_name)"] | (unique | length) == length)
    and ([.rows[] | [.model, ($tables.tier[.tier] | keys)]] | unique | map(.[0])
      | (unique | length) == length))
then .
else error("Invalid ToAPIs pricing feed handoff")
end
