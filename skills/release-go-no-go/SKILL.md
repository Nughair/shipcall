---
name: release-go-no-go
description: Decide whether a Jira release (fix version) is ready to ship, using the ShipCall MCP tools. Use when someone asks "can we ship X?", "what's blocking the release?", wants release notes, or asks why a past release shipped or was delayed.
---

# Release go/no-go with ShipCall

ShipCall is a Forge app for Jira. Its MCP server is at `https://mcp.atlassian.com/forge/<appId>`
once a site admin turns on external MCP access for the app (Atlassian Administration > Apps > Sites >
your site > Connected apps > ShipCall).

## Tools

| Tool | Use it for |
| --- | --- |
| `list-project-releases` | See the versions of a project and their dates |
| `check-release-readiness` | The verdict (GO / GO WITH CAUTION / NO-GO), score and every finding with issue keys |
| `list-release-blockers` | Only the things that stop the release |
| `draft-release-notes` | Markdown release notes from finished issues |
| `record-release-decision` | Save the team's call (GO, NO_GO, DELAY) with a reason and an evidence snapshot |
| `get-release-decisions` | Read past calls and why they were made |
| `move-issues-to-version` | Descope: move agreed issues out of the release (default: into the next unreleased version) |

All tools take `projectKey`. `version` is optional for read tools (the next unreleased version is used).

## How to work

1. If you do not know the project key, ask, or call `list-project-releases` with the name the user gave.
2. Call `check-release-readiness` before giving any opinion. Never guess readiness from memory.
3. Answer in this order: verdict, blockers (with issue keys), warnings, and what would make it a GO.
4. Call out **hidden blockers** explicitly: issues outside the release that block work inside it.
   They do not show up on Jira's release page, which is why they get missed.
5. Walk the user through the **Path to GO** steps returned by `check-release-readiness`.
   If they agree to descope specific issues, call `move-issues-to-version` with exactly those keys,
   then call `check-release-readiness` again and report how the verdict changed.
6. Only call `record-release-decision` when a human has clearly made the call and given a reason.
   Read the recorded decision back to them.
7. For "why did we ship with X open?", call `get-release-decisions` and quote the recorded reason
   and the evidence snapshot from that day.

## What the checks mean

- **High-priority bugs open** (blocker): open Bugs at High, Highest, Critical or Blocker priority.
- **Hidden blockers** (blocker): release issue "is blocked by" an unfinished issue not in the release.
- **Blocking chains inside the release** (warning).
- **Not started** (warning, or blocker when the release is due within 2 days).
- **Stale in progress** (warning): no update for 5+ days.
- **Unassigned** (warning).
- **Done with open sub-tasks** (warning).
- **Late scope** (warning): added to the version in the last 7 days and still open.
- **Overdue** (warning): release date passed, still unreleased.
