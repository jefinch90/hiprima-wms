'use client';
/** Hook animasi ringan (tanpa library). Semua menghormati prefers-reduced-motion. */
import { useEffect, useLayoutEffect, useRef, useState } from 'react';

const useIsoLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect;

export const prefersReducedMotion = () =>
  typeof window !== 'undefined' && !!window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Menghitung naik dari 0 (atau nilai sebelumnya) ke `target`. null/undefined dikembalikan apa adanya. */
export function useCountUp(target: number | null | undefined, duration = 900): number | null | undefined {
  // Nilai awal = nilai akhir supaya render server/hidrasi sama; animasi dimulai sebelum paint pertama di klien.
  const [val, setVal] = useState<number | null | undefined>(target);
  const from = useRef(0);
  useIsoLayoutEffect(() => {
    if (target == null || prefersReducedMotion() || typeof requestAnimationFrame === 'undefined') { setVal(target); return; }
    const start = from.current;
    setVal(start);
    let raf = 0; let t0 = 0;
    const tick = (t: number) => {
      if (!t0) t0 = t;
      const p = Math.min(1, (t - t0) / duration);
      const e = 1 - Math.pow(1 - p, 3);
      setVal(start + (target - start) * e);
      if (p < 1) raf = requestAnimationFrame(tick); else from.current = target;
    };
    raf = requestAnimationFrame(tick);
    return () => { cancelAnimationFrame(raf); from.current = target; };
  }, [target, duration]);
  return val;
}
