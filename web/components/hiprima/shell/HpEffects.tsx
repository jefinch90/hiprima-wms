'use client';
/**
 * Efek interaksi ringan untuk seluruh aplikasi (tanpa library):
 * magnetic button, spotlight card, tilt card, scroll reveal, header menempel yang menyusut saat digulir,
 * dan tombol kembali ke atas. Kursor bawaan browser tidak diubah.
 * Efek pointer hanya aktif di perangkat dengan mouse; semua efek mati bila prefers-reduced-motion.
 * Pasang sekali di dalam .hp-app (AppSidebar sudah memasangnya).
 */
import { useEffect, useRef, useState } from 'react';
import { Icon } from '../components/Icon';
import { prefersReducedMotion } from '../lib/motion';

const MAGNETIC = '.hp-magnetic';
const SPOT = '.hp-kpi, .hp-card, .hp-viewnav__item, .hp-collapse, .hp-dist__item, .hp-cand, .hp-lane, .hp-period, .hp-filterbar';
const TILT = '.hp-tilt';
const REVEAL = '.hp-body > *, .hp-stack > *';

export function HpEffects() {
  const host = useRef<HTMLSpanElement>(null);
  const [showTop, setShowTop] = useState(false);

  useEffect(() => {
    const anchor = host.current;
    const app = anchor?.closest('.hp-app') as HTMLElement | null;
    const root = anchor?.closest('.hp-root') as HTMLElement | null;
    if (!app || !root) return;
    const reduce = prefersReducedMotion();
    const fine = window.matchMedia?.('(hover: hover) and (pointer: fine)').matches ?? false;
    const scroller: HTMLElement | Window = getComputedStyle(app).overflowY === 'auto' ? app : window;
    const scrollTop = () => (scroller === window ? window.scrollY : (scroller as HTMLElement).scrollTop);
    const cleanups: (() => void)[] = [];

    /* Header menyusut + tombol ke atas */
    const onScroll = () => {
      const y = scrollTop();
      if (y > 140) root.classList.add('hp-scrolled'); else if (y < 40) root.classList.remove('hp-scrolled');
      setShowTop(y > 700);
    };
    scroller.addEventListener('scroll', onScroll, { passive: true });
    onScroll();
    cleanups.push(() => scroller.removeEventListener('scroll', onScroll));

    /* Scroll reveal: animasi masuk berjalan saat elemen terlihat */
    if (!reduce && 'IntersectionObserver' in window) {
      root.classList.add('hp-reveal');
      const io = new IntersectionObserver((es) => es.forEach((e) => {
        if (e.isIntersecting) { e.target.classList.add('is-in'); io.unobserve(e.target); }
      }), { root: scroller === window ? null : app, rootMargin: '0px 0px -6% 0px', threshold: 0.04 });
      const scan = () => app.querySelectorAll(REVEAL).forEach((el) => { if (!el.classList.contains('is-in')) io.observe(el); });
      scan();
      const mo = new MutationObserver(scan);
      mo.observe(app, { childList: true, subtree: true });
      cleanups.push(() => { io.disconnect(); mo.disconnect(); root.classList.remove('hp-reveal'); });
    }

    /* Efek pointer (desktop saja) */
    if (fine && !reduce) {
      root.classList.add('hp-fx');
      let mag: HTMLElement | null = null;
      let tilt: HTMLElement | null = null;

      const move = (e: PointerEvent) => {
        const t = e.target as Element;
        // spotlight
        const spot = t.closest(SPOT) as HTMLElement | null;
        if (spot) {
          const sb = spot.getBoundingClientRect();
          spot.style.setProperty('--mx', `${e.clientX - sb.left}px`);
          spot.style.setProperty('--my', `${e.clientY - sb.top}px`);
        }
        // magnetic
        const m = t.closest(MAGNETIC) as HTMLElement | null;
        if (mag && mag !== m) { mag.style.transform = ''; mag = null; }
        if (m) {
          const mb = m.getBoundingClientRect();
          const dx = (e.clientX - (mb.left + mb.width / 2)) / (mb.width / 2);
          const dy = (e.clientY - (mb.top + mb.height / 2)) / (mb.height / 2);
          m.style.transform = `translate(${dx * 5}px, ${dy * 4}px)`;
          mag = m;
        }
        // tilt (maks ±3°)
        const tl = t.closest(TILT) as HTMLElement | null;
        if (tilt && tilt !== tl) { tilt.style.transform = ''; tilt = null; }
        if (tl) {
          const tb = tl.getBoundingClientRect();
          const px = (e.clientX - tb.left) / tb.width - 0.5, py = (e.clientY - tb.top) / tb.height - 0.5;
          tl.style.transform = `perspective(1100px) rotateX(${(-py * 3).toFixed(2)}deg) rotateY(${(px * 3).toFixed(2)}deg)`;
          tl.style.setProperty('--mx', `${e.clientX - tb.left}px`);
          tl.style.setProperty('--my', `${e.clientY - tb.top}px`);
          tilt = tl;
        }
      };
      const leave = () => {
        if (mag) { mag.style.transform = ''; mag = null; }
        if (tilt) { tilt.style.transform = ''; tilt = null; }
      };
      app.addEventListener('pointermove', move, { passive: true });
      app.addEventListener('pointerleave', leave);
      cleanups.push(() => {
        app.removeEventListener('pointermove', move); app.removeEventListener('pointerleave', leave);
        root.classList.remove('hp-fx');
      });
    }
    return () => cleanups.forEach((f) => f());
  }, []);

  const toTop = () => {
    const app = host.current?.closest('.hp-app') as HTMLElement | null;
    const behavior: ScrollBehavior = prefersReducedMotion() ? 'auto' : 'smooth';
    if (app && getComputedStyle(app).overflowY === 'auto') app.scrollTo({ top: 0, behavior });
    else window.scrollTo({ top: 0, behavior });
  };

  return (
    <>
      <span ref={host} hidden />
      <button type="button" className={`hp-totop ${showTop ? 'is-show' : ''}`} onClick={toTop} aria-label="Kembali ke atas" tabIndex={showTop ? 0 : -1}>
        <Icon name="down" size={20} style={{ transform: 'rotate(180deg)' }} />
      </button>
    </>
  );
}
