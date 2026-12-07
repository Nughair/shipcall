/**
 * Glue between Jira, the analysis, and storage. Used by both the UI resolver
 * and the Rovo/MCP actions, so every surface gives the same answer.
 */
import { kvs } from '@forge/kvs';
import { getProject, getVersions, pickVersion, getVersionIssues, getMyself, slimIssues } from './jira';
import { analyzeRelease, buildReleaseNotes } from './analyze';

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
      findings: result.findings.map((f) => ({ severity: f.severity, title: f.title, issues: f.issues })),
    },
  };
  const all = (await kvs.get(decisionsKey(projectKey))) || [];
  all.unshift(entry);
  await kvs.set(decisionsKey(projectKey), all.slice(0, DECISIONS_LIMIT));
  return { projectKey, entry };
}
