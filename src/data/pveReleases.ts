interface PveRelease {
  major: number;
  debianBase: string;
  /** Last supported month in YYYY-MM format. Null means no date has been announced. */
  endOfLife: string | null;
}

// Source: https://pve.proxmox.com/wiki/FAQ#faq-support-table
export const pveReleases: readonly PveRelease[] = [
  { major: 9, debianBase: 'Debian 13 (Trixie)', endOfLife: null },
  { major: 8, debianBase: 'Debian 12 (Bookworm)', endOfLife: '2026-08' },
  { major: 7, debianBase: 'Debian 11 (Bullseye)', endOfLife: '2024-07' },
  { major: 6, debianBase: 'Debian 10 (Buster)', endOfLife: '2022-09' },
  { major: 5, debianBase: 'Debian 9 (Stretch)', endOfLife: '2020-07' },
  { major: 4, debianBase: 'Debian 8 (Jessie)', endOfLife: '2018-06' },
  { major: 3, debianBase: 'Debian 7 (Wheezy)', endOfLife: '2017-02' },
  { major: 2, debianBase: 'Debian 6 (Squeeze)', endOfLife: '2014-05' },
  { major: 1, debianBase: 'Debian 5 (Lenny)', endOfLife: '2013-01' },
];

// Source: https://pve.proxmox.com/wiki/Roadmap#Proxmox_VE_9.3
export const currentPveRelease = { major: 9, minor: 3 };
