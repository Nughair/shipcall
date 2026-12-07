/**
 * ShipCall project page (UI Kit).
 * Shows the go/no-go verdict for a release, the evidence behind it,
 * draft release notes, and the team's decision log.
 */
import React, { useEffect, useState, useCallback } from 'react';
import ForgeReconciler, {
  Box, Inline, Stack, Heading, Text, Strong, Lozenge, Button, Select, Spinner,
  SectionMessage, ProgressBar, Tabs, TabList, Tab, TabPanel, DynamicTable, Link,
  CodeBlock, Modal, ModalTransition, ModalHeader, ModalTitle, ModalBody, ModalFooter,
  RadioGroup, TextArea, Label, EmptyState, xcss,
} from '@forge/react';
import { invoke } from '@forge/bridge';

const VERDICT = {
  GO: { label: 'GO', appearance: 'success', bg: 'color.background.success', note: 'No blocking risks found. Ship it.' },
  CAUTION: { label: 'GO WITH CAUTION', appearance: 'moved', bg: 'color.background.warning', note: 'Shippable, but read the warnings first.' },
  NO_GO: { label: 'NO-GO', appearance: 'removed', bg: 'color.background.danger', note: 'Something blocks this release. Details below.' },
  EMPTY: { label: 'NOTHING TO SHIP', appearance: 'default', bg: 'color.background.neutral', note: 'This version has no issues yet.' },
};
const SEVERITY = {
  blocker: { appearance: 'error', label: 'Blocker' },
  warning: { appearance: 'warning', label: 'Warning' },
  info: { appearance: 'information', label: 'Info' },
};
const DECISION_LABEL = { GO: 'GO', NO_GO: 'NO-GO', DELAY: 'DELAY' };
const DECISION_APPEARANCE = { GO: 'success', NO_GO: 'removed', DELAY: 'moved' };

const card = (bg) =>
  xcss({ backgroundColor: bg, padding: 'space.200', borderRadius: 'border.radius.200' });
const stat = xcss({
  backgroundColor: 'color.background.neutral.subtle',
  borderColor: 'color.border',
  borderWidth: 'border.width',
  borderStyle: 'solid',
  borderRadius: 'border.radius.200',
  padding: 'space.150',
  minWidth: '120px',
});

const MAX_LINKS = 15;
const IssueKeys = ({ keys }) =>
  keys?.length ? (
    <Inline space="space.100" shouldWrap>
      {keys.slice(0, MAX_LINKS).map((k) => (
        <Link key={k} href={`/browse/${k}`}>{k}</Link>
      ))}
      {keys.length > MAX_LINKS ? <Text>{`and ${keys.length - MAX_LINKS} more (see the Issues tab)`}</Text> : null}
    </Inline>
  ) : null;

const Stat = ({ label, value }) => (
  <Box xcss={stat}>
    <Stack space="space.050">
      <Text size="small">{label}</Text>
      <Heading size="medium">{String(value)}</Heading>
    </Stack>
  </Box>
);

