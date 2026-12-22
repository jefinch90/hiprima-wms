"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  useCallback,
  useEffect,
  useMemo,
  useState,
} from "react";
import {
  CalendarCheck2,
  ClipboardCheck,
  RefreshCw,
} from "lucide-react";
import Sidebar from "@/components/Sidebar";
import { createClient } from "@/utils/supabase/client";
import {
  WmsEmptyState,
  WmsErrorState,
  WmsLoadingState,
  WmsPageHeader,
} from "@/components/wms/DesignSystem";
import {WmsSearchField} from "@/components/wms/SearchControls";


type StockOpnameSession = {
  session_id: string;
  session_code: string;
  opname_type: string;
  status: string;
  notes: string | null;
  total_locations: number;
  total_lines: number;
  counted_lines: number;
  variance_lines: number;
  progress_percent: number;
  adjustment_lines: number;
  qty_adjustment_in: number;
  qty_adjustment_out: number;
  created_by: string | null;
  created_by_name: string | null;
  created_at: string;
  submitted_at: string | null;
  finalized_at: string | null;
  total_count: number;
};

const STATUS_LABELS: Record<
  string,
  string
> = {
  draft: "Draf",
  counting: "Menghitung",
  review: "Ditinjau",
  finalized: "Selesai",
  cancelled: "Dibatalkan",
};

function formatNumber(
  value: number | null | undefined
) {
  return Number(
    value ?? 0
  ).toLocaleString("id-ID");
}

