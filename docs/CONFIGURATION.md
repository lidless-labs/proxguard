# Configuration

ProxGuard has no runtime configuration. Nothing in `src/` or `vite.config.ts` reads environment variables, so a `.env` file has no effect.

## Firewall inputs

Paste `/etc/pve/firewall/cluster.fw` into **cluster.fw** and `/etc/pve/nodes/<node>/host.fw` into **host.fw**. The node opts in to the nftables backend with `nftables: 1` under `[OPTIONS]`. ProxGuard uses that setting to check whether blocking `FORWARD` rules (`DROP` or `REJECT`) and a blocking `policy_forward` can take effect. Disabled rules and rules inside a `[group]` section are not counted.

Paste `nft list ruleset` output from the same node into **nft**. If the output includes `table inet proxmox-firewall`, the nftables backend is active, so ProxGuard ignores the iptables input and reads the default inbound policy from `policy_in` in cluster.fw. If the table is absent, the check uses the supplied iptables and cluster firewall inputs. The `proxmox-firewall skeleton` script (`add table`, `add chain`) prints without anything being loaded, so ProxGuard does not treat it as a loaded firewall. Empty or whitespace-only fields count as missing inputs.

## Proxmox VE release input

Run `pveversion -v` or `pveversion` on the node you want to audit. Paste its output into the `pveversion` tab or drop a text file containing the output. ProxGuard reads the installed `pve-manager` version and the running kernel. Leave the tab blank to omit the release check from the score.

## Running the application

### Development

```bash
npm install
npm run dev
```

`vite.config.ts` does not set a port, so the dev server listens on Vite's default, `http://localhost:5173`. If that port is busy Vite picks the next free one and prints it. To choose a port yourself, pass it through: `npm run dev -- --port 8080`.

### Production build

```bash
npm run build
npm run preview
```

`npm run build` type-checks and writes a static site to `dist/`. `vercel.json` rewrites every path to `index.html` so client-side routes such as `/audit` and `/history` load directly.

## LXC input

Paste the contents of `/etc/pve/lxc/<CTID>.conf` into the `lxc.conf` tab. To audit multiple containers in one input, put a header such as `# Container 100` or `[CT:100]` before each file. The audit reads the live settings up to the first snapshot or pending section in each file. It accepts both `lxc.key: value` and `lxc.key = value` for raw LXC directives.

## Cluster API token policy

On Proxmox VE 9.3 or later, paste or drop `/etc/pve/datacenter.cfg` into the `datacenter.cfg` tab. ProxGuard checks that the policy explicitly enables `require-expiry` and `require-privilege-separation`. Proxmox VE also requires expiration when `max-lifetime` sets a lifetime limit in seconds.

```text
token-policy: require-expiry=1,require-privilege-separation=1,max-lifetime=7776000
```

Leave the tab empty to omit this check.

## Data storage

ProxGuard keeps its state in browser localStorage under one key, written by the Zustand `persist` middleware in `src/store/auditStore.ts`:

| Key | Contents |
|-----|----------|
| `proxguard-storage` | `{ state: { history, comparisonPair, lastConfigInputs }, version: 2 }` |

- `history`: up to 50 serialized audit reports, newest first. Each holds the timestamp, overall score and grade, category scores, findings with rule metadata, and the list of input files that were supplied.
- `comparisonPair`: timestamps of the two reports open on the Compare page, or `null`.
- `lastConfigInputs`: the config text from the last successful audit, including `tfa.json`, `pveproxy`, `datacenter.cfg`, and `pveversion`, used by **Load Last Config** on the Dashboard. Older saved input sets keep their existing values and gain empty fields for missing input types when restored.

The text you paste into the input tabs is not persisted until an audit runs. Clearing history on the History page empties `history` and `comparisonPair` but keeps `lastConfigInputs`. Clearing site data in the browser removes the key entirely.

## Theme

There is one theme, Analyst, defined in `src/variants/themes.ts`. There is no theme setting or theme query parameter.
