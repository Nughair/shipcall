/**
 * ShipCall release analysis.
 *
 * This file is deliberately free of Forge imports so it can be unit tested
 * with plain Node (see test/analyze.test.mjs). It takes a Jira version plus the
 * issues in that version and returns an evidence-backed go/no-go verdict.
 *
 * Every finding lists the issue keys that caused it, so a human (or an AI
 * agent calling us over MCP) can check our work instead of trusting a score.
 */

const DAY = 24 * 60 * 60 * 1000;

// Priorities that make an open bug a hard stop for a release.
const CRITICAL_PRIORITIES = ['highest', 'blocker', 'critical', 'high'];

// Tunables. Kept here so the README can document them in one place.
export const DEFAULTS = {
  staleDays: 5, // "In progress" with no update for this long = zombie work
  lateScopeDays: 7, // fix version added this close to "now" = late scope
  dueSoonDays: 2, // release due within N days -> unstarted work is a blocker
};

const isDone = (issue) => issue?.fields?.status?.statusCategory?.key === 'done';
const isNotStarted = (issue) => issue?.fields?.status?.statusCategory?.key === 'new';
const typeName = (issue) => (issue?.fields?.issuetype?.name || 'Other');
const isSubtask = (issue) => Boolean(issue?.fields?.issuetype?.subtask);
const priorityName = (issue) => (issue?.fields?.priority?.name || '').toLowerCase();

/** Parse a Jira date ("2026-12-20" or ISO timestamp) into epoch ms, or null. */
const toMs = (value) => {
  if (!value) return null;
  const ms = Date.parse(value.length === 10 ? `${value}T23:59:59Z` : value);
  return Number.isNaN(ms) ? null : ms;
};

/**
 * Walk an issue's links and return the issues that block it.
 * In Jira's "Blocks" link type, an `inwardIssue` on our issue means
 * "<inwardIssue> blocks <our issue>", i.e. our issue "is blocked by" it.
 */
const blockersOf = (issue) => {
  const links = issue?.fields?.issuelinks || [];
  return links
    .filter((link) => {
      const t = link.type || {};
      const isBlockType = /block/i.test(t.name || '') || /blocked by/i.test(t.inward || '');
      return isBlockType && link.inwardIssue;
    })
    .map((link) => link.inwardIssue);
};

/**
 * Find when (if ever) this version was added to the issue's Fix Version field,
 * using the changelog that Jira returns with `expand=changelog`.
 */
const addedToVersionAt = (issue, versionName) => {
  const histories = issue?.changelog?.histories || [];
  let latest = null;
  for (const h of histories) {
    for (const item of h.items || []) {
      const field = (item.field || '').toLowerCase();
      if (field === 'fix version' && item.toString === versionName && !item.fromString) {
        const at = toMs(h.created);
        if (at && (!latest || at > latest)) latest = at;
      }
    }
  }
  return latest;
};

const keys = (issues) => issues.map((i) => i.key);

/** "A-1, A-2, A-3 and 12 more" - keeps agent answers and UI text readable on big releases. */
export const fmtKeys = (list, max = 10) =>
  list.length <= max ? list.join(', ') : `${list.slice(0, max).join(', ')} and ${list.length - max} more`;

/**
 * Main entry point.
 * @param {object} version  Jira version (name, releaseDate, released, startDate)
 * @param {object[]} issues Jira issues in the version (fields + optional changelog)
 * @param {object} [opts]   { now: epoch ms, ...DEFAULTS overrides }
 */
