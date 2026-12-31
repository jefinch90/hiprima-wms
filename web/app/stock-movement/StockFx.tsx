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
     * as margin under it (--sfx-band-gap), every frame while it animates. Without this the page got
     * shorter by the header's lost height, the browser moved the scroll position up to match, the
     * header grew back, and on phones (tall header) it flickered between the two sizes. */
    let band: HTMLElement | null = null;
    let full = 0;
    let base = 0;
    /* Full-size height, read with the header's animations switched off so a running shrink or
     * grow (or a rotation mid-scroll) never gives a short value. Nothing is painted in between. */
    const measure = () => {
      if (!band) return;
      const was = !!root.dataset.sfxScrolled;
      root.dataset.sfxMeasure = "1";
      delete root.dataset.sfxScrolled;
      full = band.offsetHeight;
      base = parseFloat(getComputedStyle(band).marginBottom) || 0;
      if (was) { root.dataset.sfxScrolled = "1"; void band.offsetHeight; }
      delete root.dataset.sfxMeasure;
    };
    const sync = () => {
      if (!band) return;
      if (!root.dataset.sfxScrolled) { root.style.removeProperty("--sfx-band-gap"); return; }
      root.style.setProperty("--sfx-band-gap", `${Math.max(0, base + full - band.offsetHeight)}px`);
    };
    const ro = "ResizeObserver" in window ? new ResizeObserver(sync) : null;
    const pick = () => {
      const b = root.querySelector<HTMLElement>(".sfx-band, header[data-wms-hero]");
      if (b === band) return;
      if (band) ro?.unobserve(band);
      band = b;
      if (b) { ro?.observe(b, { box: "border-box" }); if (root.dataset.sfxScrolled) { measure(); sync(); } }
    };
    const onScroll = () => {
      pick();
      const y = window.scrollY;
      if (y > 140 && !root.dataset.sfxScrolled) { measure(); root.dataset.sfxScrolled = "1"; sync(); }
      else if (y < 40 && root.dataset.sfxScrolled) { delete root.dataset.sfxScrolled; sync(); }
      setShowTop(y > 700);
    };
    /* Page width changes (rotation, sidebar pin or unpin, window resize) re-measure the full header.
     * The phone address bar showing or hiding only changes the height, so it is ignored. */
    let width = root.clientWidth;
    const widthRo = "ResizeObserver" in window ? new ResizeObserver(() => {
      if (root.clientWidth === width) return;
      width = root.clientWidth;
      if (root.dataset.sfxScrolled) { measure(); sync(); }
    }) : null;
    widthRo?.observe(root);
    const onResize = () => { if (!widthRo && root.dataset.sfxScrolled) { measure(); sync(); } };
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onResize, { passive: true });
    onScroll();
    cleanups.push(() => {
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onResize);
      ro?.disconnect();
      widthRo?.disconnect();
      delete root.dataset.sfxMeasure;
      delete root.dataset.sfxScrolled;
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
