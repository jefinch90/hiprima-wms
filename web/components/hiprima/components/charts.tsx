'use client';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useCountUp, useGrow } from '../lib/motion';
import { achievementTone, pct, toneLabel, type Tone } from '../lib/format';

/** Cincin progres (lingkaran penuh = 100%). Warna dari ambang omzet; status juga ditulis sebagai teks. */
export function Gauge({ value, size = 220, label = 'Pencapaian', countKey }: { value: number | null; size?: number; label?: string; /** pengenal kartu yang stabil, untuk melanjutkan hitungan setelah ganti periode */ countKey?: string }) {
  const tone: Tone = achievementTone(value);
  const r = 82, c = 2 * Math.PI * r;
  // Satu nilai animasi untuk angka dan panjang cincin: keduanya bergerak bersama saat benar-benar dilihat,
  // lanjut dari nilai sebelumnya saat periode berganti (countKey), langsung final dengan reduced motion.
  const box = useRef<HTMLElement>(null);
  const live = useCountUp(value, box, 900, countKey);
  const v = value === null ? null : live ?? value;
  const shown = v === null ? 0 : Math.max(0, Math.min(v, 100)) / 100;
  const over = v !== null && v > 100;
  const still = { animation: 'none', transition: 'none' };
  return (
    <figure ref={box} className={`hp-gauge hp-ring hp-tone-${tone}`} style={{ width: size, height: size }} aria-label={`${label} ${pct(value, 2)}, ${toneLabel[tone]}`}>
      <svg viewBox="0 0 200 200" role="img" aria-hidden="true">
        <circle cx="100" cy="100" r={r} className="hp-ring__track" />
        {value !== null && <circle cx="100" cy="100" r={r} className="hp-gauge__val hp-ring__val" style={still} strokeDasharray={`${c * shown} ${c}`} transform="rotate(-90 100 100)" />}
        {over && <circle cx="100" cy="100" r={r + 11} className="hp-ring__over" style={still} strokeDasharray={`${c * Math.min((v! - 100) / 100, 1) * ((r + 11) / r)} 999`} transform="rotate(-90 100 100)" />}
      </svg>
      <figcaption className="hp-gauge__cap hp-ring__cap">
        <span className="hp-gauge__pct">{pct(v, 2)}</span>
        <span className="hp-gauge__status">{toneLabel[tone]}</span>
      </figcaption>
    </figure>
  );
}


/** Donat bersegmen dengan total di tengah. Nilai segmen dibaca dari props, tidak dihitung ulang. */
export function Donut({ segments, center, sub, size = 168, ariaLabel, countKey }: {
  segments: { key: string; label: string; value: number | null; className: string }[]; center: ReactNode; sub?: ReactNode; size?: number; ariaLabel: string;
  /** pengenal stabil untuk melanjutkan segmen dari nilai sebelumnya setelah ganti periode; bawaan dari ariaLabel */ countKey?: string;
}) {
  const total = segments.reduce((a, x) => a + (x.value ?? 0), 0) || 1;
  const r = 70, c = 2 * Math.PI * r, gap = segments.length > 1 ? 6 : 0;
  const starts = segments.map((_, i) => segments.slice(0, i).reduce((a, x) => a + ((x.value ?? 0) / total) * c, 0));
  // Tiap segmen beranimasi dengan useCountUp yang sama seperti angka tengah: mulai saat donut benar-benar dilihat,
  // dan saat periode berganti lanjut dari panjang/posisi sebelumnya (ingatan per layar), bukan dari ring kosong.
  const memBase = 'donut:' + (countKey ?? ariaLabel);
  return (
    <figure className="hp-donut" style={{ width: size, height: size }} role="img" aria-label={ariaLabel}>
      <svg viewBox="0 0 180 180" aria-hidden="true">
        <circle cx="90" cy="90" r={r} className="hp-donut__track" />
        {segments.map((x, i) => {
          const len = ((x.value ?? 0) / total) * c;
          const round = len > gap + 18;
          const seg = Math.max(len - gap - (round ? 16 : 0), 0.5);
          const off = starts[i] + (round ? 8 : 0);
          return <DonutSeg key={x.key} r={r} c={c} seg={seg} off={off} round={round} className={x.className} memKey={memBase + ':' + x.key} />;
        })}
      </svg>
      <figcaption><b>{center}</b>{sub && <small>{sub}</small>}</figcaption>
    </figure>
  );
}

