"use client";
/**
 * Tahap 1 effects for the Pergerakan Stok pages, without touching the hiprima package:
 * scroll reveal, a sticky header that shrinks on scroll, card spotlight on mouse devices,
 * a back-to-top button, and count-up numbers (the shared useCountUp hook).
 *
 * Mount <StockFx/> once inside an element with class "sfx-root". State is written as
 * data-* attributes, never classes, so React re-renders cannot wipe it.
 * Everything is off under prefers-reduced-motion (numbers show their final value).
 */
import { useEffect, useRef, useState } from "react";
import { ArrowUp } from "lucide-react";
import { prefersReducedMotion, useCountUp, useReducedMotion } from "@/components/hiprima/lib/motion";

const REVEAL = ".sfx-stagger > *";
const SPOT = ".sfx-card";

export function StockFx() {
  const anchor = useRef<HTMLSpanElement>(null);
  const [showTop, setShowTop] = useState(false);

  useEffect(() => {
    const root = anchor.current?.closest(".sfx-root") as HTMLElement | null;
    if (!root) return;
    const reduce = prefersReducedMotion();
    const fine = window.matchMedia?.("(hover: hover) and (pointer: fine)").matches ?? false;
    const cleanups: Array<() => void> = [];

    /* Sticky header shrink + back-to-top.
     * The shrunk header keeps its full-size slot in the page: the height it gives up is added back
     * as margin under it (--sfx-band-gap). Without this the page got shorter by the header's lost
     * height, the browser moved the scroll position up to match, the header grew back, and on
     * phones (tall header) it flickered between the two sizes.
     * The shrink and grow are driven here frame by frame (padding and title size), and the margin is
     * set in the same step as each size change, so the slot never differs from the full height,
     * in either direction, not even for one frame. Reduced motion switches at once. */
    type Look = { pt: number; pb: number; fs: number };
    let band: HTMLElement | null = null;
    let full = 0;
    let base = 0;
    let raf = 0;
    let look: Look | null = null; /* current animated values while an animation runs */
    let widthCheck: () => boolean = () => false;
    const DURATION = 250;
    const ease = (p: number) => 1 - Math.pow(1 - p, 3);
    const title = () => band?.querySelector<HTMLElement>("h1") ?? null;
    const read = (): Look => {
      const cs = getComputedStyle(band!);
      const t = title();
      return { pt: parseFloat(cs.paddingTop) || 0, pb: parseFloat(cs.paddingBottom) || 0, fs: t ? parseFloat(getComputedStyle(t).fontSize) || 0 : 0 };
    };
    /* Reads both end states with the header's transitions and animation switched off. Nothing is
     * painted in between. Leaves the scrolled attribute as `scrolled` says. */
    const measure = (scrolled: boolean) => {
      root.dataset.sfxMeasure = "1";
      delete root.dataset.sfxScrolled;
      full = band!.offsetHeight;
      base = parseFloat(getComputedStyle(band!).marginBottom) || 0;
      const open = read();
      root.dataset.sfxScrolled = "1";
      const shut = read();
      if (!scrolled) delete root.dataset.sfxScrolled;
      void band!.offsetHeight;
      delete root.dataset.sfxMeasure;
      return { open, shut };
    };
    const gap = () => {
      if (!band || !root.dataset.sfxComp) return;
      root.style.setProperty("--sfx-band-gap", `${Math.max(0, base + full - band.offsetHeight)}px`);
    };
    const setLook = (l: Look | null) => {
      look = l;
      if (!l) { delete root.dataset.sfxAnim; ["--sfx-pt", "--sfx-pb", "--sfx-fs"].forEach((k) => root.style.removeProperty(k)); return; }
      root.style.setProperty("--sfx-pt", `${l.pt}px`);
      root.style.setProperty("--sfx-pb", `${l.pb}px`);
      if (l.fs) root.style.setProperty("--sfx-fs", `${l.fs}px`);
      root.dataset.sfxAnim = "1";
    };
    const settle = (scrolled: boolean) => {
      setLook(null);
      if (scrolled) gap();
      else { delete root.dataset.sfxComp; root.style.removeProperty("--sfx-band-gap"); }
    };
    const toggle = (scrolled: boolean) => {
      if (!band) { if (scrolled) root.dataset.sfxScrolled = "1"; else delete root.dataset.sfxScrolled; return; }
      cancelAnimationFrame(raf);
      const from = look;
      const { open, shut } = measure(scrolled);
      root.dataset.sfxComp = "1";
      if (reduce) { settle(scrolled); return; }
      const start = from ?? (scrolled ? open : shut);
      const end = scrolled ? shut : open;
      const t0 = performance.now();
      const step = (now: number) => {
        if (widthCheck()) return; /* width changed: settled at the new size instead */
        const p = Math.min(1, Math.max(0, (now - t0) / DURATION)); /* a frame time can be a little before t0 */
        const e = ease(p);
        setLook({ pt: start.pt + (end.pt - start.pt) * e, pb: start.pb + (end.pb - start.pb) * e, fs: start.fs + (end.fs - start.fs) * e });
        gap();
        if (p < 1) raf = requestAnimationFrame(step);
        else settle(scrolled);
      };
      step(t0);
    };
    /* Content changes inside the shrunk header (a status pill, a button) keep the slot exact too */
    const ro = "ResizeObserver" in window ? new ResizeObserver(() => { if (!look) gap(); }) : null;
    const pick = () => {
      const b = root.querySelector<HTMLElement>(".sfx-band, header[data-wms-hero]");
      if (b === band) return;
      if (band) ro?.unobserve(band);
      cancelAnimationFrame(raf);
      setLook(null);
      band = b;
      if (b) {
        ro?.observe(b, { box: "border-box" });
        if (root.dataset.sfxScrolled) { measure(true); root.dataset.sfxComp = "1"; gap(); }
      }
    };
    const onScroll = () => {
      pick();
      const y = window.scrollY;
      if (y > 140 && !root.dataset.sfxScrolled) toggle(true);
      else if (y < 40 && root.dataset.sfxScrolled) toggle(false);
      setShowTop(y > 700);
    };
    /* Page width changes (rotation, sidebar pin or unpin, window resize): the old sizes no longer
     * apply, so any running animation stops and the header goes straight to its end size for the new
     * width, measured and compensated in one step. The window resize event runs before the next
     * frame is drawn; the ResizeObserver catches width changes without one (sidebar pin or unpin).
     * The phone address bar showing or hiding only changes the height, so it is ignored. */
    let width = root.clientWidth;
    const onWidth = () => {
      const w = root.clientWidth;
      if (w === width) return false;
      width = w;
      if (!band || !root.dataset.sfxComp) return true;
      cancelAnimationFrame(raf);
      const scrolled = !!root.dataset.sfxScrolled;
      setLook(null);
      measure(scrolled);
      settle(scrolled);
      return true;
    };
    widthCheck = onWidth;
    const widthRo = "ResizeObserver" in window ? new ResizeObserver(() => { onWidth(); }) : null;
    widthRo?.observe(root);
    const onResize = () => { onWidth(); };
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onResize, { passive: true });
    onScroll();
    cleanups.push(() => {
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onResize);
      cancelAnimationFrame(raf);
      ro?.disconnect();
      widthRo?.disconnect();
      setLook(null);
      ["sfxMeasure", "sfxScrolled", "sfxComp"].forEach((k) => delete root.dataset[k]);
      root.style.removeProperty("--sfx-band-gap");
    });

    /* Scroll reveal: entrance animation waits until the block is on screen */
    if (!reduce && "IntersectionObserver" in window) {
      root.dataset.sfxReveal = "1";
      const io = new IntersectionObserver(
        (entries) => entries.forEach((e) => {
          if (e.isIntersecting) { (e.target as HTMLElement).dataset.sfxIn = "1"; io.unobserve(e.target); }
        }),
        { rootMargin: "0px 0px -6% 0px", threshold: 0.04 },
      );
      const scan = () => root.querySelectorAll<HTMLElement>(REVEAL).forEach((el) => { if (!el.dataset.sfxIn) io.observe(el); });
      scan();
      const mo = new MutationObserver(scan);
      mo.observe(root, { childList: true, subtree: true });
      cleanups.push(() => { io.disconnect(); mo.disconnect(); delete root.dataset.sfxReveal; });
    }

    /* Spotlight on cards (mouse only) */
    if (fine && !reduce) {
      root.dataset.sfxFx = "1";
      const move = (e: PointerEvent) => {
        const card = (e.target as Element | null)?.closest?.(SPOT) as HTMLElement | null;
        if (!card) return;
        const b = card.getBoundingClientRect();
        card.style.setProperty("--sfx-mx", `${e.clientX - b.left}px`);
        card.style.setProperty("--sfx-my", `${e.clientY - b.top}px`);
      };
      root.addEventListener("pointermove", move, { passive: true });
      cleanups.push(() => { root.removeEventListener("pointermove", move); delete root.dataset.sfxFx; });
    }

    return () => cleanups.forEach((c) => c());
  }, []);

  return (
    <>
      <span ref={anchor} hidden />
      <button
        type="button"
        className={"sfx-totop" + (showTop ? " is-show" : "")}
        aria-label="Kembali ke atas"
        title="Kembali ke atas"
        tabIndex={showTop ? 0 : -1}
        aria-hidden={!showTop}
        onClick={() => window.scrollTo({ top: 0, behavior: prefersReducedMotion() ? "auto" : "smooth" })}
      >
        <ArrowUp size={20} aria-hidden="true" />
      </button>
    </>
  );
}

