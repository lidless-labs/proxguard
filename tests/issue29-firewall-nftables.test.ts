import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseAllConfigs, parseClusterFirewall } from '../src/parsers/index';
import { allRules } from '../src/rules/index';
import { generateAuditReport } from '../src/utils/scoring';
import { readFixture } from './helpers';

const forwardRule = '[RULES]\nFORWARD DROP -dest 192.0.2.10 -p tcp -dport 443';
const nftRuleset = readFixture('nftables-not-loaded.pass.nft');
const nftHost = '[OPTIONS]\nnftables: 1';

function audit(inputs: Parameters<typeof parseAllConfigs>[0]) {
  const report = generateAuditReport(parseAllConfigs(inputs), allRules);
  assert.ok(report);
  return report;
}

function finding(report: ReturnType<typeof audit>, id: string) {
  return report.findings.find(f => f.rule.id === id)?.result;
}

test('the firewall parser keeps the FORWARD direction and rule options', () => {
  assert.deepEqual(parseClusterFirewall(forwardRule).rules, [{
    type: 'FORWARD', action: 'DROP', enable: true, dest: '192.0.2.10', proto: 'tcp', dport: '443',
  }]);
});

test('node firewall options are parsed as typed values', () => {
  const { hostFirewall } = parseAllConfigs({
    'host.fw': `[OPTIONS]
policy_forward: drop
log_level_forward: info
nftables: 1
ebtables: 0
tcpflags: 1
nosmurfs: 0
protection_synflood: 1
`,
  });
  assert.ok(hostFirewall);
  assert.equal(hostFirewall.policyForward, 'DROP');
  assert.equal(hostFirewall.logLevelForward, 'info');
  assert.equal(hostFirewall.nftables, true);
  assert.equal(hostFirewall.ebtables, false);
  assert.equal(hostFirewall.tcpflags, true);
  assert.equal(hostFirewall.nosmurfs, false);
  assert.equal(hostFirewall.protectionSynflood, true);
});

test('the selected backend controls whether cluster forward rules and policies are active', () => {
  for (const cluster of [forwardRule, '[OPTIONS]\npolicy_forward: DROP']) {
    const inputs = { 'cluster.fw': cluster };
    assert.equal(finding(audit({ ...inputs, 'host.fw': '[OPTIONS]\nenable: 1' }), 'forward-rules-inactive')?.passed, false);
    assert.equal(finding(audit({ ...inputs, 'host.fw': nftHost }), 'forward-rules-inactive')?.passed, true);
    assert.equal(finding(audit(inputs), 'forward-rules-inactive'), undefined);
  }
});

test('the node can define forward rules or a forward policy without cluster.fw', () => {
  for (const host of [forwardRule, '[OPTIONS]\npolicy_forward: DROP']) {
    const report = audit({ 'host.fw': host });
    assert.equal(finding(report, 'forward-rules-inactive')?.passed, false);
    assert.deepEqual(report.categories.map(c => [c.category, c.score]), [['firewall', 90]]);
  }
});

test('nft parses base chains in both list output and skeleton syntax', () => {
  for (const [nft, live] of [[nftRuleset, true], [readFixture('issue29-skeleton.nft'), false]] as const) {
    const config = parseAllConfigs({ nft });
    // Script syntax comes from the skeleton, which prints without loading anything.
    assert.equal(config.nft?.hasProxmoxFirewall, live);
    assert.deepEqual(config.nft?.tables, [
      { family: 'inet', name: 'proxmox-firewall', chains: [
        { name: 'host-bridge-input', hook: 'input', policy: 'accept' },
        { name: 'input', hook: 'input', policy: 'drop' },
        { name: 'output', hook: 'output', policy: 'accept' },
        { name: 'forward', hook: 'forward', policy: 'accept' },
      ] },
      { family: 'bridge', name: 'proxmox-firewall-guests', chains: [
        { name: 'vm-out', hook: 'prerouting', policy: 'accept' },
      ] },
    ]);
  }
});

test('with the nftables backend loaded, iptables-save is ignored and policy_in decides', () => {
  const iptablesAccept = '*filter\n:INPUT ACCEPT [0:0]\nCOMMIT';

  // The issue #29 false positive: an empty iptables INPUT chain on an nftables host.
  const drop = finding(
    audit({ iptables: iptablesAccept, 'cluster.fw': '[OPTIONS]\npolicy_in: DROP', nft: nftRuleset }),
    'default-accept-input',
  );
  assert.equal(drop?.passed, true);

  // The nft base chain policy is not policy_in, so it cannot hide policy_in: ACCEPT.
  const accept = finding(
    audit({ 'cluster.fw': '[OPTIONS]\npolicy_in: ACCEPT', nft: nftRuleset }),
    'default-accept-input',
  );
  assert.equal(accept?.passed, false);
  assert.match(accept.evidence, /policy_in=ACCEPT/);

  // Without cluster.fw there is no policy_in to read.
  assert.equal(finding(audit({ nft: nftRuleset }), 'default-accept-input')?.skipped, true);

  // An unrelated nft table does not mean the Proxmox backend is active, so iptables still counts.
  assert.equal(
    finding(audit({ iptables: iptablesAccept, nft: 'table inet unrelated {}' }), 'default-accept-input')?.passed,
    false,
  );
});