export function analyzeRelease(version, issues, opts = {}) {
  const cfg = { ...DEFAULTS, ...opts };
  const now = opts.now ?? Date.now();
  const findings = [];
  const inRelease = new Set(issues.map((i) => i.key));

  const open = issues.filter((i) => !isDone(i));
  const done = issues.filter(isDone);
  const releaseAt = toMs(version?.releaseDate);
  const daysLeft = releaseAt ? Math.ceil((releaseAt - now) / DAY) : null;
  const dueSoon = daysLeft !== null && daysLeft <= cfg.dueSoonDays;

  const add = (f) => findings.push(f);

  // 1. Critical bugs still open.
  const criticalBugs = open.filter(
    (i) => typeName(i).toLowerCase() === 'bug' && CRITICAL_PRIORITIES.includes(priorityName(i))
  );
  if (criticalBugs.length) {
    add({
      id: 'critical-bugs',
      severity: 'blocker',
      title: `${criticalBugs.length} high-priority bug${criticalBugs.length > 1 ? 's' : ''} still open`,
      detail: 'Open bugs at High priority or above are shipping with the release unless they are fixed or moved out.',
      issues: keys(criticalBugs),
    });
  }

  // 2. Hidden blockers: release work blocked by unfinished issues that are
  //    NOT part of this release. The version page in Jira never shows these.
  const hidden = [];
  const internal = [];
  for (const issue of open) {
    for (const b of blockersOf(issue)) {
      const bDone = b?.fields?.status?.statusCategory?.key === 'done';
      if (bDone) continue;
      const entry = { issue: issue.key, blockedBy: b.key, blockerStatus: b?.fields?.status?.name || 'unknown' };
      (inRelease.has(b.key) ? internal : hidden).push(entry);
    }
  }
  if (hidden.length) {
    add({
      id: 'hidden-blockers',
      severity: 'blocker',
      title: `${hidden.length} release issue${hidden.length > 1 ? 's are' : ' is'} blocked by work outside this release`,
      detail: hidden.slice(0, 8).map((h) => `${h.issue} is blocked by ${h.blockedBy} (${h.blockerStatus}), which is not in this version`).join('; ') + (hidden.length > 8 ? `; and ${hidden.length - 8} more` : ''),
      issues: [...new Set(hidden.flatMap((h) => [h.issue, h.blockedBy]))],
    });
  }
  if (internal.length) {
    add({
      id: 'internal-blockers',
      severity: 'warning',
      title: `${internal.length} blocking chain${internal.length > 1 ? 's' : ''} inside the release`,
      detail: internal.slice(0, 8).map((h) => `${h.issue} waits on ${h.blockedBy}`).join('; ') + (internal.length > 8 ? `; and ${internal.length - 8} more` : ''),
      issues: [...new Set(internal.flatMap((h) => [h.issue, h.blockedBy]))],
    });
  }

  // 3. Work that has not even started.
  const notStarted = open.filter(isNotStarted);
  if (notStarted.length) {
    add({
      id: 'not-started',
      severity: dueSoon ? 'blocker' : 'warning',
      title: `${notStarted.length} issue${notStarted.length > 1 ? 's' : ''} not started yet`,
      detail: dueSoon
        ? `The release is due in ${Math.max(daysLeft, 0)} day(s); unstarted work will not make it.`
        : 'Unstarted work is the first thing to slip. Decide now whether it stays in this version.',
      issues: keys(notStarted),
    });
  }

  // 4. Zombie work: "in progress" but nobody has touched it for a while.
  const stale = open.filter((i) => {
    if (isNotStarted(i)) return false;
    const updated = toMs(i?.fields?.updated);
    return updated && now - updated > cfg.staleDays * DAY;
  });
  if (stale.length) {
    add({
      id: 'stale-in-progress',
      severity: 'warning',
      title: `${stale.length} in-progress issue${stale.length > 1 ? 's' : ''} untouched for ${cfg.staleDays}+ days`,
      detail: 'Marked as in progress, but no update recently. Check whether someone is really on it.',
      issues: keys(stale),
    });
  }

  // 5. Open work with no owner.
  const unassigned = open.filter((i) => !i?.fields?.assignee);
  if (unassigned.length) {
    add({
      id: 'unassigned',
      severity: 'warning',
      title: `${unassigned.length} open issue${unassigned.length > 1 ? 's have' : ' has'} no assignee`,
      detail: 'Nobody owns these, so nobody will finish them.',
      issues: keys(unassigned),
    });
  }

  // 6. "Done" parents that still have unfinished sub-tasks.
  const doneWithOpenSubtasks = done.filter((i) =>
    (i?.fields?.subtasks || []).some((s) => s?.fields?.status?.statusCategory?.key !== 'done')
  );
  if (doneWithOpenSubtasks.length) {
    add({
      id: 'done-not-done',
      severity: 'warning',
      title: `${doneWithOpenSubtasks.length} issue${doneWithOpenSubtasks.length > 1 ? 's' : ''} marked Done with open sub-tasks`,
      detail: 'The parent says Done, but part of the work is still open underneath.',
      issues: keys(doneWithOpenSubtasks),
    });
  }

  // 7. Late scope: added to the version in the last few days.
  const lateCutoff = now - cfg.lateScopeDays * DAY;
  const late = issues.filter((i) => {
    const at = addedToVersionAt(i, version?.name);
    return at && at >= lateCutoff;
  });
  if (late.length) {
    const lateOpen = late.filter((i) => !isDone(i));
    add({
      id: 'late-scope',
      severity: lateOpen.length ? 'warning' : 'info',
      title: `${late.length} issue${late.length > 1 ? 's' : ''} added to this version in the last ${cfg.lateScopeDays} days`,
      detail: lateOpen.length
        ? `${lateOpen.length} of them are still open. Late additions get the least testing.`
        : 'All of them are already done.',
      issues: keys(late),
    });
  }

  // 8. Calendar checks.
  if (!version?.releaseDate) {
    add({ id: 'no-date', severity: 'info', title: 'No release date set', detail: 'Set a release date so due-date checks can run.', issues: [] });
  } else if (!version.released && daysLeft < 0) {
    add({
      id: 'overdue',
      severity: 'warning',
      title: `Release date passed ${Math.abs(daysLeft)} day(s) ago`,
      detail: `Planned for ${version.releaseDate} and still unreleased.`,
      issues: [],
    });
  }

  const blockers = findings.filter((f) => f.severity === 'blocker').length;
  const warnings = findings.filter((f) => f.severity === 'warning').length;
  const verdict = issues.length === 0 ? 'EMPTY' : blockers ? 'NO_GO' : warnings ? 'CAUTION' : 'GO';
  const score = Math.max(0, Math.min(100, 100 - blockers * 25 - warnings * 8));
  const completion = issues.length ? Math.round((done.length / issues.length) * 100) : 0;

  const order = { blocker: 0, warning: 1, info: 2 };
  findings.sort((a, b) => order[a.severity] - order[b.severity]);
  const pathToGo = buildPathToGo(findings, version?.name, hidden);

  return {
    version: { id: version?.id, name: version?.name, releaseDate: version?.releaseDate || null, released: Boolean(version?.released) },
    verdict,
    score,
    completion,
    daysLeft,
    counts: { total: issues.length, done: done.length, open: open.length, blockers, warnings },
    findings,
    pathToGo,
    generatedAt: new Date(now).toISOString(),
  };
}

