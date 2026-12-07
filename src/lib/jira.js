/**
 * Thin wrappers around the Jira Cloud REST API.
 * All calls use asUser(), so ShipCall only ever sees what the person asking
 * (in the UI, in Rovo, or through an MCP client) is allowed to see.
 */
import api, { route } from '@forge/api';

const FIELDS = [
  'summary', 'status', 'issuetype', 'priority', 'assignee',
  'updated', 'resolutiondate', 'issuelinks', 'subtasks', 'fixVersions',
];
export const MAX_ISSUES = 300;

async function jiraJson(res, what) {
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Jira returned ${res.status} while ${what}: ${text.slice(0, 200)}`);
  }
  return res.json();
}

/** Resolve a project from a key or name (agents often say "the payments project"). */
export async function getProject(projectKeyOrName) {
  const k = String(projectKeyOrName || '').trim();
  if (!k) throw new Error('A Jira project key is required, for example "SHIP".');
  const res = await api.asUser().requestJira(route`/rest/api/3/project/${k.toUpperCase()}`);
  if (res.ok) return res.json();
  // Fall back to a name search.
  const search = await jiraJson(
    await api.asUser().requestJira(route`/rest/api/3/project/search?query=${k}&maxResults=5`),
    'searching projects'
  );
  if (search.values?.length) return search.values[0];
  throw new Error(`Could not find a Jira project called "${k}" that you can see.`);
}

export async function getVersions(projectKey) {
  return jiraJson(
    await api.asUser().requestJira(route`/rest/api/3/project/${projectKey}/versions`),
    'loading versions'
  );
}

/**
 * Pick a version by name/id. With no name, pick the next unreleased version
 * (earliest release date first), which is what people usually mean.
 */
export function pickVersion(versions, wanted) {
  const list = (versions || []).filter((v) => !v.archived);
  const w = String(wanted || '').trim().toLowerCase().replace(/^v(?=\d)/, '');
  if (w) {
    const norm = (v) => v.name.toLowerCase().replace(/^v(?=\d)/, '');
    return (
      list.find((v) => v.id === wanted) ||
      list.find((v) => norm(v) === w) ||
      list.find((v) => norm(v).includes(w)) ||
      null
    );
  }
  const unreleased = list.filter((v) => !v.released);
  unreleased.sort((a, b) => (a.releaseDate || '9999').localeCompare(b.releaseDate || '9999'));
  return unreleased[0] || null;
}

/** All issues in a fix version, with changelog so we can spot late scope. */
export async function getVersionIssues(projectKey, versionId) {
  const issues = [];
  let nextPageToken;
  do {
    const body = {
      jql: `project = "${projectKey}" AND fixVersion = ${versionId} ORDER BY priority DESC, key ASC`,
      fields: FIELDS,
      expand: 'changelog',
      maxResults: 100,
      ...(nextPageToken ? { nextPageToken } : {}),
    };
    const page = await jiraJson(
      await api.asUser().requestJira(route`/rest/api/3/search/jql`, {
        method: 'POST',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      }),
      'searching issues'
    );
    issues.push(...(page.issues || []));
    nextPageToken = page.nextPageToken;
  } while (nextPageToken && issues.length < MAX_ISSUES);
  return issues;
}

export async function getMyself() {
  const res = await api.asUser().requestJira(route`/rest/api/3/myself`);
  return res.ok ? res.json() : null;
}

/** Small issue summaries for the UI table. */
export function slimIssues(issues) {
  return issues.map((i) => ({
    key: i.key,
    summary: i.fields.summary,
    type: i.fields.issuetype?.name,
    status: i.fields.status?.name,
    statusCategory: i.fields.status?.statusCategory?.key,
    priority: i.fields.priority?.name,
    assignee: i.fields.assignee?.displayName || null,
  }));
}

/** Move one issue from one fix version to another (asUser: needs Edit permission). */
export async function moveIssueVersion(issueKey, fromVersionId, toVersionId) {
  const update = { fixVersions: [{ remove: { id: String(fromVersionId) } }, { add: { id: String(toVersionId) } }] };
  const res = await api.asUser().requestJira(route`/rest/api/3/issue/${issueKey}?notifyUsers=false`, {
    method: 'PUT',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify({ update }),
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`${issueKey}: Jira returned ${res.status} ${text.slice(0, 150)}`);
  }
}
