"use client";
import {
  WarehouseScope,
  type WarehousePageProps
} from "@/components/WarehouseScope";

import { appAlert, appConfirm } from "@/utils/appDialog";

import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  FormEvent,
  useEffect,
  useMemo,
  useState,
} from "react";
import Sidebar from "@/components/Sidebar";
import { createClient } from "@/utils/supabase/client";
import {WmsActionIcon} from "@/components/wms/SearchControls";


export default function FullStockOpnamePage() {
  return <WarehouseScope render={props =>
    <ScopedPage key={props.warehouseId || "ALL"} {...props} />
  } />;
}

function ScopedPage({
  warehouseId,
  renderWarehousePicker
}: WarehousePageProps) {
  const router = useRouter();

  const supabase = useMemo(
    () => createClient(),
    []
  );
  const [phase66,setPhase66]=useState("UNKNOWN");
  useEffect(()=>{let active=true;const read=async()=>{try{const r=await supabase.rpc("wms_control_state");if(active)setPhase66(r.error?"UNKNOWN":String(r.data?.phase??"UNKNOWN"));}catch{if(active)setPhase66("UNKNOWN");}};void read();window.addEventListener("focus",read);return()=>{active=false;window.removeEventListener("focus",read);};},[supabase]);


  const [notes, setNotes] =
    useState("");

  const [confirmed, setConfirmed] =
    useState(false);

  const [processing, setProcessing] =
    useState(false);

  const [loading, setLoading] =
    useState(true);

  const [errorMessage, setErrorMessage] =
    useState("");
  // Informational preview only, using the same scoped read RPC as Cycle Count.
  const [scopePreview, setScopePreview] = useState<{normal:number;defect:number;reject:number;total:number}|null>(null);
  const [scopeStatus, setScopeStatus] = useState("loading");
  useEffect(() => {
    if (loading || !warehouseId) return;
    let active = true;
    setScopePreview(null); setScopeStatus("loading");
    async function loadScope() {
      try {
        const {data,error} = await supabase.rpc("wms_stock_opname_locations_scoped", {p_warehouse_id:warehouseId});
        if (!active) return;
        if (error || !Array.isArray(data)) {setScopeStatus("unavailable");return;}
        const seen = new Set<string>();
        const counts = {normal:0,defect:0,reject:0,total:0};
        for (const row of data) {
          if (!row.location_id || seen.has(String(row.location_id))) continue;
          seen.add(String(row.location_id));
          const area = `${row.area_code ?? ""} ${row.area_name ?? ""}`.toLowerCase();
          if (area.includes("defect")) counts.defect++;
          else if (area.includes("reject")) counts.reject++;
          else counts.normal++;
          counts.total++;
        }
        setScopePreview(counts);setScopeStatus("ready");
      } catch {if (active) setScopeStatus("unavailable");}
    }
    void loadScope();
    return () => {active=false;};
  }, [loading,warehouseId,supabase]);

  useEffect(() => {
    let mounted = true;

    async function checkAccess() {
      const {
        data: { user },
      } = await supabase.auth.getUser();

      if (!user) {
        router.replace("/login");
        return;
      }

      const { data: profile } =
        await supabase
          .from("profiles")
          .select("role, is_active")
          .eq("id", user.id)
          .single();

      if (!mounted) return;

      if (
        !profile ||
        profile.is_active !== true
      ) {
        await supabase.auth.signOut();

        router.replace("/login");
        return;
      }

      const allowedRoles = [
        "owner",
        "admin",
        "warehouse_manager", "operational_manager",
      ];

      if (
        !allowedRoles.includes(
          profile.role
        )
      ) {
        await appAlert(
          "Akses Ditolak\n\nHanya Owner, Admin, atau Warehouse Manager yang dapat membuat Full Stock Opname."
        );

        router.replace(
          "/stock-opname"
        );
        return;
      }

      setLoading(false);
    }

    checkAccess();

    return () => {
      mounted = false;
    };
  }, [router, supabase]);

  async function handleSubmit(
    event: FormEvent<HTMLFormElement>
  ) {
    event.preventDefault();
    if(phase66!=="LIVE"||processing){setErrorMessage("Stock Opname terkunci sampai Go Live.");return;}

    setErrorMessage("");

    if (!confirmed) {
      setErrorMessage(
        "Centang konfirmasi sebelum membuat Full Stock Opname."
      );
      return;
    }

    const ok =
      await appConfirm(
        [
          "Buat Full Stock Opname?",
          "",
          "Semua rack aktif akan dimasukkan ke dalam session.",
          "Sistem akan mengambil snapshot stok saat ini.",
          "",
          "Inventory belum akan berubah sampai session difinalize.",
        ].join("\n")
      );

    if (!ok) return;

    setProcessing(true);

    const { data, error } =
      await supabase.rpc(
        "wms_create_stock_opname_scoped", {p_warehouse_id: warehouseId,
          p_opname_type: "full",
          p_location_ids: null,
          p_notes:
            notes.trim() || null,
        }
      );

    if (error) {
      setErrorMessage(
        error.message
      );
      setProcessing(false);
      return;
    }

    const result =
      (data ?? [])[0];

    await appAlert(
      [
        "Full Stock Opname berhasil dibuat",
        "",
        `Session: ${
          result?.session_code ??
          "-"
        }`,
        `Rack: ${
          result?.total_locations ??
          0
        }`,
        `Lines: ${
          result?.total_lines ??
          0
        }`,
      ].join("\n")
    );

    router.replace(
      "/stock-opname"
    );
    router.refresh();
  }

  return (
    <div className="min-h-screen w-full max-w-full overflow-x-hidden bg-slate-50 text-slate-900">
      <div className="flex min-h-screen w-full max-w-full">
        <Sidebar />

        <main data-wms-v661="wms-v661-full-ready" data-wms-module="opname" data-hp-v6="stock-opname" data-hp-v4-main="" className="min-w-0 max-w-full flex-1 overflow-x-hidden p-4 sm:p-6 lg:p-5">
          <div className="mx-auto w-full min-w-0 max-w-[1300px]">
            <header className="mb-4 rounded-2xl border border-slate-200 bg-white p-4">
              <p className="text-sm text-slate-500">
                Stock Opname
              </p>

              <div className="mt-1 flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
                <div data-hp-v4-heading="">
                  <h1 data-wms-page-title="" data-hp-v6-title="" data-hp-v4-title="" className="text-3xl font-bold">
                    Stock Opname Menyeluruh
                  </h1>

                  <p className="mt-2 text-sm text-slate-500">
                    Hitung seluruh stok fisik pada semua rak aktif di gudang terpilih.
                  </p>
                </div>

                <Link data-hp-v4-link="opname"
                  href="/stock-opname"
                  className="shrink-0 rounded-xl border border-slate-300 bg-white px-5 py-3 text-center text-sm font-medium"
                ><WmsActionIcon name="back"/>
                  Kembali
                </Link>
              </div>
            </header>
<div role="status" className="mb-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">{phase66==="LIVE"?"LIVE — Stock Opname tersedia sesuai hak akses":phase66==="PREPARATION"?"PREPARATION — Transaksi stok terkunci — Sistem sedang dalam tahap persiapan operasional.":"Stock Opname terkunci — Fase: "+phase66}</div>
            {errorMessage && (
              <div role="alert" className="mb-3 rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-700">{errorMessage}</div>
            )}
            <form data-hp-v6-form="" onSubmit={handleSubmit} className="grid gap-3 lg:grid-cols-2 lg:items-start">
              <section className="min-w-0 rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
                <h2 className="mb-3 text-base font-semibold text-slate-900">01 · Cakupan opname</h2>
                <div className="[&>section]:!bg-transparent [&>section]:!border-0 [&>section]:!p-0 [&>section]:!mb-2 [&>section_label]:!text-slate-700 [&>section_p]:!text-slate-500">{renderWarehousePicker(processing || loading)}</div>
                <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
                  {([
                    ["Total rak",scopePreview?.total,"text-slate-900"],
                    ["NORMAL",scopePreview?.normal,"text-teal-700"],
                    ["DEFECT",scopePreview?.defect,"text-amber-700"],
                    ["REJECT",scopePreview?.reject,"text-red-700"],
                  ] as const).map(([label,count,color])=>(
                    <div key={label} className="min-w-0 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2">
                      <div className="text-xs font-medium text-slate-600">{label}</div>
                      <div className={`mt-1 text-2xl font-bold tabular-nums ${color}`}>{count===undefined?"—":count.toLocaleString("id-ID")}</div>
                    </div>
                  ))}
                </div>
                <p className="mt-2 text-xs text-slate-500" role="status">{scopeStatus==="ready"?"Pratinjau rak dari gudang terpilih. Cakupan resmi ditentukan saat sesi dibuat.":scopeStatus==="unavailable"?"Ringkasan rak belum tersedia. Cakupan resmi ditentukan saat sesi dibuat.":"Memuat ringkasan rak..."}</p>
                <div className="mt-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
                  <p className="font-semibold">Sebelum memulai</p>
                  <p className="mt-1 leading-5">Kendalikan pergerakan barang selama penghitungan. Jika stok berubah setelah snapshot, finalisasi akan ditolak.</p>
                </div>
              </section>
              <section className="min-w-0 rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
                <h2 className="mb-3 text-base font-semibold text-slate-900">02 · Konfirmasi sesi</h2>
                <label htmlFor="full-opname-notes" className="mb-1 block text-sm font-medium">Catatan <span className="font-normal text-slate-500">(opsional)</span></label>
                <textarea id="full-opname-notes" rows={2} value={notes} onChange={(event)=>setNotes(event.target.value)} placeholder="Contoh: Stock Opname Semester 2" className="w-full resize-y rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-teal-600" />
                <label className="mt-3 flex cursor-pointer items-start gap-3 rounded-lg border border-slate-200 p-3">
                  <input type="checkbox" checked={confirmed} onChange={(event)=>setConfirmed(event.target.checked)} className="mt-0.5 h-5 w-5 shrink-0 accent-teal-700" />
                  <span className="text-sm leading-5 text-slate-700">Saya sudah memeriksa gudang dan memahami sesi mencakup semua rak aktif. Hasil hitung harus direview sebelum finalisasi.</span>
                </label>
                <div className="mt-3 border-t border-slate-200 pt-3">
                  <button type="submit" disabled={phase66!=="LIVE" || loading || processing || !confirmed} className="w-full rounded-lg bg-teal-700 px-4 py-3 text-sm font-semibold text-white disabled:opacity-40">{processing?"Membuat sesi...":"Mulai Stock Opname"}</button>
                  <p className="mt-2 text-xs text-slate-500" role="status">{phase66!=="LIVE"?"Terkunci sampai Go Live.":loading?"Memeriksa akses...":!confirmed?"Centang konfirmasi untuk melanjutkan.":"Stok tidak berubah sampai finalisasi berhasil."}</p>
                </div>
              </section>
            </form>
          </div>
        </main>
      </div>
    </div>
  );
}
