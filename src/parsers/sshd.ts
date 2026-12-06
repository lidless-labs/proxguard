/**
 * Parser for OpenSSH sshd_config files and sshd -T output.
 * Handles standard key-value directives, comments, and Match blocks.
 */
import type { ParsedSSH } from '../types';

// OpenSSH 10.0 appends these directives. Include paths are kept as text.
const REPEATABLE_DIRECTIVES = new Set([
  'acceptenv', 'allowgroups', 'allowusers', 'denygroups', 'denyusers',
  'hostcertificate', 'hostkey', 'include', 'listenaddress', 'port', 'subsystem',
]);

export function parseSSHConfig(input: string): ParsedSSH {
  const result: ParsedSSH = {
    permitRootLogin: null,
    passwordAuthentication: null,
    pubkeyAuthentication: null,
    port: null,
    ports: [],
    maxAuthTries: null,
    permitEmptyPasswords: null,
    x11Forwarding: null,
    usePAM: null,
    protocol: null,
    loginGraceTime: null,
    rawDirectives: {},
  };

  if (!input || !input.trim()) return result;

  const directiveNames = new Map<string, string>();

  for (const rawLine of input.split('\n')) {
    const line = rawLine.trim();

    // Skip comments and empty lines
    if (!line || line.startsWith('#')) continue;

    // Parse "Key Value" or "Key=Value" format
    const match = line.match(/^([^\s=]+)(?:\s*=\s*|\s+)(.+)$/);
    if (!match) continue;

    const [, name, rawValue] = match;
    const key = name.toLowerCase();

    if (key === 'match') break;

    const firstName = directiveNames.get(key);
    if (firstName) {
      if (!REPEATABLE_DIRECTIVES.has(key)) continue;
      result.rawDirectives[firstName] += `\n${rawValue}`;
    } else {
      directiveNames.set(key, name);
      result.rawDirectives[name] = rawValue;
    }

    // The typed fields take one argument. Keep the original text above.
    const argument = rawValue.match(/^"([^"]*)"|^[^\s#]+/);
    const value = argument?.[1] ?? argument?.[0] ?? '';

    // Map to typed fields
    switch (key) {
      case 'permitrootlogin':
        result.permitRootLogin = value.toLowerCase();
        break;
      case 'passwordauthentication':
        result.passwordAuthentication = value.toLowerCase();
        break;
      case 'pubkeyauthentication':
        result.pubkeyAuthentication = value.toLowerCase();
        break;
      case 'port': {
        const port = parseInt(value, 10);
        if (port > 0) {
          result.ports.push(port);
          result.port ??= port;
        }
        break;
      }
      case 'maxauthtries':
        result.maxAuthTries = parseInt(value, 10) || null;
        break;
      case 'permitemptypasswords':
        result.permitEmptyPasswords = value.toLowerCase();
        break;
      case 'x11forwarding':
        result.x11Forwarding = value.toLowerCase();
        break;
      case 'usepam':
        result.usePAM = value.toLowerCase();
        break;
      case 'protocol':
        result.protocol = value;
        break;
      case 'logingracetime':
        result.loginGraceTime = value;
        break;
    }
  }

  return result;
}
