'use client';
/** Hook animasi ringan (tanpa library). Semua menghormati prefers-reduced-motion. */
import { useEffect, useRef, useState, useSyncExternalStore, type RefObject } from 'react';

export const prefersReducedMotion = () =>
  typeof window !== 'undefined' && !!window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/** prefers-reduced-motion sebagai state React yang aman untuk hidrasi (server: false). */
const RM_QUERY = '(prefers-reduced-motion: reduce)';
function subscribeRM(cb: () => void) {
  if (typeof window === 'undefined' || !window.matchMedia) return () => {};
  const m = window.matchMedia(RM_QUERY);
  m.addEventListener?.('change', cb);
  return () => m.removeEventListener?.('change', cb);
}
export function useReducedMotion(): boolean {
  return useSyncExternalStore(subscribeRM, prefersReducedMotion, () => false);
}

/*
 * "Benar-benar dilihat": elemen minimal 60% terlihat (atau mengisi ≥60% tinggi layar) dan pengguna sudah
 * berhenti menggulir 180 ms. Satu IntersectionObserver dan satu listener scroll dipakai bersama semua angka.
 * Elemen yang hanya terlewat saat scroll cepat tidak pernah dianggap dilihat.
 */
const SETTLE_MS = 180;
type Watch = { inView: boolean; set: (v: boolean) => void };
const watches = new Map<Element, Watch>();
let io: IntersectionObserver | null = null;
let settleTimer: ReturnType<typeof setTimeout> | undefined;
function armSettle() {
  clearTimeout(settleTimer);
  settleTimer = setTimeout(() => watches.forEach((w) => { if (w.inView) w.set(true); }), SETTLE_MS);
}
function observer() {
  if (io) return io;
  io = new IntersectionObserver((entries) => {
    const vh = window.innerHeight || 1;
    entries.forEach((e) => {
      const w = watches.get(e.target);
      if (!w) return;
      w.inView = e.isIntersecting && (e.intersectionRatio >= 0.6 || e.intersectionRect.height >= vh * 0.6);
      if (!w.inView) w.set(false);
    });
    armSettle();
  }, { threshold: [0, 0.2, 0.4, 0.6, 0.8, 1] });
  window.addEventListener('scroll', armSettle, { passive: true, capture: true });
  return io;
}

/** true selama elemen benar-benar dilihat (lihat aturan di atas); false saat keluar layar. */
export function useSeenSettled(ref: RefObject<Element | null>): boolean {
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (typeof IntersectionObserver === 'undefined') { const t = setTimeout(() => setSeen(true), 0); return () => clearTimeout(t); }
    const obs = observer();
    watches.set(el, { inView: false, set: setSeen });
    obs.observe(el);
    return () => { obs.unobserve(el); watches.delete(el); };
  }, [ref]);
  return seen;
}

/**
 * Menghitung naik ke `target` saat elemen `ref` benar-benar dilihat, dan saat target berubah ketika terlihat.
 * - Tampilan pertama: 0, bukan nilai final, sampai animasi berjalan sekali (tidak ada kilasan nilai final).
 * - Target berubah: tetap menampilkan nilai yang sedang tampil, lalu beranimasi dari nilai itu saat terlihat.
 * - Nilai yang tampil selalu berakhir di target terakhir, termasuk saat animasi terpotong atau keluar layar.
 * - null/NaN dikembalikan apa adanya (—); reduced motion langsung final.
 */
export function useCountUp(target: number | null | undefined, ref: RefObject<Element | null>, duration = 900): number | null | undefined {
  const active = useSeenSettled(ref), reduce = useReducedMotion();
  const [done, setDone] = useState<number | null>(null);
  const [anim, setAnim] = useState<{ v: number; to: number } | null>(null);
  const cur = useRef<number | null>(null);
  const valid = target != null && Number.isFinite(target);
  useEffect(() => {
    if (!active || reduce || !valid || target === done || typeof requestAnimationFrame === 'undefined') return;
    const start = cur.current ?? 0;
    let raf = 0, t0 = 0;
    const tick = (t: number) => {
      if (!t0) t0 = t;
      const p = Math.min(1, (t - t0) / duration), e = 1 - Math.pow(1 - p, 3), v = start + (target - start) * e;
      cur.current = v;
      if (p < 1) { setAnim({ v, to: target }); raf = requestAnimationFrame(tick); }
      else { cur.current = target; setAnim(null); setDone(target); }
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [active, reduce, valid, target, done, duration]);
  // Sisa animasi yang terpotong menuju target lain dibersihkan bila target kembali ke nilai yang sudah selesai.
  const stale = anim != null && anim.to !== target && target === done;
  useEffect(() => {
    if (!stale || typeof requestAnimationFrame === 'undefined') return;
    const raf = requestAnimationFrame(() => { cur.current = done; setAnim(null); });
    return () => cancelAnimationFrame(raf);
  }, [stale, done]);
  if (!valid || reduce) return target;
  if (anim && anim.to === target) return anim.v;
  if (target === done) return target;
  return anim?.v ?? done ?? 0;
}
