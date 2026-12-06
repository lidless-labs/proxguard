# ProxGuard

## What it does

ProxGuard audits Proxmox VE configuration you paste or drop into the browser. It grades the supplied configuration, shows evidence and remediation for findings, and lets you compare saved audits or export a PDF. Its 30 security rules across 6 categories map to CIS Debian 11 benchmarks or Proxmox-specific checks.

ProxGuard makes no Proxmox API calls and changes no host settings. It analyzes the text you supply. You can review and download a shell script for failed checks, then run it yourself. The script supports `--dry-run` to print the proposed commands. [Script generator](src/components/ScriptGenerator.tsx)

## Run locally

Build and run from `main`. Use Node.js 22.12 or later to meet the app and Vite requirements. CI runs on Node.js 22. [Package manifest](package.json) · [Dependency lockfile](package-lock.json) · [CI workflow](.github/workflows/ci.yml)

```sh
git clone --branch main https://github.com/lidless-labs/proxguard.git
cd proxguard
npm ci
npm run dev
```

Open the URL Vite prints. Use a bundled sample from the Dashboard to try an audit without a Proxmox host.

## Configure

The app requires no environment variables, server configuration, or Proxmox credentials. In **Audit**, paste or drop the inputs you want to check, then select **Run Audit**.

| Input | What ProxGuard reads |
| --- | --- |
| Output of `sshd -T` | Effective SSH login settings, ports, and authentication limits |
| `user.cfg` | Users, groups, roles, access control lists, and API token metadata |
| `cluster.fw` | Cluster firewall settings and rules |
| `host.fw` | Node firewall settings and rules from `/etc/pve/nodes/<node>/host.fw` |
| Output of `iptables-save` or `iptables -L -n -v` | Host firewall input policy |
| Output of `nft list ruleset` | Loaded nftables tables and base-chain policies. Supply it with `host.fw` from the same node to check that the configured backend is loaded. |
| LXC `.conf` files | Live container settings for privilege, nesting, AppArmor, device access, advanced features, and legacy cgroup keys |
| `storage.cfg` | NFS and CIFS mount settings, storage options removed in Proxmox VE 9, and PBS client-side encryption settings |
| Output of `pveum user tfa list --output-format json` | Second-factor enrollment metadata. Supply it with `user.cfg` for the enrollment check. |
| `pveproxy` | Access and TLS settings from `/etc/default/pveproxy` |
| `datacenter.cfg` | Cluster API token policy from `/etc/pve/datacenter.cfg` on Proxmox VE 9.3 or later |
| Output of `pveversion -v` or `pveversion` | Installed `pve-manager` version and running kernel |

Run `sshd -T` as root on the host and paste its output into the **sshd_config** tab. If you only have the files, concatenate `sshd_config` and its drop-ins by inserting the included files at each `Include` line in OpenSSH's read order. ProxGuard reads global settings before the first `Match` block. [OpenSSH configuration manual](https://man.openbsd.org/sshd_config)

The browser saves up to 50 audit reports and the last audited input text in local storage. **Load Last Config** restores that text. Clear the site's browser data to remove it along with the history. [Configuration and storage](docs/CONFIGURATION.md) · [Input parsers](src/parsers/index.ts)

## Deploy

```sh
npm run build
npm run preview
```

The build type-checks the project and writes the static site to `dist/`. Use the preview command to check that build locally. On Vercel, use the Vite build with `dist/` as the output directory. The [Vercel configuration](vercel.json) rewrites paths to `index.html` so React Router can open routes such as `/audit` and `/history` directly.

## How it works

The app uses React, React Router, TypeScript, Vite, Tailwind CSS, and Zustand. The audit flow runs in the browser.

```mermaid
flowchart TD
    Input["Pasted or dropped config text"] --> Parse["Parse supplied inputs"]
    Parse --> Evaluate["Evaluate applicable rules and score categories"]
    Evaluate --> Report["Audit report"]
    Report --> Results["Audit results"]
    Report --> Save["Serialize report to local storage"]
```

The [Audit page](src/components/AuditPage.tsx) passes input text to the [audit store](src/store/auditStore.ts), which calls the [parsers](src/parsers/index.ts) and sends their output and the [rule registry](src/rules/index.ts) to the [scoring engine](src/utils/scoring.ts). The store exposes the report to the Audit page and serializes it for history. [Architecture](docs/ARCHITECTURE.md)

### How the scoring works

Each evaluated category starts at 100. Failed checks subtract points by severity. The overall grade uses a weighted average of categories with at least one evaluated check. Skipped checks carry no deduction.

| Category | Weight |
| --- | --- |
| SSH | 25% |
| Firewall | 25% |
| Authentication | 20% |
| Container | 15% |
| Storage | 10% |
| API | 5% |

### CIS benchmark mapping

The registry has 30 rules in 6 categories. PVE identifiers mark Proxmox-specific checks.