/**
 * Turn findings into concrete next steps ("path to GO"), blockers first.
 * Each step names the issues and, where it makes sense, which of them could be
 * moved out of the release (`descope`) so the UI/agent can offer that action.
 */
function buildPathToGo(findings, versionName, hidden = []) {
  const steps = [];
  for (const f of findings) {
    const list = fmtKeys(f.issues, 6);
    switch (f.id) {
      case 'critical-bugs':
        steps.push({ findingId: f.id, severity: f.severity, text: `Fix ${list} before release, or consciously move ${f.issues.length > 1 ? 'them' : 'it'} out of ${versionName}.`, descope: f.issues });
        break;
      case 'hidden-blockers':
        for (const h of hidden.slice(0, 5)) {
          steps.push({ findingId: f.id, severity: f.severity, text: `Get ${h.blockedBy} finished (it is not in ${versionName}, so nobody is tracking it for this release), or move ${h.issue} to a later version.`, descope: [h.issue] });
        }
        break;
      case 'not-started':
        steps.push({ findingId: f.id, severity: f.severity, text: `Start ${list} now, or move ${f.issues.length > 1 ? 'them' : 'it'} to the next version.`, descope: f.issues });
        break;
      case 'internal-blockers':
        steps.push({ findingId: f.id, severity: f.severity, text: `Unblock the chain inside the release: ${f.detail}.`, descope: [] });
        break;
      case 'stale-in-progress':
        steps.push({ findingId: f.id, severity: f.severity, text: `Check in with the owners of ${list}: no update for days.`, descope: [] });
        break;
      case 'unassigned':
        steps.push({ findingId: f.id, severity: f.severity, text: `Give ${list} an owner.`, descope: [] });
        break;
      case 'done-not-done':
        steps.push({ findingId: f.id, severity: f.severity, text: `Close the open sub-tasks under ${list}, or reopen the parent.`, descope: [] });
        break;
      case 'late-scope':
        if (f.severity !== 'info') steps.push({ findingId: f.id, severity: f.severity, text: `Make sure late additions ${list} get tested, or move the open ones out.`, descope: [] });
        break;
      case 'overdue':
        steps.push({ findingId: f.id, severity: f.severity, text: 'Release now or set a realistic new release date.', descope: [] });
        break;
      default:
        break;
    }
  }
  return steps;
}

export const VERDICT_LABEL = { GO: 'GO', CAUTION: 'GO WITH CAUTION', NO_GO: 'NO-GO', EMPTY: 'NOTHING TO SHIP' };

