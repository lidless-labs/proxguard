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
      // With the nftables backend, the Proxmox rules live in table inet proxmox-firewall, so
      // iptables-save no longer shows them. The base chain policy is not policy_in either:
      // proxmox-firewall compiles policy_in from cluster.fw into rules in the chains it jumps to.
      const nftActive = config.nft?.hasProxmoxFirewall === true;
      if (nftActive && !config.firewall) {
        return {
          passed: false,
          skipped: true,
          evidence: 'nftables backend is active. Supply cluster.fw to read policy_in',
        };
      }

      const ipt = nftActive ? undefined : config.iptables;
      if (ipt) {
        const inputChain = ipt.chains.find(c => c.name === 'INPUT');
        if (inputChain && inputChain.policy === 'ACCEPT') {
          return {
            passed: false,
            evidence: `iptables INPUT chain default policy=ACCEPT`,
            details: 'The iptables INPUT chain accepts all traffic by default.',
          };
        }
      }

      const fw = config.firewall;
      if (!fw) {
        return ipt
          ? { passed: true, evidence: 'No firewall config provided' }
          : { passed: false, skipped: true, evidence: 'No Proxmox input policy supplied' };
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
      const forwardConfig = [firewall, hostFirewall].some(fw =>
        fw && (fw.policyForward || fw.rules.some(rule => rule.type === 'FORWARD')),
      );
      if (!forwardConfig) {
        return { passed: true, evidence: 'No FORWARD rules or policy_forward configured' };
      }
      if (hostFirewall.nftables === true) {
        return { passed: true, evidence: 'host.fw enables nftables for the configured forward rules or policy' };
      }
      return { passed: false, evidence: 'FORWARD rules or policy_forward are set without nftables: 1 in host.fw' };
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
