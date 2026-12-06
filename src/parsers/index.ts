/**
 * Config Parser Orchestrator
 * Parses all Proxmox config files into a unified ParsedConfig.
 */
import type { ConfigFileType, ParsedConfig, ParsedAPI } from '../types';
import { parseSSHConfig } from './sshd';
import { parseUserConfig } from './userCfg';
import { parseClusterFirewall } from './clusterFw';
import { parseIptables } from './iptables';
import { parseNft } from './nft';
import { parseLXCConfig } from './lxc';
import { parseStorageConfig } from './storage';
import { parseDatacenterConfig } from './datacenter';
import { parsePveproxyConfig } from './pveproxy';
import { parsePveVersion } from './pveversion';
import { parseTfaList } from './tfa';

/** True when the caller supplied non-empty content for this file type. */
function isSupplied(
  inputs: Partial<Record<ConfigFileType, string>>,
  fileType: ConfigFileType
): boolean {
  return (inputs[fileType] ?? '').trim().length > 0;
}

/**
 * Parse all provided config files into a unified ParsedConfig object.
 * Unsupplied (missing/empty) sources stay undefined so rules and scoring can skip them.
 */
export function parseAllConfigs(inputs: Partial<Record<ConfigFileType, string>>): ParsedConfig {
  // Build raw record with defaults (empty string = not supplied)
  const raw: Record<ConfigFileType, string> = {
    'sshd_config': inputs['sshd_config'] ?? '',
    'user.cfg': inputs['user.cfg'] ?? '',
    'cluster.fw': inputs['cluster.fw'] ?? '',
    'host.fw': inputs['host.fw'] ?? '',
    'iptables': inputs['iptables'] ?? '',
    'nft': inputs['nft'] ?? '',
    'lxc.conf': inputs['lxc.conf'] ?? '',
    'storage.cfg': inputs['storage.cfg'] ?? '',
    'datacenter.cfg': inputs['datacenter.cfg'] ?? '',
    'pveproxy': inputs['pveproxy'] ?? '',
    'pveversion': inputs['pveversion'] ?? '',
    'tfa.json': inputs['tfa.json'] ?? '',
  };

  // Parse only supplied configs — omit truthy empty objects for missing sources
  const ssh = isSupplied(inputs, 'sshd_config') ? parseSSHConfig(raw['sshd_config']) : undefined;
  const auth = isSupplied(inputs, 'user.cfg') ? parseUserConfig(raw['user.cfg']) : undefined;
  const firewall = isSupplied(inputs, 'cluster.fw')
    ? parseClusterFirewall(raw['cluster.fw'])
    : undefined;
  const iptables = isSupplied(inputs, 'iptables') ? parseIptables(raw['iptables']) : undefined;
  const hostFirewall = isSupplied(inputs, 'host.fw') ? parseClusterFirewall(raw['host.fw']) : undefined;
  const nft = isSupplied(inputs, 'nft') ? parseNft(raw['nft']) : undefined;
  const containers = isSupplied(inputs, 'lxc.conf') ? parseLXCConfig(raw['lxc.conf']) : undefined;
  const storage = isSupplied(inputs, 'storage.cfg')
    ? parseStorageConfig(raw['storage.cfg'])
    : undefined;
  const datacenter = isSupplied(inputs, 'datacenter.cfg')
    ? parseDatacenterConfig(raw['datacenter.cfg'])
    : undefined;
  const pveproxy = isSupplied(inputs, 'pveproxy') ? parsePveproxyConfig(raw['pveproxy']) : undefined;
  const pveversion = isSupplied(inputs, 'pveversion') ? parsePveVersion(raw['pveversion']) : undefined;
  // Empty or malformed TFA JSON parses to undefined and counts as not supplied
  const tfa = isSupplied(inputs, 'tfa.json') ? parseTfaList(raw['tfa.json']) : undefined;

  // Derive API config from auth tokens + relevant ACLs (only when user.cfg was supplied)
  const api: ParsedAPI | undefined = auth
    ? {
        tokens: auth.tokens,
        tokenAcls: auth.acls.filter(acl => {
          // Include ACLs that reference token users
          return auth.tokens.some(t => acl.ugid === t.userid || acl.ugid.includes('!'));
        }),
      }
    : undefined;

  return {
    ssh,
    firewall,
    hostFirewall,
    auth,
    containers,
    api,
    storage,
    iptables,
    nft,
    datacenter,
    pveproxy,
    pveversion,
    tfa,
    raw,
  };
}

export { parseSSHConfig } from './sshd';
export { parseUserConfig } from './userCfg';
export { parseClusterFirewall } from './clusterFw';
export { parseIptables } from './iptables';
export { parseNft } from './nft';
export { parseLXCConfig } from './lxc';
export { parseStorageConfig } from './storage';
export { parseDatacenterConfig } from './datacenter';
export { parsePveproxyConfig } from './pveproxy';
export { parseTfaList, hasRealSecondFactor } from './tfa';