/** Plain-text/markdown report used by Rovo and MCP clients. */
export function reportToText(result, projectKey) {
  const r = result;
  const lines = [];
  lines.push(`ShipCall verdict for ${projectKey} ${r.version.name}: ${VERDICT_LABEL[r.verdict]} (readiness score ${r.score}/100)`);
  lines.push(
    `${r.counts.done}/${r.counts.total} issues done (${r.completion}%). ` +
      (r.version.releaseDate ? `Release date ${r.version.releaseDate}${r.daysLeft !== null ? ` (${r.daysLeft} day(s) left)` : ''}.` : 'No release date.')
  );
  if (r.truncated) lines.push(`Note: only the first ${r.counts.total} issues of this version were checked.`);
  if (!r.findings.length) lines.push('No risks found.');
  for (const f of r.findings) {
    const detail = /[.!?]$/.test(f.detail) ? f.detail : `${f.detail}.`;
    lines.push(`- [${f.severity.toUpperCase()}] ${f.title}. ${detail}${f.issues.length ? ` Issues: ${fmtKeys(f.issues)}` : ''}`);
  }
  if (r.sinceDecision) {
    const d = r.sinceDecision;
    lines.push(
      `Since the ${d.decision.replace('_', '-')} decision on ${d.at.slice(0, 10)}${d.by ? ` by ${d.by}` : ''} ("${d.reason}"): ` +
        `verdict ${VERDICT_LABEL[d.verdictThen]} -> ${VERDICT_LABEL[d.verdictNow]}, score ${d.scoreThen} -> ${d.scoreNow}.` +
        (d.resolved.length ? ` Resolved: ${d.resolved.join('; ')}.` : '') +
        (d.appeared.length ? ` New: ${d.appeared.join('; ')}.` : '')
    );
  }
  if (r.pathToGo?.length) {
    lines.push('Path to GO:');
    r.pathToGo.forEach((s, i) => lines.push(`${i + 1}. ${s.text}`));
  }
  return lines.join('\n');
}

/** Group finished work into release notes (markdown). */
export function buildReleaseNotes(version, issues, projectKey) {
  const byKey = (a, b) => a.key.localeCompare(b.key, undefined, { numeric: true });
  const done = issues.filter((i) => isDone(i) && !isSubtask(i)).sort(byKey);
  const groups = { 'New features': [], Improvements: [], 'Bug fixes': [], Other: [] };
  for (const i of done) {
    const t = typeName(i).toLowerCase();
    const bucket = ['story', 'feature', 'epic', 'new feature'].includes(t)
      ? 'New features'
      : ['task', 'improvement', 'enhancement'].includes(t)
        ? 'Improvements'
        : t === 'bug'
          ? 'Bug fixes'
          : 'Other';
    groups[bucket].push(`- ${i.fields.summary} (${i.key})`);
  }
  const out = [`# ${projectKey} ${version.name} release notes`];
  if (version.releaseDate) out.push(`Release date: ${version.releaseDate}`);
  for (const [title, items] of Object.entries(groups)) {
    if (items.length) out.push('', `## ${title}`, ...items);
  }
  const leftOut = issues.filter((i) => !isDone(i) && !isSubtask(i)).sort(byKey);
  if (leftOut.length) {
    out.push('', `_Not included (still open): ${leftOut.map((i) => i.key).join(', ')}_`);
  }
  if (!done.length) out.push('', 'Nothing is done in this version yet.');
  return out.join('\n');
}

/**
 * What changed since the last recorded decision for this version?
 * Compares the evidence snapshot saved with the decision to the live result,
 * so "we decided DELAY because of PAY-10" can be checked against today.
 */
export function diffSinceDecision(decision, result) {
  if (!decision?.snapshot) return null;
  const idOf = (f) => f.id || f.title;
  const then = new Map(decision.snapshot.findings.map((f) => [idOf(f), f]));
  const now = new Map(result.findings.map((f) => [idOf(f), f]));
  const resolved = [...then.entries()].filter(([k]) => !now.has(k)).map(([, f]) => f.title);
  const appeared = [...now.entries()].filter(([k]) => !then.has(k)).map(([, f]) => f.title);
  return {
    decision: decision.decision,
    at: decision.at,
    by: decision.by?.name || null,
    reason: decision.reason,
    verdictThen: decision.snapshot.verdict,
    verdictNow: result.verdict,
    scoreThen: decision.snapshot.score,
    scoreNow: result.score,
    resolved,
    appeared,
  };
}