test('only the inet Proxmox table confirms nftables is loaded', () => {
  const inputs = { 'host.fw': nftHost };
  assert.equal(finding(audit({ ...inputs, nft: nftRuleset }), 'nftables-not-loaded')?.passed, true);
  assert.equal(finding(audit({ ...inputs, nft: 'table bridge proxmox-firewall {}' }), 'nftables-not-loaded')?.passed, false);
  assert.equal(finding(audit({ nft: nftRuleset }), 'nftables-not-loaded')?.skipped, true);
});

test('blank inputs leave findings unevaluated and out of the score', () => {
  for (const blank of ['', ' \n\t']) {
    const config = parseAllConfigs({ 'host.fw': blank, nft: blank });
    assert.equal(config.hostFirewall, undefined);
    assert.equal(config.nft, undefined);
    assert.equal(generateAuditReport(config, allRules), null);

    const report = audit({ 'cluster.fw': forwardRule, 'host.fw': blank, nft: blank });
    assert.deepEqual(report.inputFiles, ['cluster.fw']);
    assert.equal(finding(report, 'forward-rules-inactive'), undefined);

    const hostReport = audit({ 'host.fw': nftHost, nft: blank });
    assert.equal(finding(hostReport, 'nftables-not-loaded'), undefined);
  }
});

test('review: disabled, security group and ACCEPT forward settings are not reported as ignored', () => {
  const host = '[OPTIONS]\nnftables: 0';
  for (const cluster of [
    '[RULES]\n|FORWARD DROP -dest 192.0.2.10',
    '[group web]\nFORWARD DROP -dest 192.0.2.10',
    '[RULES]\nFORWARD ACCEPT -dest 192.0.2.10',
    '[OPTIONS]\npolicy_forward: ACCEPT',
  ]) {
    assert.equal(finding(audit({ 'cluster.fw': cluster, 'host.fw': host }), 'forward-rules-inactive')?.passed, true, cluster);
  }
  for (const cluster of ['[RULES]\nFORWARD REJECT -dest 192.0.2.10', '[OPTIONS]\npolicy_forward: DROP']) {
    assert.equal(finding(audit({ 'cluster.fw': cluster, 'host.fw': host }), 'forward-rules-inactive')?.passed, false, cluster);
  }
});

test('review: the skeleton does not count as a loaded nftables firewall', () => {
  const skeleton = readFixture('issue29-skeleton.nft');
  assert.equal(finding(audit({ 'host.fw': nftHost, nft: skeleton }), 'nftables-not-loaded')?.passed, false);
});

test('review: pve-firewall on iptables keeps INPUT at ACCEPT and jumps to PVEFW-INPUT', () => {
  const managed = '*filter\n:INPUT ACCEPT [0:0]\n-A INPUT -j PVEFW-INPUT\nCOMMIT';
  const unmanaged = '*filter\n:INPUT ACCEPT [0:0]\nCOMMIT';
  const enabledDrop = '[OPTIONS]\nenable: 1\npolicy_in: DROP';

  // Normal firewalled node: policy_in decides.
  assert.equal(finding(audit({ iptables: managed, 'cluster.fw': enabledDrop }), 'default-accept-input')?.passed, true);
  // policy_in is unknown without cluster.fw.
  assert.equal(finding(audit({ iptables: managed }), 'default-accept-input')?.skipped, true);
  // Firewall enabled in cluster.fw but not loaded on this node.
  const notLoaded = finding(audit({ iptables: unmanaged, 'cluster.fw': enabledDrop }), 'default-accept-input');
  assert.equal(notLoaded?.passed, false);
  assert.match(notLoaded.evidence, /no PVEFW-INPUT jump/);
  // The same iptables-save from an nftables node is not evidence of anything.
  assert.equal(
    finding(audit({ iptables: unmanaged, 'cluster.fw': enabledDrop, 'host.fw': nftHost }), 'default-accept-input')?.passed,
    true,
  );
  // Firewall disabled: the raw iptables policy is what applies.
  assert.equal(
    finding(audit({ iptables: unmanaged, 'cluster.fw': '[OPTIONS]\nenable: 0\npolicy_in: DROP' }), 'default-accept-input')?.passed,
    false,
  );
});
