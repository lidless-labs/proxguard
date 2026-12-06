import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseAllConfigs, parseLXCConfig } from '../src/parsers';
import { allRules } from '../src/rules';
import { generateAuditReport } from '../src/utils/scoring';

function audit(lxc: string) {
  const report = generateAuditReport(parseAllConfigs({ 'lxc.conf': lxc }), allRules);
  assert.ok(report);
  return report;
}

function result(lxc: string, id: string) {
  const finding = audit(lxc).findings.find(finding => finding.rule.id === id);
  assert.ok(finding, `Expected finding for ${id}`);
  return finding.result;
}

function failedIds(lxc: string) {
  return audit(lxc).findings.filter(finding => !finding.result.passed)
    .map(finding => finding.rule.id).sort();
}

for (const separator of [':', '=']) {
  test(`AppArmor unconfined and idmap parse with "${separator}"`, () => {
    assert.deepEqual(failedIds(
      `lxc.idmap ${separator} u 0 100000 65536\nlxc.apparmor.profile ${separator} unconfined`,
    ), ['container-apparmor-unconfined']);
  });
}

for (const section of ['[snap1]', '[pve:pending]']) {
  test(`the live configuration ends before ${section}`, () => {
    assert.deepEqual(failedIds(`unprivileged: 1
  ${section}
unprivileged: 0
features: nesting=1,keyctl=1
lxc.apparmor.profile: unconfined
lxc.cgroup2.devices.allow: a
lxc.cgroup.devices.allow: a
dev0: /dev/ttyUSB0`), []);
  });
}

test('each container has its own live configuration', () => {
  const evidence = result(`# /etc/pve/lxc/100.conf
unprivileged: 1
[pre-upgrade]
lxc.apparmor.profile: unconfined
[CT:101]
unprivileged: 1
lxc.apparmor.profile: unconfined
[pve:pending]
lxc.apparmor.profile: generated`, 'container-apparmor-unconfined').evidence;
  assert.match(evidence, /CT 101/);
  assert.doesNotMatch(evidence, /CT 100/);
});

test('nesting and keyctl trigger separate rules', () => {
  assert.deepEqual(failedIds('unprivileged: 1\nfeatures: nesting=1,keyctl=1'), [
    'container-nesting', 'container-risky-features',
  ]);
});

for (const features of ['keyctl=1', 'fuse=true', 'mknod=1', 'mount=nfs;cifs']) {
  test(`flags enabled feature ${features}`, () => {
    assert.equal(result(`features: ${features}`, 'container-risky-features').passed, false);
  });
}

test('disabled and unrelated features pass', () => {
  assert.equal(result(
    'features: keyctl=0,fuse=false,mknod=0,mount=,force_rw_sys=1', 'container-risky-features',
  ).passed, true);
});

for (const directive of [
  'lxc.cgroup2.devices.allow: a',
  'lxc.cgroup2.devices.allow=c *:* rwm',
  'dev0: /dev/ttyUSB0',
  'dev12: path=/dev/ttyUSB1,deny-write=1',
]) {
  test(`flags broad access or device passthrough in ${directive}`, () => {
    assert.equal(result(directive, 'container-device-access').passed, false);
  });
}

test('checks all allow entries and allows specific device grants', () => {
  const specific = 'lxc.cgroup2.devices.allow: c 1:3 rwm';
  assert.equal(result(specific, 'container-device-access').passed, true);
  assert.equal(result(`lxc.cgroup2.devices.allow: b *:* rwm\n${specific}`, 'container-device-access').passed, false);
});

test('cgroup v1 keys trigger only the legacy cgroup rule', () => {
  assert.deepEqual(failedIds('unprivileged: 1\nlxc.cgroup.memory.limit_in_bytes = 1073741824'), [
    'container-cgroup-v1-keys',
  ]);
});

test('blank LXC input leaves container findings and scoring unevaluated', () => {
  const report = generateAuditReport(parseAllConfigs({
    'sshd_config': 'Port 2222',
    'lxc.conf': ' \n\t',
  }), allRules);
  assert.ok(report);
  assert.deepEqual(report.inputFiles, ['sshd_config']);
  assert.deepEqual(report.categories.map(category => category.category), ['ssh']);
  assert.ok(report.findings.every(finding => finding.rule.category !== 'container'));
});

test('review: comment-only or header-only lxc.conf stays out of the score', () => {
  for (const input of ['# /etc/pve/lxc/100.conf', '# Container 100\n\n', '#description line\n#another']) {
    const report = generateAuditReport(parseAllConfigs({ 'lxc.conf': input, 'sshd_config': 'PermitRootLogin no' }), allRules);
    assert.ok(report);
    assert.equal(report.categories.some(c => c.category === 'container'), false, input);
  }
});

test('review: an explicit unprivileged: 0 wins over lxc.idmap', () => {
  const [ct] = parseLXCConfig('unprivileged: 0\nlxc.idmap: u 0 100000 65536').containers;
  assert.equal(ct.unprivileged, false);
  const [mapped] = parseLXCConfig('hostname: ct\nlxc.idmap: u 0 100000 65536').containers;
  assert.equal(mapped.unprivileged, true);
});

test('review: device access covers /dev bind mounts and ignores mknod-only grants', () => {
  const access = (conf: string) =>
    generateAuditReport(parseAllConfigs({ 'lxc.conf': conf }), allRules)
      ?.findings.find(f => f.rule.id === 'container-device-access')?.result.passed;

  assert.equal(access('unprivileged: 1\nlxc.mount.entry: /dev/dri dev/dri none bind,optional,create=dir'), false);
  assert.equal(access('unprivileged: 1\nlxc.cgroup2.devices.allow: c *:* m'), true);
  assert.equal(access('unprivileged: 1\nlxc.cgroup2.devices.allow: b *:* m'), true);
  assert.equal(access('unprivileged: 1\nlxc.cgroup2.devices.allow: c *:* rwm'), false);
  assert.equal(access('unprivileged: 1\nlxc.mount.entry: /mnt/data mnt/data none bind 0 0'), true);
});
