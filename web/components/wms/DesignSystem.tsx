"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import type { LucideIcon } from "lucide-react";
import {
  ArrowLeftRight,
  ArrowRight,
  Boxes,
  ChartNoAxesCombined,
  ClipboardCheck,
  Factory,
  Moon,
  Package,
  Pin,
  ShieldAlert,
  Sun,
  Sunrise,
  Sunset,
  Users,
} from "lucide-react";
import type {
  ButtonHTMLAttributes,
  ReactNode,
} from "react";

type Accent = "ocean" | "teal" | "indigo" | "mint" | "lemon";
type StatusTone = "success" | "warning" | "danger" | "info" | "neutral";

const accentStyles: Record<Accent, string> = {
  ocean: "bg-slate-100 text-wms-ocean",
  teal: "bg-wms-mint text-wms-ocean",
  indigo: "bg-indigo-100 text-indigo-800",
  mint: "bg-wms-mint text-wms-ocean",
  lemon: "bg-wms-lemon text-wms-ocean",
};

const statusStyles: Record<StatusTone, string> = {
  success: "bg-wms-mint text-wms-ocean",
  warning: "bg-wms-lemon text-wms-ocean",
  danger: "bg-rose-100 text-rose-900",
  info: "bg-indigo-100 text-indigo-900",
  neutral: "bg-slate-100 text-slate-700",
};

const buttonStyles = {
  primary:
    "bg-wms-teal text-white hover:bg-wms-ocean focus-visible:outline-wms-teal",
  secondary:
    "border border-slate-300 bg-white text-wms-ocean hover:bg-wms-cloud focus-visible:outline-wms-teal",
  danger:
    "bg-rose-700 text-white hover:bg-rose-800 focus-visible:outline-rose-700",
  ghost:
    "text-slate-600 hover:bg-slate-100 hover:text-wms-ocean focus-visible:outline-wms-teal",
};

export function WmsPageHeader({
  id,
  eyebrow,
  title,
  description,
  actions,
  children,
}: {
  id?: string;
  eyebrow: string;
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <header id={id} data-wms-hero="" className="mb-6 overflow-hidden rounded-2xl border border-slate-200 bg-white p-5 shadow-sm md:p-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <p data-wms-hero-copy="" className="text-xs font-semibold uppercase tracking-[0.12em] text-wms-teal">
            {eyebrow}
          </p>
          <h1 data-wms-page-title="" className="mt-1 text-2xl font-bold tracking-tight text-wms-ocean md:text-3xl">
            {title}
          </h1>
          {description && (
            <p data-wms-hero-copy="" className="mt-1 text-sm text-slate-600">{description}</p>
          )}
        </div>
        {actions && (
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            {actions}
          </div>
        )}
      </div>
      {children && (
        <div className="mt-5 border-t border-slate-100 pt-4">{children}</div>
      )}
    </header>
  );
}

export function WmsButton({
  variant = "primary",
  icon: Icon,
  className = "",
  children,
  type = "button",
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: keyof typeof buttonStyles;
  icon?: LucideIcon;
}) {
  return (
    <button
      type={type}
      className={`inline-flex min-h-10 items-center justify-center gap-2 rounded-xl px-4 py-2 text-sm font-semibold transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 disabled:cursor-not-allowed disabled:opacity-55 ${buttonStyles[variant]} ${className}`}
      {...props}
    >
      {Icon && <Icon aria-hidden="true" size={16} />}
      {children}
    </button>
  );
}

export function WmsIconButton({
  icon: Icon,
  label,
  className = "",
  type = "button",
  ...props
}: Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children"> & {
  icon: LucideIcon;
  label: string;
}) {
  return (
    <button
      type={type}
      aria-label={label}
      title={label}
      className={`grid h-10 w-10 shrink-0 place-items-center rounded-xl text-slate-600 transition-colors hover:bg-slate-100 hover:text-wms-ocean focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-wms-teal disabled:opacity-55 ${className}`}
      {...props}
    >
      <Icon aria-hidden="true" size={18} />
    </button>
  );
}

