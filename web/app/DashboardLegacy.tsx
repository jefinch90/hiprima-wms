"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import {
  AlertTriangle,
  BadgeCheck,
  RefreshCw,
  ShieldCheck,
} from "lucide-react";
import Sidebar from "@/components/Sidebar";
import {
  WmsDailyFocus,
  WmsGreeting,
  WmsQuickAccess,
} from "@/components/wms/DesignSystem";
import { createClient } from "@/utils/supabase/client";

type ValuationSummary = {
  normal_qty: number | string | null;
  defect_qty: number | string | null;
  reject_qty: number | string | null;
  total_qty: number | string | null;

  normal_inventory_value_hpp: number | string | null;
  defect_inventory_value_hpp: number | string | null;
  reject_inventory_value_hpp: number | string | null;
  total_inventory_value_hpp: number | string | null;

  potential_sales_value: number | string | null;
  potential_gross_profit: number | string | null;
  margin_pct: number | string | null;
};

export default function Home({
  displayName,
  role,
}: {
  displayName: string;
  role: string;
}) {
  const router = useRouter();
  const [supabase] = useState(() => createClient());

  const [loading, setLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState("");
  const [runtimePhase, setRuntimePhase] = useState<string | null | undefined>(undefined);

  // Independent read-only status: failure never blocks the existing stock dashboard.
  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const { data: { user } } = await supabase.auth.getUser();
        if (!user) { if (active) setRuntimePhase(null); return; }
        const { data, error } = await supabase.rpc("wms_control_state");
        const phase = (data as { phase?: unknown } | null)?.phase;
        if (active) setRuntimePhase(!error && typeof phase === "string" &&
          ["PREPARATION", "IMPORTING", "READY", "LIVE"].includes(phase) ? phase : null);
      } catch {
        if (active) setRuntimePhase(null);
      }
    })();
    return () => { active = false; };
  }, [supabase]);

  const [productsCount, setProductsCount] = useState(0);
  const [variantsCount, setVariantsCount] = useState(0);
  const [warehousesCount, setWarehousesCount] = useState(0);
  const [stockAreasCount, setStockAreasCount] = useState(0);

  const [normalStock, setNormalStock] = useState(0);
  const [defectStock, setDefectStock] = useState(0);
  const [rejectStock, setRejectStock] = useState(0);

  const [valuation, setValuation] =
    useState<ValuationSummary | null>(null);

  const loadDashboard = useCallback(async () => {
    const {
      data: { user },
    } = await supabase.auth.getUser();

    if (!user) {
      router.replace("/login");
      return;
    }

    const [
      valuationResult,
      productsResult,
      variantsResult,
      warehousesResult,
      stockAreasResult,
    ] = await Promise.all([
      supabase.rpc("wms_valuation_by_warehouse", { p_warehouse_id: null }),

      supabase
        .from("products")
        .select("id", {
          count: "exact",
          head: true,
        }),

      supabase
        .from("product_variants")
        .select("id", {
          count: "exact",
          head: true,
        }),

      supabase
        .from("warehouses")
        .select("id", {
          count: "exact",
          head: true,
        }),

      supabase
        .from("stock_areas")
        .select("id", {
          count: "exact",
          head: true,
        }),
    ]);

    if (valuationResult.error) {
      setErrorMessage(
        `Valuation error: ${valuationResult.error.message}`
      );
      setLoading(false);
      return;
    }

    if (productsResult.error) {
      setErrorMessage(
        `Products error: ${productsResult.error.message}`
      );
      setLoading(false);
      return;
    }

    if (variantsResult.error) {
      setErrorMessage(
        `Variants error: ${variantsResult.error.message}`
      );
      setLoading(false);
      return;
    }

    if (warehousesResult.error) {
      setErrorMessage(
        `Warehouse error: ${warehousesResult.error.message}`
      );
      setLoading(false);
      return;
    }

    if (stockAreasResult.error) {
      setErrorMessage(
        `Stock area master error: ${stockAreasResult.error.message}`
      );
      setLoading(false);
      return;
    }

    const summaryRows =
      (valuationResult.data ?? []) as ValuationSummary[];

    const summary = summaryRows[0];

    if (!summary) {
      setErrorMessage("Ringkasan inventory tidak tersedia.");
      setLoading(false);
      return;
    }

    const normal = Number(summary.normal_qty ?? 0);
    const defect = Number(summary.defect_qty ?? 0);
    const reject = Number(summary.reject_qty ?? 0);
    const total = Number(summary.total_qty ?? 0);

    if (
      ![normal, defect, reject, total].every(
        n => Number.isSafeInteger(n) && n >= 0
      ) ||
      normal + defect + reject !== total
    ) {
      setErrorMessage("Rekonsiliasi jumlah inventory tidak sesuai.");
      setLoading(false);
      return;
    }

    setValuation(summary);
    setNormalStock(normal);
    setDefectStock(defect);
    setRejectStock(reject);

    setProductsCount(
      Number(productsResult.count ?? 0)
    );

    setVariantsCount(
      Number(variantsResult.count ?? 0)
    );

    setWarehousesCount(
      Number(warehousesResult.count ?? 0)
    );

    setStockAreasCount(
      Number(stockAreasResult.count ?? 0)
    );

    setLoading(false);
  }, [router, supabase]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void loadDashboard();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [loadDashboard]);

  const totalStock =
    normalStock +
    defectStock +
    rejectStock;

  const formatNumber = (
    value: number | string | null | undefined
  ) =>
    Number(value ?? 0).toLocaleString("id-ID");

  const formatRupiah = (
    value: number | string | null | undefined
  ) =>
    `Rp ${Number(value ?? 0).toLocaleString("id-ID")}`;

  const formatPercent = (
    value: number | string | null | undefined
  ) => {
    if (
      value === null ||
      value === undefined
    ) {
      return "-";
    }

    return `${Number(value).toLocaleString(
      "id-ID",
      {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      }
    )}%`;
  };

  const totalInventoryValue =
    Number(
      valuation?.total_inventory_value_hpp ?? 0
    );

  const normalInventoryValue =
    Number(
      valuation?.normal_inventory_value_hpp ?? 0
    );

  const defectInventoryValue =
    Number(
      valuation?.defect_inventory_value_hpp ?? 0
    );

  const rejectInventoryValue =
    Number(
      valuation?.reject_inventory_value_hpp ?? 0
    );

  const potentialSales =
    Number(
      valuation?.potential_sales_value ?? 0
    );

  const potentialGrossProfit =
    Number(
      valuation?.potential_gross_profit ?? 0
    );

  const margin =
    valuation?.margin_pct == null
      ? null
      : Number(valuation.margin_pct);

  return (
    <div className="min-h-screen w-full max-w-full overflow-x-hidden bg-slate-50 text-slate-900">
      <div className="flex min-h-screen w-full max-w-full">

        <Sidebar />

        <main className="min-w-0 max-w-full flex-1 overflow-x-hidden p-6 md:p-10">
          <div className="mx-auto w-full min-w-0 max-w-[1400px]">

            {/* Owner-style header; all content and navigation below remain role scoped. */}
            <header
              data-hp-dashboard-harmonized="true"
              className="relative isolate mb-6 min-w-0 overflow-hidden rounded-2xl p-5 text-white shadow-sm md:p-6"
              style={{ background: "linear-gradient(110deg,#15323d 0%,#10555b 58%,#087078 100%)" }}
            >
              <div aria-hidden="true" className="pointer-events-none absolute -right-12 -top-20 -z-10 h-56 w-56 rounded-full bg-white/10" />
              <div aria-hidden="true" className="pointer-events-none absolute -right-5 -top-12 -z-10 h-36 w-36 rounded-full bg-white/10" />
              <div className="flex min-w-0 flex-wrap items-start justify-between gap-4">
                <div className="min-w-0 flex-1 basis-[260px]">
                  <p className="text-xs font-semibold uppercase tracking-widest !text-white">PT Prima Berkah Mulia</p>
                  <h1 className="mt-1 break-words text-2xl font-bold tracking-tight !text-white md:text-3xl [&_span]:!text-white [&_svg]:!text-amber-200">
                    <WmsGreeting name={displayName} />
                  </h1>
                  <p className="mt-2 text-sm !text-white">Ringkasan stok dan aktivitas gudang.</p>
                </div>
                <div className="flex max-w-full flex-wrap items-center gap-2">
                  <span role="status" className={"inline-flex max-w-full items-center gap-2 rounded-full px-3 py-2 text-xs font-semibold " +
                    (runtimePhase === "LIVE" ? "bg-emerald-100 !text-emerald-900" :
                      runtimePhase ? "bg-amber-200 !text-slate-900" : "bg-white/15 !text-white")}>
                    <ShieldCheck className="h-4 w-4 shrink-0" aria-hidden="true" />
                    {runtimePhase === undefined ? "Memuat status" : runtimePhase ?? "Status tidak tersedia"}
                  </span>
                  <button type="button" onClick={() => window.location.reload()}
                    className="inline-flex shrink-0 items-center gap-2 rounded-xl bg-white px-4 py-2.5 text-sm font-semibold !text-slate-900 hover:bg-slate-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white">
                    <RefreshCw className="h-4 w-4" aria-hidden="true" /> Muat ulang
                  </button>
                </div>
              </div>
            </header>

            {/* ERROR */}
            {errorMessage && (
              <div className="mb-6 rounded-2xl border border-red-200 bg-red-50 p-5 text-sm text-red-800">
                {errorMessage}
              </div>
            )}

            {!loading && !errorMessage && (
              <div className="mb-6 grid min-w-0 grid-cols-1 gap-4">
                <WmsDailyFocus
                  icon={
                    defectStock + rejectStock > 0
                      ? AlertTriangle
                      : BadgeCheck
                  }
                  title={
                    defectStock + rejectStock > 0
                      ? `Tinjau ${formatNumber(defectStock + rejectStock)} pcs stok non-normal`
                      : "Tidak ada stok non-normal yang tercatat"
                  }
                  description={
                    defectStock + rejectStock > 0
                      ? "Jumlah ini berasal dari stok berstatus Defect dan Reject."
                      : "Ringkasan stok saat ini tidak mencatat Defect atau Reject."
                  }
                  href={defectStock + rejectStock > 0 ? "/inventory/" : undefined}
                  actionLabel={
                    defectStock + rejectStock > 0
                      ? "Buka persediaan"
                      : undefined
                  }
                />
                <WmsQuickAccess role={role} />
              </div>
            )}

            {/* STOCK SUMMARY */}
            <section className="mb-8 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">

              <div data-hp-kpi="total" className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
                <p data-hp-kpi-label="" className="text-sm font-medium text-slate-500">
                  Total Persediaan
                </p>

                <p className="mt-3 text-3xl font-bold">
                  {formatNumber(totalStock)}
                </p>

                <p className="mt-2 text-xs text-slate-400">
                  Normal + Defect + Reject
                </p>
              </div>

              <div data-hp-kpi="normal" className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
                <p data-hp-kpi-label="" className="text-sm font-medium text-slate-500">
                  Normal
                </p>

                <p className="mt-3 text-3xl font-bold">
                  {formatNumber(normalStock)}
                </p>

                <p className="mt-2 text-xs text-slate-400">
                  Siap jual
                </p>
              </div>

              <div data-hp-kpi="defect" className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
                <p data-hp-kpi-label="" className="text-sm font-medium text-slate-500">
                  Defect
                </p>

                <p className="mt-3 text-3xl font-bold">
                  {formatNumber(defectStock)}
                </p>

                <p className="mt-2 text-xs text-slate-400">
                  Perlu diperiksa
                </p>
              </div>

              <div data-hp-kpi="reject" className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
                <p data-hp-kpi-label="" className="text-sm font-medium text-slate-500">
                  Reject
                </p>

                <p className="mt-3 text-3xl font-bold">
                  {formatNumber(rejectStock)}
                </p>

                <p className="mt-2 text-xs text-slate-400">
                  Stok ditolak
                </p>
              </div>

            </section>
            {/* HIPRIMA V3 STOCK QUALITY CHART */}
            {!loading && !errorMessage && (
              <section className="hp-stock-quality mb-8">
                <div className="hp-quality-heading">
                  <div>
                    <p className="hp-eyebrow">
                      KESEHATAN PERSEDIAAN
                    </p>
                    <h2>Komposisi Kualitas Stok</h2>
                    <p>
                      Distribusi stok berdasarkan kondisi QC
                    </p>
                  </div>
                  <span className="hp-live-chip">
                    Inventori saat ini
                  </span>
                </div>

                <div className="hp-quality-body">
                  <div
                    className="hp-quality-donut"
                    role="img"
                    aria-label={
                      "Komposisi stok: Normal "+
                      formatNumber(normalStock)+
                      ", Defect "+
                      formatNumber(defectStock)+
                      ", Reject "+
                      formatNumber(rejectStock)
                    }
                    style={{
                      background: totalStock > 0
                        ? "conic-gradient(#0d9488 0% "+
                          (normalStock/totalStock*100)+
                          "%, #f59e0b "+
                          (normalStock/totalStock*100)+
                          "% "+
                          ((normalStock+defectStock)/
                            totalStock*100)+
                          "%, #dc4664 "+
                          ((normalStock+defectStock)/
                            totalStock*100)+
                          "% 100%)"
                        : "#e5e7eb"
                    }}
                  >
                    <div className="hp-donut-center">
                      <strong>
                        {totalStock > 0
                          ? (normalStock/totalStock*100)
                            .toLocaleString("id-ID",{
                              maximumFractionDigits:1
                            })+"%"
                          : "-"}
                      </strong>
                      <span>Stok normal</span>
                    </div>
                  </div>

                  <div className="hp-quality-legend">
                    {[
                      {
                        label:"Normal",
                        value:normalStock,
                        color:"#0d9488"
                      },
                      {
                        label:"Defect",
                        value:defectStock,
                        color:"#f59e0b"
                      },
                      {
                        label:"Reject",
                        value:rejectStock,
                        color:"#dc4664"
                      }
                    ].map(item=>(
                      <div
                        key={item.label}
                        className="hp-quality-row"
                      >
                        <span
                          className="hp-quality-dot"
                          style={{
                            backgroundColor:item.color
                          }}
                        />
                        <div className="hp-quality-name">
                          <strong>{item.label}</strong>
                          <small>
                            {totalStock > 0
                              ? (item.value/totalStock*100)
                                .toLocaleString("id-ID",{
                                  maximumFractionDigits:2
                                })+"%"
                              : "0%"}
                          </small>
                        </div>
                        <strong>
                          {formatNumber(item.value)} pcs
                        </strong>
                      </div>
                    ))}
                  </div>
                </div>
              </section>
            )}


            {/* WAREHOUSE SUMMARY */}
            <section className="mb-8">

              <div className="mb-4">
                <h2 className="text-xl font-semibold">
                  Ringkasan Gudang
                </h2>
              </div>

              <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">

                <div data-hp-kpi="products" className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
                  <p data-hp-kpi-label="" className="text-sm font-medium text-slate-500">
                    Produk
                  </p>

                  <p className="mt-3 text-3xl font-bold">
                    {formatNumber(productsCount)}
                  </p>
                </div>

                <div data-hp-kpi="sku" className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
                  <p data-hp-kpi-label="" className="text-sm font-medium text-slate-500">
                    SKU / Variants
                  </p>

                  <p className="mt-3 text-3xl font-bold">
                    {formatNumber(variantsCount)}
                  </p>
                </div>

                <div data-hp-kpi="warehouse" className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
                  <p data-hp-kpi-label="" className="text-sm font-medium text-slate-500">
                    Gudang
                  </p>

                  <p className="mt-3 text-3xl font-bold">
                    {formatNumber(warehousesCount)}
                  </p>
                </div>

                <div data-hp-kpi="areas" className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
                  <p data-hp-kpi-label="" className="text-sm font-medium text-slate-500">
                    Area Stok
                  </p>

                  <p className="mt-3 text-3xl font-bold">
                    {formatNumber(stockAreasCount)}
                  </p>
                </div>

              </div>
            </section>

            {/* INVENTORY VALUATION */}
            <section className="mb-8">

              <div className="mb-4">
                <h2 className="text-xl font-semibold">
                  Valuasi Persediaan
                </h2>

                <p className="mt-1 text-sm text-slate-500">
                  Nilai stok berdasarkan HPP • Normal + Defect + Reject
                </p>
              </div>

              <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">

                <div data-hp-kpi="value" className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
                  <p data-hp-kpi-label="" className="text-sm font-medium text-slate-500">
                    Inventory Value (HPP)
                  </p>

                  <p className="mt-3 text-2xl font-bold">
                    {formatRupiah(totalInventoryValue)}
                  </p>

                  <p className="mt-2 text-xs text-slate-400">
                    Semua status stok
                  </p>
                </div>

                <div data-hp-kpi="normal" className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
                  <p data-hp-kpi-label="" className="text-sm font-medium text-slate-500">
                    Nilai HPP Normal
                  </p>

                  <p className="mt-3 text-2xl font-bold">
                    {formatRupiah(normalInventoryValue)}
                  </p>

                  <p className="mt-2 text-xs text-slate-400">
                    Normal stock
                  </p>
                </div>

                <div data-hp-kpi="defect" className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
                  <p data-hp-kpi-label="" className="text-sm font-medium text-slate-500">
                    Nilai HPP Defect
                  </p>

                  <p className="mt-3 text-2xl font-bold">
                    {formatRupiah(defectInventoryValue)}
                  </p>

                  <p className="mt-2 text-xs text-slate-400">
                    Tetap dihitung sebagai nilai stok
                  </p>
                </div>

                <div data-hp-kpi="reject" className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
                  <p data-hp-kpi-label="" className="text-sm font-medium text-slate-500">
                    Nilai HPP Reject
                  </p>

                  <p className="mt-3 text-2xl font-bold">
                    {formatRupiah(rejectInventoryValue)}
                  </p>

                  <p className="mt-2 text-xs text-slate-400">
                    Tetap dihitung sebagai nilai stok
                  </p>
                </div>

              </div>
            </section>

            {/* POTENTIAL SALES & PROFIT */}
            <section className="mb-8">

              <div className="mb-4">
                <h2 className="text-xl font-semibold">
                  Potential Sales & Profit
                </h2>

                <p className="mt-1 text-sm text-slate-500">
                  Hanya berdasarkan stok NORMAL
                </p>
              </div>

              <div className="grid gap-4 sm:grid-cols-3">

                <div data-hp-kpi="sales" className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
                  <p data-hp-kpi-label="" className="text-sm font-medium text-slate-500">
                    Potential Sales Value
                  </p>

                  <p className="mt-3 text-2xl font-bold">
                    {formatRupiah(potentialSales)}
                  </p>

                  <p className="mt-2 text-xs text-slate-400">
                    Normal × Harga Jual
                  </p>
                </div>

                <div data-hp-kpi="profit" className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
                  <p data-hp-kpi-label="" className="text-sm font-medium text-slate-500">
                    Potential Gross Profit
                  </p>

                  <p className="mt-3 text-2xl font-bold">
                    {formatRupiah(potentialGrossProfit)}
                  </p>

                  <p className="mt-2 text-xs text-slate-400">
                    Normal × (Harga Jual − HPP)
                  </p>
                </div>

                <div data-hp-kpi="margin" className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
                  <p data-hp-kpi-label="" className="text-sm font-medium text-slate-500">
                    Margin
                  </p>

                  <p className="mt-3 text-2xl font-bold">
                    {formatPercent(margin)}
                  </p>

                  <p className="mt-2 text-xs text-slate-400">
                    Gross Profit ÷ Potential Sales
                  </p>
                </div>

              </div>
            </section>

            {/* STOCK BY AREA */}
            <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">

              <div className="border-b border-slate-200 p-6">
                <h2 className="text-xl font-semibold">
                  Stock by Area
                </h2>

                <p className="mt-1 text-sm text-slate-500">
                  Ringkasan stok seluruh gudang berdasarkan area inventory
                </p>
              </div>

              <div className="w-full max-w-full overflow-x-auto">

                <table className="w-full min-w-[650px] text-left text-sm">

                  <thead className="bg-slate-50 text-slate-500">
                    <tr>
                      <th className="px-6 py-4 font-semibold">
                        Area
                      </th>

                      <th className="px-6 py-4 font-semibold">
                        Description
                      </th>

                      <th className="px-6 py-4 text-right font-semibold">
                        Quantity
                      </th>
                    </tr>
                  </thead>

                  <tbody className="divide-y divide-slate-100">

                    <tr>
                      <td className="px-6 py-5 font-semibold">
                        NORMAL
                      </td>

                      <td className="px-6 py-5 text-slate-600">
                        Area Stok Normal / Siap Jual
                      </td>

                      <td className="px-6 py-5 text-right font-semibold">
                        {formatNumber(normalStock)}
                      </td>
                    </tr>

                    <tr>
                      <td className="px-6 py-5 font-semibold">
                        DEFECT
                      </td>

                      <td className="px-6 py-5 text-slate-600">
                        Area Stok Defect
                      </td>

                      <td className="px-6 py-5 text-right font-semibold">
                        {formatNumber(defectStock)}
                      </td>
                    </tr>

                    <tr>
                      <td className="px-6 py-5 font-semibold">
                        REJECT
                      </td>

                      <td className="px-6 py-5 text-slate-600">
                        Area Stok Reject
                      </td>

                      <td className="px-6 py-5 text-right font-semibold">
                        {formatNumber(rejectStock)}
                      </td>
                    </tr>

                  </tbody>

                </table>
              </div>
            </section>

            {loading && (
              <div className="mt-4 text-center text-sm text-slate-400">
                Loading dashboard...
              </div>
            )}

          </div>
        </main>
      </div>
    </div>
  );
}