import type { ParsedDatacenter } from '../types';

/** Read the comma-separated token policy from /etc/pve/datacenter.cfg. */
export function parseDatacenterConfig(input: string): ParsedDatacenter {
  const result: ParsedDatacenter = {};

  for (const line of input.split('\n')) {
    const match = /^\s*token-policy\s*:\s*([^#]*)/.exec(line);
    if (!match) continue;

    const entries = [...match[1].matchAll(/(?:^|,)\s*([\w-]+)\s*=\s*([^,]*)/g)];
    result.tokenPolicy = Object.fromEntries(entries.map(([, key, value]) => [key, value.trim()]));
  }

  return result;
}
