'use client';
import { useEffect, useId, useRef, useState, type ReactNode, type KeyboardEvent } from 'react';
import { prefersReducedMotion, useCountUp } from '../lib/motion';
import { Icon, type IconName } from './Icon';
import type { DataQuality, LoadState } from '../types/viewModels';
import { rpCompact, rpFull } from '../lib/format';

export function Card({ title, icon, actions, children, className = '', sub, id }: {
  title?: ReactNode; icon?: IconName; actions?: ReactNode; children: ReactNode; className?: string; sub?: ReactNode; id?: string;
}) {
  return (
    <section className={`hp-card ${className}`} aria-labelledby={id ? `${id}-t` : undefined}>
      {(title || actions) && (
        <header className="hp-card__head">
          <div className="hp-card__titles">
            {title && <h3 id={id ? `${id}-t` : undefined} className="hp-card__title">{icon && <Icon name={icon} size={16} />}{title}</h3>}
            {sub && <p className="hp-card__sub">{sub}</p>}
          </div>
          {actions && <div className="hp-card__actions">{actions}</div>}
        </header>
      )}
      {children}
    </section>
  );
}

const qualityText: Record<DataQuality, string> = {
  verified: 'Terverifikasi', estimated: 'Estimasi', snapshot: 'Snapshot sementara', officialCsv: 'CSV resmi',
  stale: 'Data terlambat', unavailable: 'Tidak tersedia', pending: 'Belum cair',
};
export function QualityBadge({ q, label }: { q: DataQuality; label?: string }) {
  return <span className={`hp-badge hp-badge--${q}`}>{label ?? qualityText[q]}</span>;
}

export function Badge({ tone = 'neutral', children, icon }: { tone?: 'neutral' | 'good' | 'warn' | 'bad' | 'info' | 'shopee' | 'dark'; children: ReactNode; icon?: IconName }) {
  return <span className={`hp-badge hp-badge--t-${tone}`}>{icon && <Icon name={icon} size={13} />}{children}</span>;
}

export function Button({ children, icon, variant = 'ghost', onClick, disabled, title, type = 'button', ariaPressed, ariaLabel, className = '' }: {
  children?: ReactNode; icon?: IconName; variant?: 'primary' | 'ghost' | 'onDark' | 'quiet' | 'link'; onClick?: () => void; disabled?: boolean; title?: string;
  type?: 'button' | 'submit'; ariaPressed?: boolean; ariaLabel?: string; className?: string;
}) {
  return (
    <button type={type} className={`hp-btn hp-btn--${variant} ${className}`} onClick={onClick} disabled={disabled} title={title} aria-label={ariaLabel} aria-pressed={ariaPressed}>
      {icon && <Icon name={icon} size={16} />}{children && <span>{children}</span>}
    </button>
  );
}

