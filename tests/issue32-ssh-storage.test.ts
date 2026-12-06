import assert from 'node:assert/strict';
import { test } from 'node:test';
import { getSample } from '../src/data/index';
import { parseAllConfigs, parseSSHConfig, parseStorageConfig } from '../src/parsers/index';
import { allRules } from '../src/rules/index';
import { generateAuditReport } from '../src/utils/scoring';
import { readFixture } from './helpers';

test('SSH keeps the first global value regardless of keyword case', () => {
  assert.equal(parseSSHConfig('PermitRootLogin no\nPermitRootLogin yes').permitRootLogin, 'no');

  const ssh = parseSSHConfig('PasswordAuthentication no\npasswordauthentication yes\nMatch User backup\nMaxAuthTries 10');
  assert.equal(ssh.passwordAuthentication, 'no');
  assert.equal(ssh.maxAuthTries, null);
  assert.deepEqual(ssh.rawDirectives, { PasswordAuthentication: 'no' });
});

test('SSH accepts a quoted value with an equals separator and an inline comment', () => {
  const ssh = parseSSHConfig('PermitRootLogin = "no" # global setting\nPermitRootLogin yes');
  assert.equal(ssh.permitRootLogin, 'no');
});

test('SSH retains repeated OpenSSH directives in input order', () => {
  const ssh = parseSSHConfig('AllowUsers backup\nallowusers audit\nPort 2222\nport 22');
  assert.equal(ssh.rawDirectives.AllowUsers, 'backup\naudit');
  assert.equal(ssh.rawDirectives.Port, '2222\n22');
});

test('effective sshd output passes the root password check', () => {
  const report = generateAuditReport(parseAllConfigs({
    sshd_config: 'permitrootlogin prohibit-password\npasswordauthentication no\nport 2222\n',
  }), allRules);
  const finding = report?.findings.find(({ rule }) => rule.id === 'root-ssh-password');
  assert.equal(finding?.result.passed, true);
  assert.match(finding.result.evidence, /PermitRootLogin=prohibit-password, PasswordAuthentication=no/);
});

test('SSH port check fails when an additional Port directive specifies 22', () => {
  const report = generateAuditReport(parseAllConfigs({
    sshd_config: 'port 2222\nport 22\nport 2200\n',
  }), allRules);
  assert.equal(report?.findings.find(({ rule }) => rule.id === 'ssh-default-port')?.result.passed, false);
});

test('storage parses NVMe over Fabrics and PBS encryption settings', () => {
  const nvme = parseStorageConfig(readFixture('storage-removed-options.pass.storage.cfg'));
  assert.equal(nvme.entries.find(({ id }) => id === 'fabric')?.type, 'nvmeof');

  const [pbs] = parseStorageConfig(readFixture('pbs-unencrypted.pass.storage.cfg')).entries;
  assert.equal(pbs.encryptionKey, 'a9:ee:c8:02:13:2d:53:2c:98:00:00:00:00:00:00:00');
  assert.equal(pbs.masterPubkey, '1');
});

test('maxfiles 0 is reported as an obsolete setting', () => {
  const report = generateAuditReport(parseAllConfigs({
    'storage.cfg': 'dir: local\n\tmaxfiles 0\n',
  }), allRules);
  const finding = report?.findings.find(({ rule }) => rule.id === 'storage-removed-options');
  assert.equal(finding?.result.passed, false);
  assert.match(finding.result.evidence, /local \(maxfiles\)/);
  assert.equal(report?.overallScore, 95);
});

test('storage reports only the PBS stanzas without a client encryption key', () => {
  const report = generateAuditReport(parseAllConfigs({
    'storage.cfg': ['fail', 'pass'].map((outcome) => readFixture(`pbs-unencrypted.${outcome}.storage.cfg`)).join('\n'),
  }), allRules);
  const finding = report?.findings.find(({ rule }) => rule.id === 'pbs-unencrypted');
  assert.equal(finding?.result.passed, false);
  assert.match(finding.result.evidence, /backup-plain/);
  assert.doesNotMatch(finding.result.evidence, /backup-encrypted/);
  assert.equal(report?.overallScore, 90);
});

test('blank storage input leaves storage rules and scores out of an audit', () => {
  const report = generateAuditReport(parseAllConfigs({
    'sshd_config': 'permitrootlogin no\npasswordauthentication no\nport 2222\n',
    'storage.cfg': ' \n\t',
  }), allRules);
  assert.deepEqual(report?.inputFiles, ['sshd_config']);
  assert.deepEqual(report?.categories.map(({ category }) => category), ['ssh']);
  assert.ok(report?.findings.every(({ rule }) => rule.category !== 'storage'));
  assert.equal(report.overallScore, 100);
});

test('the demo audits exercise the new storage checks and preserve their grades', () => {
  for (const [sample, grade, passed] of [
    ['insecure', 'F', false],
    ['partial', 'C', false],
    ['hardened', 'A', true],
  ] as const) {
    const report = generateAuditReport(parseAllConfigs(getSample(sample)), allRules);
    assert.equal(report?.overallGrade, grade, sample);
    for (const id of ['storage-removed-options', 'pbs-unencrypted']) {
      assert.equal(report.findings.find(({ rule }) => rule.id === id)?.result.passed, passed, `${sample} ${id}`);
    }
  }
});

test('review: a port on ListenAddress counts toward the SSH port check', () => {
  const ports = (input: string) => parseSSHConfig(input).ports;

  // Port only applies to addresses without their own port.
  assert.deepEqual(ports('Port 2222\nListenAddress 192.0.2.1:22'), [22]);
  assert.deepEqual(ports('Port 2222\nListenAddress 192.0.2.1:22\nListenAddress 192.0.2.2'), [2222, 22]);
  assert.deepEqual(ports('ListenAddress [2001:db8::1]:2200\nListenAddress 192.0.2.2'), [22, 2200]);
  // An unbracketed IPv6 address has no port of its own.
  assert.deepEqual(ports('Port 2222\nListenAddress 2001:db8::1'), [2222]);
  // sshd -T prints a port on every listenaddress line.
  assert.deepEqual(ports('port 22\nlistenaddress 0.0.0.0:2222\nlistenaddress [::]:2222'), [2222]);
});
