"use client";
import {skuCodeContains} from "@/utils/sku-search";


import {
  useEffect, useMemo, useRef, useState,
  type ReactNode
} from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  AlertTriangle,
  ArrowRight,
  Search,
  Sparkles,
  MapPin,
  ShoppingCart,
  Users,
  Tag,
  BadgeCheck,
  Boxes,
  CalendarDays,
  ChartNoAxesCombined,
  ClipboardCheck,
  Clock3,
  Database,
  PackageCheck,
  PackageMinus,
  PackagePlus,
  PackageSearch,
  RefreshCw,
  ShieldCheck,
  TrendingUp,
  Truck,
  Wallet,
  Warehouse,
  type LucideIcon,
} from "lucide-react";
import Sidebar from "@/components/Sidebar";
import {DashboardActions} from "@/components/ActionCenterData";
import {
  WmsMetricCard,
  WmsErrorState,
  WmsGreeting,
  WmsLoadingState,
} from "@/components/wms/DesignSystem";
import { createClient } from "@/utils/supabase/client";
import DashboardLegacy from "./DashboardLegacy";
import {WmsSearchField} from "@/components/wms/SearchControls";


type DB = ReturnType<typeof createClient>;

type Result<T> =
  | { value: T; error: null }
  | { value: null; error: string };

type Response = {
  data: unknown;
  error: { message: string } | null;
  count?: number | null;
};

type Warehouse = {
  warehouse_id: string;
  warehouse_key: string;
  warehouse_name: string;
  is_active: boolean;
};

const valueKeys = [
  "normal_qty",
  "defect_qty",
  "reject_qty",
  "total_qty",
  "normal_inventory_value_hpp",
  "defect_inventory_value_hpp",
  "reject_inventory_value_hpp",
  "total_inventory_value_hpp",
  "potential_sales_value",
  "potential_gross_profit"
] as const;

type Valuation = Record<
  typeof valueKeys[number], number
>;

type Stock = {
  variant_id: string;
  sku: string;
  product_name: string;
  normal_qty: number;
  defect_qty: number;
  reject_qty: number;
  total_qty: number;
};

type Price = {
  is_non_sale: boolean;
  id: string;
  hpp: number | null;
  selling_price: number | null;
};

type WarehouseData = {
  warehouse: Warehouse;
  valuation: Valuation;
  stocks: Stock[];
};

type Core = {
  total: Valuation;
  warehouses: WarehouseData[];
  stocks: Stock[];
  prices: Result<Map<string, Price>>;
};

type PlanRow = {
  variant_id: string;
  sku_master: string;
  product_name: string;
  sold_30: unknown;
  sold_90: unknown;
  velocity_30: unknown;
  forecast_daily: unknown;
  target_stock_position_units: unknown;
  production_policy?: string;
};

type Plan = {
  engine: string;
  as_of_date: string;
  data_fresh: boolean;
  data_age_days: number;
  planning_mode: string;
  production_release_allowed: boolean;
  summary: {
    active_master_skus: unknown;
    mapped_coverage_percent: unknown;
    unmapped_units_90: unknown;
    classification_matches_v6: boolean;
  };
  items: PlanRow[];
};

type Control = {
  role: string;
  phase: string;
  in_transit: number;
  open_opnames: number;
};

type PO = {
  id: string;
  eta_date: string | null;
};

type POLine = {
  id: string;
  po_id: string;
  eta_date: string | null;
  remaining_qty: number;
  confirmed_incoming_qty: number;
};

type Production = {
  incoming: number;
  overdue: number;
  noEta: number;
  pendingApproval: number;
};

type Movement = {
  id: string;
  movement_type: string;
  quantity: number;
};

type Operations = {
  day: string;
  inbound: number;
  outbound: number;
};

const fmt = (n: number) =>
  new Intl.NumberFormat("id-ID", {
    maximumFractionDigits: 2
  }).format(n);

const money = (n: number) =>
  "Rp " + fmt(n);

const pct = (n: number, total: number) =>
  total > 0 ? fmt(n / total * 100) + "%" : "-";

