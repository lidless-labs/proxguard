import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseAllConfigs } from '../src/parsers';
import { allRules } from '../src/rules';
import { hydrateStoredReport } from '../src/store/auditStore';
import { generateAuditReport } from '../src/utils/scoring';
import { readFixture } from './helpers';

const auditDate = new Date('2026-12-06');
const ruleId = 'pve-release-eol';

function versionLine(version: string): string {
  return `pve-manager/${version}/0123456789abcdef (running kernel: 6.8.12-9-pve)`;
}

function auditVersion(pveversion: string, date = auditDate) {
  const report = generateAuditReport(parseAllConfigs({ pveversion }), allRules, date);
  assert.ok(report);
  assert.deepEqual(report.findings.map(({ rule }) => rule.id), [ruleId]);
  return report;
}

test('plain pveversion identifies the manager and running kernel', () => {
  const pveversion = readFixture('pve-release-eol.fail.pveversion');
  assert.deepEqual(parseAllConfigs({ pveversion }).pveversion, {
    managerVersion: '8.4.1',
    runningKernel: '6.8.12-9-pve',
  });
});

test('verbose output uses pve-manager for the version and the running kernel from proxmox-ve', () => {
  const pveversion = readFixture('pve-release-eol.pass.pveversion').replaceAll('\n', '\r\n');
  assert.deepEqual(parseAllConfigs({ pveversion }).pveversion, {
    managerVersion: '9.3.1',
    runningKernel: '7.0.6-2-pve',
  });
});

for (const [version, passed, severity, score] of [
  ['8.4.1', false, 'high', 75],
  ['9.3.1', true, 'high', 100],
  ['9.1.4', false, 'info', 95],
  ['9.10.1', true, 'high', 100],
  ['7.4-3', false, 'high', 75],
] as const) {
  test(`pve-manager ${version} scores ${score} on 2026-12-06`, () => {
    const report = auditVersion(versionLine(version));
    const [finding] = report.findings;
    assert.equal(finding.result.passed, passed);
    assert.equal(finding.rule.severity, severity);
    assert.ok(finding.result.evidence.includes(version));
    assert.deepEqual(report.categories.map((category) => category.category), ['api']);
    assert.equal(report.overallScore, score);
  });
}

test('PVE 8 remains supported through August 2026 UTC', () => {
  const input = versionLine('8.4.1');
  assert.equal(auditVersion(input, new Date('2026-08-31T23:59:59Z')).findings[0].result.passed, true);
  assert.equal(auditVersion(input, new Date('2026-09-01T00:00:00Z')).findings[0].result.passed, false);
});

test('omitted and whitespace-only pveversion leave the API score unchanged', () => {
  const otherInput = { pveproxy: '# No access controls' };
  const omitted = generateAuditReport(parseAllConfigs(otherInput), allRules, auditDate);
  assert.ok(omitted);
  assert.equal(omitted.findings.some(({ rule }) => rule.id === ruleId), false);
  assert.equal(omitted.overallScore, 90);
  assert.deepEqual(generateAuditReport(
    parseAllConfigs({ ...otherInput, pveversion: ' \n ' }), allRules, auditDate,
  ), omitted);
  assert.equal(generateAuditReport(parseAllConfigs({ pveversion: '  ' }), allRules, auditDate), null);
});

for (const input of ['proxmox-ve: 9.3.0 (running kernel: 7.0.6-2-pve)', versionLine('10.0.1')]) {
  test(`release support is unscored for "${input}"`, () => {
    const report = auditVersion(input);
    assert.equal(report.findings[0].result.skipped, true);
    assert.deepEqual(report.categories, []);
  });
}

test('hydrated reports retain the release finding severity', () => {
  const report = auditVersion(versionLine('9.1.4'));
  const stored = JSON.parse(JSON.stringify(report));
  const hydrated = hydrateStoredReport(stored);
  assert.equal(hydrated?.findings[0].rule.severity, 'info');
  assert.equal(hydrated?.categories[0].findings[0].rule.severity, 'info');
});
