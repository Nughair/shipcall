/**
 * Glue between Jira, the analysis, and storage. Used by both the UI resolver
 * and the Rovo/MCP actions, so every surface gives the same answer.
 */
import { kvs } from '@forge/kvs';
import { getProject, getVersions, pickVersion, getVersionIssues, getMyself, slimIssues, moveIssueVersion, MAX_ISSUES } from './jira';
import { analyzeRelease, buildReleaseNotes, diffSinceDecision } from './analyze';

export async function loadRelease(projectKeyOrName, versionName) {
  const project = await getProject(projectKeyOrName);
  const versions = await getVersions(project.key);
  const version = pickVersion(versions, versionName);
  if (!version) {
    const names = versions.filter((v) => !v.archived).map((v) => v.name);
    throw new Error(
      versionName
        ? `No version "${versionName}" in ${project.key}. Versions: ${names.join(', ') || 'none'}.`
        : `${project.key} has no unreleased versions. Versions: ${names.join(', ') || 'none'}.`
    );
  }
  const issues = await getVersionIssues(project.key, version.id);
  return { project, version, issues, versions };
}

export async function readiness(projectKeyOrName, versionName) {
  const { project, version, issues } = await loadRelease(projectKeyOrName, versionName);
  const result = analyzeRelease(version, issues);
  // We read at most MAX_ISSUES issues per release; say so instead of pretending.
  result.truncated = issues.length >= MAX_ISSUES;
  // Compare with the latest recorded decision for this version, if any.
  const [last] = await getDecisions(project.key, version.name);
  result.sinceDecision = diffSinceDecision(last, result);
  return { projectKey: project.key, projectName: project.name, result, issues: slimIssues(issues) };
}

export async function releaseNotes(projectKeyOrName, versionName) {
  const { project, version, issues } = await loadRelease(projectKeyOrName, versionName);
  return { projectKey: project.key, version: version.name, markdown: buildReleaseNotes(version, issues, project.key) };
}

export async function listReleases(projectKeyOrName) {
  const project = await getProject(projectKeyOrName);
  const versions = await getVersions(project.key);
  return {
    projectKey: project.key,
    versions: versions
      .filter((v) => !v.archived)
      .map((v) => ({ id: v.id, name: v.name, releaseDate: v.releaseDate || null, released: Boolean(v.released) })),
  };
}

// ---- Decision log -------------------------------------------------------
// The call a team makes ("we ship 2.4 with PAY-12 open because...") is the
// thing people forget first. We keep the decision together with a snapshot
// of the evidence at that moment, per project, in Forge storage.

const DECISIONS_LIMIT = 50;
const decisionsKey = (projectKey) => `decisions:${projectKey}`;
export const DECISIONS = ['GO', 'NO_GO', 'DELAY'];

export async function getDecisions(projectKey, versionName) {
  const all = (await kvs.get(decisionsKey(projectKey))) || [];
  const w = (versionName || '').toLowerCase();
  return w ? all.filter((d) => d.version.toLowerCase() === w) : all;
}

export async function recordDecision(projectKeyOrName, versionName, decision, reason) {
  const d = String(decision || '').toUpperCase().replace(/[\s-]+/g, '_');
  if (!DECISIONS.includes(d)) throw new Error(`Decision must be one of ${DECISIONS.join(', ')}.`);
  if (!reason || String(reason).trim().length < 5) throw new Error('Please give a short reason for the decision.');
  const { projectKey, result } = await readiness(projectKeyOrName, versionName);
  const me = await getMyself();
  const entry = {
    at: new Date().toISOString(),
    version: result.version.name,
    decision: d,
    reason: String(reason).trim().slice(0, 1000),
    by: me ? { accountId: me.accountId, name: me.displayName } : null,
    snapshot: {
      verdict: result.verdict,
      score: result.score,
      completion: result.completion,
      openIssues: result.counts.open,
      findings: result.findings.map((f) => ({ id: f.id, severity: f.severity, title: f.title, issues: f.issues })),
    },
  };
  const all = (await kvs.get(decisionsKey(projectKey))) || [];
  all.unshift(entry);
  await kvs.set(decisionsKey(projectKey), all.slice(0, DECISIONS_LIMIT));
  return { projectKey, entry };
}

// ---- Descope ------------------------------------------------------------
/**
 * Move issues out of a release into another version (default: the next
 * unreleased version after it). Only issues that are really in the source
 * version are touched; everything runs with the caller's own permissions.
 */
export async function moveIssues(projectKeyOrName, issueKeys, targetVersionName, fromVersionName) {
  const keys = (Array.isArray(issueKeys) ? issueKeys : String(issueKeys || '').split(/[\s,;]+/))
    .map((k) => k.trim().toUpperCase())
    .filter(Boolean);
  if (!keys.length) throw new Error('Tell me which issue keys to move, for example PAY-12, PAY-13.');
  const { project, version: from, issues, versions } = await loadRelease(projectKeyOrName, fromVersionName);
  let to;
  if (targetVersionName) {
    to = pickVersion(versions, targetVersionName);
    if (!to) throw new Error(`No version "${targetVersionName}" in ${project.key}.`);
  } else {
    const later = versions
      .filter((v) => !v.archived && !v.released && v.id !== from.id && (v.releaseDate || '9999') >= (from.releaseDate || ''))
      .sort((a, b) => (a.releaseDate || '9999').localeCompare(b.releaseDate || '9999'));
    to = later[0];
    if (!to) throw new Error(`There is no later unreleased version in ${project.key} to move issues to. Create one first.`);
  }
  if (to.id === from.id) throw new Error('Source and target version are the same.');
  const inFrom = new Set(issues.map((i) => i.key));
  const moved = [];
  const skipped = [];
  for (const k of keys) {
    if (!inFrom.has(k)) { skipped.push(`${k} (not in ${from.name})`); continue; }
    try { await moveIssueVersion(k, from.id, to.id); moved.push(k); } catch (e) { skipped.push(e.message); }
  }
  return { projectKey: project.key, from: from.name, to: to.name, moved, skipped };
}