export function WmsStatusPill({
  label,
  tone = "neutral",
  icon: Icon,
}: {
  label: string;
  tone?: StatusTone;
  icon?: LucideIcon;
}) {
  return (
    <span className={`inline-flex min-h-8 items-center gap-2 rounded-full px-3 py-1 text-xs font-semibold ${statusStyles[tone]}`}>
      {Icon && <Icon aria-hidden="true" size={15} />}
      {label}
    </span>
  );
}

export function WmsEmptyState({
  title,
  description,
  icon: Icon = Boxes,
  action,
}: {
  title: string;
  description: string;
  icon?: LucideIcon;
  action?: ReactNode;
}) {
  return (
    <div data-wms-empty="" className="grid justify-items-center gap-3 rounded-2xl border border-dashed border-slate-300 bg-white px-5 py-10 text-center">
      <span className="grid h-12 w-12 place-items-center rounded-2xl bg-wms-mint text-wms-ocean">
        <Icon aria-hidden="true" size={22} />
      </span>
      <div className="max-w-xl">
        <h2 className="text-base font-bold text-wms-ocean">{title}</h2>
        <p className="mt-1 text-sm leading-6 text-slate-600">{description}</p>
      </div>
      {action}
    </div>
  );
}

export function WmsLoadingState({ label = "Memuat data..." }: { label?: string }) {
  return (
    <div data-wms-loading="" role="status" aria-live="polite" className="flex min-h-24 items-center justify-center gap-3 rounded-2xl border border-slate-200 bg-white p-5 text-sm font-medium text-slate-600">
      <span className="h-5 w-5 motion-safe:animate-spin rounded-full border-2 border-wms-teal border-t-transparent" aria-hidden="true" />
      {label}
    </div>
  );
}

export function WmsErrorState({
  title = "Data belum tersedia",
  message,
  action,
}: {
  title?: string;
  message: string;
  action?: ReactNode;
}) {
  return (
    <div role="alert" className="flex min-w-0 items-start gap-3 rounded-2xl border border-rose-200 bg-rose-50 p-4 text-rose-950">
      <ShieldAlert aria-hidden="true" className="mt-0.5 shrink-0 text-rose-700" size={19} />
      <div className="min-w-0 flex-1">
        <h2 className="text-sm font-bold">{title}</h2>
        <p className="mt-1 break-words text-sm leading-5">{message}</p>
      </div>
      {action}
    </div>
  );
}

export function WmsGreeting({ name, highlightName=false }: { name: string; highlightName?:boolean }) {
  const [timestamp, setTimestamp] = useState<number | null>(null);

  useEffect(() => {
    const initial = setTimeout(() => setTimestamp(Date.now()), 0);
    const interval = setInterval(
      () => setTimestamp(Date.now()),
      60_000,
    );
    return () => {
      clearTimeout(initial);
      clearInterval(interval);
    };
  }, []);

  const hour = timestamp === null
    ? null
    : Number(
        new Intl.DateTimeFormat("en-US", {
          timeZone: "Asia/Jakarta",
          hour: "numeric",
          hourCycle: "h23",
        }).format(timestamp),
      );
  const period = hour === null
    ? { greeting: "Selamat datang", icon: Sun }
    : hour >= 5 && hour < 11
      ? { greeting: "Selamat pagi", icon: Sunrise }
      : hour >= 11 && hour < 15
        ? { greeting: "Selamat siang", icon: Sun }
        : hour >= 15 && hour < 18
          ? { greeting: "Selamat sore", icon: Sunset }
          : { greeting: "Selamat malam", icon: Moon };

  const greeting = period.greeting;
  const GreetingIcon = period.icon;

  if(highlightName)return <span className="dashboard-greeting-text">{greeting}, <span className="dashboard-greeting-name">{name || "Tim WMS"}</span> <span aria-hidden="true">👋</span></span>;
  return (
    <span className="inline-flex min-w-0 items-center gap-2">
      <GreetingIcon aria-hidden="true" className="shrink-0 text-wms-teal" size={24} />
      <span className="break-words">{greeting}, {name || "Tim WMS"}</span>
    </span>
  );
}

