import { test } from 'node:test';
import assert from 'node:assert/strict';
import { analyzeRelease, reportToText, buildReleaseNotes } from '../src/lib/analyze.js';

const NOW = Date.parse('2026-12-10T10:00:00Z');
const daysAgo = (n) => new Date(NOW - n * 86400000).toISOString();
const st = (name, cat) => ({ name, statusCategory: { key: cat } });
const issue = (key, o = {}) => ({
  key,
  fields: {
    summary: o.summary || `Summary ${key}`,
    status: o.status || st('Done', 'done'),
    issuetype: { name: o.type || 'Story', subtask: false },
    priority: { name: o.priority || 'Medium' },
    assignee: o.assignee === null ? null : { displayName: 'Ana' },
    updated: o.updated || daysAgo(1),
    issuelinks: o.links || [],
    subtasks: o.subtasks || [],
  },
  changelog: { histories: o.histories || [] },
});
const version = { id: '1', name: '2.4.0', releaseDate: '2026-12-11', released: false };

test('clean release is GO', () => {
  const r = analyzeRelease(version, [issue('A-1'), issue('A-2', { type: 'Bug' })], { now: NOW });
  assert.equal(r.verdict, 'GO');
  assert.equal(r.score, 100);
  assert.equal(r.completion, 100);
});

test('hidden blocker outside release is a blocker', () => {
  const links = [{ type: { name: 'Blocks', inward: 'is blocked by' }, inwardIssue: { key: 'OPS-7', fields: { status: st('In Review', 'indeterminate') } } }];
  const r = analyzeRelease(version, [issue('A-1', { status: st('In Progress', 'indeterminate'), links })], { now: NOW });
  assert.equal(r.verdict, 'NO_GO');
  const f = r.findings.find((x) => x.id === 'hidden-blockers');
  assert.ok(f);
  assert.deepEqual(f.issues, ['A-1', 'OPS-7']);
});

test('blocker inside release is only a warning; finished blocker ignored', () => {
  const inLink = [{ type: { name: 'Blocks' }, inwardIssue: { key: 'A-2', fields: { status: st('To Do', 'new') } } }];
  const doneLink = [{ type: { name: 'Blocks' }, inwardIssue: { key: 'X-9', fields: { status: st('Done', 'done') } } }];
  const r = analyzeRelease(
    { ...version, releaseDate: '2026-12-30' },
    [issue('A-1', { status: st('In Progress', 'indeterminate'), links: [...inLink, ...doneLink] }), issue('A-2', { status: st('To Do', 'new') })],
    { now: NOW }
  );
  assert.ok(r.findings.find((x) => x.id === 'internal-blockers'));
  assert.ok(!r.findings.find((x) => x.id === 'hidden-blockers'));
  assert.equal(r.findings.find((x) => x.id === 'not-started').severity, 'warning');
});

test('critical bug, stale, unassigned, late scope, done-with-open-subtasks', () => {
  const issues = [
    issue('A-1', { type: 'Bug', priority: 'Highest', status: st('To Do', 'new') }),
    issue('A-2', { status: st('In Progress', 'indeterminate'), updated: daysAgo(9) }),
    issue('A-3', { status: st('In Progress', 'indeterminate'), assignee: null }),
    issue('A-4', { subtasks: [{ key: 'A-5', fields: { status: st('To Do', 'new') } }] }),
    issue('A-6', { status: st('To Do', 'new'), histories: [{ created: daysAgo(2), items: [{ field: 'Fix Version', fromString: null, toString: '2.4.0' }] }] }),
  ];
  const r = analyzeRelease(version, issues, { now: NOW });
  const ids = r.findings.map((f) => f.id);
  for (const id of ['critical-bugs', 'stale-in-progress', 'unassigned', 'done-not-done', 'late-scope', 'not-started']) assert.ok(ids.includes(id), id);
  // due tomorrow -> unstarted work blocks
  assert.equal(r.findings.find((f) => f.id === 'not-started').severity, 'blocker');
  assert.equal(r.verdict, 'NO_GO');
  assert.equal(r.findings[0].severity, 'blocker');
  const text = reportToText(r, 'A');
  assert.match(text, /NO-GO/);
  assert.match(text, /A-1/);
});

test('overdue and empty', () => {
  const r = analyzeRelease({ ...version, releaseDate: '2026-12-01' }, [issue('A-1')], { now: NOW });
  assert.equal(r.verdict, 'CAUTION');
  assert.ok(r.findings.find((f) => f.id === 'overdue'));
  assert.equal(analyzeRelease(version, [], { now: NOW }).verdict, 'EMPTY');
});

test('release notes group done work and list what is left out', () => {
  const md = buildReleaseNotes(version, [issue('A-1', { summary: 'Card payments' }), issue('A-2', { type: 'Bug', summary: 'Fix rounding' }), issue('A-3', { status: st('To Do', 'new') })], 'A');
  assert.match(md, /## New features\n- Card payments \(A-1\)/);
  assert.match(md, /## Bug fixes\n- Fix rounding \(A-2\)/);
  assert.match(md, /still open\): A-3/);
});

test('path to GO names concrete steps and descope candidates', async () => {
  const links = [{ type: { name: 'Blocks' }, inwardIssue: { key: 'OPS-7', fields: { status: st('In Progress', 'indeterminate') } } }];
  const r = analyzeRelease(version, [
    issue('A-1', { type: 'Bug', priority: 'High', status: st('To Do', 'new') }),
    issue('A-2', { status: st('In Progress', 'indeterminate'), links }),
  ], { now: NOW });
  const texts = r.pathToGo.map((s) => s.text).join('\n');
  assert.match(texts, /Fix A-1/);
  assert.match(texts, /Get OPS-7 finished/);
  assert.deepEqual(r.pathToGo.find((s) => s.findingId === 'hidden-blockers').descope, ['A-2']);
  assert.match(reportToText(r, 'A'), /Path to GO:\n1\./);
});

test('long key lists are shortened', async () => {
  const { fmtKeys } = await import('../src/lib/analyze.js');
  const ks = Array.from({ length: 25 }, (_, i) => `A-${i + 1}`);
  assert.equal(fmtKeys(ks, 3), 'A-1, A-2, A-3 and 22 more');
  assert.equal(fmtKeys(['A-1']), 'A-1');
});

test('diff since decision shows resolved and new findings', async () => {
  const { diffSinceDecision } = await import('../src/lib/analyze.js');
  const before = analyzeRelease(version, [issue('A-1', { type: 'Bug', priority: 'Highest', status: st('To Do', 'new') })], { now: NOW });
  const decision = { decision: 'DELAY', at: '2026-12-07T08:00:00Z', by: { name: 'Ana' }, reason: 'A-1 first',
    snapshot: { verdict: before.verdict, score: before.score, findings: before.findings.map((f) => ({ id: f.id, title: f.title })) } };
  const after = analyzeRelease(version, [issue('A-1', { type: 'Bug' }), issue('A-2', { status: st('In Progress', 'indeterminate'), assignee: null })], { now: NOW });
  const d = diffSinceDecision(decision, after);
  assert.equal(d.verdictThen, 'NO_GO');
  assert.ok(d.resolved.some((t) => /high-priority bug/.test(t)));
  assert.ok(d.appeared.some((t) => /no assignee/.test(t)));
  after.sinceDecision = d;
  assert.match(reportToText(after, 'A'), /Since the DELAY decision on 2026-12-07 by Ana/);
});
