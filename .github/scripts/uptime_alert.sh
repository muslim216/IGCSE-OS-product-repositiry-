#!/usr/bin/env bash
# Opens, comments on and closes the uptime issues (T-071). Called by
# .github/workflows/uptime.yml with STATE, ERRORS, DETAIL, OWNER and RUN_URL
# from uptime_check.py; GH_TOKEN and GH_REPO let `gh` act on this repository.
# OVERRIDE is set on a manual run against another address: that run may raise
# an alert (it is how the alert is tested) but never clears one, or a test
# against a working address would close a real outage.
set -euo pipefail

# No answer from the check at all (it crashed or was killed) is an outage too.
STATE="${STATE:-down}"
ERRORS="${ERRORS:--1}"
DETAIL="${DETAIL:-the check itself failed}"
OVERRIDE="${OVERRIDE:-}"

now="$(date -u '+%d %b %H:%M UTC')"

# Opens an issue with its label, or without it if that fails (the label may
# not exist if creating it failed): a lost alert is worse than an unlabelled one.
raise_issue() {
  local label="$1" title="$2" body="$3"
  gh issue create --label "$label" --title "$title" --body "$body" >/dev/null \
    || gh issue create --title "$title" --body "$body" >/dev/null
}

open_issue() {
  local label="$1"
  # A failed lookup reads as "none open": a duplicate alert beats a lost one.
  gh issue list --label "$label" --state open --limit 1 --json number --jq '.[0].number // empty' || true
}

# --force makes these idempotent: created the first time, left as they are after.
gh label create avora-down --color B60205 --force \
  --description "Uptime check: the live app is down or degraded" >/dev/null || true
gh label create avora-errors --color D93F0B --force \
  --description "Uptime check: the live app served server errors" >/dev/null || true

# --- Down or degraded -------------------------------------------------------
down="$(open_issue avora-down)"
if [[ "$STATE" = "up" ]]; then
  if [[ -n "$down" && -z "$OVERRIDE" ]]; then
    gh issue comment "$down" --body "Back up at ${now}. [This check](${RUN_URL})."
    gh issue close "$down" >/dev/null
    echo "cleared avora-down #${down}"
  fi
else
  if [[ -z "$down" ]]; then
    if [[ "$STATE" = "down" ]]; then
      title="Avora is down"
      what="The live app did not answer its health check, even after retrying for about three minutes."
    else
      title="Avora is up but not working properly"
      what="The app answers, but its readiness check says part of it is failing."
    fi
    raise_issue avora-down "$title" "@${OWNER} ${what}

- **When:** ${now}
- **What failed:** \`${DETAIL}\`
- **Check:** ${RUN_URL}

What to do: open Render (service igcse-os-api) and look at Events and Logs. If a deploy just failed, roll back to the last good one. This issue closes by itself when the app is back."
    echo "raised avora-down: ${DETAIL}"
  fi
fi

# --- Server errors while up ------------------------------------------------
# -1 means the count is unknown (the app is down, or an older build without
# it): leave any open issue alone rather than guess either way.
errs="$(open_issue avora-errors)"
if [[ "$ERRORS" =~ ^[0-9]+$ ]]; then
  if [[ "$ERRORS" -gt 0 ]] && [[ -z "$errs" ]]; then
    raise_issue avora-errors \
      "Avora served ${ERRORS} server error(s) in the last 15 minutes" \
      "@${OWNER} The app is up, but something failed for someone.

- **When:** ${now}
- **Errors in the last 15 minutes:** ${ERRORS}
- **Check:** ${RUN_URL}

What to do: in Render's logs for igcse-os-api, search for \`unhandled error\` around this time. Each line names the page and has a request id. This issue closes by itself after 15 minutes with no errors."
    echo "raised avora-errors: ${ERRORS}"
  elif [[ "$ERRORS" -eq 0 ]] && [[ -n "$errs" ]] && [[ -z "$OVERRIDE" ]]; then
    gh issue comment "$errs" --body "No server errors for 15 minutes, as of ${now}."
    gh issue close "$errs" >/dev/null
    echo "cleared avora-errors #${errs}"
  fi
fi

echo "state=${STATE} errors=${ERRORS}"