const App = () => {
  const [versions, setVersions] = useState(null);
  const [version, setVersion] = useState(null);
  const [data, setData] = useState(null);
  const [notes, setNotes] = useState(null);
  const [decisions, setDecisions] = useState([]);
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);
  const [decision, setDecision] = useState('GO');
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  const [moving, setMoving] = useState(null);
  const [flash, setFlash] = useState(null);

  // Load versions once; default to the next unreleased one.
  useEffect(() => {
    invoke('listReleases')
      .then((r) => {
        setVersions(r.versions);
        const next = r.versions
          .filter((v) => !v.released)
          .sort((a, b) => (a.releaseDate || '9999').localeCompare(b.releaseDate || '9999'))[0];
        setVersion((next || r.versions[r.versions.length - 1])?.name || null);
      })
      .catch((e) => setError(e.message));
  }, []);

  const load = useCallback(async () => {
    if (!version) return;
    setLoading(true);
    setError(null);
    try {
      const [r, n, d] = await Promise.all([
        invoke('readiness', { version }),
        invoke('releaseNotes', { version }),
        invoke('decisions', { version }),
      ]);
      setData(r);
      setNotes(n.markdown);
      setDecisions(d || []);
    } catch (e) {
      setError(e.message);
    }
    setLoading(false);
  }, [version]);

  useEffect(() => { setFlash(null); load(); }, [load]);

  // Descope: move issues to the next version, then re-check.
  const descope = async (keys, stepIndex) => {
    setMoving(stepIndex);
    try {
      const res = await invoke('moveIssues', { version, issueKeys: keys });
      setFlash(
        res.moved.length
          ? `Moved ${res.moved.join(', ')} to ${res.to}.${res.skipped.length ? ` Skipped: ${res.skipped.join('; ')}` : ''}`
          : `Nothing moved. ${res.skipped.join('; ')}`
      );
      await load();
    } catch (e) {
      setError(e.message);
    }
    setMoving(null);
  };

  const save = async () => {
    setSaving(true);
    try {
      await invoke('recordDecision', { version, decision, reason });
      setModalOpen(false);
      setReason('');
      await load();
    } catch (e) {
      setError(e.message);
    }
    setSaving(false);
  };

  if (error && !data) return <SectionMessage appearance="error" title="ShipCall hit a problem"><Text>{error}</Text></SectionMessage>;
  if (!versions) return <Spinner label="Loading releases" />;
  if (!versions.length)
    return <EmptyState header="No versions in this project" description="Create a version (Releases) and add issues to its Fix Version to get a go/no-go call." />;

  const r = data?.result;
  const v = r ? VERDICT[r.verdict] : null;
  const options = versions.map((x) => ({
    label: `${x.name}${x.released ? ' (released)' : ''}${x.releaseDate ? ` · ${x.releaseDate}` : ''}`,
    value: x.name,
  }));

  const issueRows = (data?.issues || []).map((i) => ({
    key: i.key,
    cells: [
      { key: 'k', content: <Link href={`/browse/${i.key}`}>{i.key}</Link> },
      { key: 's', content: i.summary },
      { key: 't', content: i.type },
      { key: 'st', content: <Lozenge appearance={i.statusCategory === 'done' ? 'success' : i.statusCategory === 'new' ? 'default' : 'inprogress'}>{i.status}</Lozenge> },
      { key: 'p', content: i.priority || '-' },
      { key: 'a', content: i.assignee || 'Unassigned' },
    ],
  }));

  return (
    <Stack space="space.300">
      <Inline space="space.200" alignBlock="center" spread="space-between">
        <Stack space="space.050">
          <Heading size="large">Release go/no-go</Heading>
          <Text>Evidence-backed release check. The same answers are available to Rovo and any MCP client.</Text>
        </Stack>
        <Inline space="space.100" alignBlock="center">
          <Box xcss={xcss({ width: '280px' })}>
            <Select
              aria-label="Version"
              options={options}
              value={options.find((o) => o.value === version)}
              onChange={(o) => setVersion(o.value)}
            />
          </Box>
          <Button onClick={load} isDisabled={loading}>Re-check</Button>
        </Inline>
      </Inline>

      {loading && !r ? <Spinner label="Checking release" /> : null}
      {error ? <SectionMessage appearance="error"><Text>{error}</Text></SectionMessage> : null}

      {r ? (
        <Stack space="space.300">
          <Box xcss={card(v.bg)}>
            <Inline space="space.300" alignBlock="center" spread="space-between">
              <Stack space="space.100">
                <Inline space="space.150" alignBlock="center">
                  <Heading size="xlarge">{v.label}</Heading>
                  <Lozenge appearance={v.appearance} isBold>{`Score ${r.score}/100`}</Lozenge>
                </Inline>
                <Text>
                  <Strong>{`${data.projectKey} ${r.version.name}`}</Strong>
                  {` · ${v.note}`}
                </Text>
              </Stack>
              <Button appearance="primary" onClick={() => setModalOpen(true)}>Record decision</Button>
            </Inline>
          </Box>

          {r.truncated ? (
            <SectionMessage appearance="information"><Text>{`Large release: only the first ${r.counts.total} issues were checked.`}</Text></SectionMessage>
          ) : null}
          {flash ? (
            <SectionMessage appearance="success" title="Release updated">
              <Text>{flash}</Text>
            </SectionMessage>
          ) : null}

          {r.sinceDecision ? (
            <SectionMessage
              appearance="discovery"
              title={`Since the ${DECISION_LABEL[r.sinceDecision.decision]} decision on ${r.sinceDecision.at.slice(0, 10)}${r.sinceDecision.by ? ` by ${r.sinceDecision.by}` : ''}`}
            >
              <Stack space="space.075">
                <Text>{`Reason then: "${r.sinceDecision.reason}"`}</Text>
                <Text>{`Verdict ${VERDICT[r.sinceDecision.verdictThen].label} → ${VERDICT[r.sinceDecision.verdictNow].label}, score ${r.sinceDecision.scoreThen} → ${r.sinceDecision.scoreNow}`}</Text>
                {r.sinceDecision.resolved.length ? <Text>{`Resolved since then: ${r.sinceDecision.resolved.join('; ')}`}</Text> : null}
                {r.sinceDecision.appeared.length ? <Text>{`New since then: ${r.sinceDecision.appeared.join('; ')}`}</Text> : null}
                {!r.sinceDecision.resolved.length && !r.sinceDecision.appeared.length ? <Text>No change in the findings since the decision.</Text> : null}
              </Stack>
            </SectionMessage>
          ) : null}

          {r.pathToGo?.length ? (
            <Box xcss={stat}>
              <Stack space="space.150">
                <Heading size="small">{`Path to GO (${r.pathToGo.length} step${r.pathToGo.length > 1 ? 's' : ''})`}</Heading>
                {r.pathToGo.map((s, i) => (
                  <Inline key={`${s.findingId}-${i}`} space="space.150" alignBlock="center" spread="space-between">
                    <Inline space="space.100" alignBlock="center">
                      <Lozenge appearance={s.severity === 'blocker' ? 'removed' : 'moved'}>{String(i + 1)}</Lozenge>
                      <Text>{s.text}</Text>
                    </Inline>
                    {s.descope?.length ? (
                      <Button spacing="compact" onClick={() => descope(s.descope, i)} isDisabled={moving !== null}>
                        {moving === i ? 'Moving…' : s.descope.length > 3 ? `Move ${s.descope.length} issues to next version` : `Move ${s.descope.join(', ')} to next version`}
                      </Button>
                    ) : null}
                  </Inline>
                ))}
              </Stack>
            </Box>
          ) : null}

          <Inline space="space.200" shouldWrap>
            <Stat label="Issues" value={r.counts.total} />
            <Stat label="Done" value={r.counts.done} />
            <Stat label="Still open" value={r.counts.open} />
            <Stat label="Blockers" value={r.counts.blockers} />
            <Stat label="Warnings" value={r.counts.warnings} />
            <Stat label="Days left" value={r.daysLeft === null ? 'no date' : r.daysLeft} />
          </Inline>
          <Stack space="space.050">
            <Text>{`${r.completion}% of issues done`}</Text>
            <ProgressBar value={r.completion / 100} appearance={r.verdict === 'GO' ? 'success' : 'default'} />
          </Stack>

          <Tabs id="shipcall-tabs">
            <TabList>
              <Tab>{`Findings (${r.findings.length})`}</Tab>
              <Tab>{`Issues (${r.counts.total})`}</Tab>
              <Tab>Release notes</Tab>
              <Tab>{`Decision log (${decisions.length})`}</Tab>
            </TabList>
            <TabPanel>
              <Box xcss={xcss({ paddingTop: 'space.200', width: '100%' })}>
                <Stack space="space.150">
                  {r.findings.length === 0 ? (
                    <SectionMessage appearance="success" title="Nothing found"><Text>No blockers or warnings for this release.</Text></SectionMessage>
                  ) : (
                    r.findings.map((f) => (
                      <SectionMessage key={f.id} appearance={SEVERITY[f.severity].appearance} title={`${SEVERITY[f.severity].label}: ${f.title}`}>
                        <Stack space="space.100">
                          <Text>{f.detail}</Text>
                          <IssueKeys keys={f.issues} />
                        </Stack>
                      </SectionMessage>
                    ))
                  )}
                </Stack>
              </Box>
            </TabPanel>
            <TabPanel>
              <Box xcss={xcss({ paddingTop: 'space.200', width: '100%' })}>
                <DynamicTable
                  head={{ cells: ['Key', 'Summary', 'Type', 'Status', 'Priority', 'Assignee'].map((c) => ({ key: c, content: c })) }}
                  rows={issueRows}
                  rowsPerPage={20}
                  emptyView="No issues in this version"
                />
              </Box>
            </TabPanel>
            <TabPanel>
              <Box xcss={xcss({ paddingTop: 'space.200', width: '100%' })}>
                <Stack space="space.100">
                  <Text>Built from finished issues only. Copy it into your changelog or a Confluence page.</Text>
                  <CodeBlock language="markdown" text={notes || ''} showLineNumbers={false} />
                </Stack>
              </Box>
            </TabPanel>
            <TabPanel>
              <Box xcss={xcss({ paddingTop: 'space.200', width: '100%' })}>
                <Stack space="space.150">
                  {decisions.length === 0 ? (
                    <Text>No decision recorded for this version yet. When the team makes the call, record it here (or ask Release Captain in Rovo) so the reason is not lost.</Text>
                  ) : (
                    decisions.map((d) => (
                      <Box key={d.at} xcss={stat}>
                        <Stack space="space.075">
                          <Inline space="space.100" alignBlock="center">
                            <Lozenge appearance={DECISION_APPEARANCE[d.decision]} isBold>{DECISION_LABEL[d.decision]}</Lozenge>
                            <Text>{`${d.at.slice(0, 16).replace('T', ' ')} UTC · ${d.by?.name || 'unknown'}`}</Text>
                          </Inline>
                          <Text><Strong>Reason: </Strong>{d.reason}</Text>
                          <Text size="small">
                            {`Evidence at the time: ${VERDICT[d.snapshot.verdict].label}, score ${d.snapshot.score}/100, ${d.snapshot.openIssues} open issue(s)` +
                              (d.snapshot.findings.length ? `, ${d.snapshot.findings.map((f) => f.title).join('; ')}` : '')}
                          </Text>
                        </Stack>
                      </Box>
                    ))
                  )}
                </Stack>
              </Box>
            </TabPanel>
          </Tabs>
        </Stack>
      ) : null}

      <ModalTransition>
        {modalOpen ? (
          <Modal onClose={() => setModalOpen(false)}>
            <ModalHeader>
              <ModalTitle>{`Record the call for ${version}`}</ModalTitle>
            </ModalHeader>
            <ModalBody>
              <Stack space="space.200">
                <Text>ShipCall saves your decision with a snapshot of today's evidence, so anyone can see later why the release shipped or waited.</Text>
                <RadioGroup
                  name="decision"
                  value={decision}
                  onChange={(e) => setDecision(e.target.value)}
                  options={[
                    { label: 'GO, ship it', value: 'GO' },
                    { label: 'NO-GO, do not ship', value: 'NO_GO' },
                    { label: 'DELAY, move the date', value: 'DELAY' },
                  ]}
                />
                <Stack space="space.050">
                  <Label labelFor="reason">Reason</Label>
                  <TextArea id="reason" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. PAY-41 is cosmetic, fix goes in 2.4.1" />
                </Stack>
              </Stack>
            </ModalBody>
            <ModalFooter>
              <Button appearance="subtle" onClick={() => setModalOpen(false)}>Cancel</Button>
              <Button appearance="primary" onClick={save} isDisabled={saving || reason.trim().length < 5}>Save decision</Button>
            </ModalFooter>
          </Modal>
        ) : null}
      </ModalTransition>
    </Stack>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