/** Segmented control dengan navigasi panah (radiogroup). */
export function Segmented<T extends string>({ options, value, onChange, label, onDark, scroll }: {
  options: { id: T; label: string; disabled?: boolean }[]; value: T; onChange: (v: T) => void; label: string; onDark?: boolean; scroll?: boolean;
}) {
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const move = (e: KeyboardEvent, i: number) => {
    const dir = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    if (!dir) return;
    e.preventDefault();
    let j = i;
    for (let k = 0; k < options.length; k++) {
      j = (j + dir + options.length) % options.length;
      if (!options[j].disabled) break;
    }
    refs.current[j]?.focus();
    onChange(options[j].id);
  };
  return (
    <div className={`hp-seg ${onDark ? 'hp-seg--dark' : ''} ${scroll ? 'hp-seg--scroll' : ''}`} role="radiogroup" aria-label={label}>
      {options.map((o, i) => (
        <button key={o.id} ref={(el) => { refs.current[i] = el; }} type="button" role="radio" aria-checked={o.id === value}
          tabIndex={o.id === value ? 0 : -1} disabled={o.disabled} className={`hp-seg__opt ${o.id === value ? 'is-on' : ''}`}
          onClick={() => onChange(o.id)} onKeyDown={(e) => move(e, i)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** Tab utama (role=tablist) dengan panah kiri/kanan. */
export function Tabs<T extends string>({ tabs, value, onChange, label, idBase, disabled }: {
  tabs: { id: T; label: string; icon?: IconName; sub?: string }[]; value: T; onChange: (v: T) => void; label: string; idBase: string; disabled?: boolean;
}) {
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  return (
    <div className="hp-tabs" role="tablist" aria-label={label}>
      {tabs.map((t, i) => (
        <button key={t.id} ref={(el) => { refs.current[i] = el; }} role="tab" type="button" id={`${idBase}-tab-${t.id}`}
          aria-controls={`${idBase}-panel-${t.id}`} aria-selected={t.id === value} tabIndex={t.id === value ? 0 : -1} disabled={disabled}
          className={`hp-tab ${t.id === value ? 'is-on' : ''}`} onClick={() => onChange(t.id)}
          onKeyDown={(e) => {
            const d = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
            if (!d) return;
            e.preventDefault();
            const j = (i + d + tabs.length) % tabs.length;
            refs.current[j]?.focus();
            onChange(tabs[j].id);
          }}>
          {t.icon && <span className="hp-tab__ic"><Icon name={t.icon} size={16} /></span>}<span className="hp-tab__txt">{t.label}{t.sub && <small>{t.sub}</small>}</span>
        </button>
      ))}
    </div>
  );
}

/** Nilai rupiah ringkas dengan nilai lengkap pada tooltip & screen reader. */
export function Rp({ v, className = '', animate, countKey }: { v: number | null | undefined; className?: string; animate?: boolean; /** pengenal kartu yang stabil, untuk melanjutkan hitungan setelah ganti periode */ countKey?: string }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLSpanElement>(null);
  // Hook dipanggil selalu (tidak ikut dilepas saat nominal lengkap dibuka), jadi kembali ke ringkas tidak mengulang hitungan.
  const shown = useCountUp(animate ? v : null, ref, 900, countKey);
  const full = rpFull(v);
  if (v === null || v === undefined || Number.isNaN(v)) return <span ref={ref} className={`hp-num ${className}`} title={full} aria-label={full}>{rpCompact(v)}</span>;
  const toggle = () => setOpen((o) => !o);
  // Ketuk / Enter / Spasi menampilkan nominal lengkap di tempat (tanpa tooltip yang bisa terpotong di HP).
  return (
    <span ref={ref} role="button" tabIndex={0} className={`hp-num hp-rp ${open ? 'is-full' : ''} ${className}`} title={open ? 'Tampilkan ringkas' : full}
      aria-label={full} aria-pressed={open}
      onClick={(e) => { e.stopPropagation(); toggle(); }}
      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); toggle(); } }}>
      {open ? full : animate ? rpCompact(shown == null ? v : Math.round(shown)) : rpCompact(v)}
    </span>
  );
}

export function Kpi({ label, value, hint, badge, tone, big }: {
  label: string; value: ReactNode; hint?: ReactNode; badge?: ReactNode; tone?: 'good' | 'warn' | 'bad'; big?: boolean;
}) {
  return (
    <div className={`hp-kpi ${big ? 'hp-kpi--big' : ''} ${tone ? `hp-kpi--${tone}` : ''}`}>
      <div className="hp-kpi__label"><span>{label}</span>{badge}</div>
      <div className="hp-kpi__value">{value}</div>
      {hint && <div className="hp-kpi__hint">{hint}</div>}
    </div>
  );
}

/** Blok status universal. Tidak pernah menampilkan 0 untuk data kosong. */
export function StateBlock({ state, title, message, onRetry, compact }: {
  state: Exclude<LoadState, 'ready'>; title?: string; message?: string; onRetry?: () => void; compact?: boolean;
}) {
  if (state === 'loading') {
    return (
      <div className={`hp-state hp-state--loading ${compact ? 'is-compact' : ''}`} role="status" aria-live="polite">
        <div className="hp-skel" /><div className="hp-skel hp-skel--w60" /><div className="hp-skel hp-skel--w40" />
        <span className="hp-sr">Memuat data…</span>
      </div>
    );
  }
  const map = {
    empty: { icon: 'layers' as IconName, t: 'Belum ada data', m: 'Tidak ada data untuk filter ini.' },
    error: { icon: 'alert' as IconName, t: 'Data gagal dimuat', m: 'Coba lagi. Bila tetap gagal, hubungi admin sistem.' },
    unavailable: { icon: 'clock' as IconName, t: 'Data belum tersedia', m: 'Sumber belum mengirim data untuk periode ini.' },
  }[state];
  return (
    <div className={`hp-state hp-state--${state} ${compact ? 'is-compact' : ''}`} role={state === 'error' ? 'alert' : 'status'}>
      <Icon name={map.icon} size={22} />
      <div>
        <p className="hp-state__t">{title ?? map.t}</p>
        <p className="hp-state__m">{message ?? map.m}</p>
      </div>
      {onRetry && state === 'error' && <Button icon="refresh" onClick={onRetry}>Coba lagi</Button>}
    </div>
  );
}

/** Drawer: panel kanan di desktop, bottom sheet di HP. Esc menutup, fokus kembali ke pemicu. */
export function Drawer({ open, onClose, title, sub, children, footer }: {
  open: boolean; onClose: () => void; title: ReactNode; sub?: ReactNode; children: ReactNode; footer?: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const lastFocus = useRef<HTMLElement | null>(null);
  const closeRef = useRef(onClose);
  useEffect(() => { closeRef.current = onClose; });
  const tid = useId();
  // Tutup dengan animasi keluar: tandai .is-closing ~180 ms, baru panggil onClose (isi drawer tetap utuh selama animasi).
  // Reduced motion: langsung ditutup.
  const [closing, setClosing] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const requestClose = useRef(() => {});
  useEffect(() => {
    requestClose.current = () => {
      if (timer.current) return;
      if (prefersReducedMotion()) { closeRef.current(); return; }
      setClosing(true);
      timer.current = setTimeout(() => { timer.current = undefined; setClosing(false); closeRef.current(); }, 180);
    };
  });
  useEffect(() => () => clearTimeout(timer.current), []);
  useEffect(() => {
    if (!open) return;
    lastFocus.current = document.activeElement as HTMLElement;
    const el = ref.current;
    el?.querySelector<HTMLElement>('[data-autofocus], button')?.focus();
    const key = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') { e.stopPropagation(); requestClose.current(); }
      if (e.key === 'Tab' && el) {
        const f = Array.from(el.querySelectorAll<HTMLElement>('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])')).filter((x) => !x.hasAttribute('disabled'));
        if (!f.length) return;
        const first = f[0], last = f[f.length - 1];
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      }
    };
    document.addEventListener('keydown', key);
    return () => { document.removeEventListener('keydown', key); lastFocus.current?.focus?.(); };
  }, [open]);
  if (!open) return null;
  return (
    <div className={`hp-overlay${closing ? ' is-closing' : ''}`} onMouseDown={(e) => { if (e.target === e.currentTarget) requestClose.current(); }}>
      <div className="hp-drawer" role="dialog" aria-modal="true" aria-labelledby={tid} ref={ref} inert={closing || undefined}>
        <div className="hp-drawer__grip" aria-hidden="true" />
        <header className="hp-drawer__head">
          <div>
            <h2 id={tid} className="hp-drawer__title">{title}</h2>
            {sub && <div className="hp-drawer__sub">{sub}</div>}
          </div>
          <Button icon="close" variant="quiet" onClick={() => requestClose.current()} title="Tutup (Esc)"><span className="hp-sr">Tutup</span></Button>
        </header>
        <div className="hp-drawer__body">{children}</div>
        {footer && <footer className="hp-drawer__foot">{footer}</footer>}
      </div>
    </div>
  );
}

export function SimNote({ children }: { children: ReactNode }) {
  return <p className="hp-simnote"><Icon name="info" size={14} />{children}</p>;
}

export function Field({ label, children, hint }: { label: string; children: (id: string) => ReactNode; hint?: string }) {
  const id = useId();
  return (
    <div className="hp-field">
      <label htmlFor={id} className="hp-field__label">{label}</label>
      {children(id)}
      {hint && <span className="hp-field__hint">{hint}</span>}
    </div>
  );
}

export function Pager({ page, pages, onPage, total, label, disabled }: { page: number; pages: number; onPage: (p: number) => void; total: number; label: string; disabled?: boolean }) {
  return (
    <nav className="hp-pager" aria-label={`Halaman ${label}`}>
      <span className="hp-pager__info">{total} baris · hal. {page} dari {Math.max(pages, 1)}</span>
      <div className="hp-pager__btns">
        <Button icon="back" onClick={() => onPage(page - 1)} disabled={disabled || page <= 1} title="Sebelumnya"><span className="hp-sr">Sebelumnya</span></Button>
        <Button icon="chevron" onClick={() => onPage(page + 1)} disabled={disabled || page >= pages} title="Berikutnya"><span className="hp-sr">Berikutnya</span></Button>
      </div>
    </nav>
  );
}

/** Dropdown kustom (pengganti <select> untuk filter penting): menu turun dengan animasi, panah/Enter/Esc, klik di luar menutup. */
export function Dropdown<T extends string>({ id, value, options, onChange, label, className = '' }: {
  id?: string; value: T; options: { id: T; label: string }[]; onChange: (v: T) => void; label?: string; className?: string;
}) {
  const [open, setOpen] = useState(false);
  const [hi, setHi] = useState(0);
  const wrap = useRef<HTMLDivElement>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const listId = useId();
  const cur = options.find((o) => o.id === value) ?? options[0];
  useEffect(() => {
    if (!open) return;
    const out = (e: MouseEvent) => { if (!wrap.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('mousedown', out);
    return () => document.removeEventListener('mousedown', out);
  }, [open]);
  const openList = () => { setHi(Math.max(0, options.findIndex((o) => o.id === value))); setOpen(true); };
  const pick = (v: T) => { onChange(v); setOpen(false); btn.current?.focus(); };
  const key = (e: KeyboardEvent) => {
    if (e.key === 'Escape') { setOpen(false); return; }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!open) { openList(); return; }
      setHi((h) => (h + (e.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length);
    }
    if ((e.key === 'Enter' || e.key === ' ') && open) { e.preventDefault(); pick(options[hi].id); }
  };
  return (
    <div ref={wrap} className={`hp-dd ${open ? 'is-open' : ''} ${className}`}>
      <button ref={btn} id={id} type="button" className="hp-dd__btn" aria-haspopup="listbox" aria-expanded={open} aria-controls={listId}
        aria-label={label ? `${label}: ${cur?.label}` : undefined} onClick={() => (open ? setOpen(false) : openList())} onKeyDown={key}>
        <span>{cur?.label}</span><Icon name="down" size={15} className="hp-dd__caret" />
      </button>
      {open && (
        <ul id={listId} role="listbox" className="hp-dd__menu" aria-activedescendant={`${listId}-${hi}`}>
          {options.map((o, i) => (
            <li key={o.id} id={`${listId}-${i}`} role="option" aria-selected={o.id === value} className={`${i === hi ? 'is-hi' : ''} ${o.id === value ? 'is-on' : ''}`}
              onMouseEnter={() => setHi(i)} onMouseDown={(e) => { e.preventDefault(); pick(o.id); }}>
              {o.label}{o.id === value && <Icon name="check" size={14} />}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
