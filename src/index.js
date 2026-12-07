/**
 * Entry points.
 *  - `handler`: resolver for the Jira project page (UI Kit).
 *  - the rest: Forge actions. The same actions are given to the Rovo agent
 *    and exposed as MCP tools through the rovo:mcp module, so Rovo, Claude,
 *    Cursor or any MCP client get exactly the same evidence as the UI.
 */
import Resolver from '@forge/resolver';
import { readiness, releaseNotes, listReleases, getDecisions, recordDecision, loadRelease, moveIssues } from './lib/service';
import { reportToText, VERDICT_LABEL, fmtKeys } from './lib/analyze';

// ---------- UI resolver ----------
const resolver = new Resolver();
const projectFromContext = (req) => req.context?.extension?.project?.key;

resolver.define('listReleases', async (req) => listReleases(projectFromContext(req)));
resolver.define('readiness', async (req) => readiness(projectFromContext(req), req.payload?.version));
resolver.define('releaseNotes', async (req) => releaseNotes(projectFromContext(req), req.payload?.version));
resolver.define('decisions', async (req) => getDecisions(projectFromContext(req), req.payload?.version));
resolver.define('recordDecision', async (req) =>
  recordDecision(projectFromContext(req), req.payload?.version, req.payload?.decision, req.payload?.reason)
);
resolver.define('moveIssues', async (req) =>
  moveIssues(projectFromContext(req), req.payload?.issueKeys, req.payload?.target, req.payload?.version)
);
export const handler = resolver.getDefinitions();

// ---------- Actions (Rovo agent + MCP tools) ----------
// Inputs arrive as top-level payload properties. When an agent is used inside
// a Jira project, the context may carry the project key, so it is optional.
const projectFrom = (payload) =>
  payload?.projectKey || payload?.context?.jira?.projectKey || payload?.context?.jira?.project?.key;

// Actions should answer with a helpful message instead of throwing, so the
// agent can explain what went wrong (unknown project, no versions, ...).
// ShipCall always reads Jira as the asking person (asUser). Forge needs that
// person to grant the app access once; until then asUser() fails with
// NEEDS_AUTHENTICATION_ERR, and we tell them exactly how to fix it instead of
// silently falling back to the app's own (broader) permissions.
const CONSENT_HELP =
  'ShipCall needs your one-time permission to read Jira as you. Open any Jira project, choose Apps > ShipCall in the sidebar, ' +
  'click "Allow access", then ask again. (ShipCall never uses broader app permissions to read issues on your behalf.)';
const safe = (fn) => async (payload) => {
  try {
    return await fn(payload);
  } catch (e) {
    if (e?.name === 'NEEDS_AUTHENTICATION_ERR' || /Authentication Required/i.test(e?.message || '')) return CONSENT_HELP;
    return `ShipCall could not finish: ${e.message}`;
  }
};

export const checkReleaseReadiness = safe(async (payload) => {
  const { projectKey, result } = await readiness(projectFrom(payload), payload?.version);
  return reportToText(result, projectKey);
});

export const listReleaseBlockers = safe(async (payload) => {
  const { projectKey, result } = await readiness(projectFrom(payload), payload?.version);
  const blockers = result.findings.filter((f) => f.severity === 'blocker');
  if (!blockers.length) return `${projectKey} ${result.version.name}: no blockers. Verdict ${VERDICT_LABEL[result.verdict]}.`;
  return [
    `${projectKey} ${result.version.name}: ${blockers.length} blocker(s).`,
    ...blockers.map((f) => `- ${f.title}. ${f.detail} Issues: ${fmtKeys(f.issues)}`),
  ].join('\n');
});

export const draftReleaseNotes = safe(async (payload) => {
  const { markdown } = await releaseNotes(projectFrom(payload), payload?.version);
  return markdown;
});

export const listProjectReleases = safe(async (payload) => {
  const { projectKey, versions } = await listReleases(projectFrom(payload));
  if (!versions.length) return `${projectKey} has no versions.`;
  return [
    `Versions in ${projectKey}:`,
    ...versions.map((v) => `- ${v.name}: ${v.released ? 'released' : 'unreleased'}${v.releaseDate ? `, release date ${v.releaseDate}` : ''}`),
  ].join('\n');
});

export const recordReleaseDecision = safe(async (payload) => {
  const { projectKey, entry } = await recordDecision(projectFrom(payload), payload?.version, payload?.decision, payload?.reason);
  return (
    `Recorded ${entry.decision.replace('_', '-')} for ${projectKey} ${entry.version}` +
    `${entry.by ? ` by ${entry.by.name}` : ''} at ${entry.at}. ` +
    `Evidence snapshot: verdict ${VERDICT_LABEL[entry.snapshot.verdict]}, score ${entry.snapshot.score}/100, ` +
    `${entry.snapshot.openIssues} open issue(s). Reason: ${entry.reason}`
  );
});

export const getReleaseDecisions = safe(async (payload) => {
  const projectKey = projectFrom(payload);
  // Normalise the project key/version through Jira so "pay" and "v2.4" work.
  let key = projectKey;
  let versionName = payload?.version;
  if (versionName) {
    const { project, version } = await loadRelease(projectKey, versionName);
    key = project.key;
    versionName = version.name;
  } else {
    key = (await listReleases(projectKey)).projectKey;
  }
  const list = await getDecisions(key, versionName);
  if (!list.length) return `No go/no-go decisions recorded for ${key}${versionName ? ` ${versionName}` : ''} yet.`;
  return [
    `Go/no-go decisions for ${key}${versionName ? ` ${versionName}` : ''} (newest first):`,
    ...list.slice(0, 10).map(
      (d) =>
        `- ${d.at.slice(0, 10)} ${d.version}: ${d.decision.replace('_', '-')} by ${d.by?.name || 'unknown'}. ` +
        `Reason: ${d.reason}. At that time: ${VERDICT_LABEL[d.snapshot.verdict]}, score ${d.snapshot.score}, ` +
        `${d.snapshot.openIssues} open; blockers: ${d.snapshot.findings.filter((f) => f.severity === 'blocker').map((f) => f.title).join('; ') || 'none'}`
    ),
  ].join('\n');
});

export const moveIssuesToVersion = safe(async (payload) => {
  const r = await moveIssues(projectFrom(payload), payload?.issueKeys, payload?.targetVersion, payload?.version);
  return (
    `${r.moved.length ? `Moved ${r.moved.join(', ')} from ${r.projectKey} ${r.from} to ${r.to}.` : 'Nothing was moved.'}` +
    `${r.skipped.length ? ` Skipped: ${r.skipped.join('; ')}.` : ''} Run check-release-readiness again to see the new verdict.`
  );
});