/** Satu segmen donut: panjang dan posisi dianimasikan bersama (sekali per data, saat terlihat, lanjut dari nilai sebelumnya). */
function DonutSeg({ r, c, seg, off, round, className, memKey }: { r: number; c: number; seg: number; off: number; round: boolean; className: string; memKey: string }) {
  // Dua elemen diamati (g dan circle) karena pengamat visibilitas mencatat satu hook per elemen.
  const g = useRef<SVGGElement>(null), el = useRef<SVGCircleElement>(null);
  const len = useCountUp(seg, g, 900, memKey + ':len') ?? seg;
  const pos = useCountUp(off, el, 900, memKey + ':off') ?? off;
  return <g ref={g}><circle ref={el} cx="90" cy="90" r={r} className={`hp-donut__seg ${className}`}
    style={{ strokeLinecap: round && len > 2 ? 'round' : 'butt', opacity: len > 0.05 ? 1 : 0, animation: 'none', transition: 'none' }}
    strokeDasharray={`${len} ${c}`} strokeDashoffset={-pos} transform="rotate(-90 90 90)" /></g>;
}

/** Bullet bar: isi = pencapaian, garis = target 100%. Tanpa target → bar netral, bukan 0%. */
export function Bullet({ value, hasTarget, driven, toneOf }: { value: number | null; hasTarget: boolean; /** nilai sudah dianimasikan pemanggil (BulletCount): tanpa animasi tumbuh sendiri */ driven?: boolean; /** nilai final untuk warna, supaya warna tidak berganti selama animasi */ toneOf?: number | null }) {
  const tone = hasTarget ? achievementTone(toneOf !== undefined ? toneOf : value) : 'none';
  const max = 125;
  const w = value === null ? 0 : Math.min(value, max) / max * 100;
  const over = hasTarget && value !== null && value > max;
  const box = useRef<HTMLDivElement>(null), grow = useGrow(box, driven ? 'driven' : `${hasTarget}:${value}`);
  return (
    <div ref={box} data-grow={driven ? undefined : grow} className={`hp-bullet hp-tone-${tone}`} aria-hidden="true">
      <div className="hp-bullet__band" style={{ width: `${90 / max * 100}%` }} />
      {hasTarget && <div className="hp-bullet__fill" style={driven ? { width: `${w}%`, animation: 'none', transform: 'none' } : { width: `${w}%` }} />}
      {!hasTarget && <div className="hp-bullet__none" />}
      {hasTarget && <div className="hp-bullet__mark" style={{ left: `${100 / max * 100}%` }} />}
      {over && <span className="hp-bullet__over"><svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3.5" strokeLinecap="round" strokeLinejoin="round"><path d="m9 6 6 6-6 6" /></svg></span>}
    </div>
  );
}

function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [w, setW] = useState(600);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setW(el.clientWidth || 600));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, w] as const;
}

export interface Series { key: string; label: string; className: string; values: (number | null)[] }