const maybe = (v: unknown): number | null => {
  if (v == null || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

function required(v: unknown): number {
  const n = maybe(v);
  if (n === null) throw new Error("Nilai numerik tidak valid");
  return n;
}

function qty(v: unknown): number {
  const n = required(v);
  if (!Number.isSafeInteger(n) || n < 0) {
    throw new Error("Quantity tidak valid");
  }
  return n;
}

function message(e: unknown) {
  return e instanceof Error
    ? e.message
    : typeof e === "object" && e !== null &&
      "message" in e
      ? String(e.message)
      : String(e);
}

async function safe<T>(
  fn: () => Promise<T>
): Promise<Result<T>> {
  try {
    return { value: await fn(), error: null };
  } catch (e) {
    return { value: null, error: message(e) };
  }
}

function read<T>(result: Response): T {
  if (result.error) {
    throw new Error(result.error.message);
  }
  if (result.data === null || result.data === undefined) {
    throw new Error("Data tidak tersedia");
  }
  return result.data as T;
}

function array<T>(result: Response): T[] {
  const data = read<unknown>(result);
  if (!Array.isArray(data)) {
    throw new Error("Format data bukan array");
  }
  return data as T[];
}

function jakartaDay() {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Jakarta",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).formatToParts(new Date());

  const get = (type: string) =>
    parts.find(p => p.type === type)?.value || "";

  return `${get("year")}-${get("month")}-${get("day")}`;
}

async function paged<T extends { id: string }>(
  query: (
    start: number, end: number
  ) => PromiseLike<Response>
): Promise<T[]> {
  const rows: T[] = [];
  const ids = new Set<string>();
  let expected: number | null = null;

  for (let offset = 0; offset < 50000; offset += 500) {
    const result = await query(offset, offset + 499);
    const batch = array<T>(result);

    if (result.count == null) {
      throw new Error("Exact count tidak tersedia");
    }

    if (expected === null) expected = qty(result.count);

    if (expected !== Number(result.count)) {
      throw new Error("Data berubah saat pagination");
    }

    for (const item of batch) {
      if (!item.id || ids.has(item.id)) {
        throw new Error("Data duplikat atau ID kosong");
      }

      ids.add(item.id);
      rows.push(item);
    }

    if (rows.length === expected) return rows;

    if (batch.length !== 500 || rows.length > expected) {
      throw new Error("Pagination belum lengkap");
    }
  }

  throw new Error("Batas pagination tercapai");
}

async function valuation(
  db: DB, warehouseId: string | null
): Promise<Valuation> {
  const rows = array<Record<string, unknown>>(
    await db.rpc("wms_valuation_by_warehouse", {
      p_warehouse_id: warehouseId
    })
  );

  if (rows.length !== 1) {
    throw new Error("Ringkasan valuasi tidak valid");
  }

  const v = {} as Valuation;

  for (const k of valueKeys) {
    v[k] = k.endsWith("_qty")
      ? qty(rows[0][k])
      : required(rows[0][k]);
  }

  if (
    v.normal_qty + v.defect_qty + v.reject_qty !== v.total_qty
  ) {
    throw new Error("Rekonsiliasi QC gagal");
  }

  if (Math.abs(
    v.normal_inventory_value_hpp +
    v.defect_inventory_value_hpp +
    v.reject_inventory_value_hpp -
    v.total_inventory_value_hpp
  ) > 0.01) {
    throw new Error("Rekonsiliasi HPP gagal");
  }

  return v;
}

async function inventory(
  db: DB, warehouseId: string
): Promise<Stock[]> {
  const result: Stock[] = [];
  const ids = new Set<string>();
  let expected: number | null = null;

  for (let offset = 0; offset < 20000; offset += 200) {
    const rows = array<Record<string, unknown>>(
      await db.rpc("wms_inventory_by_warehouse", {
        p_warehouse_id: warehouseId,
        p_search: null,
        p_limit: 200,
        p_offset: offset
      })
    );

    if (rows.length === 0) {
      if (expected === null && offset === 0) return [];
      if (result.length === expected) return result;
      throw new Error("Inventory belum lengkap");
    }

    const count = qty(rows[0].total_count);

    if (expected === null) expected = count;
    if (expected !== count) {
      throw new Error("Jumlah SKU berubah saat dibaca");
    }

    for (const row of rows) {
      const id = String(row.variant_id || "");

      if (!id || ids.has(id)) {
        throw new Error("Variant kosong atau duplikat");
      }

      const stock: Stock = {
        variant_id: id,
        sku: String(row.sku || ""),
        product_name: String(row.product_name || ""),
        normal_qty: qty(row.normal_qty),
        defect_qty: qty(row.defect_qty),
        reject_qty: qty(row.reject_qty),
        total_qty: qty(row.total_qty)
      };

      if (
        stock.normal_qty +
        stock.defect_qty +
        stock.reject_qty !== stock.total_qty
      ) {
        throw new Error("Rekonsiliasi SKU gagal");
      }

      ids.add(id);
      result.push(stock);
    }

    if (result.length === expected) return result;

    if (rows.length !== 200 || result.length > expected) {
      throw new Error("Inventory pagination tidak lengkap");
    }
  }

  throw new Error("Batas inventory pagination tercapai");
}

async function getPrices(
  db: DB, stocks: Stock[]
): Promise<Map<string, Price>> {
  const ids = stocks.filter(s => s.total_qty > 0)
    .map(s => s.variant_id);

  const result = new Map<string, Price>();

  for (let i = 0; i < ids.length; i += 100) {
    const chunk = ids.slice(i, i + 100);

    const rows = array<Price>(
      await db.from("wms_v675_variant_read")
        .select("id,hpp,selling_price,is_non_sale")
        .in("id", chunk)
    );

    for (const row of rows) {
      if (typeof row.is_non_sale !== "boolean") throw new Error("Klasifikasi SKU belum lengkap");
      if (result.has(row.id)) {
        throw new Error("Data harga duplikat");
      }

      result.set(row.id, {
        id: row.id,
        is_non_sale: row.is_non_sale,
        hpp: maybe(row.hpp),
        selling_price: maybe(row.selling_price)
      });
    }
  }

  if (result.size !== ids.length) {
    throw new Error("Master harga belum lengkap");
  }

  return result;
}

async function loadCore(db: DB): Promise<Core> {
  const warehouses = array<Warehouse>(
    await db.rpc("wms_list_warehouses")
  );

  const keys = new Set(
    warehouses.map(w => w.warehouse_key)
  );

  if (
    warehouses.length !== 2 ||
    keys.size !== 2 ||
    !keys.has("UTAMA") ||
    !keys.has("STORE") ||
    new Set(warehouses.map(w => w.warehouse_id)).size !== 2
  ) {
    throw new Error("Konfigurasi dua gudang belum lengkap");
  }

  const ordered = [...warehouses].sort(
    (a, b) => a.warehouse_key === b.warehouse_key
      ? 0 : a.warehouse_key === "UTAMA" ? -1 : 1
  );

  const [total, details] = await Promise.all([
    valuation(db, null),
    Promise.all(ordered.map(async warehouse => {
      const [v, stocks] = await Promise.all([
        valuation(db, warehouse.warehouse_id),
        inventory(db, warehouse.warehouse_id)
      ]);

      for (const key of [
        "total_qty", "normal_qty",
        "defect_qty", "reject_qty"
      ] as const) {
        const sum = stocks.reduce(
          (a, row) => a + row[key], 0
        );

        if (sum !== v[key]) {
          throw new Error(
            `Saldo ${warehouse.warehouse_name} berubah atau belum lengkap`
          );
        }
      }

      return { warehouse, valuation: v, stocks };
    }))
  ]);

  for (const key of valueKeys) {
    const sum = details.reduce(
      (a, w) => a + w.valuation[key], 0
    );

    if (Math.abs(sum - total[key]) > 0.01) {
      throw new Error(
        "Total gudang tidak cocok dengan konsolidasi: " + key
      );
    }
  }

  const merged = new Map<string, Stock>();

  for (const warehouse of details) {
    for (const row of warehouse.stocks) {
      const previous = merged.get(row.variant_id);

      if (!previous) {
        merged.set(row.variant_id, { ...row });
      } else {
        previous.normal_qty += row.normal_qty;
        previous.defect_qty += row.defect_qty;
        previous.reject_qty += row.reject_qty;
        previous.total_qty += row.total_qty;
      }
    }
  }

  const stocks = [...merged.values()];
  const prices = await safe(() => getPrices(db, stocks));

  return {
    total,
    warehouses: details,
    stocks,
    prices
  };
}

async function loadPlanning(db: DB): Promise<Plan> {
  const rows: PlanRow[] = [];
  const seen = new Set<string>();
  let report: Plan | null = null;
  let expected = 0;

  for (let offset = 0; offset < 10000; offset += 200) {
    const data = read<Plan>(
      await db.rpc("get_fashion_production_preview_v2", {
        p_lead_time_days: 30,
        p_review_days: 7,
        p_limit: 200,
        p_offset: offset
      })
    );

    if (
      data.engine !== "weekly_smart_replenishment_v2" ||
      data.planning_mode !== "DRAFT_ONLY" ||
      data.production_release_allowed !== false ||
      !data.summary?.classification_matches_v6 ||
      !Array.isArray(data.items)
    ) {
      throw new Error("Planning engine tidak valid");
    }

    if (!report) {
      report = data;
      expected = qty(data.summary.active_master_skus);

      if (expected > 10000) {
        throw new Error("Planning count melebihi batas");
      }
    }

    if (
      qty(data.summary.active_master_skus) !== expected ||
      data.as_of_date !== report.as_of_date ||
      data.data_fresh !== report.data_fresh
    ) {
      throw new Error("Data rencana produksi berubah");
    }

    for (const row of data.items) {
      if (!row.variant_id || seen.has(row.variant_id)) {
        throw new Error("Planning SKU tidak unik");
      }

      seen.add(row.variant_id);
      rows.push(row);
    }

    if (rows.length === expected) {
      return { ...report, items: rows };
    }

    if (rows.length > expected || data.items.length === 0) {
      throw new Error("Planning belum lengkap");
    }
  }

  throw new Error("Batas planning pagination tercapai");
}

async function loadControl(db: DB): Promise<Control> {
  const data = read<Control>(
    await db.rpc("wms_control_state")
  );

  if (
    !["owner", "admin"].includes(data.role) ||
    !data.phase
  ) {
    throw new Error("Status operasional tidak valid");
  }

  return {
    ...data,
    in_transit: qty(data.in_transit),
    open_opnames: qty(data.open_opnames)
  };
}

async function loadProduction(db: DB): Promise<Production> {
  const [orders, lines, approval] = await Promise.all([
    paged<PO>((start, end) =>
      db.from("wms_po_orders")
        .select("id,eta_date", { count: "exact" })
        .eq("status", "FINAL")
        .order("id")
        .range(start, end)
    ),
    paged<POLine>((start, end) =>
      db.from("wms_po_line_overview")
        .select(
          "id,po_id,eta_date,remaining_qty,confirmed_incoming_qty",
          { count: "exact" }
        )
        .eq("po_status", "FINAL")
        .order("id")
        .range(start, end)
    ),
    db.from("wms_production_operational_approvals")
      .select("id", { count: "exact", head: true })
      .eq("status", "SUBMITTED")
  ]);

  if (approval.error || approval.count == null) {
    throw new Error(
      approval.error?.message ||
      "Approval count tidak tersedia"
    );
  }

  const today = jakartaDay();
  const orderMap = new Map(orders.map(o => [o.id, o]));
  const overdue = new Set<string>();
  const noEta = new Set<string>();
  let incoming = 0;

  for (const line of lines) {
    const order = orderMap.get(line.po_id);

    if (!order) {
      throw new Error("Relasi PO final belum lengkap");
    }

    incoming += qty(line.confirmed_incoming_qty);

    if (qty(line.remaining_qty) > 0) {
      const eta = line.eta_date || order.eta_date;

      if (!eta || !/^\d{4}-\d{2}-\d{2}$/.test(eta)) {
        noEta.add(line.po_id);
      } else if (eta < today) {
        overdue.add(line.po_id);
      }
    }
  }

  return {
    incoming,
    overdue: overdue.size,
    noEta: noEta.size,
    pendingApproval: qty(approval.count)
  };
}

async function loadOperations(db: DB): Promise<Operations> {
  const day = jakartaDay();
  const start = new Date(day + "T00:00:00+07:00");
  const end = new Date(start.getTime() + 86400000);

  const rows = await paged<Movement>((a, b) =>
    db.from("stock_movements")
      .select("id,movement_type,quantity", { count: "exact" })
      .in("movement_type", ["inbound", "outbound"])
      .gte("created_at", start.toISOString())
      .lt("created_at", end.toISOString())
      .order("id")
      .range(a, b)
  );

  return {
    day,
    inbound: rows.filter(r => r.movement_type === "inbound")
      .reduce((a, r) => a + qty(r.quantity), 0),
    outbound: rows.filter(r => r.movement_type === "outbound")
      .reduce((a, r) => a + qty(r.quantity), 0)
  };
}

const healthGroups = [
  ["stockout", "Stockout", "#dc4664"],
  ["critical", "Critical: >0-7 hari", "#ea580c"],
  ["low", "Low: >7-14 hari", "#d97706"],
  ["slow", "Kandidat slow moving", "#7c3aed"],
  ["over", "Di atas target stok", "#2563eb"],
  ["nosale", "Tanpa penjualan tercatat 90 hari", "#64748b"],
  ["healthy", "Dalam kisaran target", "#0d9488"],
  ["unknown", "Belum dapat dinilai", "#94a3b8"]
] as const;

type HealthKey = typeof healthGroups[number][0];

type HealthRow = {
  id: string;
  sku: string;
  name: string;
  stock: number | null;
  coverage: number | null;
  group: HealthKey;
  capital: number | null;
};

function classify(core: Core, plan: Plan): HealthRow[] {
  const inventoryMap = new Map(
    core.stocks.map(row => [row.variant_id, row])
  );

  const unmapped = maybe(plan.summary.unmapped_units_90);

  return plan.items.map(item => {
    const stock = inventoryMap.get(item.variant_id);
    const normal = stock ? stock.normal_qty : null;
    const forecast = maybe(item.forecast_daily);
    const velocity30 = maybe(item.velocity_30);
    const sold90 = maybe(item.sold_90);
    const target = maybe(item.target_stock_position_units);

    const coverage =
      normal !== null && forecast !== null && forecast > 0
        ? normal / forecast : null;

    let group: HealthKey = "unknown";

    if (normal !== null) {
      if (
        normal > 0 && sold90 === 0 && unmapped === 0 &&
        (forecast === null || forecast <= 0)
      ) {
        group = "nosale";
      } else if (coverage !== null) {
        if (normal === 0) group = "stockout";
        else if (coverage <= 7) group = "critical";
        else if (coverage <= 14) group = "low";
        else if (
          velocity30 !== null && velocity30 > 0 &&
          normal / velocity30 > 90
        ) group = "slow";
        else if (
          target !== null && target > 0 && normal > target
        ) group = "over";
        else if (
          target !== null && target > 0
        ) group = "healthy";
      }
    }

    const price = core.prices.value?.get(item.variant_id);
    const hpp = price ? maybe(price.hpp) : null;

    return {
      id: item.variant_id,
      sku: item.sku_master || stock?.sku || "",
      name: item.product_name || stock?.product_name || "",
      stock: normal,
      coverage,
      group,
      capital:
        normal !== null && hpp !== null && hpp > 0
          ? normal * hpp : null
    };
  });
}

function priceQuality(stocks: Stock[], core: Core) {
  if (!core.prices.value) return null;

  let missingHpp = 0;
  let missingPrice = 0;

  for (const row of stocks) {
    if (row.total_qty <= 0) continue;

    const p = core.prices.value.get(row.variant_id);
    if (p?.is_non_sale && p.hpp === 0 && p.selling_price === 0) continue;

    if (!p || p.hpp === null || p.hpp <= 0) {
      missingHpp++;
    }

    if (
      row.normal_qty > 0 &&
      (!p || p.selling_price === null || p.selling_price <= 0)
    ) {
      missingPrice++;
    }
  }

  return { missingHpp, missingPrice };
}

const panel =
  "min-w-0 rounded-2xl border border-slate-200 bg-white p-4 md:p-5 shadow-sm";

const muted = "text-xs leading-relaxed text-slate-500";

function Panel({
  title, subtitle, children, id
}: {
  title: string;
  subtitle?: string;
  children: ReactNode;
  id?: string;
}) {
  return (
    <section id={id} className={panel + " scroll-mt-24"}>
      <h2 className="text-lg font-bold text-slate-900">
        {title}
      </h2>
      {subtitle && <p className={muted}>{subtitle}</p>}
      <div className="mt-4 min-w-0">{children}</div>
    </section>
  );
}

function KPI({
  label, value, hint, accent, icon
}: {
  label: string;
  value: string;
  hint?: string;
  accent: "teal" | "ocean" | "indigo" | "mint";
  icon: LucideIcon;
}) {
  return (
    <WmsMetricCard
      label={label}
      value={value}
      detail={hint}
      accent={accent}
      icon={icon}
    />
  );
}

function Metric({
  label, value
}: {
  label: string;
  value: string;
}) {
  return (
    <div className="min-w-0 rounded-xl border border-slate-100 bg-slate-50 p-3">
      <p className={muted}>{label}</p>
      <p className="mt-1 break-words text-lg font-bold text-slate-900">
        {value}
      </p>
    </div>
  );
}

function Unavailable({
  error
}: {
  error?: string | null;
}) {
  return error
    ? <WmsErrorState title="Data tidak tersedia" message={error}/>
    : <WmsLoadingState/>;
}

function QCChart({
  row, mode, all, consolidated
}: {
  row: WarehouseData;
  mode: "qty" | "hpp";
  all: boolean;
  consolidated: Valuation;
}) {
  const v = row.valuation;

  const segments = [
    {
      name: "Normal (termasuk Sample)",
      color: "#0d9488",
      value: mode === "qty"
        ? v.normal_qty : v.normal_inventory_value_hpp
    },
    {
      name: "Defect",
      color: "#f59e0b",
      value: mode === "qty"
        ? v.defect_qty : v.defect_inventory_value_hpp
    },
    {
      name: "Reject",
      color: "#dc4664",
      value: mode === "qty"
        ? v.reject_qty : v.reject_inventory_value_hpp
    }
  ];

  const total = mode === "qty"
    ? v.total_qty : v.total_inventory_value_hpp;

  return (
    <article className="min-w-0 rounded-xl border border-slate-200 p-3 md:p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 className="text-base font-bold">
            {row.warehouse.warehouse_name}
          </h3>
          <p className={muted}>
            {row.warehouse.warehouse_key === "UTAMA"
              ? "Seluruh channel selain Offline Store"
              : "Khusus Offline Store"}
          </p>
        </div>
        <span className={
          "rounded-full px-2 py-1 text-xs font-semibold " +
          (row.warehouse.is_active
            ? "bg-emerald-50 text-emerald-800"
            : "bg-amber-50 text-amber-800")
        }>
          {row.warehouse.is_active ? "Aktif" : "Belum aktif"}
        </span>
      </div>

      {all && (
        <div className="mt-4 grid grid-cols-2 gap-2">
          <Metric
            label="Total unit"
            value={fmt(v.total_qty)}
          />
          <Metric
            label="Nilai HPP"
            value={money(v.total_inventory_value_hpp)}
          />
        </div>
      )}

      <p className="mt-3 text-xs text-slate-600">
        SKU berstok: <b>{fmt(
          row.stocks.filter(s => s.total_qty > 0).length
        )}</b>
        {all && (
          <> · Kontribusi stok: <b>{
            pct(v.total_qty, consolidated.total_qty)
          }</b></>
        )}
      </p>

      <div className="mt-4 flex h-3 overflow-hidden rounded-full bg-slate-100">
        {segments.map(s => (
          <div
            key={s.name}
            title={s.name + ": " +
              (mode === "qty" ? fmt(s.value) : money(s.value))}
            style={{
              width: total > 0
                ? `${Math.max(0, s.value / total * 100)}%`
                : "0%",
              backgroundColor: s.color
            }}
          />
        ))}
      </div>

      <div className="mt-3 space-y-2">
        {segments.map(s => (
          <div key={s.name}
            className="flex flex-wrap items-center justify-between gap-2 text-sm">
            <span className="flex items-center gap-2">
              <span className="h-2.5 w-2.5 rounded-full"
                style={{ backgroundColor: s.color }}/>
              {s.name}
            </span>
            <span className="text-right">
              <b>{mode === "qty"
                ? fmt(s.value) + " pcs"
                : money(s.value)}</b>
              <small className="ml-2 text-slate-500">
                {pct(s.value, total)}
              </small>
            </span>
          </div>
        ))}
      </div>

      {!row.warehouse.is_active && (
        <p className="mt-3 text-xs text-amber-800">
          Saldo yang terlihat adalah saldo tercatat, bukan
          konfirmasi opening stock atau kesiapan operasional.
        </p>
      )}
    </article>
  );
}

// HIPRIMA V7.6 VISUAL
// HIPRIMA V8 PREMIUM
// HIPRIMA V8.1 INTELLIGENCE

type VisualKind =
  | "database" | "quality" | "sales" | "calendar"
  | "warehouse" | "inbound" | "outbound" | "truck"
  | "checklist" | "wallet" | "clock" | "approval"
  | "alert";

const VISUAL_ICONS: Record<VisualKind, LucideIcon> = {
  database: Database,
  quality: PackageCheck,
  sales: ChartNoAxesCombined,
  calendar: CalendarDays,
  warehouse: Warehouse,
  inbound: PackagePlus,
  outbound: PackageMinus,
  truck: Truck,
  checklist: ClipboardCheck,
  wallet: Wallet,
  clock: Clock3,
  approval: ShieldCheck,
  alert: AlertTriangle,
};

function VisualIcon({
  kind, color = "#6554c0", size = 32
}: {
  kind: VisualKind;
  color?: string;
  size?: number;
}) {
  const Icon = VISUAL_ICONS[kind];
  return <Icon aria-hidden="true" className="shrink-0" color={color} size={size} strokeWidth={1.8} />;
}

function IconBubble({
  kind, color, size = 48
}: {
  kind: VisualKind;
  color: string;
  size?: number;
}) {
  return (
    <div
      className="flex shrink-0 items-center justify-center rounded-2xl"
      style={{
        width: size,
        height: size,
        color,
        backgroundColor: color + "12"
      }}
    >
      <VisualIcon
        kind={kind}
        color={color}
        size={Math.round(size * .55)}
      />
    </div>
  );
}

function VisualRing({
  segments, center, label, onSelect, selected
}: {
  segments: {
    value:number;
    color:string;
    label:string;
  }[];
  center:string;
  label:string;
  onSelect?:(label:string)=>void;
  selected?:string;
}) {
  const total = segments.reduce(
    (sum,s)=>sum+Math.max(0,s.value),0
  );

  let offset=0;

  return (
    <svg
      viewBox="0 0 220 220"
      className="mx-auto w-full max-w-[245px]"
      role={onSelect?"group":"img"}
      aria-label={center+" "+label}
    >

      <circle
        cx="110" cy="110" r="81"
        fill="none"
        stroke="#ececf5"
        strokeWidth="25"
      />

      {total>0 && segments
        .filter(s=>s.value>0)
        .map(s=>{

          const fraction=s.value/total*100;
          const start=offset;

          offset+=fraction;

          const chosen=selected===s.label;
          const dimmed=Boolean(selected)&&!chosen;

          return (
            <circle
              key={s.label}
              cx="110" cy="110" r="81"
              fill="none"
              stroke={s.color}
              strokeWidth={chosen?29:25}
              pathLength="100"
              strokeDasharray={`${fraction} ${100-fraction}`}
              strokeDashoffset={-start}
              transform="rotate(-90 110 110)"
              opacity={dimmed?.24:1}
              role={onSelect?"button":undefined}
              tabIndex={onSelect?0:undefined}
              aria-pressed={onSelect?chosen:undefined}
              aria-label={
                s.label+": "+fmt(s.value)+
                " ("+fmt(fraction)+"%)"
              }
              style={{
                cursor:onSelect?"pointer":"default",
                transition:"opacity 180ms, stroke-width 180ms"
              }}
              onClick={
                onSelect?()=>onSelect(s.label):undefined
              }
              onKeyDown={
                onSelect?e=>{
                  if(e.key==="Enter"||e.key===" "){
                    e.preventDefault();
                    onSelect(s.label);
                  }
                }:undefined
              }
            >
              <title>
                {s.label}: {fmt(s.value)} - {fmt(fraction)}%
              </title>
            </circle>
          );
        })
      }

      <text
        x="110" y="106"
        textAnchor="middle"
        fontSize={center.length>7?22:30}
        fontWeight="750"
        fill="#20223a">
        {center}
      </text>

      <text
        x="110" y="129"
        textAnchor="middle"
        fontSize="11"
        fill="#64748b">
        {label}
      </text>

    </svg>
  );
}

function CapitalGauge({
  value,total
}: {
  value:number;
  total:number;
}) {
  const percentage =
    total > 0
      ? Math.max(0,Math.min(100,value/total*100))
      : 0;

  return (
    <svg viewBox="0 0 210 126"
      className="mx-auto w-full max-w-[230px]"
      role="img"
      aria-label={"Porsi nilai HPP QC "+pct(value,total)}>
      <path
        d="M25 106 A80 80 0 0 1 185 106"
        stroke="#e9eaf2"
        strokeWidth="19"
        strokeLinecap="round"
        fill="none"
      />

      {percentage > 0 && (
        <path
          d="M25 106 A80 80 0 0 1 185 106"
          stroke="#e5a12b"
          strokeWidth="19"
          strokeLinecap="round"
          pathLength="100"
          strokeDasharray={`${percentage} 100`}
          fill="none"
        />
      )}

      <text x="105" y="88"
        fill="#a16207"
        fontSize="28"
        textAnchor="middle"
        fontWeight="750">
        {pct(value,total)}
      </text>

      <text x="105" y="106"
        fill="#64748b"
        textAnchor="middle"
        fontSize="10">
        Porsi aset tercatat
      </text>
    </svg>
  );
}

function AssetArt() {
  return (
    <svg
      viewBox="0 0 220 130"
      className="mx-auto w-full max-w-[235px]"
      aria-hidden="true"
    >
      <ellipse cx="110" cy="116" rx="76" ry="7"
        fill="#c4b5fd" opacity=".25"/>

      <rect x="47" y="25" width="118" height="72"
        rx="9" fill="#ddd6fe"
        transform="rotate(-12 106 61)"/>

      <rect x="59" y="24" width="120" height="74"
        rx="9" fill="#c4b5fd"
        transform="rotate(10 119 61)"/>

      <rect x="49" y="44" width="125" height="67"
        rx="10" fill="#7956bd"/>

      <circle cx="112" cy="77" r="23" fill="#a78bfa"/>

      <text x="112" y="83" fontSize="18"
        fontWeight="bold" textAnchor="middle"
        fill="white">Rp</text>

      <circle cx="174" cy="33" r="23" fill="#f4b44d"/>
      <path d="M174 20v13l9 5"
        stroke="white" strokeWidth="3"
        fill="none" strokeLinecap="round"/>
    </svg>
  );
}

function IncomingArt() {
  return (
    <svg viewBox="0 0 260 145"
      className="w-[135px] shrink-0 sm:w-[210px]"
      aria-hidden="true">

      <circle cx="142" cy="70" r="62"
        fill="#c7d2fe" opacity=".35"/>

      <path d="M15 46h37M6 61h37M19 76h23"
        stroke="#a5b4fc" strokeWidth="4"
        strokeLinecap="round"/>

      <ellipse cx="150" cy="129" rx="100" ry="6"
        fill="#a5b4fc" opacity=".35"/>

      <rect x="44" y="32" width="130" height="82"
        rx="9" fill="#6554bd"/>

      <path d="M174 58h37l34 36v20h-71z"
        fill="#a5b4fc"/>

      <path d="M187 65h21l22 26h-43z"
        fill="#eef2ff"/>

      <circle cx="82" cy="117" r="18" fill="#312e81"/>
      <circle cx="82" cy="117" r="7" fill="#dbeafe"/>
      <circle cx="210" cy="117" r="18" fill="#312e81"/>
      <circle cx="210" cy="117" r="7" fill="#dbeafe"/>

      <rect x="83" y="49" width="52" height="48"
        rx="5" fill="#ede9fe"/>
      <path d="M109 49v19M83 65h52"
        stroke="#a78bfa" strokeWidth="3"/>
    </svg>
  );
}

function VisualLink({
  href,children
}: {
  href:string;
  children:ReactNode;
}) {
  const cls =
    "inline-flex items-center gap-1 text-xs font-semibold text-indigo-700 hover:underline";

  return href.startsWith("#") ? (
    <a href={href} className={cls}>
      {children} <span aria-hidden="true">&#8599;</span>
    </a>
  ) : (
    <Link href={href} className={cls}>
      {children} <span aria-hidden="true">&#8599;</span>
    </Link>
  );
}

function VisualStat({
  label,value,kind,color,href
}: {
  label:string;
  value:string;
  kind:VisualKind;
  color:string;
  href?:string;
}) {
  return (
    <div className="min-w-0 rounded-2xl border border-slate-100 bg-white p-4"
      style={{background:`linear-gradient(145deg,${color}08,#ffffff)`}}>
      <div className="flex flex-wrap items-center gap-3">

        <IconBubble
          kind={kind}
          color={color}
          size={44}
        />

        <div className="min-w-0 flex-1">

          <p className="text-xs font-medium text-slate-500">
            {label}
          </p>

          <p className="mt-1 break-words text-xl font-bold tabular-nums tracking-tight"
            style={{color}}>
            {value}
          </p>
        </div>
      </div>
      {href && (
        <div className="mt-3">
          <VisualLink href={href}>Lihat detail</VisualLink>
        </div>
      )}
    </div>
  );
}

function HealthExplorer({
  rows,filter,noSalesReliable
}: {
  rows:HealthRow[];
  filter:string;
  noSalesReliable:boolean;
}) {
  const [search,setSearch]=useState("");
  const [size,setSize]=useState(10);
  const [page,setPage]=useState(1);

  const results=useMemo(()=>{
    const terms=search.trim().toLowerCase().split(/\s+/)
      .filter(Boolean);

    return rows.filter(row=>{
      const value=(row.sku+" "+row.name).toLowerCase();
      return skuCodeContains(row.sku,search)||terms.every(term=>value.includes(term));
    });
  },[rows,search]);

  const pageCount=Math.max(1,Math.ceil(results.length/size));
  const current=Math.min(page,pageCount);
  const start=(current-1)*size;
  const visible=results.slice(start,start+size);

  const controlClass=
    "rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-semibold focus-visible:ring-2 focus-visible:ring-indigo-500 disabled:opacity-40";

  return (
    <div data-v81-explorer="" className="mt-3 min-w-0 space-y-3">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <WmsSearchField
          type="search"
          aria-label="Cari SKU atau nama produk"
          placeholder="Cari SKU atau nama produk..."
          value={search}
          onChange={e=>{
            setSearch(e.target.value);
            setPage(1);
          }}
          className="min-w-0 flex-1 rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm focus-visible:ring-2 focus-visible:ring-indigo-500"
         onClear={()=>{
            setSearch("");
            setPage(1);
          }}/>

        <select
          aria-label="Jumlah SKU per halaman"
          value={size}
          onChange={e=>{
            setSize(Number(e.target.value));
            setPage(1);
          }}
          className={controlClass}>
          <option value={10}>10 / halaman</option>
          <option value={25}>25 / halaman</option>
          <option value={50}>50 / halaman</option>
        </select>
      </div>

      <p role="status" aria-live="polite"
        className="text-xs text-slate-500">
        {fmt(results.length)} dari {fmt(rows.length)} SKU
        {search.trim() ? " sesuai pencarian" : ""}
      </p>

      {visible.length===0 ? (
        <div className="flex min-h-[160px] flex-col items-center justify-center rounded-xl border border-dashed border-slate-200 bg-slate-50 p-4 text-center">

          <IconBubble
            kind={
              filter==="nosale"&&!noSalesReliable
                ? "alert":"quality"
            }
            color="#64748b"
            size={56}
          />

          <p className="mt-3 text-sm font-semibold">
            {filter==="nosale"&&!noSalesReliable
              ? "Data belum lengkap"
              : search.trim()
                ? "SKU tidak ditemukan"
                : "Tidak ada SKU pada kategori ini"}
          </p>

          {search.trim() && (
            <button type="button"
              className={controlClass+" mt-3"}
              onClick={()=>{
                setSearch("");
                setPage(1);
              }}>
              Hapus pencarian
            </button>
          )}
        </div>
      ) : (
        <div className="max-h-[420px] min-w-0 overflow-y-auto">
          {visible.map(h=>{
            const color=healthGroups.find(
              item=>item[0]===h.group
            )?.[2] || "#64748b";

            return (
              <Link key={h.id}
                href={"/inventory/?q="+encodeURIComponent(h.sku)}
                className="flex min-w-0 items-center gap-2 rounded-lg border-b border-slate-100 px-1 py-3 hover:bg-indigo-50 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-indigo-500">

                <IconBubble
                  kind="quality"
                  color={color}
                  size={34}
                />

                <div className="min-w-0 flex-1">
                  <p className="break-words text-sm font-semibold">
                    {h.sku}
                  </p>
                  <p className="break-words text-xs text-slate-500">
                    {h.name}
                  </p>
                  <p className="text-xs text-slate-500">
                    Stok normal: {
                      h.stock===null?"-":fmt(h.stock)+" pcs"
                    }
                  </p>
                </div>

                <span className="shrink-0 rounded-lg px-2 py-1 text-xs font-bold"
                  style={{
                    color,
                    backgroundColor:color+"12"
                  }}>
                  {h.coverage===null
                    ? "-"
                    : fmt(h.coverage)+" hari"}
                </span>
              </Link>
            );
          })}
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-3">
        <span className="text-xs text-slate-500">
          {results.length>0
            ? `${fmt(start+1)}-${fmt(Math.min(start+size,results.length))} / ${fmt(results.length)}`
            : "0 hasil"}
        </span>

        <div className="flex flex-wrap items-center gap-1">
          <button type="button"
            aria-label="Halaman pertama"
            className={controlClass}
            disabled={current===1}
            onClick={()=>setPage(1)}>
            &#171;
          </button>

          <button type="button"
            aria-label="Halaman sebelumnya"
            className={controlClass}
            disabled={current===1}
            onClick={()=>setPage(current-1)}>
            &#8249;
          </button>

          <span className="px-2 text-xs font-semibold"
            aria-live="polite">
            {current}/{pageCount}
          </span>

          <button type="button"
            aria-label="Halaman berikutnya"
            className={controlClass}
            disabled={current===pageCount}
            onClick={()=>setPage(current+1)}>
            &#8250;
          </button>

          <button type="button"
            aria-label="Halaman terakhir"
            className={controlClass}
            disabled={current===pageCount}
            onClick={()=>setPage(pageCount)}>
            &#187;
          </button>
        </div>
      </div>
    </div>
  );
}

type TrendPoint={
  day:string;
  inbound:number;
  outbound:number;
};

type TrendMovement=Movement & {
  created_at:string;
};

function movementDay(ms:number) {
  return new Date(ms+7*3600000)
    .toISOString().slice(0,10);
}

async function readMovementTrend(
  db:DB
):Promise<TrendPoint[]> {

  const day=jakartaDay();
  const cutoff=new Date();
  const today=new Date(day+"T00:00:00+07:00").getTime();
  const start=today-29*86400000;

  const buckets=new Map<string,TrendPoint>();

  for(let i=0;i<30;i++){
    const key=movementDay(start+i*86400000);

    buckets.set(key,{
      day:key,
      inbound:0,
      outbound:0
    });
  }

  const rows=await paged<TrendMovement>((a,b)=>
    db.from("stock_movements")
      .select(
        "id,movement_type,quantity,created_at",
        {count:"exact"}
      )
      .in("movement_type",["inbound","outbound"])
      .gte("created_at",new Date(start).toISOString())
      .lt("created_at",cutoff.toISOString())
      .order("id")
      .range(a,b)
  );

  for(const row of rows){
    const time=Date.parse(row.created_at);

    if(!Number.isFinite(time)){
      throw new Error("Tanggal movement tidak valid");
    }

    const bucket=buckets.get(movementDay(time));

    if(!bucket){
      throw new Error("Movement di luar periode");
    }

    if(row.movement_type==="inbound"){
      bucket.inbound+=qty(row.quantity);
    }else if(row.movement_type==="outbound"){
      bucket.outbound+=qty(row.quantity);
    }else{
      throw new Error("Movement type tidak valid");
    }
  }

  return [...buckets.values()];
}

function MovementTrend({
  db,refreshKey
}: {
  db:DB;
  refreshKey:number;
}) {
  const [loadState,setLoadState]=
    useState<{
      refreshKey:number;
      result:Result<TrendPoint[]>;
    }|null>(null);

  const [period,setPeriod]=useState(14);
  const [selectedState,setSelectedState]=useState({
    refreshKey,
    day:"",
  });

  useEffect(()=>{
    let active=true;

    void safe(()=>readMovementTrend(db)).then(r=>{
      if(active)setLoadState({refreshKey,result:r});
    });

    return ()=>{active=false};
  },[db,refreshKey]);

  const result = loadState?.refreshKey === refreshKey
    ? loadState.result : null;
  const selected = selectedState.refreshKey === refreshKey
    ? selectedState.day : "";
  const points=(result?.value??[]).slice(-period);

  const totalIn=points.reduce(
    (a,p)=>a+p.inbound,0
  );

  const totalOut=points.reduce(
    (a,p)=>a+p.outbound,0
  );

  const chosen=
    points.find(p=>p.day===selected)||
    points[points.length-1];

  const maximum=Math.max(
    1,...points.flatMap(
      p=>[p.inbound,p.outbound]
    )
  );

  const chartHeight=132;
  const step=540/Math.max(points.length,1);
  const bar=Math.max(3,Math.min(18,step*.32));

  return (
    <Panel id="v81-trend"
      title="Tren Pergerakan Stok"
      subtitle="GLOBAL · Barang masuk dan keluar tercatat per hari WIB.">

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-2">
          {([7,14,30] as const).map(n=>(
            <button key={n}
              type="button"
              aria-pressed={period===n}
              onClick={()=>{
                setPeriod(n);
                setSelectedState({refreshKey,day:""});
              }}
              className={
                "rounded-lg border px-3 py-2 text-xs font-semibold focus-visible:ring-2 focus-visible:ring-indigo-500 "+
                (period===n
                  ?"border-indigo-600 bg-indigo-600 text-white"
                  :"border-slate-200 bg-white text-slate-600")
              }>
              {n} hari
            </button>
          ))}
        </div>

        <span className="text-xs text-slate-500">
          Hari ini: periode berjalan
        </span>
      </div>

      {!result?.value ? (
        <div className="mt-3">
          <Unavailable error={result?.error}/>
        </div>
      ) : (
        <>
          <div className="mt-4 grid grid-cols-2 gap-3">
            <VisualStat
              kind="inbound"
              color="#2a736f"
              label="Total Barang Masuk"
              value={fmt(totalIn)+" pcs"}
            />

            <VisualStat
              kind="outbound"
              color="#718c99"
              label="Total Barang Keluar"
              value={fmt(totalOut)+" pcs"}
            />
          </div>

          {totalIn===0&&totalOut===0 ? (
            <div className="mt-4 rounded-xl border border-dashed border-slate-200 bg-slate-50 p-5 text-center">
              <p className="text-sm font-semibold">
                Tidak ada inbound atau outbound tercatat
              </p>
              <p className="mt-1 text-xs text-slate-500">
                Pilih periode lain untuk memeriksa histori.
              </p>
            </div>
          ) : (
            <div className="mt-4 rounded-xl border border-slate-100 p-2 sm:p-4">

              <svg viewBox="0 0 600 184"
                className="w-full"
                role="img"
                aria-label="Grafik Barang Masuk dan Keluar harian">

                {[0,.5,1].map(f=>(
                  <g key={f}>
                    <line
                      x1="47" x2="590"
                      y1={151-f*chartHeight}
                      y2={151-f*chartHeight}
                      stroke="#e2e8f0"
                      strokeDasharray={f===0?undefined:"4 4"}
                    />

                    <text
                      x="42"
                      y={155-f*chartHeight}
                      textAnchor="end"
                      fontSize="9"
                      fill="#64748b">
                      {fmt(maximum*f)}
                    </text>
                  </g>
                ))}

                {points.map((p,i)=>{
                  const x=49+i*step+step/2;
                  const ih=p.inbound/maximum*chartHeight;
                  const oh=p.outbound/maximum*chartHeight;

                  const showDate=
                    points.length<=14||
                    i%5===0||
                    i===points.length-1;

                  return (
                    <g key={p.day}>
                      {chosen?.day===p.day&&(
                        <rect
                          x={x-step/2}
                          y="11"
                          width={step}
                          height="142"
                          rx="3"
                          fill="#e9f3ef"
                        />
                      )}

                      <rect
                        x={x-bar-1}
                        y={151-ih}
                        width={bar}
                        height={ih}
                        rx="2"
                        fill="#2a736f">
                        <title>
                          {p.day}: Inbound {fmt(p.inbound)} pcs
                        </title>
                      </rect>

                      <rect
                        x={x+1}
                        y={151-oh}
                        width={bar}
                        height={oh}
                        rx="2"
                        fill="#718c99">
                        <title>
                          {p.day}: Outbound {fmt(p.outbound)} pcs
                        </title>
                      </rect>

                      {showDate&&(
                        <text
                          x={x}
                          y="168"
                          textAnchor="middle"
                          fontSize="8"
                          fill="#64748b">
                          {p.day.slice(8,10)+"/"+p.day.slice(5,7)}
                        </text>
                      )}
                    </g>
                  );
                })}
              </svg>

              <div className="flex flex-wrap justify-center gap-4 text-xs">
                <span className="text-teal-700">
                  &#9679; Inbound
                </span>
                <span className="text-blue-700">
                  &#9679; Outbound
                </span>
              </div>
            </div>
          )}

          <div className="mt-3 flex flex-wrap items-center gap-3 rounded-xl bg-slate-50 p-3">
            <label className="text-xs font-semibold">
              Detail tanggal
            </label>

            <select
              aria-label="Tanggal detail pergerakan"
              value={chosen?.day||""}
              onChange={e=>setSelectedState({
                refreshKey,
                day:e.target.value,
              })}
              className="max-w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs focus-visible:ring-2 focus-visible:ring-indigo-500">

              {points.map(p=>(
                <option key={p.day} value={p.day}>
                  {p.day}
                </option>
              ))}
            </select>

            {chosen&&(
              <div aria-live="polite"
                className="flex flex-wrap gap-3 text-xs font-semibold">

                <span className="text-teal-700">
                  In: {fmt(chosen.inbound)}
                </span>

                <span className="text-blue-700">
                  Out: {fmt(chosen.outbound)}
                </span>
              </div>
            )}
          </div>

          <details className="mt-3 rounded-lg border border-slate-100 p-3">
            <summary className="cursor-pointer text-xs font-semibold focus-visible:ring-2 focus-visible:ring-indigo-500">
              Lihat tabel histori harian
            </summary>

            <div className="mt-2 max-h-[240px] overflow-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-200">
                    <th scope="col" className="p-2">Tanggal</th>
                    <th scope="col" className="p-2 text-right">Barang Masuk</th>
                    <th scope="col" className="p-2 text-right">Barang Keluar</th>
                  </tr>
                </thead>
                <tbody>
                  {[...points].reverse().map(p=>(
                    <tr key={p.day}
                      className="border-b border-slate-100">
                      <td className="p-2">{p.day}</td>
                      <td className="p-2 text-right">
                        {fmt(p.inbound)}
                      </td>
                      <td className="p-2 text-right">
                        {fmt(p.outbound)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </details>
        </>
      )}

      <p className="mt-3 text-xs leading-relaxed text-slate-500">
        Hanya aktivitas inbound dan outbound yang tercatat.
        Bukan tren saldo stok, penjualan, atau seluruh jenis movement.
        Transfer, opening, return dan adjustment tidak termasuk.
        Nol berarti tidak ada transaksi jenis ini yang terbaca,
        bukan bukti gudang tidak beraktivitas.
      </p>
    </Panel>
  );
}

const transactionActions = [
  {label:"Barang masuk",href:"/stock-movement/inbound/",Icon:PackagePlus},
  {label:"Barang keluar",href:"/stock-movement/outbound/",Icon:PackageMinus},
  {label:"Transfer",href:"/stock-movement/transfer/",Icon:Truck},
  {label:"Adjustment",href:"/stock-movement/adjustment/",Icon:ClipboardCheck},
  {label:"Retur masuk",href:"/stock-movement/return-in/",Icon:PackageCheck},
  {label:"Retur keluar",href:"/stock-movement/return-out/",Icon:PackageMinus},
  {label:"Stock Opname",href:"/stock-opname/",Icon:ClipboardCheck},
];
const managementActions = [
  {label:"Produk",href:"/products/",Icon:PackageCheck},
  {label:"Persediaan",href:"/inventory/",Icon:Boxes},
  {label:"Kontrol Gudang",href:"/warehouse-control/",Icon:Warehouse},
  {label:"Perencanaan Produksi",href:"/production-planning/v4/",Icon:CalendarDays},
  {label:"Analitik Penjualan",href:"/sales-analytics/",Icon:ChartNoAxesCombined},
  {label:"Warehouse Intelligence",href:"/warehouse-intelligence/",Icon:PackageSearch},
  {label:"Pengguna",href:"/users/",Icon:ShieldCheck},
];
const launcherActions = [...transactionActions,...managementActions,
  {label:"Lokasi",href:"/locations/",Icon:MapPin},
  {label:"Cek Stok Cepat · SKU atau produk",href:"/quick-stock/",Icon:Search},
  {label:"Promo Store",href:"/pos-promos/",Icon:Tag},
  {label:"Kasir Store",href:"/pos/",Icon:ShoppingCart},
  {label:"CRM · Pelanggan",href:"/crm/",Icon:Users}
];
function DashboardLauncher(){
  const [query,setQuery]=useState(""),[open,setOpen]=useState(false);
  const input=useRef<HTMLInputElement>(null),area=useRef<HTMLDivElement>(null);
  useEffect(()=>{const key=(e:KeyboardEvent)=>{if((e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==="k"){e.preventDefault();setOpen(true);input.current?.focus();}if(e.key==="Escape"&&area.current?.contains(document.activeElement)){e.preventDefault();setOpen(false);input.current?.blur();}};
   const outside=(e:PointerEvent)=>{if(!area.current?.contains(e.target as Node))setOpen(false);};
   document.addEventListener("keydown",key);document.addEventListener("pointerdown",outside);
   return()=>{document.removeEventListener("keydown",key);document.removeEventListener("pointerdown",outside);};},[]);
  const matches=launcherActions.filter(x=>x.label.toLowerCase().includes(query.trim().toLowerCase())).slice(0,8);
  return <div ref={area} className="dashboard-launcher" onBlur={e=>{if(!e.currentTarget.contains(e.relatedTarget))setOpen(false);}}>
    <form className="dashboard-searchbar" onSubmit={e=>{e.preventDefault();setOpen(true);}}>
      <Search size={20} aria-hidden="true"/><WmsSearchField ref={input} type="search" aria-label="Cari menu WMS" aria-expanded={open} aria-controls="dashboard-search-results" placeholder="Cari menu: produk, SKU, transaksi, lokasi…" value={query} onFocus={()=>setOpen(true)} onChange={e=>{setQuery(e.target.value);setOpen(true);}} onClear={()=>{setQuery("");setOpen(true);}} hideSearchIcon/><kbd>⌘ K</kbd></form>
    {open&&<div id="dashboard-search-results" className="dashboard-searchpop"><p>Cari tujuan menu WMS</p>{matches.length?matches.map(({label,href,Icon})=><Link key={href} href={href} onClick={()=>setOpen(false)}><Icon size={18}/>{label}<ArrowRight size={16}/></Link>):<><p>Menu tidak ditemukan. Untuk mencari SKU, buka Cek Stok Cepat.</p><Link href="/quick-stock/"><Search size={18}/> Cek Stok Cepat <ArrowRight size={16}/></Link></>}</div>}
  </div>;
}
function DashboardTileGroup({heading,actions}:{heading:string;actions:typeof transactionActions}){
 return <div><h2>{heading}</h2><div className="dashboard-tiles">{actions.map(({label,href,Icon})=><Link key={href} href={href}><Icon size={20} aria-hidden="true"/><span>{label}</span></Link>)}</div></div>;
}
function DashboardOpCard({label,value,Icon,href,tone}:{label:string;value:number|null;Icon:LucideIcon;href:string;tone:string}){
 return <article className={"dashboard-op "+tone}><div className="dashboard-op-top"><span className="dashboard-op-icon"><Icon size={25} aria-hidden="true"/></span><span className="dashboard-op-status">{value===null?"Data belum tersedia":value===0?"Belum ada aktivitas":"Tercatat"}</span></div><div><span className="dashboard-op-label">{label}</span><strong>{value===null?"—":fmt(value)}{value!==null&&label!=="Stock opname terbuka"&&<small> pcs</small>}</strong></div><Link href={href}>Lihat detail <ArrowRight size={16} aria-hidden="true"/></Link></article>;
}
const dashboardTabs = [
  ["Ringkasan","warehouse","v81-overview"], ["Gudang","warehouse","v8-warehouse"],
  ["Prioritas","alert","v8-priorities"], ["Kesehatan Stok","quality","v7-health"],
  ["Nilai Stok","wallet","v8-capital"], ["Operasional","checklist","v8-operations"],
  ["Tren","sales","v81-trend"], ["Barang Masuk","truck","v8-incoming"],
  ["Data Master","database","v7-master-data"]
] as const;
type DashboardTab = typeof dashboardTabs[number][2];
function dashboardTab(hash: string): DashboardTab {
  return dashboardTabs.find(t => "#" + t[2] === hash)?.[2] ?? "v81-overview";
}
function isDashboardHash(hash: string) {
  return dashboardTabs.some(t => "#" + t[2] === hash);
}

function ExecutiveDashboard({
  displayName,
  role,
}: {
  displayName: string;
  role: string;
}) {
  const db = useMemo(() => createClient(), []);
  const router = useRouter();

  const [tab, setTab] = useState<DashboardTab>("v81-overview");
  useEffect(() => {
    const sync = () => {
      setTab(dashboardTab(window.location.hash));
      window.scrollTo({top:0, behavior:"auto"});
    };
    sync();
    window.addEventListener("popstate", sync);
    window.addEventListener("hashchange", sync);
    return () => {
      window.removeEventListener("popstate", sync);
      window.removeEventListener("hashchange", sync);
    };
  }, []);
  useEffect(() => {
    const nav = document.querySelector<HTMLElement>("[data-v81-navigation]");
    const active = nav?.querySelector<HTMLElement>('[aria-current="page"]');
    if (nav && active) {
      const n = nav.getBoundingClientRect(), a = active.getBoundingClientRect();
      if (a.left < n.left) nav.scrollLeft += a.left - n.left - 8;
      else if (a.right > n.right) nav.scrollLeft += a.right - n.right + 8;
    }
  }, [tab]);
  const chooseTab = (next: DashboardTab) => {
    const hash = "#" + next;
    if (window.location.hash !== hash) window.history.pushState(null, "", hash);
    setTab(next);
    window.scrollTo({top:0, behavior:"auto"});
  };
  const [scope, setScope] = useState("ALL");
  const [qcMode, setQcMode] =
    useState<"qty" | "hpp">("qty");

  const [healthFilter, setHealthFilter] =
    useState("priority");

  const [refreshKey, setRefreshKey] = useState(0);
  const [busy, setBusy] = useState(true);
  const [fatal, setFatal] = useState("");
  const [updated, setUpdated] = useState("");

  const [core, setCore] =
    useState<Result<Core> | null>(null);

  const [planning, setPlanning] =
    useState<Result<Plan> | null>(null);

  const [control, setControl] =
    useState<Result<Control> | null>(null);

  const [production, setProduction] =
    useState<Result<Production> | null>(null);

  const [operations, setOperations] =
    useState<Result<Operations> | null>(null);

  useEffect(() => {
    let active = true;

    async function load() {
      setBusy(true);
      setFatal("");
      setUpdated("");
      setCore(null);
      setPlanning(null);
      setControl(null);
      setProduction(null);
      setOperations(null);

      try {
        const auth = await db.auth.getUser();

        if (auth.error) throw auth.error;

        if (!auth.data.user) {
          router.replace("/login");
          return;
        }

        const profile = read<{
          role: string; is_active: boolean
        }>(
          await db.from("profiles")
            .select("role,is_active")
            .eq("id", auth.data.user.id)
            .single()
        );

        if (
          !profile.is_active ||
          !["owner", "admin"].includes(profile.role)
        ) {
          throw new Error("Akses Executive Dashboard ditolak");
        }

        if (!active) return;

        const tasks = [
          safe(() => loadCore(db)).then(r => {
            if (active) setCore(r);
          }),
          safe(() => loadControl(db)).then(r => {
            if (active) setControl(r);
          }),
          safe(() => loadPlanning(db)).then(r => {
            if (active) setPlanning(r);
          }),
          safe(() => loadProduction(db)).then(r => {
            if (active) setProduction(r);
          }),
          safe(() => loadOperations(db)).then(r => {
            if (active) setOperations(r);
          })
        ];

        await Promise.all(tasks);

        if (active) {
          setUpdated(new Date().toLocaleString("id-ID", {
            timeZone: "Asia/Jakarta"
          }) + " WIB");
        }
      } catch (e) {
        if (active) setFatal(message(e));
      } finally {
        if (active) setBusy(false);
      }
    }

    void load();

    return () => { active = false; };
  }, [db, router, refreshKey]);

  const data = core?.value;
  const plan = planning?.value;

  const health = useMemo(
    () => data && plan ? classify(data, plan) : [],
    [data, plan]
  );

  const selected = data?.warehouses.find(
    w => w.warehouse.warehouse_key === scope
  );

  const v = scope === "ALL"
    ? data?.total : selected?.valuation;

  const stockRows = scope === "ALL"
    ? data?.stocks : selected?.stocks;

  const sampleNormal = data?.prices.value && stockRows ? stockRows.reduce((sum,r)=>sum+(data.prices.value?.get(r.variant_id)?.is_non_sale ? r.normal_qty : 0),0) : null;
  const quality = data && stockRows
    ? priceQuality(stockRows, data) : null;

  // HIPRIMA V7 FINAL REFINEMENT
  const priceIssues = useMemo(() => {
    const prices = data?.prices.value;

    if (!prices || !stockRows) return [];

    return stockRows
      .filter(s => s.total_qty > 0)
      .map(s => {
        const p = prices.get(s.variant_id);

        const validSample = p?.is_non_sale === true && p.hpp === 0 && p.selling_price === 0;
        const missingHpp = !validSample &&
          (!p || p.hpp === null || p.hpp <= 0);

        const missingPrice = !validSample &&
          s.normal_qty > 0 &&
          (!p || p.selling_price === null ||
            p.selling_price <= 0);

        return {
          ...s,
          missingHpp,
          missingPrice
        };
      })
      .filter(s => s.missingHpp || s.missingPrice)
      .sort((a,b) =>
        b.total_qty-a.total_qty ||
        a.sku.localeCompare(b.sku)
      );
  }, [data, stockRows]);

  const officialZeroSampleQty = data?.prices.value && stockRows ? stockRows.reduce((sum,r)=>{const p=data.prices.value?.get(r.variant_id);return sum+(p?.is_non_sale && p.hpp===0 && p.selling_price===0 ? r.total_qty : 0);},0) : null;
  const incompleteHppQty = priceIssues.filter(r=>r.missingHpp).reduce((sum,r)=>sum+r.total_qty,0);

  const noSalesReliable =
    plan !== null &&
    plan !== undefined &&
    maybe(plan.summary.unmapped_units_90) === 0;

  const salesAge =
    plan ? maybe(plan.data_age_days) : null;

  const counts = healthGroups.map(([key, label, color]) => ({
    key, label, color,
    count: health.filter(h => h.group === key).length
  }));

  const candidates = health.filter(h =>
    ["slow", "nosale"].includes(h.group)
  );

  const candidateCapital = candidates.every(
    h => h.capital !== null
  ) ? candidates.reduce((a, h) => a + (h.capital ?? 0), 0)
    : null;

  const priority = health.filter(h =>
    ["stockout", "critical"].includes(h.group)
  );

  const details = health.filter(h =>
    healthFilter === "priority"
      ? ["stockout", "critical", "low"].includes(h.group)
      : healthFilter === "all" || h.group === healthFilter
  ).sort((a, b) =>
    (a.coverage ?? Number.MAX_VALUE) -
    (b.coverage ?? Number.MAX_VALUE)
  );

  const operational = control?.value;
  const po = production?.value;
  const movement = operations?.value;
  const dailyFocus = data && data.prices.value && plan && operational
    ? priceIssues.length > 0
      ? {
          title: `Tinjau ${fmt(priceIssues.length)} SKU dengan data harga atau HPP belum lengkap`,
          description: "Berdasarkan stok pada gudang yang sedang dipilih.",
          icon: AlertTriangle,
          href: "/products/",
          actionLabel: "Buka produk",
        }
      : plan.data_fresh && priority.length > 0
        ? {
            title: `Periksa ${fmt(priority.length)} SKU prioritas stok`,
            description: "Terindikasi stockout atau stok kritis berdasarkan data sales dan persediaan.",
            icon: AlertTriangle,
            href: "/inventory/",
            actionLabel: "Buka persediaan",
          }
        : operational.open_opnames > 0
          ? {
              title: `Tinjau ${fmt(operational.open_opnames)} Stock Opname terbuka`,
              description: "Jumlah mengikuti status opname yang terbaca pada Warehouse Control.",
              icon: ClipboardCheck,
              href: "/stock-opname/",
              actionLabel: "Buka Stock Opname",
            }
          : po && po.overdue > 0
            ? {
                title: `Tindak lanjuti ${fmt(po.overdue)} PO melewati ETA`,
                description: "Terdapat pesanan final yang sudah melewati estimasi kedatangan.",
                icon: Truck,
                href: "/production-planning/orders/",
                actionLabel: "Buka pesanan",
              }
            : v && v.defect_qty + v.reject_qty > 0
              ? {
                  title: `Tinjau ${fmt(v.defect_qty + v.reject_qty)} pcs stok non-normal`,
                  description: "Jumlah Defect dan Reject pada gudang yang sedang dipilih.",
                  icon: PackageMinus,
                  href: "/inventory/",
                  actionLabel: "Buka persediaan",
                }
              : {
                  title: "Tidak ada prioritas yang terdeteksi",
                  description: "Data stok, harga, planning, dan Warehouse Control tersedia untuk pemeriksaan ini.",
                  icon: BadgeCheck,
                }
    : null;

  const alerts: {
    text: string;
    action: string;
    href: string;
    tone: string;
  }[] = [];

  if (data && !data.prices.value) {
    alerts.push({
      text: "Kelengkapan valuasi belum dapat diverifikasi.",
      action: "Periksa master harga",
      href: "/products/",
      tone: "text-amber-800"
    });
  }

  if (quality && (quality.missingHpp || quality.missingPrice)) {
    alerts.push({
      text: "PRIORITAS TINGGI - "+fmt(priceIssues.length)+" SKU dengan data HPP atau harga jual tidak lengkap.",
      action: "Lengkapi master data",
      href: "/products/",
      tone: "text-rose-700"
    });
  }

  if (v && (v.defect_qty + v.reject_qty > 0)) {
    alerts.push({
      text: "QC - "+fmt(v.defect_qty+v.reject_qty)+" pcs belum siap jual pada gudang terpilih.",
      action: "Evaluasi QC dan recovery stok",
      href: "/inventory/",
      tone: "text-amber-800"
    });
  }

  if (plan && !plan.data_fresh) {
    alerts.push({
      text: "GLOBAL - Data sales belum fresh"+(salesAge!==null?" ("+fmt(salesAge)+" hari)":"")+". Perbarui sebelum keputusan produksi.",
      action: "Update Sales Import",
      href: "/sales-analytics/",
      tone: "text-amber-800"
    });
  }

  if (plan?.data_fresh && priority.length > 0) {
    alerts.push({
      text: "PRIORITAS TINGGI - "+fmt(priority.length)+" SKU global terindikasi stockout atau critical.",
      action: "Review hasil estimasi",
      href: "#v7-health",
      tone: "text-rose-700"
    });
  }

  if (po && po.overdue > 0) {
    alerts.push({
      text: "GLOBAL - "+fmt(po.overdue)+" PO final melewati ETA.",
      action: "Follow up vendor",
      href: "/production-planning/orders/",
      tone: "text-rose-700"
    });
  }

  if (po && po.noEta > 0) {
    alerts.push({
      text: "GLOBAL - "+fmt(po.noEta)+
        " PO outstanding belum memiliki ETA valid.",
      action: "Lengkapi ETA vendor",
      href: "/production-planning/orders/",
      tone: "text-amber-800"
    });
  }

  if (po && po.pendingApproval > 0) {
    alerts.push({
      text: "GLOBAL - "+fmt(po.pendingApproval)+" pengajuan produksi menunggu persetujuan.",
      action: "Review pengajuan",
      href: "/production-planning/v4/operations/",
      tone: "text-violet-700"
    });
  }

  if (
    operational && operational.phase !== "LIVE"
  ) {
    alerts.push({
      text: "WMS belum aktif. Selesaikan persiapan operasional.",
      action: "Buka Warehouse Control",
      href: "/warehouse-control/",
      tone: "text-amber-800"
    });
  }

  return (
    <div data-v821-dashboard="" data-dashboard-redesign="" className="min-h-screen w-full max-w-full overflow-x-clip bg-slate-50 text-slate-900">
          <style>{`
            [data-dashboard-header="compact"] > header { padding: 12px 16px; }
            [data-dashboard-header="compact"] h1 { font-size: 20px; line-height: 1.4; }
            [data-dashboard-nav] nav { scrollbar-width: thin; }
            /* HIPRIMA V8.2.1 MOBILE */

            @media screen and (max-width:1023px) {

              [data-v821-dashboard] {
                box-sizing:border-box;
                min-width:0;
                max-width:100%;
                overflow-x:clip;
              }

              [data-v821-dashboard] main {
                min-width:0;
                max-width:100%;
                overflow-x:clip;
              }

              [data-v821-dashboard]
              [data-v81-navigation] a {
                min-height:40px;
                white-space:nowrap;
                font-size:12px;
              }

              /* ANCHOR SAFETY */
              [data-v821-dashboard] [id^="v8"],
              [data-v821-dashboard] [id^="v7-"] {
                scroll-margin-top:
                  calc(76px + env(safe-area-inset-top,0px)) !important;
              }

              /* MOBILE CHART */
              [data-v821-dashboard]
              #v7-health svg[viewBox="0 0 220 220"] {
                max-width:210px;
                height:auto;
              }

              /* TOUCH-FRIENDLY SKU EXPLORER */
              [data-v821-dashboard]
              [data-v81-explorer] input[type="search"] {
                min-height:44px;
                min-width:0;
                flex-basis:100%;
                font-size:16px;
              }

              [data-v821-dashboard]
              [data-v81-explorer] select {
                min-height:44px;
              }

              [data-v821-dashboard]
              [data-v81-explorer] button {
                min-width:44px;
                min-height:44px;
              }

              [data-v821-dashboard]
              [data-v81-explorer] .overflow-y-auto {
                max-height:min(360px,46dvh);
              }

              [data-v821-dashboard]
              [data-v81-navigation] a:focus-visible,
              [data-v821-dashboard]
              [data-v81-explorer] button:focus-visible {
                outline:2px solid #087f80;
                outline-offset:2px;
              }
            }
          `}</style>
      <div className="dashboard-shell flex min-h-screen w-full max-w-full">
        <Sidebar dashboardStyle/>

        <main data-wms-module="dashboard" data-wms-executive="wms-v672-executive-ready" onClick={e => {
          if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
          const link = e.target instanceof Element ? e.target.closest("a[href^='#']") : null;
          const hash = link?.getAttribute("href") ?? "";
          if (isDashboardHash(hash)) { e.preventDefault(); chooseTab(dashboardTab(hash)); }
        }} className="min-w-0 max-w-full flex-1 overflow-x-clip p-4 md:p-6 xl:p-8">
          <div className="mx-auto w-full min-w-0 max-w-[1600px] space-y-4">

            <div className="dashboard-toolbar">
              <DashboardLauncher/>
              <div className="dashboard-toolbar-status">
                <span aria-label="Fase WMS" className={"dashboard-live "+(operational?.phase==="LIVE"?"is-live":"is-hold")}><i aria-hidden="true"/>{operational?.phase||(control?.error?"Status tidak tersedia":"Memuat status")}</span>
                <span className="dashboard-readtime" role="status">{updated?"Dibaca "+updated:busy?"Sedang membaca database":""}</span>
                <button type="button" disabled={busy} className="dashboard-refresh" onClick={()=>setRefreshKey(key=>key+1)}><RefreshCw size={18} aria-hidden="true"/>{busy?"Memuat…":"Muat ulang"}</button>
              </div>
            </div>
            <header id="v81-overview" className="dashboard-greeting">
              <h1>{tab==="v81-overview"?<WmsGreeting name={displayName} highlightName/>:"Dashboard · "+dashboardTabs.find(t=>t[2]===tab)?.[0]}</h1>
              <p>{tab==="v81-overview"?"Ringkasan stok, nilai persediaan, dan hal yang perlu kamu cek hari ini.":"Ringkasan data persiapan dan operasional."}</p>
            </header>
            <DashboardActions/>
            <div data-dashboard-nav="" className="dashboard-nav sticky top-0 z-30 space-y-2 backdrop-blur">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="dashboard-scope flex flex-wrap gap-1">
                {[
                  ["ALL", "Semua Gudang"],
                  ["UTAMA", "Gudang Utama"],
                  ["STORE", "Offline Store"]
                ].map(([key, label]) => (
                  <button key={key} type="button"
                    aria-pressed={scope === key}
                    onClick={() => setScope(key)}
                    className={
                      "rounded-xl border px-3 py-2 text-sm font-semibold " +
                      (scope === key
                        ? "border-wms-teal bg-wms-teal text-white"
                        : "border-slate-200 bg-white text-slate-700 hover:border-wms-teal hover:text-wms-teal")
                    }>
                    {label}
                  </button>
                ))}
              </div>
            </div>

              <nav aria-label="Navigasi dashboard" data-v81-navigation="" className="dashboard-tabs flex min-w-0 max-w-full items-center gap-1 overflow-x-auto">
                {dashboardTabs.map(([label,kind,id])=>(
                  <a key={id} href={"#"+id} aria-current={tab===id?"page":undefined}
                    className={"inline-flex shrink-0 items-center gap-2 whitespace-nowrap rounded-lg px-3 py-2.5 text-xs font-semibold focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-wms-teal " + (tab===id?"bg-wms-teal text-white":"text-slate-600 hover:bg-wms-mint/50 hover:text-wms-ocean")}>
                    {label}
                  </a>
                ))}
              </nav>
            </div>
            <div data-dashboard-panel="summary-actions" style={{display:tab === "v81-overview" ? undefined : "none"}} className="dashboard-bento">
              <section className="dashboard-value" aria-label="Ringkasan nilai persediaan">
                <div className="dashboard-value-content">
                  <div className="dashboard-kicker">Nilai persediaan</div><strong className="dashboard-value-total">{v?money(v.total_inventory_value_hpp):"—"}</strong>
                  <p>HPP seluruh kondisi QC · Total stok {v?fmt(v.total_qty)+" pcs":"belum tersedia"}</p>
                  <div className="dashboard-value-minis"><div><span>Potensi penjualan</span><b>{v?money(v.potential_sales_value):"—"}</b><small>Stok siap jual · sample Rp0 dikecualikan</small></div><div><span>Potensi laba kotor</span><b>{v?money(v.potential_gross_profit):"—"}</b><small>Selisih potensi penjualan dan HPP</small></div></div>
                </div>
                <svg className="dashboard-margin" viewBox="0 0 120 120" role="img" aria-label={"Margin "+(v?pct(v.potential_gross_profit,v.potential_sales_value):"belum tersedia")}>
                  <circle cx="60" cy="60" r="46" fill="none" stroke="rgba(255,255,255,.16)" strokeWidth="10"/>
                  {v&&v.potential_sales_value>0&&<circle cx="60" cy="60" r="46" fill="none" stroke="#A6E3CF" strokeWidth="10" strokeLinecap="round" strokeDasharray={Math.max(0,Math.min(1,v.potential_gross_profit/v.potential_sales_value))*2*Math.PI*46+" "+2*Math.PI*46} transform="rotate(-90 60 60)"/>}
                  <text x="60" y="57" textAnchor="middle" fontSize="17" fontWeight="800" fill="#fff">{v?pct(v.potential_gross_profit,v.potential_sales_value):"—"}</text><text x="60" y="75" fontSize="11" fill="#d5e6e4" textAnchor="middle">Margin</text>
                </svg>
              </section>
              <section className="dashboard-focus" aria-label="Fokus hari ini">
                <AlertTriangle className="dashboard-focus-watermark" size={160} aria-hidden="true"/>
                <div className="dashboard-focus-top"><span><AlertTriangle size={24} aria-hidden="true"/></span><b className="dashboard-kicker">Fokus hari ini</b></div>
                {operational&&operational.phase!=="LIVE"?<><div><h2>Selesaikan persiapan Go Live</h2><p>Saldo persiapan belum merupakan stok operasional resmi. Tinjau kesiapan gudang sebelum membuka transaksi.</p></div><Link href="/warehouse-control/">Kontrol Gudang <ArrowRight size={18}/></Link></>:dailyFocus?<><div><h2>{dailyFocus.title}</h2><p>{dailyFocus.description}</p></div>{dailyFocus.href&&<Link href={dailyFocus.href}>{dailyFocus.actionLabel}<ArrowRight size={18}/></Link>}</>:<div><h2>Data prioritas belum lengkap</h2><p>{busy?"Sedang membaca stok, harga, planning dan kontrol gudang.":"Periksa ketersediaan data sebelum mengambil keputusan."}</p></div>}
              </section>
            </div>
            {tab==="v81-overview"&&data&&v&&(!quality||quality.missingHpp>0||quality.missingPrice>0)&&<p className="dashboard-valuation-note">Valuasi sementara · {quality?fmt(priceIssues.length)+" SKU perlu perbaikan harga.":"Kelengkapan harga belum terverifikasi."} <a href="#v7-master-data">Lihat detail</a></p>}
            <div data-dashboard-panel="operations" style={{display:tab === "v81-overview" || tab === "v8-operations" ? undefined : "none"}}>
                {tab==="v81-overview"?<section className="dashboard-operations"><div className="dashboard-section-title"><h2>Operasional gudang</h2><span>Global · aktivitas hari ini (WIB)</span></div><div className="dashboard-op-grid">
                  <DashboardOpCard label="Barang Masuk hari ini" value={movement?.inbound??null} Icon={PackagePlus} href="/stock-movement/inbound/" tone="mint"/>
                  <DashboardOpCard label="Barang Keluar hari ini" value={movement?.outbound??null} Icon={PackageMinus} href="/stock-movement/outbound/" tone="blue"/>
                  <DashboardOpCard label="Transfer berjalan" value={operational?.in_transit??null} Icon={Truck} href="/warehouse-control/" tone="orange"/>
                  <DashboardOpCard label="Stock opname terbuka" value={operational?.open_opnames??null} Icon={ClipboardCheck} href="/stock-opname/" tone="purple"/>
                </div>{operations?.error&&<p className="dashboard-valuation-note">Movement: {operations.error}</p>}{control?.error&&<p className="dashboard-valuation-note">Warehouse control: {control.error}</p>}</section>:
                <Panel id="v8-operations" title="Operasional Gudang"
                  subtitle="GLOBAL · Aktivitas hari ini (WIB) dan pekerjaan terbuka.">

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
                    <VisualStat
                      label="Barang Masuk hari ini"
                      value={movement
                        ? fmt(movement.inbound)+" pcs" : "-"}
                      kind="inbound"
                      color="#0d9488"
                      href="/stock-movement/inbound/"
                    />

                    <VisualStat
                      label="Barang Keluar hari ini"
                      value={movement
                        ? fmt(movement.outbound)+" pcs" : "-"}
                      kind="outbound"
                      color="#2563eb"
                      href="/stock-movement/outbound/"
                    />

                    <VisualStat
                      label="Transfer berjalan"
                      value={operational
                        ? fmt(operational.in_transit)+" pcs" : "-"}
                      kind="truck"
                      color="#b45309"
                      href="/warehouse-control/"
                    />

                    <VisualStat
                      label="Stock opname terbuka"
                      value={operational
                        ? fmt(operational.open_opnames) : "-"}
                      kind="checklist"
                      color="#7c3aed"
                      href="/stock-opname/"
                    />
                  </div>

                  {operations?.error && (
                    <p className="mt-3 text-xs text-amber-800">
                      Movement: {operations.error}
                    </p>
                  )}

                  {control?.error && (
                    <p className="mt-3 text-xs text-amber-800">
                      Warehouse control: {control.error}
                    </p>
                  )}
                </Panel>}
            </div>
            {tab==="v81-overview"&&<div className="dashboard-bento dashboard-lower">
              <section className="dashboard-card dashboard-quick"><DashboardTileGroup heading="Pergerakan stok" actions={transactionActions.filter(a=>a.href!=="/stock-opname/")}/><DashboardTileGroup heading="Kontrol & persediaan" actions={[...managementActions.filter(a=>["/inventory/","/warehouse-control/"].includes(a.href)),...transactionActions.filter(a=>a.href==="/stock-opname/")]}/><DashboardTileGroup heading="Analitik & produksi" actions={managementActions.filter(a=>["/production-planning/v4/","/sales-analytics/","/warehouse-intelligence/"].includes(a.href))}/><DashboardTileGroup heading="Data master" actions={managementActions.filter(a=>["/products/","/users/"].includes(a.href))}/></section>
              <section className="dashboard-card dashboard-composition" aria-label="Komposisi stok"><div className="dashboard-comp-title"><span><Sparkles size={23} aria-hidden="true"/></span><h2>Komposisi stok</h2></div>
                {sampleNormal!==null&&v?<><div className="dashboard-composition-normal"><span>Normal (di luar SKU non-sale)</span><strong>{fmt(v.normal_qty-sampleNormal)}<small> pcs</small></strong></div><div className="dashboard-composition-sample"><span>SKU non-sale (Normal)</span><strong>{fmt(sampleNormal)}<small> pcs</small></strong></div></>:<p>Komposisi normal dan non-sale belum terverifikasi.</p>}
                {v&&<><div className="dashboard-comp-detail"><span>Defect <b>{fmt(v.defect_qty)} pcs</b></span><span>Reject <b>{fmt(v.reject_qty)} pcs</b></span></div><p>Total stok tercatat <b>{fmt(v.total_qty)} pcs</b></p></>}
              </section>
            </div>}
            {fatal && <Unavailable error={fatal}/>}

            {!fatal && !data && (
              <Unavailable error={core?.error}/>
            )}

            {data && v && (
              <>
                <div data-dashboard-panel="financial-summary" style={{display:tab === "v8-capital" ? undefined : "none"}} className="space-y-4">
                <section className="grid min-w-0 gap-3 sm:grid-cols-2 xl:grid-cols-4">
                  <KPI accent="teal" icon={Boxes}
                    label="Total Stok"
                    value={fmt(v.total_qty) + " pcs"}
                    hint="Saldo stok tercatat"/>
                  <KPI accent="ocean" icon={Wallet}
                    label="Nilai Persediaan"
                    value={money(v.total_inventory_value_hpp)}
                    hint="HPP seluruh kondisi QC"/>
                  <KPI accent="indigo" icon={ChartNoAxesCombined}
                    label="Potensi Penjualan"
                    value={money(v.potential_sales_value)}
                    hint="Stok siap jual · sample Rp0 dikecualikan"/>
                  <KPI accent="mint" icon={TrendingUp}
                    label="Potensi Laba Kotor"
                    value={money(v.potential_gross_profit)}
                    hint={"Margin: " +
                      pct(v.potential_gross_profit, v.potential_sales_value)}/>
                </section>

                {(!quality || quality.missingHpp > 0 ||
                  quality.missingPrice > 0) && (
                  <p className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
                    Valuasi sementara - {
                      quality
                        ? fmt(priceIssues.length)+" SKU perlu perbaikan harga."
                        : "Kelengkapan harga belum terverifikasi."
                    }{" "}
                    <a href="#v7-master-data"
                      className="font-semibold underline">
                      Lihat detail
                    </a>
                  </p>
                )}

                {sampleNormal !== null && <section className="grid grid-cols-1 gap-3 sm:grid-cols-2"><Metric label="Normal (di luar SKU non-sale)" value={fmt(v.normal_qty-sampleNormal)+" pcs"}/><Metric label="SKU non-sale (Normal)" value={fmt(sampleNormal)+" pcs"}/></section>}
                </div>
                <div data-dashboard-panel="v8-warehouse" style={{display:tab === "v8-warehouse" ? undefined : "none"}}>
                <Panel id="v8-warehouse" title="Kinerja Gudang"
                  subtitle="Saldo per gudang · pilih kuantitas atau nilai HPP.">
                  <div className="mb-3 flex flex-wrap items-center justify-end gap-2">
                    {([
                      ["qty", "Quantity"],
                      ["hpp", "Nilai HPP"]
                    ] as const).map(([key, label]) => (
                      <button type="button" key={key}
                        aria-pressed={qcMode === key}
                        onClick={() => setQcMode(key)}
                        className={
                          "rounded-lg border px-3 py-2 text-xs font-semibold " +
                          (qcMode === key
                            ? "border-indigo-600 bg-indigo-600 text-white"
                            : "bg-white text-slate-600")
                        }>
                        {label}
                      </button>
                    ))}
                  </div>

                  <div className={
                    "grid gap-3 " +
                    (scope === "ALL" ? "xl:grid-cols-2" : "")
                  }>
                    {data.warehouses.filter(w =>
                      scope === "ALL" ||
                      w.warehouse.warehouse_key === scope
                    ).map(w => (
                      <QCChart key={w.warehouse.warehouse_id}
                        row={w}
                        mode={qcMode}
                        all={scope === "ALL"}
                        consolidated={data.total}/>
                    ))}
                  </div>

                  <p className="mt-3 text-xs text-emerald-700">
                    Rekonsiliasi qty dan HPP kedua gudang terhadap total: cocok.
                  </p>
                </Panel>
                </div>

                <div data-dashboard-panel="v8-priorities" style={{display:tab === "v8-priorities" ? undefined : "none"}}>
                <Panel id="v8-priorities" title="Prioritas Operasional"
                  subtitle="Tindakan berdasarkan risiko dan kesiapan data.">

                  <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-6">
                    {[...alerts].sort((a,b)=>
                      Number(b.tone==="text-rose-700")-
                      Number(a.tone==="text-rose-700")
                    ).map((a,i)=>{

                      const meta: {
                        kind:VisualKind;
                        color:string;
                        title:string;
                        value:string;
                      } = a.action==="Lengkapi master data"
                        ? {
                            kind:"database",
                            color:"#be123c",
                            title:"Master Data",
                            value:fmt(priceIssues.length)+" SKU"
                          }
                        : a.action==="Evaluasi QC dan recovery stok"
                        ? {
                            kind:"quality",
                            color:"#b45309",
                            title:"Kondisi Barang (QC)",
                            value:fmt(v.defect_qty+v.reject_qty)+" pcs"
                          }
                        : a.action==="Update Sales Import"
                        ? {
                            kind:"sales",
                            color:"#6554bd",
                            title:"Data Penjualan Terakhir",
                            value:salesAge!==null
                              ? fmt(salesAge)+" hari"
                              : "Tidak fresh"
                          }
                        : a.action==="Lengkapi ETA vendor"
                        ? {
                            kind:"calendar",
                            color:"#7e22ce",
                            title:"Pengiriman Vendor",
                            value:fmt(po?.noEta ?? 0)+" PO"
                          }
                        : a.action==="Follow up vendor"
                        ? {
                            kind:"clock",
                            color:"#be123c",
                            title:"Overdue Delivery",
                            value:fmt(po?.overdue ?? 0)+" PO"
                          }
                        : a.action==="Review hasil estimasi"
                        ? {
                            kind:"alert",
                            color:"#be123c",
                            title:"Risiko Stok",
                            value:fmt(priority.length)+" SKU"
                          }
                        : a.action==="Review pengajuan"
                        ? {
                            kind:"approval",
                            color:"#6554bd",
                            title:"Persetujuan Produksi",
                            value:fmt(po?.pendingApproval ?? 0)
                          }
                        : a.action==="Buka Warehouse Control"
                        ? {
                            kind:"warehouse",
                            color:"#a16207",
                            title:"Kesiapan Gudang",
                            value:operational?.phase || "Belum LIVE"
                          }
                        : {
                            kind:"alert",
                            color:"#b45309",
                            title:"Data Perlu Dicek",
                            value:"Perlu review"
                          };

                      const summary =
                        a.action==="Lengkapi master data"
                          ? "HPP atau harga jual tidak lengkap"
                        : a.action==="Evaluasi QC dan recovery stok"
                          ? "Stok belum siap jual"
                        : a.action==="Update Sales Import"
                          ? "Perbarui sebelum keputusan produksi"
                        : a.action==="Lengkapi ETA vendor"
                          ? "PO belum selesai tanpa estimasi tiba"
                        : a.action==="Buka Warehouse Control"
                          ? "Selesaikan persiapan operasional"
                        : a.text;

                      return (
                        <article key={i}
                          title={a.text}
                          className={
                            "min-w-0 rounded-2xl border p-3 md:p-4 transition-shadow hover:shadow-md "+
                            (alerts.length===4
                              ? "xl:col-span-3"
                              : alerts.length%3===2 &&
                                i>=alerts.length-2
                                ? "xl:col-span-3"
                                : alerts.length%3===1 &&
                                  i===alerts.length-1
                                  ? "xl:col-span-6"
                                  : "xl:col-span-2")
                          }
                          style={{
                            borderColor:meta.color+"20",
                            background:`linear-gradient(135deg,${meta.color}09,#ffffff)`
                          }}>

                          <div className="flex items-center gap-3">
                            <IconBubble
                              kind={meta.kind}
                              color={meta.color}
                            />
                            <div className="min-w-0">
                              <p className="text-sm font-semibold"
                                style={{color:meta.color}}>
                                {meta.title}
                              </p>
                              <p className="text-[10px] uppercase tracking-wide text-slate-500">
                                {a.text.startsWith("GLOBAL") ||
                                  a.action==="Buka Warehouse Control" ||
                                  a.action==="Review hasil estimasi"
                                  ? "Global"
                                  : "Gudang terpilih"}
                              </p>
                            </div>
                          </div>

                          <p className="mt-2 break-words text-2xl font-bold tabular-nums tracking-tight"
                            style={{color:meta.color}}>
                            {meta.value}
                          </p>

                          <p className="mt-1 text-xs text-slate-600">
                            {summary}
                          </p>

                          <div className="mt-3 border-t border-slate-100 pt-2">
                            <VisualLink href={
                              a.action==="Lengkapi master data"
                                ? "#v7-master-data"
                                : a.href
                            }>
                              {a.action}
                            </VisualLink>
                          </div>
                        </article>
                      );
                    })}
                  </div>

                  {alerts.length===0 && (
                    <p className={muted}>
                      {busy
                        ? "Analisis sedang berlangsung."
                        : "Tidak ada alert dari pemeriksaan yang tersedia."}
                    </p>
                  )}

                  {(planning?.error || production?.error ||
                    operations?.error || control?.error) && (
                    <p className="mt-3 text-xs text-amber-800">
                      Sebagian sumber tidak tersedia; alert belum lengkap.
                    </p>
                  )}
                </Panel>
                </div>

                <div data-dashboard-panel="v7-health" style={{display:tab === "v7-health" ? undefined : "none"}}>
                <Panel id="v7-health"
                  title="Kesehatan Persediaan"
                  subtitle="GLOBAL · Analisis stok fashion berdasarkan data penjualan.">

                  {!plan ? (
                    <Unavailable error={planning?.error}/>
                  ) : (
                    <>
                      <div className="mb-4 flex flex-wrap items-center gap-2 text-xs">
                        <span className="rounded-full bg-indigo-50 px-3 py-2 text-indigo-700">
                          Sales: {plan.as_of_date}
                          {salesAge!==null
                            ? " ("+fmt(salesAge)+" hari)" : ""}
                        </span>

                        <span className="rounded-full bg-slate-100 px-3 py-2">
                          Mapping: {
                            maybe(plan.summary.mapped_coverage_percent)===null
                              ? "-"
                              : fmt(required(plan.summary.mapped_coverage_percent))+"%"
                          }
                        </span>

                        <span className={
                          "rounded-full px-3 py-2 font-semibold "+
                          (plan.data_fresh
                            ? "bg-emerald-50 text-emerald-800"
                            : "bg-amber-50 text-amber-800")
                        }>
                          {plan.data_fresh
                            ? "Data fresh menurut engine"
                            : "Data historis"}
                        </span>
                      </div>

                      <div className="grid min-w-0 gap-5 xl:grid-cols-[1.2fr_1fr]">

                        <div className="min-w-0 rounded-2xl border border-slate-100 bg-slate-50/40 p-3">

                          <div className="grid items-center gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">

                            <VisualRing
                              center={fmt(health.length)}
                              label="SKU dianalisis"
                              selected={counts.find(
                                c=>c.key===healthFilter&&c.count>0
                              )?.label}
                              onSelect={label=>{
                                const item=counts.find(
                                  c=>c.label===label
                                );

                                if(item){
                                  setHealthFilter(
                                    healthFilter===item.key
                                      ? "priority"
                                      : item.key
                                  );
                                }
                              }}
                              segments={counts.map(c=>({
                                value:c.count,
                                color:c.color,
                                label:c.label
                              }))}
                            />

                            <div className="space-y-1">
                              {counts.map(c=>(
                                <button
                                  key={c.key}
                                  type="button"
                                  aria-pressed={healthFilter===c.key}
                                  onClick={()=>setHealthFilter(c.key)}
                                  className={
                                    "flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left text-xs transition-colors "+
                                    (healthFilter===c.key
                                      ? "bg-indigo-100 ring-1 ring-indigo-200"
                                      : "hover:bg-white")
                                  }>

                                  <span
                                    className="h-2.5 w-2.5 shrink-0 rounded-full"
                                    style={{background:c.color}}
                                  />

                                  <span className="min-w-0 flex-1">
                                    {c.label}
                                  </span>

                                  <b className="text-right">
                                    {c.key==="nosale" && !noSalesReliable
                                      ? "Belum valid"
                                      : (
                                        <>
                                          {fmt(c.count)}
                                          <span className="ml-1 text-[10px] font-normal text-slate-500">
                                            {health.length
                                              ? fmt(c.count/health.length*100)+"%"
                                              : "-"}
                                          </span>
                                        </>
                                      )}
                                  </b>
                                </button>
                              ))}
                            </div>
                          </div>

                          <p className="mt-3 text-center text-xs text-slate-500">
                            Klik segmen grafik atau kategori untuk melihat SKU terkait.
                          </p>
                        </div>

                        <div className="min-w-0 rounded-2xl border border-slate-200 p-3">

                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div>
                              <h3 className="text-sm font-bold">
                                {healthFilter==="priority"
                                  ? "Prioritas SKU"
                                  : healthFilter==="all" ? "Semua SKU" : counts.find(c=>c.key===healthFilter)?.label}
                              </h3>

                              <p className="text-xs text-slate-500">
                                {fmt(details.length)} SKU dalam pilihan
                              </p>
                            </div>

                            <div className="flex flex-wrap gap-2">
                              <button type="button"
                                aria-pressed={healthFilter==="all"}
                                onClick={()=>setHealthFilter("all")}
                                className="rounded-lg border border-indigo-100 bg-white px-3 py-2 text-xs font-semibold text-indigo-700 focus-visible:ring-2 focus-visible:ring-indigo-500">
                                Semua SKU
                              </button>
                              <button type="button"
                                onClick={()=>setHealthFilter("priority")}
                                className="rounded-lg bg-indigo-50 px-3 py-2 text-xs font-semibold text-indigo-700 focus-visible:ring-2 focus-visible:ring-indigo-500">
                                Reset Prioritas
                              </button>
                            </div>
                          </div>

                          <HealthExplorer
                            key={healthFilter}
                            rows={details}
                            filter={healthFilter}
                            noSalesReliable={noSalesReliable}
                          />
                        </div>
                      </div>

                      <details className="mt-4 rounded-xl bg-slate-50 px-3 py-2">
                        <summary className="cursor-pointer text-xs font-semibold text-slate-600">
                          Metode analisis & keterbatasan
                        </summary>
                        <p className="mt-2 text-xs leading-relaxed text-slate-500">
                          Coverage = stok normal aktual dibagi forecast harian
                          engine V2. Kandidat slow moving memiliki coverage
                          lebih dari 90 hari berdasarkan velocity 30 hari.
                          Kategori bersifat eksklusif. Tanpa penjualan tercatat
                          bukan bukti dead stock dan tidak dapat diverifikasi
                          jika mapping belum lengkap. Incoming PO bukan stok
                          fisik. Referensi lead time 30 hari dan review 7 hari.
                          Belum tersedia atribusi demand per gudang.
                        </p>
                      </details>
                    </>
                  )}
                </Panel>
                </div>

                <div data-dashboard-panel="v8-capital" style={{display:tab === "v8-capital" ? undefined : "none"}}>
                <Panel id="v8-capital" title="Efisiensi Modal"
                  subtitle="Analisis modal persediaan dan potensi peningkatan produktivitas.">

                  <div className="grid gap-3 md:grid-cols-2">

                    <article className="rounded-2xl border border-amber-100 bg-gradient-to-br from-amber-50/70 to-white p-4">
                      <div className="flex items-center gap-3">
                        <IconBubble
                          kind="wallet"
                          color="#b45309"
                        />
                        <div>
                          <h3 className="text-sm font-bold text-amber-900">
                            Modal tertahan di QC
                          </h3>
                          <p className="text-xs text-slate-500">
                            Gudang terpilih
                          </p>
                        </div>
                      </div>

                      <CapitalGauge
                        value={v.defect_inventory_value_hpp+v.reject_inventory_value_hpp}
                        total={v.total_inventory_value_hpp}
                      />

                      <p className="text-center text-xl font-bold text-amber-800">
                        {money(v.defect_inventory_value_hpp+v.reject_inventory_value_hpp)}
                      </p>

                      <p className="mt-1 text-center text-xs text-slate-500">
                        HPP tercatat pada stok defect dan reject
                      </p>
                    </article>

                    <article className="rounded-2xl border border-wms-indigo/20 bg-gradient-to-br from-wms-cloud to-white p-4">

                      <div className="flex items-center gap-3">
                        <IconBubble
                          kind="clock"
                          color="#6366f1"
                        />
                        <div>
                          <h3 className="text-sm font-bold text-wms-ocean">
                            Produktivitas Modal
                          </h3>
                          <p className="text-xs text-slate-500">
                            Global · kandidat lambat / tanpa penjualan
                          </p>
                        </div>
                      </div>

                      <AssetArt/>

                      <p className="text-center text-xl font-bold text-wms-indigo">
                        {plan && candidateCapital!==null
                          ? money(candidateCapital)
                          : "Belum tersedia"}
                      </p>

                      <p className="mt-1 text-center text-xs text-slate-500">
                        {plan && !plan.data_fresh
                          ? "Estimasi berdasarkan data sales historis"
                          : "Estimasi HPP kandidat stok kurang produktif"}
                      </p>

                    </article>
                  </div>

                  <p className="mt-3 text-xs text-slate-500">
                    Menggunakan HPP master tercatat. Bukan kerugian
                    terealisasi; kelengkapan master dan data sales
                    memengaruhi hasil.
                  </p>
                </Panel>
                </div>

                <div data-dashboard-panel="v81-trend" style={{display:tab === "v81-trend" ? undefined : "none"}}>
                <MovementTrend db={db} refreshKey={refreshKey}/>
                </div>
                <div data-dashboard-panel="v8-incoming" style={{display:tab === "v8-incoming" ? undefined : "none"}}>
                <Panel id="v8-incoming" title="Produksi & Barang Masuk"
                  subtitle="GLOBAL · Pantau PO final dan kesiapan pengiriman.">

                  {!po ? (
                    <Unavailable error={production?.error}/>
                  ) : (
                    <>
                      <div className="flex min-w-0 flex-wrap items-center justify-between gap-3 rounded-2xl border border-wms-indigo/20 bg-gradient-to-br from-wms-cloud to-white p-4 md:p-5">

                        <div className="min-w-0 flex-1">
                          <p                           className="text-xs font-semibold uppercase tracking-wide text-wms-indigo">
                            PO Final Akan Datang
                          </p>

                          <p className="mt-2 break-words text-3xl font-bold text-wms-ocean md:text-4xl">
                            {fmt(po.incoming)} <span className="text-base">pcs</span>
                          </p>

                          <p className="mt-2 text-xs text-slate-600">
                            PO final · barang belum diterima
                          </p>

                          <div className="mt-3">
                            <VisualLink href="/production-planning/orders/">
                              Lihat Purchase Order
                            </VisualLink>
                          </div>
                        </div>

                        <IncomingArt/>
                      </div>

                      <div className="mt-3 grid gap-3 sm:grid-cols-3">

                        <VisualStat
                          label="Terlambat (ETA tersedia)"
                          value={fmt(po.overdue)+" PO"}
                          kind="clock"
                          color={po.overdue>0
                            ? "#be123c" : "#0d9488"}
                        />

                        <VisualStat
                          label="Belum selesai tanpa ETA"
                          value={fmt(po.noEta)+" PO"}
                          kind="calendar"
                          color="#b45309"
                        />

                        <VisualStat
                          label="Menunggu persetujuan"
                          value={fmt(po.pendingApproval)}
                          kind="approval"
                          color="#6554bd"
                        />

                      </div>
                    </>
                  )}

                  <details className="mt-3 rounded-xl bg-slate-50 px-3 py-2">
                    <summary className="cursor-pointer text-xs font-semibold text-slate-600">
                      Ketentuan perhitungan
                    </summary>
                    <p className="mt-2 text-xs text-slate-500">
                      PO draf tidak dihitung. ETA line diprioritaskan
                      atas ETA header. Incoming bukan saldo aktual.
                      PO tanpa ETA belum dapat dinilai keterlambatannya.
                    </p>
                  </details>
                </Panel>
                </div>

                <div data-dashboard-panel="v7-master-data" style={{display:tab === "v7-master-data" ? undefined : "none"}}>
                <Panel id="v7-master-data"
                  title="Kualitas Data Master"
                  subtitle="Kelengkapan HPP dan harga jual SKU berstok pada gudang terpilih.">

                  {!quality ? (
                    <Unavailable error={data.prices.error}/>
                  ) : (
                    <>
                      {officialZeroSampleQty !== null && <div className="mb-3 grid gap-2 sm:grid-cols-3"><Metric label="Sampel resmi Rp0 (valid)" value={fmt(officialZeroSampleQty)+" pcs"}/><Metric label="HPP belum lengkap" value={fmt(incompleteHppQty)+" pcs"}/><Metric label="SKU bermasalah HPP" value={fmt(quality.missingHpp)}/></div>}
                      <div className="grid items-center gap-4 lg:grid-cols-[260px_minmax(0,1fr)]">

                        {(()=>{
                          const totalSku=(stockRows??[])
                            .filter(s=>s.total_qty>0).length;

                          const problem=priceIssues.length;

                          const complete=Math.max(
                            0,totalSku-problem
                          );

                          const groups=[
                            {
                              label:"Lolos pemeriksaan harga",
                              color:"#0d9488",
                              value:complete
                            },
                            {
                              label:"HPP saja bermasalah",
                              color:"#e5a12b",
                              value:priceIssues.filter(
                                s=>s.missingHpp&&!s.missingPrice
                              ).length
                            },
                            {
                              label:"Harga jual saja bermasalah",
                              color:"#647bce",
                              value:priceIssues.filter(
                                s=>!s.missingHpp&&s.missingPrice
                              ).length
                            },
                            {
                              label:"HPP dan harga jual bermasalah",
                              color:"#df5271",
                              value:priceIssues.filter(
                                s=>s.missingHpp&&s.missingPrice
                              ).length
                            }
                          ];

                          return (
                            <>
                              <div className="rounded-2xl bg-slate-50/60 p-2">

                                <VisualRing
                                  center={pct(complete,totalSku)}
                                  label="Lolos cek harga"
                                  segments={groups}
                                />

                                <p className="text-center text-xs text-slate-500">
                                  {totalSku>0
                                    ? fmt(totalSku)+" SKU berstok"
                                    : "Tidak ada SKU berstok"}
                                </p>
                              </div>

                              <div className="min-w-0 space-y-3">

                                <div className="grid grid-cols-2 gap-2">
                                  <div className="rounded-xl bg-emerald-50 p-3">
                                    <p className="text-xs text-emerald-800">
                                      Lolos pemeriksaan
                                    </p>
                                    <p className="mt-1 text-2xl font-bold text-emerald-800">
                                      {fmt(complete)}
                                    </p>
                                  </div>

                                  <div className="rounded-xl bg-rose-50 p-3">
                                    <p className="text-xs text-rose-700">
                                      Perlu perbaikan
                                    </p>
                                    <p className="mt-1 text-2xl font-bold text-rose-700">
                                      {fmt(problem)}
                                    </p>
                                  </div>
                                </div>

                                {groups.filter(
                                  s=>s.value>0
                                ).map(s=>(
                                  <div key={s.label}>

                                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                                      <span className="flex items-center gap-2">

                                        <span
                                          className="h-2.5 w-2.5 rounded-full"
                                          style={{background:s.color}}
                                        />

                                        {s.label}

                                      </span>

                                      <b>
                                        {fmt(s.value)} SKU
                                        <span className="ml-2 font-normal text-slate-500">
                                          {pct(s.value,totalSku)}
                                        </span>
                                      </b>
                                    </div>

                                    <div className="mt-2 h-2 overflow-hidden rounded-full bg-slate-100">
                                      <div
                                        className="h-full rounded-full"
                                        style={{
                                          background:s.color,
                                          width:totalSku
                                            ? `${s.value/totalSku*100}%`
                                            : "0%"
                                        }}
                                      />
                                    </div>

                                  </div>
                                ))}

                                <p className="text-xs text-slate-500">
                                  Setiap SKU dihitung satu kali.
                                  HPP diperiksa untuk seluruh stok;
                                  harga jual diperiksa untuk stok normal. Sample resmi dengan HPP dan harga Rp0 bukan kesalahan harga.
                                </p>
                              </div>
                            </>
                          );
                        })()}

                      </div>

{priceIssues.length>0 && (
                        <details className="mt-4 rounded-xl border border-indigo-100 bg-indigo-50/30 p-3">
                          <summary className="cursor-pointer text-sm font-semibold text-indigo-700">
                            Lihat daftar SKU yang perlu diperbaiki
                          </summary>

                          <div className="mt-3 max-h-[420px] overflow-auto rounded-lg bg-white">
                            <table className="w-full min-w-[550px] text-left text-xs">
                              <thead className="sticky top-0 bg-slate-100">
                                <tr>
                                  <th className="p-3">SKU / Produk</th>
                                  <th className="p-3 text-right">Stok</th>
                                  <th className="p-3">Masalah</th>
                                </tr>
                              </thead>
                              <tbody>
                                {priceIssues.map(item=>(
                                  <tr key={item.variant_id}
                                    className="border-b border-slate-100">
                                    <td className="p-3">
                                      <Link
                                        href={"/inventory/?q="+encodeURIComponent(item.sku)}
                                        className="font-semibold text-indigo-700">
                                        {item.sku}
                                      </Link>
                                      <p className="mt-1 text-slate-500">
                                        {item.product_name}
                                      </p>
                                    </td>

                                    <td className="p-3 text-right font-semibold">
                                      {fmt(item.total_qty)} pcs
                                    </td>

                                    <td className="p-3 text-amber-800">
                                      {[
                                        item.missingHpp ? "HPP" : "",
                                        item.missingPrice ? "Harga jual" : ""
                                      ].filter(Boolean).join(" + ")}
                                    </td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        </details>
                      )}
                    </>
                  )}

                  <div className="mt-4">
                    <VisualLink href="/products/">
                      Perbaiki Master Produk dan SKU
                    </VisualLink>
                  </div>
                </Panel>
                </div>

                <div data-dashboard-panel="readiness" style={{display:tab === "v7-master-data" ? undefined : "none"}}>
                <details className="rounded-xl border border-slate-200 bg-white p-3"><summary className="cursor-pointer font-semibold text-sm">Kesiapan data analisis lanjutan</summary>
                <Panel title="Kesiapan Data"
                  subtitle="Kesiapan fitur analisis lanjutan.">

                  <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
                    {([
                      {
                        title:"Tren Saldo Persediaan",
                        kind:"sales",
                        desc:"Memerlukan saldo harian atau rekonstruksi riwayat mutasi yang lengkap dan terverifikasi sejak stok awal."
                      },
                      {
                        title:"Umur Stok",
                        kind:"calendar",
                        desc:"Memerlukan tanggal penerimaan dan saldo setiap lot."
                      },
                      {
                        title:"Perputaran Persediaan",
                        kind:"sales",
                        desc:"Memerlukan HPP penjualan dan rata-rata nilai persediaan historis."
                      },
                      {
                        title:"Permintaan per Gudang",
                        kind:"warehouse",
                        desc:"Memerlukan atribusi penjualan per gudang yang valid."
                      }
                    ] as const).map(item=>(
                      <details key={item.title}
                        className="rounded-xl border border-slate-100 bg-slate-50/60 p-3">

                        <summary className="cursor-pointer list-none">
                          <div className="flex items-center gap-3">
                            <IconBubble
                              kind={item.kind}
                              color="#64748b"
                              size={40}
                            />
                            <div className="min-w-0">
                              <p className="text-sm font-semibold">
                                {item.title}
                              </p>
                              <p className="text-xs text-amber-700">
                                Belum tersedia
                              </p>
                            </div>
                          </div>
                        </summary>

                        <p className="mt-3 text-xs text-slate-600">
                          {item.desc}
                        </p>

                      </details>
                    ))}
                  </div>

                  <details className="mt-3 text-xs text-slate-500">
                    <summary className="cursor-pointer">
                      Keterbatasan analisis
                    </summary>
                    <p className="mt-2">
                      Tanggal import opening bukan usia stok.
                      Demand global tidak dibagi secara asumsi ke Store.
                    </p>
                  </details>
                </Panel>

                </details>
                </div>
                <details className="pb-4 text-xs text-slate-500"><summary className="cursor-pointer font-medium text-teal-700">Info cakupan dashboard</summary><p className="mt-2">Filter gudang berlaku untuk stok, nilai persediaan, QC, dan data master. Perencanaan, pesanan masuk, dan aktivitas yang mencakup seluruh gudang diberi keterangan tersendiri.</p></details>
              </>
            )}
          </div>
        </main>
      </div>
    </div>
  );
}

export default function Home() {
  const router = useRouter();
  const db = useMemo(() => createClient(), []);
  const [role, setRole] = useState<string | null>(null);
  const [displayName, setDisplayName] = useState("Tim WMS");
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;

    async function check() {
      try {
        const auth = await db.auth.getUser();

        /* HIPRIMA V8.2.2 LOGIN */
      if (
        auth.error &&
        (
          auth.error.name === "AuthSessionMissingError" ||
          auth.error.message === "Auth session missing!" ||
          ("code" in auth.error &&
            (
              auth.error.code === "session_not_found" ||
              auth.error.code === "refresh_token_not_found"
            )
          )
        )
      ) {
        router.replace("/login");
        return;
      }
      if (auth.error) throw auth.error;

        if (!auth.data.user) {
          router.replace("/login");
          return;
        }

        const profile = read<{
          full_name: string | null;
          role: string;
          is_active: boolean;
        }>(
          await db.from("profiles")
            .select("full_name,role,is_active")
            .eq("id", auth.data.user.id)
            .single()
        );

        if (!active) return;

        if (!profile.is_active) {
          await db.auth.signOut();
          router.replace("/login");
          return;
        }

        if(profile.role==="finance"){router.replace("/finance/");return;}
        setRole(profile.role);
        setDisplayName(
          profile.full_name?.trim() ||
          auth.data.user.email?.split("@")[0] ||
          "Tim WMS",
        );
      } catch (e) {
        if (active) setError(message(e));
      }
    }

    void check();

    return () => { active = false; };
  }, [db, router]);

  if (error || role === null) {
    return (
      <div className="p-6 text-sm text-slate-600">
        {error || "Memuat dashboard..."}
        {error && (
          <button type="button"
            onClick={() => window.location.reload()}
            className="mt-3 block rounded-lg border px-4 py-2">
            Coba lagi
          </button>
        )}
      </div>
    );
  }

  return ["owner", "admin"].includes(role)
    ? <ExecutiveDashboard displayName={displayName} role={role}/>
    : <DashboardLegacy displayName={displayName} role={role}/>;
}
