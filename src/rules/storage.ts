/**
 * Storage Security Rules
 * Evaluates storage.cfg for mount, compatibility, and backup encryption issues.
 */
import type { SecurityRule } from '../types';

export const storageRules: SecurityRule[] = [
  {
    id: 'nfs-no-root-squash',
    category: 'storage',
    severity: 'high',
    title: 'NFS Mount with no_root_squash',
    description:
      'An NFS storage backend is configured with no_root_squash mount option. This allows root on the Proxmox host to act as root on the NFS server, which is a privilege escalation vector.',
    cisBenchmark: 'PVE-STOR-001',
    test: (config) => {
      const storage = config.storage;
      if (!storage || storage.entries.length === 0) {
        return { passed: true, evidence: 'No storage config provided' };
      }

      const nfsEntries = storage.entries.filter(e => e.type === 'nfs');
      const vulnerable = nfsEntries.filter(e => {
        const opts = (e.options || '') + ' ' + (e.mountOptions || '') + ' ' + (e.rawOptions['options'] || '');
        return opts.includes('no_root_squash');
      });

      if (vulnerable.length > 0) {
        return {
          passed: false,
          evidence: `${vulnerable.length} NFS mount(s) with no_root_squash: ${vulnerable.map(e => e.id).join(', ')}`,
          details:
            'Root on this host can read/write any file on the NFS server as root. An attacker who compromises a container can leverage this.',
        };
      }

      if (nfsEntries.length === 0) {
        return { passed: true, evidence: 'No NFS storage backends configured' };
      }

      return {
        passed: true,
        evidence: `${nfsEntries.length} NFS mount(s) — none use no_root_squash`,
      };
    },
    remediation:
      'Remove no_root_squash from NFS mount options. Configure the NFS server with root_squash (the default) to map remote root to nobody.',
    remediationScript: `# Check current NFS options
grep -A5 'nfs:' /etc/pve/storage.cfg
# Remove no_root_squash from mount options on the NFS SERVER's /etc/exports
# Then re-export: exportfs -ra`,
  },

  {
    id: 'cifs-world-readable',
    category: 'storage',
    severity: 'medium',
    title: 'CIFS Mount with Broad Permissions',
    description:
      'A CIFS/SMB storage backend is configured with world-readable permissions (file_mode=0777 or dir_mode=0777) or without explicit credentials, allowing any local user to access the share.',
    cisBenchmark: 'PVE-STOR-002',
    test: (config) => {
      const storage = config.storage;
      if (!storage || storage.entries.length === 0) {
        return { passed: true, evidence: 'No storage config provided' };
      }

      const cifsEntries = storage.entries.filter(e => e.type === 'cifs');
      const vulnerable = cifsEntries.filter(e => {
        const allOpts = Object.values(e.rawOptions).join(' ') + ' ' + (e.options || '') + ' ' + (e.mountOptions || '');
        // Check for overly permissive modes
        return (
          allOpts.includes('0777') ||
          allOpts.includes('0666') ||
          allOpts.includes('file_mode=0777') ||
          allOpts.includes('dir_mode=0777') ||
          // Guest access (no credentials)
          allOpts.includes('guest') ||
          allOpts.includes('sec=none')
        );
      });

      if (vulnerable.length > 0) {
        return {
          passed: false,
          evidence: `${vulnerable.length} CIFS mount(s) with broad permissions: ${vulnerable.map(e => e.id).join(', ')}`,
          details:
            'World-readable CIFS mounts or guest access allow any process on the host to access storage content.',
        };
      }

      if (cifsEntries.length === 0) {
        return { passed: true, evidence: 'No CIFS storage backends configured' };
      }

      return {
        passed: true,
        evidence: `${cifsEntries.length} CIFS mount(s) — permissions look reasonable`,
      };
    },
    remediation:
      'Set restrictive file and directory modes (e.g., file_mode=0600, dir_mode=0700) on CIFS mounts and ensure proper credentials are configured.',
    remediationScript: `# Update CIFS storage options
pvesm set <storage-id> --options "file_mode=0600,dir_mode=0700"`,
  },
  {
    id: 'storage-removed-options',
    category: 'storage',
    severity: 'info',
    title: 'Storage Configuration Uses Removed Options',
    description: 'Proxmox VE 9 removed GlusterFS storage and the maxfiles backup retention option.',
    cisBenchmark: 'PVE-STOR-003',
    requiresInput: 'storage.cfg',
    test: (config) => {
      const removed = [];
      for (const entry of config.storage?.entries ?? []) {
        if (entry.type === 'glusterfs') removed.push(`${entry.id} (glusterfs)`);
        if (Object.hasOwn(entry.rawOptions, 'maxfiles')) removed.push(`${entry.id} (maxfiles)`);
      }
      return {
        passed: removed.length === 0,
        evidence: removed.length === 0 ? 'No GlusterFS or maxfiles settings found' : removed.join(', '),
      };
    },
    remediation:
      'Move data and update references to a supported backend before removing GlusterFS storage. Replace maxfiles with prune-backups. Use keep-last for a positive limit or keep-all=1 for maxfiles 0. Preserve any existing prune-backups policy.',
    remediationScript: `awk '/^glusterfs:|^[[:space:]]+maxfiles[[:space:]]/ { print }' /etc/pve/storage.cfg
# Move data and update references before removing a GlusterFS entry.
# Replace maxfiles with prune-backups and keep the existing retention policy.`,
  },
  {
    id: 'pbs-unencrypted',
    category: 'storage',
    severity: 'medium',
    title: 'Proxmox Backup Server Storage Without Client Encryption',
    description: 'A Proxmox Backup Server storage entry has no encryption-key setting for client-side backup encryption.',
    cisBenchmark: 'PVE-STOR-004',
    requiresInput: 'storage.cfg',
    test: (config) => {
      const unencrypted = config.storage?.entries
        .filter(entry => entry.type === 'pbs' && !entry.encryptionKey) ?? [];
      return {
        passed: unencrypted.length === 0,
        evidence: unencrypted.length === 0
          ? 'No PBS entries lack an encryption-key setting'
          : `PBS storage missing encryption-key: ${unencrypted.map(entry => entry.id).join(', ')}`,
      };
    },
    remediation:
      'Enable encryption for the PBS storage in Datacenter > Storage. Save a copy of the encryption key outside the cluster and test a restore from a new encrypted backup. Existing backups retain their original encryption status.',
    remediationScript: `awk '/^pbs:/ { print }' /etc/pve/storage.cfg
# Replace PBS_STORAGE_ID with the affected storage ID.
# Run this command once for a PBS storage that has no encryption key.
# pvesm set PBS_STORAGE_ID --encryption-key autogen
# Save a copy of the generated key outside the cluster and test a restore.`,
  },
];
