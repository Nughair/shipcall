# ShipCall — release go/no-go for Jira, for people and AI agents

**Can we ship 2.4 on Thursday?** Today that question means opening the release page, clicking through
a dozen issues, checking links one by one, and asking around in chat. And the most dangerous thing
is invisible: an issue in the release that is blocked by work *outside* the release never shows up
on Jira's release page.

ShipCall answers the question in one place, with evidence:

- **A verdict**: GO, GO WITH CAUTION or NO-GO, plus a readiness score.
- **Every reason, with issue keys**: open high-priority bugs, hidden blockers outside the release,
  unstarted / stale / unassigned work, "Done" stories with open sub-tasks, late scope additions,
  overdue dates.
- **A path to GO**: concrete next steps, blockers first, with one-click *descope* (move issues to the next version) where that is the sensible fix.
- **Draft release notes** from finished work only.
- **A decision log**: when the team makes the call, ShipCall saves the decision, the reason, who made
  it, and a snapshot of the evidence that day. Three weeks later, "why did we ship with PAY-41 open?"
  has an answer. Next time anyone opens the release, ShipCall shows **what changed since that decision**
  (verdict then vs now, findings resolved, findings new).

The same engine is available in three places:

| Surface | What it is |
| --- | --- |
| Jira project page | `jira:projectPage` UI Kit app: verdict, findings, issues, release notes, decision log |
| Rovo agent | **Release Captain** (`rovo:agent`) uses ShipCall's actions to answer in Rovo Chat |
| MCP server | `rovo:mcp` exposes the 7 actions as MCP tools for Rovo Studio agents and for third-party clients (Claude, Cursor, ...) |
| Rovo skill | `rovo:skill` packages `skills/release-go-no-go/SKILL.md` with its tool dependencies; `app.rovo` metadata (tag `shipcall`) for discovery |

**Permission-aware by design.** Every Jira read runs as the asking person (`asUser()`), on every surface.
The first time someone uses ShipCall, they click **Allow access** once in Jira. If an agent or MCP client calls
before that, ShipCall answers with exactly how to grant access. It never falls back to the app's broader permissions.

There is no LLM call inside ShipCall. The checks are deterministic and run on live Jira data with the
current user's permissions (`asUser()`), so an agent can cite them instead of guessing.

## MCP tools

| Tool | Verb | Purpose |
| --- | --- | --- |
| `check-release-readiness` | GET | Verdict, score, findings with issue keys |
| `list-release-blockers` | GET | Only the blockers |
| `draft-release-notes` | GET | Markdown notes grouped into features, improvements, bug fixes |
| `list-project-releases` | GET | Versions, dates, released or not |
| `record-release-decision` | CREATE | Save GO / NO_GO / DELAY + reason + evidence snapshot |
| `get-release-decisions` | GET | Past decisions, newest first |
| `move-issues-to-version` | UPDATE | Descope agreed issues to another version (default: next unreleased) |

A ready-made agent skill for third-party agents is in [`skills/release-go-no-go/SKILL.md`](skills/release-go-no-go/SKILL.md).
Drop it into your agent's skills folder and point the agent at the ShipCall MCP endpoint.

### Connect an external MCP client

1. Install ShipCall on your site (link below).
2. Atlassian Administration > Apps > Sites > your site > Connected apps > ShipCall: turn on the tools.
3. Add `https://mcp.atlassian.com/forge/<appId>` as a remote MCP server in your client and approve the OAuth screen.

## Checks

| Check | Severity |
| --- | --- |
| Open Bug at High / Highest / Critical / Blocker priority | Blocker |
| Release issue "is blocked by" an unfinished issue **not in the release** (hidden blocker) | Blocker |
| Blocking chain inside the release | Warning |
| Not started | Warning (Blocker if the release is due within 2 days) |
| In progress, no update for 5+ days | Warning |
| Open and unassigned | Warning |
| Done, but sub-tasks still open | Warning |
| Added to the version in the last 7 days (from the changelog) and still open | Warning |
| Release date passed, still unreleased | Warning |
| No release date | Info |

Verdict: any blocker = NO-GO, only warnings = GO WITH CAUTION, nothing = GO.
Score: 100 − 25 per blocker − 8 per warning. Releases with more than 300 issues are checked on the first 300 and the result says so.

## Install (judges / testers)

- **Installation link:** _see the Devpost submission_ (Forge distribution link for Jira).
- After installing: open any Jira project > **Apps** in the sidebar > **ShipCall**. The project needs at least one version with issues in its Fix Version field.
- Rovo: open Rovo Chat > agents > **Release Captain**, and ask "Are we ready to ship the next release of PAY?"
- Want sample data? Run `scripts/seed-demo.mjs` (below) to create a "Payments App" project with a realistic 2.4.0 release.

## Develop

```bash
npm install
npm test                      # unit tests for the analysis engine
forge register                # once, creates your own app id
forge deploy -e development
forge install -e development --site <your-site>.atlassian.net --product jira
```

Seed demo data:

```bash
JIRA_SITE=https://<site>.atlassian.net JIRA_EMAIL=<you> JIRA_API_TOKEN=<token> node scripts/seed-demo.mjs PAY
```

## Scopes

`read:jira-work`, `write:jira-work` (only for the descope action, as the current user), `read:jira-user` (who recorded a decision), `storage:app` (decision log).
Data stays in Atlassian (Forge storage); there is no external egress. The app is eligible for **Runs on Atlassian**.

## License

MIT
