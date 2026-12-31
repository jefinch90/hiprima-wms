'use client';
/** Hook animasi ringan (tanpa library). Semua menghormati prefers-reduced-motion. */
import { createContext, createElement, useContext, useEffect, useRef, useState, useSyncExternalStore, type ReactNode, type RefObject } from 'react';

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

/**
 * true selama elemen benar-benar dilihat (lihat aturan di atas); false saat keluar layar.
 * `dep`: ubah nilainya bila elemen baru dipasang setelah komponen (mis. setelah data dimuat), supaya diamati ulang.
 */
export function useSeenSettled(ref: RefObject<Element | null>, dep?: unknown): boolean {
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (typeof IntersectionObserver === 'undefined') { const t = setTimeout(() => setSeen(true), 0); return () => clearTimeout(t); }
    const obs = observer();
    watches.set(el, { inView: false, set: setSeen });
    obs.observe(el);
    return () => { obs.unobserve(el); watches.delete(el); };
  }, [ref, dep]);
  return seen;
}

/**
 * Batang grafik tumbuh sekali per `key` (mis. periode atau isi data) saat wadahnya benar-benar dilihat
 * (aturan useSeenSettled: terlihat dan scroll berhenti 180 ms), bukan saat dipasang.
 * `ref` = wadah grafik; pasang hasilnya sebagai `data-grow`: "0" = batang belum tumbuh (skala 0), "1" = tumbuh.
 * `key` berubah → kembali "0" lalu tumbuh lagi saat terlihat. Reduced motion: langsung "1" (final).
 */
export function useGrow(ref: RefObject<Element | null>, key: string): '0' | '1' {
  // key ikut sebagai dep: wadah yang baru muncul setelah data dimuat tetap diamati.
  const seen = useSeenSettled(ref, key), reduce = useReducedMotion();
  const [grown, setGrown] = useState<string | null>(null);
  useEffect(() => {
    if (!seen || grown === key || typeof requestAnimationFrame === 'undefined') return;
    const raf = requestAnimationFrame(() => setGrown(key));
    return () => cancelAnimationFrame(raf);
  }, [seen, grown, key]);
  return reduce || grown === key ? '1' : '0';
}

/**
 * Menghitung naik ke `target` saat elemen `ref` benar-benar dilihat, dan saat target berubah ketika terlihat.
 * - Tampilan pertama: 0, bukan nilai final, sampai animasi berjalan sekali (tidak ada kilasan nilai final).
 * - Target berubah: tetap menampilkan nilai yang sedang tampil, lalu beranimasi dari nilai itu saat terlihat.
 * - Nilai yang tampil selalu berakhir di target terakhir, termasuk saat animasi terpotong atau keluar layar.
 * - null/NaN dikembalikan apa adanya (—); reduced motion langsung final.
 */
/**
 * Ingatan nilai terakhir yang tampil, per layar. Dipasang oleh komponen halaman sehingga hilang
 * saat halaman ditinggalkan, ganti pengguna atau reload; tidak ada cache global modul.
 * Kartu yang dipasang ulang dengan memKey yang sama (mis. setelah ganti periode) mulai menghitung
 * dari nilai terakhir yang tampil, bukan dari 0. Tanpa provider atau tanpa memKey: mulai dari 0.
 */
const CountMemoryCtx = createContext<Map<string, number> | null>(null);
export function CountMemory({ children }: { children?: ReactNode }) {
  const [mem] = useState(() => new Map<string, number>());
  return createElement(CountMemoryCtx.Provider, { value: mem }, children);
}

export function useCountUp(target: number | null | undefined, ref: RefObject<Element | null>, duration = 900, memKey?: string): number | null | undefined {
  const active = useSeenSettled(ref), reduce = useReducedMotion();
  const mem = useContext(CountMemoryCtx);
  const [from] = useState<number | null>(() => (memKey ? mem?.get(memKey) ?? null : null));
  const [done, setDone] = useState<number | null>(null);
  const [anim, setAnim] = useState<{ v: number; to: number } | null>(null);
  const cur = useRef<number | null>(from);
  const valid = target != null && Number.isFinite(target);
  useEffect(() => {
    if (!active || reduce || !valid || target === done || typeof requestAnimationFrame === 'undefined') return;
    const start = cur.current ?? 0;
    let raf = 0, t0 = 0;
    const tick = (t: number) => {
      if (!t0) t0 = t;
      const p = Math.min(1, (t - t0) / duration), e = 1 - Math.pow(1 - p, 3), v = start + (target - start) * e;
      cur.current = v;
      if (memKey && mem) mem.set(memKey, v);
      if (p < 1) { setAnim({ v, to: target }); raf = requestAnimationFrame(tick); }
      else { cur.current = target; setAnim(null); setDone(target); }
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [active, reduce, valid, target, done, duration, memKey, mem]);
  // Reduced motion: angka langsung final; tetap dicatat supaya ingatan selalu sama dengan yang tampil.
  useEffect(() => { if (reduce && valid && memKey && mem) mem.set(memKey, target); }, [reduce, valid, target, memKey, mem]);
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
  return anim?.v ?? done ?? from ?? 0;
}
