/**
 * Container Security Rules
 * Evaluates LXC container configurations for privilege escalation risks.
 */
import type { ContainerConfig, ParsedConfig, RuleResult, SecurityRule } from '../types';

function checkContainerSettings(
  config: ParsedConfig,
  flaggedSettings: (container: ContainerConfig) => string[],
  passEvidence: string,
): RuleResult {
  const containers = config.containers?.containers ?? [];
  if (containers.length === 0) {
    return { passed: false, skipped: true, evidence: 'No container settings found in the supplied input' };
  }
  const matches = containers.flatMap(container => {
    const settings = flaggedSettings(container);
    return settings.length ? [`CT ${container.id}: ${settings.join(', ')}`] : [];
  });
  return { passed: matches.length === 0, evidence: matches.length ? matches.join(' | ') : passEvidence };
}

export const containerRules: SecurityRule[] = [
  {
    id: 'privileged-containers',
    category: 'container',
    severity: 'high',
    title: 'Privileged LXC Containers Detected',
    description:
      'One or more LXC containers are running in privileged mode. Privileged containers share the host\'s UID namespace, meaning a root escape in the container gives root on the host.',
    cisBenchmark: 'PVE-CT-001',
    test: (config) => {
      const containers = config.containers;
      if (!containers || containers.containers.length === 0) {
        return { passed: false, skipped: true, evidence: 'No container settings found in the supplied input' };
      }

      const privileged = containers.containers.filter(
        c => c.unprivileged === false || c.unprivileged === null
      );

      if (privileged.length > 0) {
        const ids = privileged.map(c => `CT ${c.id}${c.hostname ? ` (${c.hostname})` : ''}`);
        return {
          passed: false,
          evidence: `${privileged.length} privileged container(s): ${ids.join(', ')}`,
          details:
            'Privileged containers can potentially escape to the host. Convert to unprivileged where possible.',
        };
      }

      return {
        passed: true,
        evidence: `All ${containers.containers.length} container(s) are unprivileged`,
      };
    },
    remediation:
      'Convert containers to unprivileged mode. Backup, destroy, and recreate with "unprivileged: 1" in the container config. Note: some workloads require privileged mode (e.g., Docker-in-LXC).',
    remediationScript: `# Check container privilege status
pct config <CTID> | grep unprivileged
# To convert: backup, destroy, restore as unprivileged
# vzdump <CTID> --storage local
# pct restore <new-CTID> <backup-file> --unprivileged 1`,
  },

  {
    id: 'container-nesting',
    category: 'container',
    severity: 'medium',
    title: 'Container Nesting Enabled',
    description:
      'One or more containers have the nesting feature enabled. Nesting allows running containers inside containers (e.g., Docker in LXC) but increases the attack surface.',
    cisBenchmark: 'PVE-CT-002',
    test: (config) => {
      const containers = config.containers;
      if (!containers || containers.containers.length === 0) {
        return { passed: false, skipped: true, evidence: 'No container settings found in the supplied input' };
      }

      const nested = containers.containers.filter(c => c.nesting);

      if (nested.length > 0) {
        const ids = nested.map(c => `CT ${c.id}${c.hostname ? ` (${c.hostname})` : ''}`);
        return {
          passed: false,
          evidence: `${nested.length} container(s) with nesting: ${ids.join(', ')}`,
          details:
            'Nesting grants additional kernel capabilities that increase container escape risk.',
        };
      }

      return {
        passed: true,
        evidence: `No containers have nesting enabled`,
      };
    },
    remediation:
      'Disable nesting unless required for Docker/Podman workloads. Remove "features: nesting=1" from container config.',
    remediationScript: `# Check nesting status
pct config <CTID> | grep features
# Disable nesting
pct set <CTID> --features nesting=0`,
  },

  {
    id: 'container-apparmor-unconfined',
    category: 'container',
    severity: 'high',
    title: 'Container AppArmor Profile Is Unconfined',
    description: 'An unconfined AppArmor profile disables AppArmor restrictions for the container.',
    cisBenchmark: 'PVE-CT-003',
    requiresInput: 'lxc.conf',
    test: config => checkContainerSettings(
      config,
      c => c.appArmorProfile === 'unconfined' ? ['lxc.apparmor.profile = unconfined'] : [],
      'No containers set the AppArmor profile to unconfined',
    ),
    remediation:
      'Remove the unconfined AppArmor override from the live section of /etc/pve/lxc/<CTID>.conf. Restart the container to apply its default profile.',
    remediationScript: `echo 'Review /etc/pve/lxc/<CTID>.conf on the Proxmox host.'
echo 'Remove the unconfined lxc.apparmor.profile line before the first section header.'
echo 'Restart the container with pct reboot <CTID>.'`,
  },
  {
    id: 'container-device-access',
    category: 'container',
    severity: 'high',
    title: 'Container Has Broad Device Access or Device Passthrough',
    description: 'Broad device permissions and host device passthrough give a container direct access to host devices.',
    cisBenchmark: 'PVE-CT-004',
    requiresInput: 'lxc.conf',
    test: config => checkContainerSettings(
      config,
      c => [
        ...c.cgroup2DeviceAllows
          // "a" allows every device. A *:* grant matters when it allows read or write,
          // not when it only allows mknod ("m"), which LXC's default config includes.
          .filter(value => /^(?:a(?:\s|$)|[abc]\s+\*:\*\s+\S*[rw])/.test(value))
          .map(value => `lxc.cgroup2.devices.allow = ${value}`),
        ...Object.entries(c.devicePassthrough)
          .filter(([, value]) => /^(?:path\s*=\s*)?\/|,\s*path\s*=\s*\//.test(value))
          .map(([key, value]) => `${key}: ${value}`),
        ...c.mountPoints
          .filter(value => /^\/dev(?:\/|\s|,|$)/.test(value))
          .map(value => `bind mount of host ${value.split(/[\s,]/, 1)[0]}`),
      ],
      'No broad cgroup v2 device grants or host device passthrough entries found',
    ),
    remediation:
      'Remove broad lxc.cgroup2.devices.allow entries from the live container config or restrict them to required device numbers and permissions. Remove unused devN entries with pct set <CTID> --delete devN. Restart the container after reviewing the changes.',
    remediationScript: `echo 'Review /etc/pve/lxc/<CTID>.conf on the Proxmox host.'
echo 'Remove broad lxc.cgroup2.devices.allow entries from the live section or restrict them to required device numbers and permissions.'
echo 'For unused device passthrough, run pct set <CTID> --delete devN with the actual ID and key.'
echo 'Restart the container with pct reboot <CTID>.'`,
  },
  {
    id: 'container-risky-features',
    category: 'container',
    severity: 'medium',
    title: 'Container Has Risky Features Enabled',
    description: 'The keyctl, fuse, mknod and mount features expose additional kernel operations to the container.',
    cisBenchmark: 'PVE-CT-005',
    requiresInput: 'lxc.conf',
    test: config => checkContainerSettings(
      config,
      c => [
        ...(c.features.keyctl ? ['keyctl=1'] : []),
        ...(c.features.fuse ? ['fuse=1'] : []),
        ...(c.features.mknod ? ['mknod=1'] : []),
        ...(c.features.mount ? [`mount=${c.features.mount}`] : []),
      ],
      'No containers enable keyctl, fuse, mknod or mount',
    ),
    remediation:
      'Remove unnecessary keyctl, fuse, mknod and mount options from the features setting. Keep options the workload needs. Restart the container after reviewing the changes.',
    remediationScript: `echo 'Read the active features with pct config <CTID> --current 1.'
echo 'Use pct set <CTID> --features <options-to-keep> to save the features still required.'
echo 'If you need none, run pct set <CTID> --delete features.'
echo 'Restart the container with pct reboot <CTID>.'`,
  },
  {
    id: 'container-cgroup-v1-keys',
    category: 'container',
    severity: 'info',
    title: 'Container Uses Legacy cgroup v1 Keys',
    description: 'Proxmox VE 9 removed cgroup v1, so lxc.cgroup.* settings no longer apply.',
    cisBenchmark: 'PVE-CT-006',
    requiresInput: 'lxc.conf',
    test: config => checkContainerSettings(
      config,
      c => [...new Set(c.cgroupV1Keys)],
      'No containers use legacy cgroup v1 keys',
    ),
    remediation:
      'Remove obsolete lxc.cgroup.* entries from the live section of /etc/pve/lxc/<CTID>.conf. Use supported Proxmox options or the corresponding cgroup v2 controls for limits you still need.',
    remediationScript: `echo 'Review /etc/pve/lxc/<CTID>.conf on the Proxmox host.'
echo 'Replace required limits with supported Proxmox options or cgroup v2 controls.'
echo 'Remove obsolete lxc.cgroup.* entries from the live section.'
echo 'Restart the container with pct reboot <CTID>.'`,
  },
];