/** Line chart ringan (SVG). Titik bisa difokus keyboard; tooltip memuat periode, nilai, unit. */
export function LineChart({ labels, series, format, unit, height = 220, ariaLabel, area, bars }: {
  labels: string[]; series: Series[]; format: (v: number | null) => string; unit: string; height?: number; ariaLabel: string; area?: boolean; bars?: boolean;
}) {
  const [ref, w] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const pad = { l: 52, r: 12, t: 14, b: 30 };
  const all = series.flatMap((s) => s.values).filter((v): v is number => v !== null);
  const maxV = all.length ? Math.max(...all) : 1;
  const niceMax = (() => { const p = Math.pow(10, Math.floor(Math.log10(maxV))); return Math.ceil(maxV / p * 1.1) * p; })();
  const iw = Math.max(w - pad.l - pad.r, 10), ih = height - pad.t - pad.b;
  const slot = iw / Math.max(labels.length, 1);
  const x = (i: number) => bars ? pad.l + slot * (i + 0.5) : pad.l + (labels.length === 1 ? iw / 2 : (i / (labels.length - 1)) * iw);
  const bw = Math.max(8, Math.min(44, (slot * 0.5) / Math.max(series.length, 1)));
  const y = (v: number) => pad.t + ih - (v / niceMax) * ih;
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => f * niceMax);
  const tipX = hover !== null ? x(hover) : 0;
  const tipSide = hover === null ? '' : tipX > w * 0.62 ? 'is-right' : tipX < w * 0.38 ? 'is-left' : '';
  return (
    <div className="hp-chart" ref={ref}>
      <svg width={w} height={height} role="img" aria-label={ariaLabel} onMouseLeave={() => setHover(null)}>
        {ticks.map((t) => (
          <g key={t}>
            <line x1={pad.l} x2={w - pad.r} y1={y(t)} y2={y(t)} className="hp-chart__grid" />
            <text x={pad.l - 8} y={y(t) + 4} className="hp-chart__axis" textAnchor="end">{format(t)}</text>
          </g>
        ))}
        {labels.map((l, i) => (
          <text key={l} x={x(i)} y={height - 8} className="hp-chart__axis" textAnchor={bars ? 'middle' : labels.length > 1 && i === labels.length - 1 ? 'end' : labels.length > 1 && i === 0 ? 'start' : 'middle'}>{l}</text>
        ))}
        {bars && labels.map((l, i) => (
          <g key={'b' + l} className={`hp-chart__barg ${hover === i ? 'is-on' : ''}`}>
            <rect x={x(i) - slot * 0.42} y={pad.t} width={slot * 0.84} height={ih} rx={14} className="hp-chart__slot" />
            {series.map((sr, k) => {
              const v = sr.values[i];
              if (v === null) return null;
              const bx = x(i) - (bw * series.length + 4 * (series.length - 1)) / 2 + k * (bw + 4);
              const h = Math.max(pad.t + ih - y(v), 3);
              return <rect key={sr.key} x={bx} y={pad.t + ih - h} width={bw} height={h} rx={bw / 2} className={`hp-chart__bar ${sr.className}`} style={{ ['--i' as string]: i }} />;
            })}
          </g>
        ))}
        {!bars && series.map((s) => {
          const pts = s.values.map((v, i) => (v === null ? null : [x(i), y(v)] as const));
          const d = pts.reduce((acc, p, i) => {
            if (!p) return acc;
            const prev = pts[i - 1];
            if (!acc || !prev) return acc + `M${p[0]},${p[1]}`;
            const mx = (prev[0] + p[0]) / 2;
            return acc + `C${mx},${prev[1]} ${mx},${p[1]} ${p[0]},${p[1]}`;
          }, '');
          const first = pts.find(Boolean), last = [...pts].reverse().find(Boolean);
          return (
            <g key={s.key} className={s.className}>
              {area && first && last && <path d={`${d}L${last[0]},${pad.t + ih}L${first[0]},${pad.t + ih}Z`} className="hp-chart__area" />}
              <path d={d} className="hp-chart__line" />
              {pts.map((p, i) => p && (
                <circle key={i} cx={p[0]} cy={p[1]} r={hover === i ? 5.5 : 3.5} className="hp-chart__dot" />
              ))}
            </g>
          );
        })}
        {labels.map((l, i) => (
          <rect key={l} x={x(i) - iw / labels.length / 2} y={pad.t} width={iw / labels.length} height={ih} fill="transparent"
            tabIndex={0} role="button" aria-label={`${l}: ${series.map((s) => `${s.label} ${format(s.values[i])}`).join(', ')}`}
            onMouseEnter={() => setHover(i)} onFocus={() => setHover(i)} onBlur={() => setHover(null)} className="hp-chart__hit" />
        ))}
        {hover !== null && !bars && <line x1={x(hover)} x2={x(hover)} y1={pad.t} y2={pad.t + ih} className="hp-chart__cursor" />}
      </svg>
      {hover !== null && (
        <div className={`hp-chart__tip ${tipSide}`} style={{ left: tipX }} role="presentation">
          <strong>{labels[hover]}</strong>
          {series.map((s) => (
            <span key={s.key} className={s.className}><i className="hp-dot" />{s.label}: <b>{format(s.values[hover])}</b></span>
          ))}
          <em>{unit}</em>
        </div>
      )}
      <div className="hp-legend">
        {series.map((s) => <span key={s.key} className={s.className}><i className="hp-dot" />{s.label}</span>)}
      </div>
    </div>
  );
}

/** Baris bar horizontal berbasis % lebar (HTML). */
export function BarRows({ rows, format }: { rows: { label: string; value: number | null; note?: string; className?: string }[]; format: (v: number | null) => string }) {
  const max = Math.max(...rows.map((r) => r.value ?? 0), 1);
  return (
    <ul className="hp-bars">
      {rows.map((r) => (
        <li key={r.label} className={r.className ?? `s-c${(rows.indexOf(r) % 8) + 1}`}>
          <div className="hp-bars__top"><span><i className="hp-dot" />{r.label}</span><b className="hp-num">{format(r.value)}</b></div>
          <div className="hp-bars__track"><div className="hp-bars__fill" style={{ width: `${((r.value ?? 0) / max) * 100}%` }} /></div>
          {r.note && <small>{r.note}</small>}
        </li>
      ))}
    </ul>
  );
}