function formatDate(value: string) {
  return new Date(
    value
  ).toLocaleString("id-ID", {
    timeZone: "Asia/Jakarta",
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function sessionHref(session: StockOpnameSession) {
  const page = ["draft", "counting"].includes(session.status)
    ? "counting"
    : "review";
  return `/stock-opname/${page}/?session=${session.session_id}`;
}

export default function StockOpnamePage() {
  const router = useRouter();

  const supabase = useMemo(
    () => createClient(),
    []
  );
  const [phase66,setPhase66]=useState("UNKNOWN");
  useEffect(()=>{let active=true;const read=async()=>{try{const r=await supabase.rpc("wms_control_state");if(active)setPhase66(r.error?"UNKNOWN":String(r.data?.phase??"UNKNOWN"));}catch{if(active)setPhase66("UNKNOWN");}};void read();window.addEventListener("focus",read);return()=>{active=false;window.removeEventListener("focus",read);};},[supabase]);


  const [role, setRole] =
    useState("");

  const [sessions, setSessions] =
    useState<StockOpnameSession[]>([]);

  const [historyQuery,setHistoryQuery]=useState("");const [historyStatus,setHistoryStatus]=useState("all");
  const visibleSessions=sessions.filter(x=>(historyStatus==="all"||x.status===historyStatus)&&JSON.stringify(x).toLowerCase().includes(historyQuery.trim().toLowerCase()));
  const [loading, setLoading] =
    useState(true);

  const [errorMessage, setErrorMessage] =
    useState("");

  const loadData = useCallback(
    async () => {
      setLoading(true);
      setErrorMessage("");

      const {
        data: { user },
      } = await supabase.auth.getUser();

      if (!user) {
        router.replace("/login");
        return;
      }

      const {
        data: profile,
        error: profileError,
      } = await supabase
        .from("profiles")
        .select("role, is_active")
        .eq("id", user.id)
        .single();

      if (
        profileError ||
        !profile ||
        profile.is_active !== true
      ) {
        await supabase.auth.signOut();

        router.replace("/login");
        return;
      }

      setRole(profile.role);

      const { data, error } =
        await supabase.rpc(
          "get_stock_opname_sessions",
          {
            p_search: null,
            p_type: null,
            p_status: null,
            p_limit: 50,
            p_offset: 0,
          }
        );

      if (error) {
        setSessions([]);
        setErrorMessage(
          error.message
        );
        setLoading(false);
        return;
      }

      setSessions(
        (data ?? []) as StockOpnameSession[]
      );

      setLoading(false);
    },
    [router, supabase]
  );

  useEffect(() => {
    void Promise.resolve().then(loadData);
  }, [loadData]);

  const canCreate =
    role === "owner" ||
    role === "admin" ||
    role === "warehouse_manager" ||
    role === "operational_manager" ||
    role === "warehouse_staff";

  const canCreateFull =
    role === "owner" ||
    role === "admin" ||
    role === "warehouse_manager" || role === "operational_manager";

  const totalSessions =
    Number(
      sessions[0]?.total_count ?? 0
    );

  return (
    <div className="min-h-screen w-full max-w-full overflow-x-hidden bg-slate-50 text-slate-900">
      <div className="flex min-h-screen w-full max-w-full">
        <Sidebar />

        <main data-wms-v661="wms-v661-opname-ready" data-wms-module="opname" data-hp-v4-main="" data-hp-polish="opname" className="min-w-0 max-w-full flex-1 overflow-x-hidden p-6 md:p-10">
          <div className="mx-auto w-full min-w-0 max-w-[1500px]">
            <WmsPageHeader
              eyebrow="KONTROL PERSEDIAAN"
              title="Smart Stock Opname · V6.6.1"
              description="Pantau hitung berkala dan stok fisik menyeluruh."
            />
            <div role="status" className="mb-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">{phase66==="LIVE"?"LIVE — Stock Opname tersedia sesuai hak akses":phase66==="PREPARATION"?"PREPARATION — Transaksi stok terkunci — Sistem sedang dalam tahap persiapan operasional.":"Stock Opname terkunci — Fase: "+phase66}</div>

            <section className="mb-3 grid grid-cols-2 gap-2 lg:grid-cols-4">{[["Sesi aktif",sessions.filter(x=>["draft","counting","review"].includes(x.status)).length],["Menghitung",sessions.filter(x=>x.status==="counting").length],["Menunggu review",sessions.filter(x=>x.status==="review").length],["Selesai",sessions.filter(x=>x.status==="finalized").length]].map(([label,n])=><div key={label} className="rounded-xl border bg-white p-3"><p className="text-xs text-slate-600">{label}</p><b className="text-2xl">{loading?"—":n}</b></div>)}</section><p className="mb-2 text-xs text-slate-500">Ringkasan dari sesi yang dimuat sesuai akses.</p><section className="mb-5 grid gap-3 sm:grid-cols-2">
              <article className="flex min-w-0 flex-col items-start gap-3 rounded-2xl border border-teal-100 bg-white p-4 shadow-sm transition-shadow hover:shadow-md">
                <span className="grid h-11 w-11 place-items-center rounded-xl bg-wms-mint text-wms-ocean">
                  <RefreshCw aria-hidden="true" size={22} />
                </span>
                <span className="text-xs font-semibold uppercase tracking-wide text-wms-teal">
                  Kontrol harian
                </span>
                <div>
                  <h2 className="text-lg font-bold text-wms-ocean">
                    Cycle Count
                  </h2>
                  <p className="mt-1 text-sm text-slate-600">
                    Hitung fisik berdasarkan rak dan area.
                  </p>
                </div>
                {canCreate && (
                  <Link
                    href="/stock-opname/cycle-count"
                    className="mt-auto inline-flex min-h-11 w-full items-center justify-center rounded-xl bg-wms-teal px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-wms-ocean focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-wms-teal"
                  >
                    Buat Cycle Count
                  </Link>
                )}
              </article>

              <article className="flex min-w-0 flex-col items-start gap-3 rounded-2xl border border-indigo-100 bg-white p-4 shadow-sm transition-shadow hover:shadow-md">
                <span className="grid h-11 w-11 place-items-center rounded-xl bg-indigo-100 text-indigo-800">
                  <ClipboardCheck aria-hidden="true" size={22} />
                </span>
                <span className="text-xs font-semibold uppercase tracking-wide text-indigo-700">
                  Pemeriksaan berkala
                </span>
                <div>
                  <h2 className="text-lg font-bold text-wms-ocean">
                    Stock Opname Menyeluruh
                  </h2>
                  <p className="mt-1 text-sm text-slate-600">
                    Periksa stok fisik seluruh gudang.
                  </p>
                </div>
                {canCreateFull && (
                  <Link
                    href="/stock-opname/full"
                    className="mt-auto inline-flex min-h-11 w-full items-center justify-center rounded-xl border border-indigo-200 bg-indigo-50 px-4 py-2 text-sm font-semibold text-indigo-900 transition-colors hover:bg-indigo-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600"
                  >
                    Buat Stock Opname
                  </Link>
                )}
              </article>
            </section>

            {!canCreate &&
              role && (
                <div className="mb-6 rounded-2xl border border-slate-200 bg-white p-5 text-sm text-slate-600">
                  Role Anda dapat melihat
                  sesi Stock Opname.
                  Viewer hanya dapat membaca
                  sesi dan hasil Stock Opname.
                </div>
              )}

            {errorMessage && (
              <div className="mb-6">
                <WmsErrorState message={errorMessage} />
              </div>
            )}

            <section className="w-full max-w-full overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
              <div className="flex flex-col gap-2 border-b border-slate-200 p-5 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <h2 className="text-lg font-semibold">
                    Riwayat Stock Opname
                  </h2>

                  <p className="mt-1 text-sm text-slate-500">
                    {formatNumber(
                      totalSessions
                    )}{" "}
                    sesi tercatat
                  </p>
                </div>

                <button
                  type="button"
                  onClick={loadData}
                  disabled={loading}
                  className="inline-flex min-h-11 shrink-0 items-center gap-2 rounded-xl border border-slate-300 bg-white px-4 py-2 text-sm font-medium transition-colors hover:bg-slate-50 disabled:opacity-50"
                >
                  <RefreshCw aria-hidden="true" size={16} />
                  Perbarui
                </button>
              </div>

              <div className="flex flex-wrap gap-2 px-4 py-2"><WmsSearchField className="min-w-[180px] flex-1 rounded-lg border px-3 py-2" value={historyQuery} onChange={e=>setHistoryQuery(e.target.value)} placeholder="Cari nomor sesi / catatan" onClear={()=>{setHistoryQuery("");}}/><select className="rounded-lg border px-3 py-2" value={historyStatus} onChange={e=>setHistoryStatus(e.target.value)}><option value="all">Semua status</option>{Object.entries(STATUS_LABELS).map(([v,t])=><option key={v} value={v}>{t}</option>)}</select></div>{loading ? (
                <div className="p-5">
                  <WmsLoadingState label="Memuat riwayat..." />
                </div>
              ) : visibleSessions.length === 0 ? (
                <div className="p-5">
                  <WmsEmptyState
                    title="Belum ada sesi sesuai tampilan"
                    description="Buat Cycle Count atau Stock Opname menyeluruh untuk memulai."
                    icon={CalendarCheck2}
                  />
                </div>
              ) : (
                <div>
                  <div className="divide-y divide-slate-100 xl:hidden">
                    {visibleSessions.map((item) => (
                      <article key={item.session_id} className="space-y-3 p-4">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <Link
                            href={sessionHref(item)}
                            className="break-all font-semibold text-indigo-700 underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-indigo-600"
                          >
                            {item.session_code}
                          </Link>
                          <span className="rounded-lg bg-slate-100 px-3 py-1 text-xs font-semibold">
                            {STATUS_LABELS[item.status] || item.status}
                          </span>
                        </div>
                        <p className="text-sm text-slate-600">
                          {item.opname_type === "cycle_count" ? "Cycle Count" : "Full Opname"}
                          {" · "}{formatNumber(item.total_locations)} rack
                        </p>
                        <dl className="grid grid-cols-2 gap-3 text-sm">
                          <div>
                            <dt className="text-xs text-slate-500">Progres</dt>
                            <dd>{formatNumber(item.counted_lines)} / {formatNumber(item.total_lines)} ({item.progress_percent}%)</dd>
                          </div>
                          <div>
                            <dt className="text-xs text-slate-500">Variance</dt>
                            <dd>{formatNumber(item.variance_lines)}</dd>
                          </div>
                          <div className="min-w-0">
                            <dt className="text-xs text-slate-500">Dibuat oleh</dt>
                            <dd className="break-words">{item.created_by_name || "-"}</dd>
                          </div>
                          <div>
                            <dt className="text-xs text-slate-500">Dibuat</dt>
                            <dd>{formatDate(item.created_at)}</dd>
                          </div>
                        </dl>
                      </article>
                    ))}
                  </div>
                  <table className="hidden w-full table-fixed break-words text-left text-sm xl:table [&_th]:px-2 [&_td]:px-2">
                    <colgroup>
                      <col className="w-[20%]" />
                      <col className="w-[11%]" />
                      <col className="w-[11%]" />
                      <col className="w-[5%]" />
                      <col className="w-[12%]" />
                      <col className="w-[8%]" />
                      <col className="w-[15%]" />
                      <col className="w-[18%]" />
                    </colgroup>
                    <thead className="bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
                      <tr>
                        <th className="px-5 py-4">
                          Sesi
                        </th>
                        <th className="px-5 py-4">
                          Jenis
                        </th>
                        <th className="px-5 py-4">
                          Status
                        </th>
                        <th className="px-5 py-4 text-right">
                          Rak
                        </th>
                        <th className="px-5 py-4 text-right">
                          Progres
                        </th>
                        <th className="px-5 py-4 text-right">
                          Selisih
                        </th>
                        <th className="px-5 py-4">
                          Dibuat oleh
                        </th>
                        <th className="px-5 py-4">
                          Dibuat
                        </th>
                      </tr>
                    </thead>

                    <tbody className="divide-y divide-slate-100">
                      {visibleSessions.map(
                        (item) => (
                          <tr
                            key={
                              item.session_id
                            }
                            className="hover:bg-slate-50"
                          >
                            <td className="px-5 py-4 font-semibold">
                              <Link
                                href={sessionHref(item)}
                                className="text-indigo-700 underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-indigo-600"
                              >
                                {item.session_code}
                              </Link>
                            </td>

                            <td className="px-5 py-4">
                              {item.opname_type ===
                              "cycle_count"
                                ? "Cycle Count"
                                : "Full Opname"}
                            </td>

                            <td className="px-5 py-4">
                              <span className="inline-block max-w-full rounded-lg bg-slate-100 px-2 py-1 text-xs font-semibold">
                                {STATUS_LABELS[
                                  item.status
                                ] ||
                                  item.status}
                              </span>
                            </td>

                            <td className="px-5 py-4 text-right">
                              {formatNumber(
                                item.total_locations
                              )}
                            </td>

                            <td className="px-5 py-4 text-right">
                              {formatNumber(
                                item.counted_lines
                              )}
                              {" / "}
                              {formatNumber(
                                item.total_lines
                              )}
                              {" ("}
                              {
                                item.progress_percent
                              }
                              {"%)"}
                            </td>

                            <td className="px-5 py-4 text-right">
                              {formatNumber(
                                item.variance_lines
                              )}
                            </td>

                            <td className="px-5 py-4">
                              {item.created_by_name ||
                                "-"}
                            </td>

                            <td className="px-5 py-4 text-slate-500">
                              {formatDate(
                                item.created_at
                              )}
                            </td>
                          </tr>
                        )
                      )}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          </div>
        </main>
      </div>
    </div>
  );
}