const sharedQuickLinks = [
  { label: "Produk", href: "/products/", icon: Package },
  { label: "Persediaan", href: "/inventory/", icon: Boxes },
  { label: "Pergerakan Stok", href: "/stock-movement/", icon: ArrowLeftRight },
  { label: "Stock Opname", href: "/stock-opname/", icon: ClipboardCheck },
];

export function WmsQuickAccess({ role }: { role: string }) {
  const links = [...sharedQuickLinks];

  if (["owner", "admin", "warehouse_manager"].includes(role)) {
    links.push({
      label: "Perencanaan Produksi",
      href: "/production-planning/v4/",
      icon: Factory,
    });
  }
  if (["owner", "admin"].includes(role)) {
    links.push(
      {
        label: "Analitik Penjualan",
        href: "/sales-analytics/",
        icon: ChartNoAxesCombined,
      },
      { label: "Pengguna", href: "/users/", icon: Users },
    );
  }

  return (
    <section data-wms-quick="" aria-label="Akses cepat" className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
      <h2 className="mb-3 text-sm font-bold text-wms-ocean">Akses cepat</h2>
      <nav className="flex flex-wrap gap-2">
        {links.map(({ label, href, icon: Icon }) => (
          <Link
            key={href}
            href={href}
            className="inline-flex min-h-10 items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm font-semibold text-slate-700 transition-colors hover:border-wms-teal hover:bg-wms-mint/50 hover:text-wms-ocean focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-wms-teal"
          >
            <Icon aria-hidden="true" size={16} />
            {label}
            <ArrowRight aria-hidden="true" className="text-slate-400" size={14} />
          </Link>
        ))}
      </nav>
    </section>
  );
}

export function WmsDailyFocus({
  title,
  description,
  icon: Icon = Pin,
  href,
  actionLabel,
}: {
  title: string;
  description: string;
  icon?: LucideIcon;
  href?: string;
  actionLabel?: string;
}) {
  return (
    <section className="flex min-w-0 flex-col gap-3 rounded-2xl border border-wms-teal/20 bg-gradient-to-br from-white to-wms-mint/30 p-4 shadow-sm sm:flex-row sm:items-center">
      <span className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-wms-mint text-wms-ocean">
        <Icon aria-hidden="true" size={20} />
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-xs font-bold uppercase tracking-wide text-wms-teal">Fokus hari ini</p>
        <h2 className="mt-1 text-base font-bold text-wms-ocean">{title}</h2>
        <p className="mt-1 text-sm leading-5 text-slate-600">{description}</p>
      </div>
      {href && actionLabel && (
        <Link
          href={href}
          className="inline-flex min-h-10 shrink-0 items-center justify-center gap-2 rounded-xl bg-wms-ocean px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-wms-teal focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-wms-teal"
        >
          {actionLabel}
          <ArrowRight aria-hidden="true" size={16} />
        </Link>
      )}
    </section>
  );
}

export function WmsMetricCard({
  label,
  value,
  detail,
  icon: Icon,
  accent = "teal",
}: {
  label: string;
  value: string;
  detail?: string;
  icon: LucideIcon;
  accent?: Accent;
}) {
  return (
    <article data-wms-card="" className="group min-w-0 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm transition duration-200 hover:-translate-y-0.5 hover:shadow-md">
      <div className="flex min-w-0 items-center gap-3">
        <span
          className={`grid h-10 w-10 shrink-0 place-items-center rounded-xl ${accentStyles[accent]}`}
        >
          <Icon aria-hidden="true" size={19} strokeWidth={2} />
        </span>
        <p className="min-w-0 text-sm font-medium leading-snug text-slate-600">
          {label}
        </p>
      </div>
      <p className="mt-4 break-words text-2xl font-bold tracking-tight text-wms-ocean tabular-nums md:text-3xl">
        {value}
      </p>
      {detail && (
        <p className="mt-1 min-h-4 text-xs leading-relaxed text-slate-500">
          {detail}
        </p>
      )}
    </article>
  );
}
