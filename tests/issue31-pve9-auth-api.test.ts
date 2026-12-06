import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseAllConfigs, parsePveproxyConfig } from '../src/parsers/index';
import { allRules } from '../src/rules/index';
import type { ConfigFileType } from '../src/types';
import { generateAuditReport } from '../src/utils/scoring';

function audit(inputs: Partial<Record<ConfigFileType, string>>) {
  const report = generateAuditReport(parseAllConfigs(inputs), allRules);
  assert.ok(report);
  return report;
}

function finding(report: ReturnType<typeof audit>, id: string) {
  const result = report.findings.find((entry) => entry.rule.id === id)?.result;
  assert.ok(result, `${id} must be evaluated`);
  assert.notEqual(result.skipped, true);
  return result;
}

test('removed privileges names roles listing the exact VM.Monitor privilege', () => {
  const obsolete = audit({ 'user.cfg': 'role:Monitor:VM.Audit,VM.Monitor:' });
  const result = finding(obsolete, 'removed-privileges');
  assert.equal(result.passed, false);
  assert.match(result.evidence, /\bMonitor\b/);

  const supported = audit({ 'user.cfg': 'role:Ops:VM.Audit,Sys.Audit:' });
  assert.equal(finding(supported, 'removed-privileges').passed, true);
});

test('datacenter.cfg alone scores only its token policy in API', () => {
  const policy = 'token-policy: require-expiry=1,require-privilege-separation=1,max-lifetime=7776000';
  const inputs = { 'datacenter.cfg': policy };
  assert.deepEqual(parseAllConfigs(inputs).datacenter?.tokenPolicy, {
    'require-expiry': '1',
    'require-privilege-separation': '1',
    'max-lifetime': '7776000',
  });
  const report = audit(inputs);
  assert.deepEqual(report.inputFiles, ['datacenter.cfg']);
  assert.deepEqual(report.categories.map(({ category, score }) => [category, score]), [['api', 100]]);
  assert.deepEqual(report.findings.map(({ rule }) => rule.id), ['no-token-policy']);
  assert.equal(finding(report, 'no-token-policy').passed, true);

  for (const content of [
    '# No policy',
    'token-policy: max-lifetime=7776000,require-privilege-separation=1',
    'token-policy: require-expiry=1,require-privilege-separation=0',
  ]) {
    assert.equal(finding(audit({ 'datacenter.cfg': content }), 'no-token-policy').passed, false, content);
  }
});

test('omitted and blank datacenter.cfg do not affect the API score', () => {
  const inputs = { 'user.cfg': 'user:operator@pve:1:0::::::' };
  const baseline = audit(inputs);
  const blank = audit({ ...inputs, 'datacenter.cfg': ' \n\t' });
  assert.deepEqual(blank.inputFiles, baseline.inputFiles);
  assert.deepEqual(blank.categories, baseline.categories);
  for (const report of [baseline, blank]) {
    assert.ok(!report.findings.some(({ rule }) => rule.id === 'no-token-policy'));
  }
});

test('legacy factors still count toward enrollment but trigger a separate finding', () => {
  const report = audit({
    'user.cfg': 'user:operator@pve:1:0::::::',
    'tfa.json': JSON.stringify([{ userid: 'operator@pve', entries: [{ type: 'u2f' }] }]),
  });
  assert.equal(finding(report, 'no-2fa-users').passed, true);
  const result = finding(report, 'legacy-second-factor');
  assert.equal(result.passed, false);
  assert.match(result.evidence, /operator@pve/);
});

test('legacy-only checks ignore recovery and disabled entries and accept an enabled modern factor', () => {
  const report = audit({
    'tfa.json': JSON.stringify([
      { userid: 'legacy@pve', entries: [{ type: 'yubico' }, { type: 'recovery' }, { type: 'totp', enable: false }] },
      { userid: 'mixed@pve', entries: [{ type: 'u2f' }, { type: 'webauthn' }] },
      { userid: 'recovery@pve', entries: [{ type: 'recovery' }, { type: 'u2f', enable: false }] },
    ]),
  });
  const result = finding(report, 'legacy-second-factor');
  assert.equal(result.passed, false);
  assert.match(result.evidence, /legacy@pve/);
  assert.doesNotMatch(result.evidence, /mixed@pve|recovery@pve/);
});

test('pveproxy flags weak cipher names and disabled TLS 1.3', () => {
  for (const [pveproxy, passed] of [
    ['CIPHERS="HIGH:!aNULL:!MD5"', true],
    ['CIPHERS="RC4-SHA:HIGH"', false],
    ['CIPHERS="HIGH:DES-CBC3-SHA"', false],
    ['CIPHERS="HIGH:!EXP:!3DES:!NULL:!RC4:!EXPORT"', true],
    ['CIPHERS="HIGH"\nDISABLE_TLS_1_3=1', false],
    ['DISABLE_TLS_1_2=1\nDISABLE_TLS_1_3=0', true],
  ] as const) {
    assert.equal(finding(audit({ pveproxy }), 'pveproxy-weak-tls').passed, passed, pveproxy);
  }
});

test('pveproxy retains both TLS switches and CIPHERSUITES', () => {
  const proxy = parsePveproxyConfig(
    'DISABLE_TLS_1_2=1\nDISABLE_TLS_1_3="0"\nCIPHERSUITES=TLS_AES_256_GCM_SHA384',
  );
  assert.equal(proxy.disableTls12, '1');
  assert.equal(proxy.disableTls13, '0');
  assert.equal(proxy.cipherSuites, 'TLS_AES_256_GCM_SHA384');
});

test('review: cipher entries that remove or reorder do not count as weak', () => {
  for (const ciphers of ['HIGH:-RC4:-3DES', 'HIGH:+3DES', 'HIGH:!eNULL:!LOW:!EXP']) {
    assert.equal(finding(audit({ pveproxy: `CIPHERS="${ciphers}"` }), 'pveproxy-weak-tls').passed, true, ciphers);
  }
});

test('review: eNULL, EXP, LOW and anonymous DH names count as weak', () => {
  for (const ciphers of ['HIGH:eNULL', 'HIGH:LOW', 'HIGH:EXP', 'ADH-AES256-SHA:HIGH', 'AECDH-AES128-SHA:HIGH']) {
    assert.equal(finding(audit({ pveproxy: `CIPHERS="${ciphers}"` }), 'pveproxy-weak-tls').passed, false, ciphers);
  }
});

test('review: token-policy accepts every Proxmox boolean spelling', () => {
  const datacenter = 'token-policy: require-expiry=true,require-privilege-separation=yes';
  assert.equal(finding(audit({ 'datacenter.cfg': datacenter }), 'no-token-policy').passed, true);
  const off = 'token-policy: require-expiry=0,require-privilege-separation=on';
  assert.equal(finding(audit({ 'datacenter.cfg': off }), 'no-token-policy').passed, false);
});