/**
 * A number that counts up when it is really seen (visible and scroll settled), like tahap 1 KPIs.
 * Changes after that animate from the shown value. `null`/`undefined` renders `empty`.
 */
export function FxNum({ value, format, duration = 900, memKey, empty = "—" }: {
  value: number | null | undefined;
  format: (n: number) => string;
  duration?: number;
  memKey?: string;
  empty?: string;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  const shown = useCountUp(value, ref, duration, memKey);
  return <span ref={ref} className="sfx-num">{shown == null || !Number.isFinite(shown) ? empty : format(Math.round(shown))}</span>;
}

/**
 * Keeps a panel mounted for a short exit animation after it closes.
 * `render`: keep the panel in the DOM. `closing`: it is animating out; mark it inert so it
 * takes no focus or clicks. Reduced motion closes at once.
 */
export function useExitAnim(open: boolean, ms = 200) {
  const reduce = useReducedMotion();
  const [prev, setPrev] = useState(open);
  const [closing, setClosing] = useState(false);
  if (prev !== open) { setPrev(open); setClosing(!open && !reduce); }
  useEffect(() => {
    if (!closing) return;
    const t = setTimeout(() => setClosing(false), ms);
    return () => clearTimeout(t);
  }, [closing, ms]);
  return { render: open || closing, closing: closing && !open };
}

/** Same as useExitAnim for a list of open ids (e.g. rack rows): returns the ids still closing. */
export function useExitIds(ids: readonly string[], ms = 200) {
  const reduce = useReducedMotion();
  const key = ids.join("\u0001");
  const [prevKey, setPrevKey] = useState(key);
  const [prevIds, setPrevIds] = useState<readonly string[]>(ids);
  const [closing, setClosing] = useState<string[]>([]);
  if (prevKey !== key) {
    const removed = reduce ? [] : prevIds.filter((i) => !ids.includes(i));
    setPrevKey(key); setPrevIds(ids);
    setClosing((c) => [...c.filter((i) => !ids.includes(i) && !removed.includes(i)), ...removed]);
  }
  useEffect(() => {
    if (!closing.length) return;
    const t = setTimeout(() => setClosing([]), ms);
    return () => clearTimeout(t);
  }, [closing, ms]);
  return closing;
}
