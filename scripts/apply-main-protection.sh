#!/usr/bin/env bash
# Apply main branch protection rulesets (requires GitHub Pro on private repos, or a public repo on GitHub Free).
set -euo pipefail
REPO="sayanpramanik2012/MCP-Device-Controller"

echo "Creating Ruleset 1: Protect main (PR + CODEOWNERS + verify CI check)..."
gh api --method POST "repos/${REPO}/rulesets" --input - <<'JSON'
{
  "name": "Protect main (PR + verify)",
  "target": "branch",
  "enforcement": "active",
  "conditions": {
    "ref_name": {
      "include": ["refs/heads/main"],
      "exclude": []
    }
  },
  "bypass_actors": [
    {
      "actor_id": 5,
      "actor_type": "RepositoryRole",
      "bypass_mode": "always"
    }
  ],
  "rules": [
    {
      "type": "pull_request",
      "parameters": {
        "required_approving_review_count": 1,
        "dismiss_stale_reviews_on_push": true,
        "require_code_owner_review": true,
        "require_last_push_approval": false,
        "required_review_thread_resolution": true
      }
    },
    {
      "type": "required_status_checks",
      "parameters": {
        "strict_required_status_checks_policy": true,
        "required_status_checks": [
          { "context": "verify" }
        ]
      }
    }
  ]
}
JSON

echo "Creating Ruleset 2: Block force push & deletion on main (no bypass)..."
gh api --method POST "repos/${REPO}/rulesets" --input - <<'JSON'
{
  "name": "Block force push and deletion on main",
  "target": "branch",
  "enforcement": "active",
  "conditions": {
    "ref_name": {
      "include": ["refs/heads/main"],
      "exclude": []
    }
  },
  "bypass_actors": [],
  "rules": [
    { "type": "non_fast_forward" },
    { "type": "deletion" }
  ]
}
JSON

echo "Done."