| Rule | Severity | CIS Benchmark |
|------|----------|---------------|
| Root SSH with Password Authentication | Critical | CIS Debian 11 - 5.2.10 |
| Cluster Firewall Not Enabled | Critical | CIS Debian 11 - 3.5.1.1 |
| Password Authentication Enabled Globally | High | CIS Debian 11 - 5.2.12 |
| Default INPUT Policy is ACCEPT | High | CIS Debian 11 - 3.5.2.4 |
| Proxmox nftables Firewall Is Not Loaded | High | PVE-FW-002 |
| Users Without Two-Factor Authentication | High | CIS Debian 11 - 5.4.2 |
| Root Account Has API Tokens | High | CIS Debian 11 - 5.4.1 |
| Privileged LXC Containers Detected | High | PVE-CT-001 |
| Container AppArmor Profile Is Unconfined | High | PVE-CT-003 |
| Container Has Broad Device Access or Device Passthrough | High | PVE-CT-004 |
| NFS Mount with no_root_squash | High | PVE-STOR-001 |
| API Tokens with Full Admin Privileges | High | PVE-API-001 |
| Proxmox VE Release Support | High | PVE-API-006 |
| SSH Running on Default Port 22 | Medium | CIS Debian 11 - 5.2.15 |
| MaxAuthTries Too High | Medium | CIS Debian 11 - 5.2.7 |
| No Firewall Rules Defined | Medium | CIS Debian 11 - 3.5.2.5 |
| Forward Firewall Rules Are Inactive | Medium | PVE-FW-001 |
| Users with Administrator Role | Medium | CIS Debian 11 - 5.3.1 |
| Container Nesting Enabled | Medium | PVE-CT-002 |
| Container Has Risky Features Enabled | Medium | PVE-CT-005 |
| CIFS Mount with Broad Permissions | Medium | PVE-STOR-002 |
| Proxmox Backup Server Storage Without Client Encryption | Medium | PVE-STOR-004 |
| API Tokens Without Expiration | Medium | PVE-API-002 |
| Web UI and API Reachable From Any Address | Medium | PVE-API-003 |
| Custom Roles Use Removed Privileges | Medium | PVE-AUTH-001 |
| Cluster API Token Policy Is Incomplete | Medium | PVE-API-004 |
| pveproxy Uses Weak TLS Settings | Medium | PVE-API-005 |
| Container Uses Legacy cgroup v1 Keys | Info | PVE-CT-006 |
| Users Rely on Legacy Second Factors | Info | PVE-AUTH-002 |
| Storage Configuration Uses Removed Options | Info | PVE-STOR-003 |

Proxmox VE Release Support reports high severity when the major release has reached end of life. It reports info severity for an older minor release on the current major version. A blank `pveversion` input leaves the check unevaluated.

## Why not Lynis, OpenSCAP, or manual Proxmox checklists?

| Tool | Proxmox-specific config parsers | Browser-local / zero host agent | Reviewable remediation scripts |
| --- | --- | --- | --- |
| **ProxGuard** | Parses Proxmox firewall configs, nftables and iptables output, `user.cfg`, `tfa.json`, `storage.cfg`, `datacenter.cfg`, `pveproxy`, LXC configs, and `sshd_config` | Yes (runs locally in the browser) | Generates per-finding Bash remediation scripts |
| Lynis | General Linux host auditing | Runs directly on host as root | Advisory suggestions only |
| OpenSCAP | Enterprise Linux SCAP profiles | Runs on host | Generic OS profiles, not Proxmox cluster configs |

Keep Lynis for generic Debian OS checks. Use ProxGuard when you want Proxmox-specific CIS and hardening checks across firewall, 2FA, API tokens, `pveproxy`, privileged containers, and NFS/CIFS storage without installing an agent on your hypervisor.

## FAQ

**Does ProxGuard connect to my Proxmox host or execute changes automatically?**
No. You paste or load exported configuration files locally in the browser, inspect the scored findings, and review generated remediation scripts before running anything yourself.

**Does ProxGuard upload my Proxmox configs to a server?**
No. Parsing, scoring, and script generation run entirely client-side in your browser.

**What Proxmox areas does ProxGuard audit?**
SSH hardening, authentication and 2FA (`user.cfg` + TFA), Proxmox firewall (`cluster.fw`, `host.fw`, iptables and nftables), LXC container isolation, storage exports (`storage.cfg`), pveproxy access and TLS settings, and API token expiry and policy.

## Part of Lidless Labs

`proxguard` is maintained by [Lidless Labs](https://lidless.dev) ([GitHub](https://github.com/lidless-labs)). Related Proxmox and security tools:

- [proxmox-mcp](https://github.com/lidless-labs/proxmox-mcp) - Proxmox VE MCP server and CLI with gated writes
- [lidless-proxmox](https://github.com/lidless-labs/lidless-proxmox) - one-command Proxmox LXC installers with verification gates
- [soc-stack](https://github.com/lidless-labs/soc-stack) - one-command self-hosted SOC lab for Proxmox VE
- [watchtower](https://github.com/lidless-labs/watchtower) - self-hosted NOC dashboard for LibreNMS and Proxmox VE

## Development

Run the same checks as CI from the repository root.

```sh
npm ci
npm run lint
npm run typecheck
npm test
npm run check:docs
npm run build
```

The test runner compiles the TypeScript tests and runs them with `node:test`. The docs check verifies source paths named in the README and docs. The repository also provides a [content-guard pre-push hook](hooks/pre-push). [Test runner](tests/run-tests.mjs) · [Docs check](scripts/check-docs.mjs)

[MIT License](LICENSE)
