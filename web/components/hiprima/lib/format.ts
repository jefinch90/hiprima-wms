/** Format tampilan saja. Tidak ada kalkulasi bisnis di sini. */

export const DASH = '—';

const nf = (d = 0) => new Intl.NumberFormat('id-ID', { minimumFractionDigits: d, maximumFractionDigits: d });

const trim = (s: string) => s.replace(/,0+$/, '').replace(/(,\d*?)0+$/, '$1');

/** Rp compact: Rp25 jt, Rp1,25 M, Rp200 rb. null → — */
export function rpCompact(v: number | null | undefined): string {
  if (v === null || v === undefined || Number.isNaN(v)) return DASH;
  const a = Math.abs(v);
  const sign = v < 0 ? '−' : '';
  if (a >= 1e12) return `${sign}Rp${trim(nf(2).format(a / 1e12))} T`;
  if (a >= 1e9) return `${sign}Rp${trim(nf(2).format(a / 1e9))} M`;
  if (a >= 1e6) return `${sign}Rp${trim(nf(2).format(a / 1e6))} jt`;
  if (a >= 1e3) return `${sign}Rp${trim(nf(1).format(a / 1e3))} rb`;
  return `${sign}Rp${nf().format(a)}`;
}

/** Nilai lengkap untuk tooltip / detail. */
export function rpFull(v: number | null | undefined): string {
  if (v === null || v === undefined || Number.isNaN(v)) return 'Data tidak tersedia';
  return `Rp${nf().format(v)}`;
}

export function pct(v: number | null | undefined, d = 1): string {
  if (v === null || v === undefined || Number.isNaN(v)) return DASH;
  return `${trim(nf(d).format(v))}%`;
}

export function num(v: number | null | undefined, d = 0): string {
  if (v === null || v === undefined || Number.isNaN(v)) return DASH;
  return nf(d).format(v);
}

export function roasX(v: number | null | undefined): string {
  if (v === null || v === undefined || Number.isNaN(v)) return DASH;
  return `${trim(nf(2).format(v))}x`;
}

const months = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];

/** "2027-01-30" → "30 Jan 2027" tanpa konversi UTC. */
export function dateId(s: string | null | undefined): string {
  if (!s) return DASH;
  const [y, m, d] = s.slice(0, 10).split('-').map(Number);
  return `${d} ${months[m - 1]} ${y}`;
}

/** Timestamp ISO dengan offset → "31 Jan 2027, 05.02 WIB" (memakai jam lokal di string, bukan jam browser). */
export function stampId(s: string | null | undefined): string {
  if (!s) return DASH;
  const t = s.slice(11, 16).replace(':', '.');
  return `${dateId(s)}, ${t} WIB`;
}

/** Status gauge omzet: <90 merah, 90–<100 amber, >=100 hijau, null netral. */
export type Tone = 'bad' | 'warn' | 'good' | 'none';
export function achievementTone(p: number | null | undefined): Tone {
  if (p === null || p === undefined) return 'none';
  if (p < 90) return 'bad';
  if (p < 100) return 'warn';
  return 'good';
}
export const toneLabel: Record<Tone, string> = { bad: 'Di bawah target', warn: 'Mendekati target', good: 'Tercapai', none: 'Tanpa target' };
