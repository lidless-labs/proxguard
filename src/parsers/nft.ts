import type { NftBaseChain, NftTable, ParsedNft } from '../types';

export function isProxmoxFirewallTable(table: NftTable): boolean {
  return table.family === 'inet' && table.name === 'proxmox-firewall';
}

/** Read table and base-chain declarations from nft list ruleset or the Proxmox skeleton. */
export function parseNft(input: string): ParsedNft {
  const tables = new Map<string, NftTable>();
  // `nft list ruleset` never prints script commands. The proxmox-firewall skeleton does
  // (add, define, flush) and prints without anything being loaded, so a script is not proof
  // that the firewall is live.
  const isScript = /^\s*(?:add|define|flush|delete|insert|include)\s/m.test(input);
  let table: NftTable | undefined;
  let chain: NftBaseChain | undefined;
  let chainDepth = 0;
  let depth = 0;
  let statement = '';

  function getTable(family: string, name: string): NftTable {
    const key = family + ' ' + name;
    const existing = tables.get(key);
    if (existing) return existing;

    const declared = { family, name, chains: [] };
    tables.set(key, declared);
    return declared;
  }

  // Keep quoted text intact so braces, comments and semicolons inside it do not affect nesting.
  for (const [token] of (input + '\n').matchAll(/"(?:\\.|[^"\\])*"|#[^\n]*|[{};\n]|[^"#{};\n]+/g)) {
    if (token.startsWith('#')) continue;
    if (token !== '{' && token !== '}' && token !== ';' && token !== '\n') {
      statement += token;
      continue;
    }

    const declaration = statement.trim();
    statement = '';
    if (token === '{') {
      depth += 1;
      const words = (declaration.match(/"(?:\\.|[^"\\])*"|\S+/g) ?? [])
        .map(word => word.replace(/^"|"$/g, ''));
      const [first, second, third, fourth, fifth] = words;

      if (depth === 1 && first === 'table' && third) {
        table = getTable(second, third);
      } else if (depth === 2 && table && first === 'chain' && second) {
        chain = { name: second, hook: '', policy: 'accept' };
        chainDepth = depth;
      } else if (depth === 1 && first === 'add' && second === 'chain' && fifth) {
        table = getTable(third, fourth);
        chain = { name: fifth, hook: '', policy: 'accept' };
        chainDepth = depth;
      }
      continue;
    }

    if (depth === 0) {
      const tableDeclaration = declaration.match(/^add\s+table\s+(\S+)\s+("?[^"\s]+"?)$/);
      if (tableDeclaration) {
        getTable(tableDeclaration[1], tableDeclaration[2].replace(/^"|"$/g, ''));
      }
    } else if (chain && depth === chainDepth) {
      const hook = declaration.match(/^type\s+\S+\s+hook\s+(\S+)/);
      if (hook) chain.hook = hook[1];
      const policy = declaration.match(/^policy\s+(drop|accept)$/)?.[1];
      if (policy === 'drop' || policy === 'accept') chain.policy = policy;
      if (token === '}') {
        if (chain.hook) table?.chains.push(chain);
        chain = undefined;
      }
    }

    if (token === '}') {
      depth -= 1;
      if (depth === 0) table = undefined;
    }
  }

  const declaredTables = [...tables.values()];
  return {
    tables: declaredTables,
    hasProxmoxFirewall: !isScript && declaredTables.some(isProxmoxFirewallTable),
  };
}
