/**
 * Firewall Security Rules
 * Evaluates Proxmox firewall configuration and live chain policies.
 */
import type { SecurityRule } from '../types';

export const firewallRules: SecurityRule[] = [
  {
    id: 'firewall-disabled',
    category: 'firewall',
    severity: 'critical',
    requiresInput: 'cluster.fw',
    title: 'Cluster Firewall Not Enabled',
    description:
      'The Proxmox VE cluster firewall is not enabled. Without the firewall, all network traffic is allowed to reach cluster services, including the API (port 8006), SSH, and inter-node communication.',
    cisBenchmark: 'CIS Debian 11 - 3.5.1.1',
    test: (config) => {
      const fw = config.firewall;
      if (!fw) {
        return {
          passed: false,
          evidence: 'No firewall config provided — firewall status unknown',
          details: 'Cannot verify firewall state without cluster.fw configuration.',
        };
      }

      if (fw.enabled !== true) {
        return {
          passed: false,
          evidence: `Firewall enabled=${fw.enabled ?? 'not set'}`,
          details:
            'The cluster firewall must be explicitly enabled in [OPTIONS] with "enable: 1".',
        };
      }

      return {
        passed: true,
        evidence: 'Cluster firewall is enabled',
      };
    },
    remediation:
      'Enable the cluster firewall: Datacenter → Firewall → Options → Enable: Yes. Or add "enable: 1" under [OPTIONS] in /etc/pve/firewall/cluster.fw.',
    remediationScript: `# Enable via pvesh
pvesh set /cluster/firewall/options --enable 1
# Or manually edit /etc/pve/firewall/cluster.fw and add under [OPTIONS]:
# enable: 1`,
  },

  {
    id: 'default-accept-input',
    category: 'firewall',
    severity: 'high',
    title: 'Default INPUT Policy is ACCEPT',
    description:
      'The default INPUT policy is ACCEPT, meaning any traffic not explicitly blocked is allowed. A secure configuration should DROP by default and only allow explicitly permitted traffic.',
    cisBenchmark: 'CIS Debian 11 - 3.5.2.4',
    test: (config) => {
      // Neither backend expresses policy_in as the built-in chain policy. pve-firewall leaves
      // the iptables INPUT chain at ACCEPT and jumps to PVEFW-INPUT. proxmox-firewall uses the
      // nft base chain policy from its fixed skeleton. So while the Proxmox firewall is enabled,
      // policy_in from cluster.fw is the source of truth.
      const fw = config.firewall;
      const nftActive = config.nft?.hasProxmoxFirewall === true;

      if (!fw || fw.enabled === false) {
        if (nftActive && !fw) {
          return {
            passed: false,
            skipped: true,
            evidence: 'nftables backend is active. Supply cluster.fw to read policy_in',
          };
        }

        // The raw iptables policy only counts when no enabled Proxmox firewall manages INPUT.
        const inputChain = nftActive ? undefined : config.iptables?.chains.find(c => c.name === 'INPUT');
        if (inputChain?.policy === 'ACCEPT') {
          const managed = inputChain.rules.some(r => r.target === 'PVEFW-INPUT');
          if (managed && !fw) {
            return {
              passed: false,
              skipped: true,
              evidence: 'iptables INPUT jumps to PVEFW-INPUT. Supply cluster.fw to read policy_in',
            };
          }
          if (!managed) {
            return {
              passed: false,
              evidence: `iptables INPUT chain default policy=ACCEPT`,
              details: 'The iptables INPUT chain accepts all traffic by default.',
            };
          }
        }

        if (!fw) {
          return inputChain
            ? { passed: true, evidence: `iptables INPUT chain default policy=${inputChain.policy}` }
            : { passed: false, skipped: true, evidence: 'No Proxmox input policy supplied' };
        }
      } else {
        // The firewall is enabled. An ACCEPT INPUT chain without the PVEFW-INPUT jump means
        // pve-firewall is not loaded, unless the node runs the nftables backend instead.
        const nftBackend = nftActive || config.hostFirewall?.nftables === true;
        const inputChain = nftBackend ? undefined : config.iptables?.chains.find(c => c.name === 'INPUT');
        if (inputChain?.policy === 'ACCEPT' && !inputChain.rules.some(r => r.target === 'PVEFW-INPUT')) {
          return {
            passed: false,
            evidence: 'cluster.fw enables the firewall, but iptables INPUT is ACCEPT with no PVEFW-INPUT jump',
            details:
              'pve-firewall does not appear to be loaded on this node. If the node uses the nftables backend, supply host.fw or the nft ruleset.',
          };
        }
      }

      // Check cluster.fw policy
      if (fw.policyIn === 'ACCEPT') {
        return {
          passed: false,
          evidence: `cluster.fw policy_in=${fw.policyIn}`,
          details: 'All inbound traffic is allowed by default. Only explicitly blocked traffic is dropped.',
        };
      }

      return {
        passed: true,
        evidence: `policy_in=${fw.policyIn ?? 'not set (Proxmox default: DROP)'}`,
      };
    },
    remediation:
      'Set the default INPUT policy to DROP: Datacenter → Firewall → Options → Input Policy: DROP.',
    remediationScript: `pvesh set /cluster/firewall/options --policy_in DROP`,
  },

  {
    id: 'no-firewall-rules',
    category: 'firewall',
    severity: 'medium',
    requiresInput: 'cluster.fw',
    title: 'No Firewall Rules Defined',
    description:
      'Zero firewall rules are defined in the cluster firewall. Without explicit rules, the firewall relies entirely on the default policy, which may be too permissive or too restrictive.',
    cisBenchmark: 'CIS Debian 11 - 3.5.2.5',
    test: (config) => {
      const fw = config.firewall;
      if (!fw) {
        return { passed: true, evidence: 'No firewall config provided' };
      }

      if (fw.rules.length === 0) {
        return {
          passed: false,
          evidence: 'Zero firewall rules defined in cluster.fw',
          details:
            'A properly configured firewall should have explicit rules for allowed services (SSH, web UI, SPICE, etc.).',
        };
      }

      return {
        passed: true,
        evidence: `${fw.rules.length} firewall rule(s) defined`,
      };
    },
    remediation:
      'Define explicit firewall rules for required services. At minimum, allow SSH (22/tcp), Proxmox web UI (8006/tcp), and VNC/SPICE (3128/tcp) from trusted networks.',
    remediationScript: `# Add basic rules via pvesh
pvesh create /cluster/firewall/rules --action ACCEPT --type in --proto tcp --dport 8006 --comment "Proxmox Web UI"
pvesh create /cluster/firewall/rules --action ACCEPT --type in --proto tcp --dport 22 --comment "SSH"`,
  },
  {
    id: 'forward-rules-inactive',
    category: 'firewall',
    severity: 'medium',
    title: 'Forward Firewall Rules Are Inactive',
    description: 'Proxmox only applies FORWARD rules and policy_forward with the nftables backend.',
    cisBenchmark: 'PVE-FW-001',
    requiresInput: 'host.fw',
    test: ({ firewall, hostFirewall }) => {
      if (!hostFirewall) {
        return { passed: false, skipped: true, evidence: 'Supply host.fw to identify the node firewall backend' };
      }
      // Under iptables, forwarded traffic is not filtered, so ignored ACCEPT settings change
      // nothing. The risk is a blocking forward policy or rule that silently has no effect.
      const blocking = (action: string | null | undefined) => action === 'DROP' || action === 'REJECT';
      const ignored = [firewall, hostFirewall].flatMap(fw => fw ? [
        ...(blocking(fw.policyForward) ? [`policy_forward: ${fw.policyForward}`] : []),
        ...fw.rules
          .filter(rule => rule.type === 'FORWARD' && rule.enable !== false && !rule.group && blocking(rule.action))
          .map(rule => `FORWARD ${rule.action}${rule.dest ? ` -dest ${rule.dest}` : ''}`),
      ] : []);
      if (ignored.length === 0) {
        return { passed: true, evidence: 'No blocking FORWARD rules or policy_forward configured' };
      }
      if (hostFirewall.nftables === true) {
        return { passed: true, evidence: 'host.fw enables nftables for the configured forward rules or policy' };
      }
      return {
        passed: false,
        evidence: `Ignored without nftables: 1 in host.fw: ${ignored.join(', ')}`,
      };
    },
    remediation:
      'On PVE 9.3 or later, set nftables: 1 under [OPTIONS] in host.fw for this node. Review management access before switching backends, then verify the table with nft list table inet proxmox-firewall.',
    remediationScript: `# Run on the audited node after reviewing management access.
pvesh set "/nodes/$(hostname -s)/firewall/options" --nftables 1`,
  },
  {
    id: 'nftables-not-loaded',
    category: 'firewall',
    severity: 'high',
    title: 'Proxmox nftables Firewall Is Not Loaded',
    description: 'The node has opted in to nftables, but its live ruleset is missing table inet proxmox-firewall.',
    cisBenchmark: 'PVE-FW-002',
    requiresInput: 'nft',
    test: ({ hostFirewall, nft }) => {
      if (!hostFirewall || !nft) {
        return { passed: false, skipped: true, evidence: 'Supply host.fw and the nft ruleset from the same node' };
      }
      if (hostFirewall.nftables !== true) {
        return { passed: true, evidence: 'host.fw does not enable the nftables backend' };
      }
      return nft.hasProxmoxFirewall
        ? { passed: true, evidence: 'nft contains table inet proxmox-firewall' }
        : { passed: false, evidence: 'host.fw sets nftables: 1, but nft has no table inet proxmox-firewall' };
    },
    remediation:
      'Check that the cluster firewall is enabled and review the proxmox-firewall service logs on the audited node. Correct any configuration errors, start the service, and verify the loaded table.',
    remediationScript: `# Run on the audited node after checking the cluster setting and service logs.
systemctl restart proxmox-firewall
nft list table inet proxmox-firewall`,
  },
];
