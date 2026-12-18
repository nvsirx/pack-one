# Pack One

Ask who, where and what — Pack One builds a new starter's first-week context pack from the Teamwork Graph.

Pack One Guide is a Rovo agent built on Atlassian Forge for Codegeist 2026 (Apps for Business Teams). Ask it to "Create an onboarding pack for Team Atlas" — or name the new starter — and it returns a Context Pack: who to meet, where work lives (linked Jira and Confluence spaces), what the team is doing now, the goals that matter, anything honestly not found, and a first-week checklist built only from the pack.

## How it works
One `rovo:agent` plus one GET action. The backend uses curated Teamwork Graph queries only (no raw Cypher) and returns a pre-formatted markdown pack. Nothing is invented: empty sections say so honestly.

## Judge setup
Install Pack One on a Jira + Confluence site with Rovo and approve the read-only scopes. Open Rovo Chat, choose **Pack One Guide**, and ask: "Create an onboarding pack for my team".

If sections come back empty, that is the data, not a bug: seeded demo teams start with no linked spaces. Link a Jira Software space and a Confluence space on the team's profile (Team links), create 2–3 fresh issues in that Jira space, wait a few minutes for the graph to index, and ask again. Jira Product Discovery spaces hold ideas, not work items, so use a Software space for the current-work section.

## Privacy
See [PRIVACY.md](PRIVACY.md). Pack One stores no personal data.
