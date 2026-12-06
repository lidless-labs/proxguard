import type { ParsedPveVersion } from '../types';

/** Read plain or verbose pveversion output without using installed kernel package versions. */
export function parsePveVersion(input: string): ParsedPveVersion {
  const manager = /^[ \t]*pve-manager(?:\/|:[ \t]*)(\d+\.\d+(?:\.\d+)?(?:[-+~][\w.+~:-]+)?)(?=[/\s]|$)/m.exec(input);
  const kernel = /^[ \t]*(?:proxmox-ve:|pve-manager\/)[^\r\n]*?\(running kernel:[ \t]+([^\s)]+)\)/m.exec(input);

  return {
    managerVersion: manager?.[1] ?? null,
    runningKernel: kernel?.[1] ?? null,
  };
}
