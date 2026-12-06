/**
 * Parser for LXC container configuration files.
 * Handles multiple container configs separated by "# Container <id>" markers
 * or [CT:<id>] section headers. Also handles single-container format.
 *
 * Reads live settings before snapshot or pending sections.
 */
import type { ParsedContainers, ContainerConfig } from '../types';

export function parseLXCConfig(input: string): ParsedContainers {
  const result: ParsedContainers = {
    containers: [],
  };

  if (!input || !input.trim()) return result;

  // Split into container blocks
  // Look for markers: "# Container 100", "[CT:100]", "# /etc/pve/lxc/100.conf"
  const blocks = splitIntoContainerBlocks(input);

  for (const block of blocks) {
    const container = parseContainerBlock(block.id, block.lines);
    // A header followed only by blank or comment lines has no settings to audit.
    if (container.rawLines.length > 0) result.containers.push(container);
  }

  // If no blocks found, treat entire input as single container
  if (result.containers.length === 0) {
    const container = parseContainerBlock('unknown', input.split('\n'));
    if (container.rawLines.length > 0) {
      result.containers.push(container);
    }
  }

  return result;
}

interface ContainerBlock {
  id: string;
  lines: string[];
}

function splitIntoContainerBlocks(input: string): ContainerBlock[] {
  const blocks: ContainerBlock[] = [];
  const lines = input.split('\n');
  const headerPatterns = [
    /^#\s*Container\s+(\d+)/i,
    /^\[CT:(\d+)\]/i,
    /^#\s*\/etc\/pve\/lxc\/(\d+)\.conf/i,
    /^#\s*CTID:\s*(\d+)/i,
    /^#\s*=+\s*(\d+)\s*=+/,
  ];
  let currentId: string | null = null;
  let currentLines: string[] = [];

  for (const line of lines) {
    let matched = false;
    for (const pattern of headerPatterns) {
      const m = line.trimStart().match(pattern);
      if (m) {
        // Save previous block
        if (currentId !== null && currentLines.length > 0) {
          blocks.push({ id: currentId, lines: currentLines });
        }
        currentId = m[1];
        currentLines = [];
        matched = true;
        break;
      }
    }

    if (!matched) {
      currentLines.push(line);
    }
  }

  // Save last block
  if (currentId !== null && currentLines.length > 0) {
    blocks.push({ id: currentId, lines: currentLines });
  }

  return blocks;
}

function parseContainerBlock(id: string, lines: string[]): ContainerConfig {
  const container: ContainerConfig = {
    id,
    unprivileged: null,
    nesting: false,
    features: { keyctl: false, fuse: false, mknod: false },
    cgroup2DeviceAllows: [],
    devicePassthrough: {},
    cgroupV1Keys: [],
    mountPoints: [],
    capabilities: [],
    rawLines: [],
  };
  let idmapSeen = false;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    if (/^\[[^\]]+\]$/.test(line)) break;

    container.rawLines.push(line);

    const match = line.match(/^(lxc\.[\w.-]+)\s*[:=]\s*(.*)$/i) ?? line.match(/^([^:]+):\s*(.*)$/);
    if (!match) continue;

    const key = match[1].trim().toLowerCase();
    const value = match[2];
    if (key.startsWith('lxc.cgroup.')) container.cgroupV1Keys.push(key);
    if (!value) continue;

    switch (key) {
      case 'unprivileged':
        container.unprivileged = value === '1' || value.toLowerCase() === 'true';
        break;
      case 'hostname':
        container.hostname = value;
        break;
      case 'features': {
        const features = new Map(value.split(',').map(feature => {
          const [name, setting] = feature.split('=');
          return [name.trim(), setting?.trim() ?? ''];
        }));
        const enabled = (name: string) => /^(?:1|true|yes|on)$/i.test(features.get(name) ?? '');
        const mount = features.get('mount');
        container.nesting = enabled('nesting');
        container.features = {
          keyctl: enabled('keyctl'),
          fuse: enabled('fuse'),
          mknod: enabled('mknod'),
          mount: mount && !/^(?:0|false|no|off)$/i.test(mount) ? mount : undefined,
        };
        break;
      }
      case 'lxc.idmap':
        idmapSeen = true;
        break;
      case 'lxc.mount.entry':
        container.mountPoints.push(value);
        break;
      case 'lxc.cap.drop':
        container.capabilities.push(`drop:${value}`);
        break;
      case 'lxc.cap.keep':
        container.capabilities.push(`keep:${value}`);
        break;
      case 'lxc.apparmor.profile':
        container.appArmorProfile = value;
        break;
      case 'lxc.cgroup2.devices.allow':
        container.cgroup2DeviceAllows.push(value);
        break;
      default:
        if (/^mp\d+$/.test(key)) container.mountPoints.push(value);
        if (/^dev\d+$/.test(key)) container.devicePassthrough[key] = value;
        break;
    }
  }

  // lxc.idmap implies unprivileged only when the unprivileged key is absent.
  if (container.unprivileged === null && idmapSeen) container.unprivileged = true;

  return container;
}
