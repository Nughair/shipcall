#!/usr/bin/env node
/**
 * Seeds a small, realistic release into a Jira Cloud test site so you can try
 * ShipCall (and so the demo video shows real data, not a mock).
 *
 *   JIRA_SITE=https://your-site.atlassian.net JIRA_EMAIL=you@example.com \
 *   JIRA_API_TOKEN=xxxx node scripts/seed-demo.mjs [PROJECT_KEY]
 *
 * Creates (if missing) a Scrum project, versions 2.4.0 and 2.5.0, and ~12 issues
 * with a hidden blocker, an open high-priority bug, unassigned work, a Done
 * story with an open sub-task and two late scope additions.
 */
const SITE = process.env.JIRA_SITE?.replace(/\/$/, '');
const EMAIL = process.env.JIRA_EMAIL;
const TOKEN = process.env.JIRA_API_TOKEN;
const KEY = (process.argv[2] || 'PAY').toUpperCase();
if (!SITE || !EMAIL || !TOKEN) {
  console.error('Set JIRA_SITE, JIRA_EMAIL and JIRA_API_TOKEN.');
  process.exit(1);
}
const auth = 'Basic ' + Buffer.from(`${EMAIL}:${TOKEN}`).toString('base64');
async function j(method, path, body) {
  const res = await fetch(SITE + path, {
    method,
    headers: { Authorization: auth, Accept: 'application/json', 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${path} -> ${res.status}: ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : null;
}
const day = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
const adf = (t) => ({ type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text: t }] }] });

const me = await j('GET', '/rest/api/3/myself');
let project;
try {
  project = await j('GET', `/rest/api/3/project/${KEY}`);
  console.log(`Using existing project ${KEY}`);
} catch {
  project = await j('POST', '/rest/api/3/project', {
    key: KEY, name: 'Payments App', leadAccountId: me.accountId,
    projectTypeKey: 'software', projectTemplateKey: 'com.pyxis.greenhopper.jira:gh-simplified-scrum-classic',
    assigneeType: 'UNASSIGNED',
  });
  project = await j('GET', `/rest/api/3/project/${KEY}`);
  console.log(`Created project ${KEY}`);
}
const types = Object.fromEntries(project.issueTypes.map((t) => [t.name.toLowerCase(), t]));
const typeId = (name) => (types[name.toLowerCase()] || types.task || project.issueTypes.find((t) => !t.subtask)).id;
const subtaskType = project.issueTypes.find((t) => t.subtask);

const versions = await j('GET', `/rest/api/3/project/${KEY}/versions`);
async function ensureVersion(name, releaseDate, description) {
  const found = versions.find((v) => v.name === name);
  if (found) return found;
  return j('POST', '/rest/api/3/version', { name, projectId: Number(project.id), releaseDate, description });
}
const v24 = await ensureVersion('2.4.0', day(3), 'Card payments and receipts');
await ensureVersion('2.5.0', day(24), 'Refunds');

const priorities = await j('GET', '/rest/api/3/priority');
const prio = (n) => priorities.find((p) => p.name.toLowerCase() === n.toLowerCase())?.id;

async function create(summary, type, { fix = true, priority, assign = true, parent } = {}) {
  const fields = {
    project: { id: project.id }, summary, description: adf(summary),
    issuetype: { id: parent ? subtaskType.id : typeId(type) },
  };
  if (fix && !parent) fields.fixVersions = [{ id: v24.id }];
  if (priority && prio(priority)) fields.priority = { id: prio(priority) };
  if (assign) fields.assignee = { accountId: me.accountId };
  if (parent) fields.parent = { key: parent };
  const r = await j('POST', '/rest/api/3/issue', { fields });
  console.log(' ', r.key, summary);
  return r.key;
}
async function moveTo(key, category) {
  const { transitions } = await j('GET', `/rest/api/3/issue/${key}/transitions`);
  const t = transitions.find((x) => x.to.statusCategory.key === category);
  if (t) await j('POST', `/rest/api/3/issue/${key}/transitions`, { transition: { id: t.id } });
}

console.log('Creating issues for 2.4.0');
const done = [
  await create('Card payments with 3-D Secure', 'Story'),
  await create('Email receipt after successful payment', 'Story'),
  await create('Fix rounding error on totals in IDR', 'Bug', { priority: 'Medium' }),
  await create('Upgrade payment SDK to v5', 'Task'),
];
const parentWithOpenSub = await create('Saved cards for returning customers', 'Story');
const sub = await create('Mask card numbers in the audit log', 'Subtask', { parent: parentWithOpenSub, fix: false });
const inProgress = await create('Retry failed webhooks with backoff', 'Story');
const blockedByOutside = await create('Switch checkout to new fraud rules', 'Story');
const outsideBlocker = await create('Ops: rotate gateway TLS certificate', 'Task', { fix: false, priority: 'High' });
const criticalBug = await create('Double charge when user taps Pay twice', 'Bug', { priority: 'Highest' });
const unassigned = await create('Update payment error messages copy', 'Task', { assign: false });
const late1 = await create('Apple Pay button on checkout', 'Story', { fix: false });
const late2 = await create('Show payment method on order history', 'Story', { fix: false });

for (const k of [...done, parentWithOpenSub]) await moveTo(k, 'done');
for (const k of [inProgress, blockedByOutside, outsideBlocker]) await moveTo(k, 'indeterminate');
await j('POST', '/rest/api/3/issueLink', {
  type: { name: 'Blocks' }, inwardIssue: { key: outsideBlocker }, outwardIssue: { key: blockedByOutside },
});
// Jira's link direction is easy to get backwards; check it and fix if needed.
{
  const check = await j('GET', `/rest/api/3/issue/${blockedByOutside}?fields=issuelinks`);
  const link = check.fields.issuelinks.find((l) => l.inwardIssue?.key === outsideBlocker || l.outwardIssue?.key === outsideBlocker);
  if (link && !link.inwardIssue) {
    await j('DELETE', `/rest/api/3/issueLink/${link.id}`);
    await j('POST', '/rest/api/3/issueLink', {
      type: { name: 'Blocks' }, inwardIssue: { key: blockedByOutside }, outwardIssue: { key: outsideBlocker },
    });
  }
}
// Late scope: add the version after creation so it shows up in the changelog.
for (const k of [late1, late2]) await j('PUT', `/rest/api/3/issue/${k}`, { update: { fixVersions: [{ add: { id: v24.id } }] } });
await moveTo(late2, 'indeterminate');
console.log(`Done. Open ${SITE}/jira/software/projects/${KEY} and the ShipCall project page. (${sub}, ${criticalBug}, ${unassigned} are open on purpose.)`);
