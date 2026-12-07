---
title: ShipCall
---
# ShipCall: release go/no-go for Jira

ShipCall tells a software team whether a Jira release can ship. It gives a GO, GO WITH CAUTION or NO-GO verdict, names the issue behind every reason, lays out a path to GO, drafts release notes, and keeps a log of decisions. You can use it on a Jira project page, through the Rovo agent "Release Captain", or as an MCP server.

- Source code: <https://github.com/Nughair/shipcall>
- [Privacy policy](privacy.html)
- Support: open an issue at <https://github.com/Nughair/shipcall/issues>, or email herufahrur3-c3m30m@mail.grokbot.com

## Getting started
1. Install ShipCall in Jira.
2. Open a project, then choose **Apps → ShipCall** in the sidebar. The first time, click **Allow access** so ShipCall can read Jira with your permissions.
3. Pick a version (Releases). The project needs at least one version with issues in Fix Version.
4. Optional: open Rovo Chat → Agents → **Release Captain**, or connect an MCP client to `https://mcp.atlassian.com/forge/ed2adfcb-eb12-43ff-adb2-90624edb9675` once a site admin has enabled the app's tools.
