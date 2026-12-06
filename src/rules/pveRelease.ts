import { currentPveRelease, pveReleases } from '../data/pveReleases';
import type { SecurityRule } from '../types';

const upgradeGuide = 'https://pve.proxmox.com/wiki/Upgrade_from_8_to_9';

export const pveReleaseRule: SecurityRule = {
  id: 'pve-release-eol',
  category: 'api',
  severity: 'high',
  title: 'Proxmox VE Release Support',
  description: 'Check whether the installed Proxmox VE major release is supported and whether its minor release is current.',
  cisBenchmark: 'PVE-API-006',
  requiresInput: 'pveversion',
  test: (config, evaluatedAt = new Date()) => {
    const version = config.pveversion?.managerVersion;
    if (!version) {
      return { passed: true, skipped: true, evidence: 'Could not read a pve-manager version from the supplied output.' };
    }

    const [major, minor] = version.split(/[.+~-]/, 2).map(Number);
    const release = pveReleases.find((entry) => entry.major === major);
    const evidence = `pve-manager ${version}`;
    if (!release) {
      return { passed: true, skipped: true, evidence: `${evidence} has no entry in the release support table.` };
    }

    if (release.endOfLife && evaluatedAt.toISOString().slice(0, 7) > release.endOfLife) {
      return { passed: false, evidence: `${evidence} reached end of support in ${release.endOfLife}.` };
    }

    const current = currentPveRelease;
    if (major === current.major && minor < current.minor) {
      return { passed: false, severity: 'info', evidence: `${evidence} is behind the current minor release, ${current.major}.${current.minor}.` };
    }

    return { passed: true, evidence: `${evidence} is on a supported release.` };
  },
  remediation: `For end-of-life releases, plan an upgrade to a supported major version. On Proxmox VE 8, follow the upgrade guide at ${upgradeGuide} and run pve8to9 --full before upgrading. For an older minor release of the current major version, install the available updates from Node > Updates.`,
  remediationScript: `# Show the installed release
pveversion

# Proxmox VE 8: run the upgrade checklist, then follow ${upgradeGuide}
pve8to9 --full

# Older 9.x minor release: install the pending updates
apt update && apt full-upgrade`,
};