/** Batang bertumpuk per hari (komposisi omzet per sumber). Tiap hari bisa difokus; detail di tooltip.
 *  Total hari = — bila semua sumber null (bukan Rp0). `partial[i]` menandai cakupan sumber belum lengkap. */
/**
 * Bar pencapaian + persen dengan satu nilai animasi: bar dan angka bergerak bersama saat benar-benar dilihat,
 * lanjut dari nilai sebelumnya saat periode berganti (countKey). null → bar netral dan "—"; reduced motion langsung final.
 */
export function BulletCount({ value, hasTarget, format, countKey, className = '' }: {
  value: number | null; hasTarget: boolean; format: (v: number) => string; countKey?: string; className?: string;
}) {
  const box = useRef<HTMLSpanElement>(null);
  const live = useCountUp(value, box, 900, countKey);
  const v = value === null ? null : live ?? value;
  return (
    <span ref={box} className="hp-bulletcount">
      <Bullet value={v} hasTarget={hasTarget} driven toneOf={value} />
      <b className={className}>{v === null ? '—' : format(v)}</b>
    </span>
  );
}

export function StackedBars({ labels, series, format, fullFormat, partial, ariaLabel }: {
  labels: string[]; series: Series[]; format: (v: number | null) => string; fullFormat?: (v: number | null) => string; partial?: boolean[]; ariaLabel: string;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const [full, setFull] = useState(false);
  const totals = labels.map((_, i) => (series.every((x) => x.values[i] == null) ? null : series.reduce((s, x) => s + (x.values[i] ?? 0), 0)));
  const max = Math.max(...totals.map((t) => t ?? 0), 1);
  const cur = hover ?? labels.length - 1;
  const show = full && fullFormat ? fullFormat : format;
  const spoken = fullFormat ?? format;
  const val = (v: number | null | undefined, f: (v: number | null) => string) => (v == null ? '—' : f(v));
  const totalText = (i: number, f: (v: number | null) => string) => (totals[i] == null ? 'belum tersedia' : f(totals[i]) + (partial?.[i] ? ' (parsial)' : ''));
  // Batang tumbuh sekali per isi data (periode) saat grafik benar-benar dilihat.
  const plot = useRef<HTMLDivElement>(null), grow = useGrow(plot, labels.join('|') + '#' + totals.join(','));
  return (
    <div className="hp-stack-chart" role="group" aria-label={ariaLabel}>
      <div className="hp-stack-chart__top">
        <div className="hp-stack-chart__read" aria-hidden="true">
          <span className="hp-stack-chart__day"><em>{labels[cur]}</em><b>{totals[cur] == null ? 'Belum tersedia' : show(totals[cur])}</b>{partial?.[cur] && totals[cur] != null && <em className="is-partial">parsial</em>}</span>
          {series.map((s) => <span key={s.key}><i className={`hp-dot ${s.className}`} />{s.label} <b>{val(s.values[cur], show)}</b></span>)}
        </div>
        {fullFormat && <button type="button" className="hp-chip-btn is-light hp-stack-chart__full" aria-pressed={full} onClick={() => setFull(!full)}>{full ? 'Tampilkan ringkas' : 'Nominal lengkap'}</button>}
      </div>
      <div className="hp-stack-chart__plot" ref={plot} data-grow={grow}>
        {labels.map((l, i) => (
          <button type="button" key={l + i} className={`hp-stack-chart__col ${hover === i ? 'is-on' : ''}`}
            onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)} onFocus={() => setHover(i)} onBlur={() => setHover(null)}
            aria-label={`${l}: total ${totalText(i, spoken)}; ${series.map((s) => `${s.label} ${val(s.values[i], spoken)}`).join('; ')}`}>
            <span className="hp-stack-chart__slot" aria-hidden="true" />
            <span className="hp-stack-chart__bar" style={{ height: `${((totals[i] ?? 0) / max) * 100}%`, ['--i' as string]: i }}>
              {series.map((s) => (s.values[i] ?? 0) > 0 && <i key={s.key} className={s.className} style={{ flexGrow: s.values[i] ?? 0 }} />)}
            </span>
            <span className="hp-stack-chart__x">{l}</span>
          </button>
        ))}
      </div>
    </div>
  );
}
