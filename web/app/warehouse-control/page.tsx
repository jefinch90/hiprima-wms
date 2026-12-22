"use client";

import {
  useCallback, useEffect, useMemo,
  useRef, useState
} from "react";
import Link from "next/link";
import { Upload } from "lucide-react";
import QtyRefreshV473 from "./QtyRefreshV473";
import { useRouter } from "next/navigation";
import Sidebar from "@/components/Sidebar";
import IntegratedOpeningImport, {
  type IntegratedBatch
} from "./IntegratedOpeningImport";
import { createClient } from "@/utils/supabase/client";
import { WmsPageHeader } from "@/components/wms/DesignSystem";
import {WmsSearchField,WmsActionIcon} from "@/components/wms/SearchControls";


type Warehouse = {
  id: string;
  key: string;
  name: string;
  is_active: boolean;
  can_operate: boolean;
  qty: number;
};

type Staff = {
  id: string;
  name: string | null;
  role: string;
  is_active: boolean;
  warehouse_ids: string[];
};

type Preview = {
  old_total: number;
  new_total: number;
  old_movements: number;
  new_racks: number;
  new_rows: number;
  new_skus: number;
  summary: {
    warehouse: string;
    area: string;
    racks: number;
    qty: number;
  }[];
};

type Batch = {
  batch_id: string;
  status: string;
  preview: Preview;
};

type Control = {
  role: string;
  phase: string;
  warehouses: Warehouse[];
  staff: Staff[];
  in_transit: number;
  open_opnames: number;
  latest_batch: Batch | null;
};

type Readiness = {
  version: string;
  policy: string;
  phase: string;
  go_live_at: string | null;
  cutover: { applied_at?: string; opening_verified?: boolean };
  normal_confirmations: number;
  technical_approved: boolean;
  ready_ticket_matches: boolean;
};

type Sku = {
  variant_id: string;
  sku: string;
  product_name: string;
};

type Rack = {
  location_id: string;
  location_code: string;
  area_code: string;
  current_qty: number;
};

type TransferLine = {
  variant_id: string;
  from_location_id: string;
  qty: number;
  sku: string;
  rack: string;
  qc: string;
};

type Transfer = {
  id: string;
  transfer_no: string;
  status: string;
  source_name: string;
  destination_name: string;
  destination_warehouse_id: string;
  can_receive: boolean;
  lines: {
    line_id: string;
    variant_id: string;
    sku: string;
    qc: string;
    qty: number;
    from_rack: string;
    to_rack: string | null;
  }[];
};

type Opname = {
  id: string;
  session_code: string;
  opname_type: string;
  status: string;
  created_at: string;
  notes: string | null;
  total_lines: number;
};

type Pending = {
  p_request_id: string;
  p_source_warehouse_id: string;
  p_destination_warehouse_id: string;
  p_lines: {
    variant_id: string;
    from_location_id: string;
    qty: number;
  }[];
  p_notes: string | null;
};

const fmt = (n: number) =>
  Number(n ?? 0).toLocaleString("id-ID");

const field =
  "w-full min-w-0 rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-sm";

const btn =
  "rounded-xl bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white disabled:cursor-not-allowed disabled:opacity-40";

const secondary =
  "rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-medium disabled:opacity-40";

const panel =
  "min-w-0 rounded-2xl border border-slate-200 bg-white p-4 md:p-5";

const tabs = [
  ["overview", "Ringkasan"],
  ["transfer", "Transfer"],
  ["staff", "Akses Staf"],
  ["import", "Impor Stok Awal"],
  ["qty-refresh", "Pembaruan Stok Akhir"],
  ["opname", "Riwayat Stock Opname"],
  ["live", "Go Live"],
] as const;

export default function WarehouseControlPage() {
  const router = useRouter();
  const supabase = useMemo(() => createClient(), []);
  const [state, setState] = useState<Control | null>(null);
  const [verified, setVerified] = useState(false);
  const [tab, setTab] = useState("overview");
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [transfers, setTransfers] = useState<Transfer[]>([]);
  const [opnames, setOpnames] = useState<Opname[]>([]);
  const [selectedOpnames, setSelectedOpnames] =
    useState<string[]>([]);

  const [source, setSource] = useState("");
  const [destination, setDestination] = useState("");
  const [search, setSearch] = useState("");
  const [skus, setSkus] = useState<Sku[]>([]);
  const [sku, setSku] = useState<Sku | null>(null);
  const [racks, setRacks] = useState<Rack[]>([]);
  const [rackId, setRackId] = useState("");
  const [qty, setQty] = useState("");
  const [lines, setLines] = useState<TransferLine[]>([]);
  const [notes, setNotes] = useState("");
  const [pending, setPending] = useState<Pending | null>(null);
  const [storageKey, setStorageKey] = useState("");

  const [receipt, setReceipt] = useState<Transfer | null>(null);
  const [receiptRacks, setReceiptRacks] =
    useState<Record<string, Rack[]>>({});
  const [receiptSelection, setReceiptSelection] =
    useState<Record<string, string>>({});

  const [integrated, setIntegrated] =
    useState<IntegratedBatch | null>(null);
  const [readiness, setReadiness] = useState<Readiness | null>(null);
  const [readinessError, setReadinessError] = useState("");
  const [readyConfirmation, setReadyConfirmation] = useState("");
  const cutover = readiness?.cutover?.opening_verified === true && readiness.cutover.applied_at && Number.isFinite(Date.parse(readiness.cutover.applied_at))
    ? { appliedAt: readiness.cutover.applied_at, applied: true, ready: readiness.ready_ticket_matches === true }
    : null;
  const [liveConfirmation, setLiveConfirmation] = useState("");

  const rpc = useCallback(async (
    name: string,
    params: Record<string, unknown> = {}
  ) => {
    const result = await supabase.rpc(name, params);
    if (result.error) throw Error(result.error.message);
    return result.data;
  }, [supabase]);

  const refresh = useCallback(async () => {
    setReadiness(null);
    setReadinessError("");
    setVerified(false);
    setReadyConfirmation("");
    setLiveConfirmation("");
    const control = await rpc("wms_control_state") as Control;
    const release = await rpc("wms_v46_release_status");
    setState(control);
    setVerified(release === "PASS");

    if (["owner","admin"].includes(control.role)) {
      setIntegrated(null);
      const [audit, legacy] = await Promise.allSettled([
        rpc("wms_v474_readiness_status"),
        rpc("wms_v462_latest"),
      ]);
      if (legacy.status === "fulfilled") setIntegrated(legacy.value as IntegratedBatch | null);
      if (audit.status === "fulfilled") {
        const status = audit.value as Readiness | null;
        if (status?.version === "V4.7.4C" && status.policy === "NORMAL_FIRST" && status.phase === control.phase && typeof status.normal_confirmations === "number" && typeof status.technical_approved === "boolean" && typeof status.ready_ticket_matches === "boolean") {
          setReadiness(status);
        } else {
          setReadinessError("Status kesiapan tidak cocok dengan status operasional. Perbarui kembali.");
        }
      } else {
        setReadinessError("Status kesiapan V4.7.4 belum dapat dibaca. Aktivasi dikunci.");
      }
    } else {
      setIntegrated(null);
    }

    if (control.role !== "viewer") {
      const docs = await rpc("wms_transfer_list");
      setTransfers((docs ?? []) as Transfer[]);
    }

    if (
      ["owner", "admin"].includes(control.role) &&
      control.phase === "PREPARATION"
    ) {
      const old = await rpc("wms_preparation_opnames");
      setOpnames((old ?? []) as Opname[]);
    } else {
      setOpnames([]);
    }
  }, [rpc, supabase]);

  useEffect(() => {
    let active = true;

    void (async () => {
      try {
        const { data: { user } } =
          await supabase.auth.getUser();

        if (!active) return;

        if (!user) {
          router.replace("/login");
          return;
        }

        const key = "hiprima-transfer-pending:" + user.id;
        setStorageKey(key);

        const saved = sessionStorage.getItem(key);

        if (saved) {
          setPending(JSON.parse(saved) as Pending);
        }

        await refresh();
      } catch (e) {
        if (active) {
          setError(e instanceof Error ? e.message : String(e));
        }
      }
    })();

    return () => { active = false; };
  }, [supabase, router, refresh]);

  async function run(task: () => Promise<void>) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError("");
    setMessage("");

    try {
      await task();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }

  const owner = state?.role === "owner";
  const admin = owner || state?.role === "admin";
  const live = verified && state?.phase === "LIVE";
  const prep = verified && state?.phase === "PREPARATION";
  const warehouses = state?.warehouses ?? [];
  const activeWarehouses = warehouses.filter(w => w.is_active);

  function changeWarehouse(
    which: "source" | "destination",
    value: string
  ) {
    if (pending || busy) return;

    if (lines.length && !window.confirm(
      "Ganti gudang dan reset daftar transfer?"
    )) return;

    setLines([]);
    setSku(null);
    setSkus([]);
    setRacks([]);
    setRackId("");
    setQty("");

    if (which === "source") {
      setSource(value);
      if (value === destination) setDestination("");
    } else {
      setDestination(value);
    }
  }

  async function findSku() {
    await run(async () => {
      if (!live || !source || !search.trim()) return;

      const data = await rpc("search_outbound_skus", {
        p_search: search.trim(),
        p_limit: 20
      });

      setSkus((data ?? []) as Sku[]);
    });
  }

  async function chooseSku(item: Sku) {
    await run(async () => {
      setSku(item);
      setRackId("");
      setQty("");

      const data = await rpc("wms_scoped_racks", {
        p_warehouse_id: source,
        p_variant_id: item.variant_id,
        p_positive_only: true
      });

      setRacks((data ?? []) as Rack[]);
    });
  }

  function addLine() {
    const rack = racks.find(r => r.location_id === rackId);
    const n = Number(qty);

    if (
      !sku || !rack || !Number.isSafeInteger(n) ||
      n <= 0 || n > Number(rack.current_qty)
    ) {
      setError("Quantity atau rak tidak valid.");
      return;
    }

    if (lines.some(l =>
      l.variant_id === sku.variant_id &&
      l.from_location_id === rackId
    )) {
      setError("SKU dan rak tersebut sudah ada dalam daftar.");
      return;
    }

    if (lines.length >= 200) {
      setError("Maksimal 200 baris per transfer.");
      return;
    }

    setLines(prev => [...prev, {
      variant_id: sku.variant_id,
      from_location_id: rackId,
      qty: n,
      sku: sku.sku,
      rack: rack.location_code,
      qc: rack.area_code
    }]);

    setSku(null);
    setRackId("");
    setQty("");
    setSearch("");
    setSkus([]);
    setRacks([]);
    setError("");
  }

  async function dispatch() {
    await run(async () => {
      if (!live) throw Error("WMS belum LIVE.");

      let payload = pending;

      if (!payload) {
        if (
          !source || !destination ||
          source === destination || !lines.length
        ) throw Error("Lengkapi dokumen transfer.");

        if (!window.confirm(
          "Kirim barang? Stok asal akan berkurang."
        )) return;

        payload = {
          p_request_id: crypto.randomUUID(),
          p_source_warehouse_id: source,
          p_destination_warehouse_id: destination,
          p_lines: lines.map(l => ({
            variant_id: l.variant_id,
            from_location_id: l.from_location_id,
            qty: l.qty
          })),
          p_notes: notes.trim() || null
        };

        sessionStorage.setItem(
          storageKey, JSON.stringify(payload)
        );

        setPending(payload);
      }

      await (async (): Promise<{data: any; error: {message:string}}> => { window.location.assign("/stock-movement/transfer/"); return {data:null,error:{message:"Gunakan Smart Transfer untuk posting dan pemeriksaan fisik."}}; })();

      sessionStorage.removeItem(storageKey);
      setPending(null);
      setLines([]);
      setSku(null);
      setRacks([]);
      setRackId("");
      setQty("");
      setNotes("");

      setMessage("Transfer berhasil dikirim.");
      await refresh();
    });
  }

  async function prepareReceipt(doc: Transfer) {
    await run(async () => {
      if (!live || !doc.can_receive) return;

      const options: Record<string, Rack[]> = {};
      const selected: Record<string, string> = {};

      const results = await Promise.all(
        doc.lines.map(async line => {
          const data = await rpc("wms_scoped_racks", {
            p_warehouse_id: doc.destination_warehouse_id,
            p_variant_id: line.variant_id,
            p_area_code: line.qc
          });

          return [line.line_id, data ?? []] as const;
        })
      );

      for (const [id, data] of results) {
        options[id] = data as Rack[];

        if (options[id].length === 1) {
          selected[id] = options[id][0].location_id;
        }
      }

      setReceipt(doc);
      setReceiptRacks(options);
      setReceiptSelection(selected);
    });
  }

  async function receive() {
    await run(async () => {
      if (!live || !receipt) return;

      if (!receipt.lines.every(
        l => receiptSelection[l.line_id]
      )) throw Error("Pilih seluruh rak tujuan.");

      if (!window.confirm(
        "Konfirmasi seluruh jumlah barang benar-benar diterima?"
      )) return;

      await (async (): Promise<{data: any; error: {message:string}}> => { window.location.assign("/stock-movement/transfer/"); return {data:null,error:{message:"Gunakan Smart Transfer untuk posting dan pemeriksaan fisik."}}; })();

      setReceipt(null);
      setMessage("Penerimaan transfer berhasil.");
      await refresh();
    });
  }

  async function cancelOpnames() {
    await run(async () => {
      if (!owner || !prep || !selectedOpnames.length) return;

      const word = window.prompt(
        "Pastikan sesi terpilih tidak digunakan. Ketik BATALKAN."
      );

      if (word !== "BATALKAN") return;

      await rpc("wms_cancel_preparation_opnames", {
        p_session_ids: selectedOpnames,
        p_confirmation: word
      });

      setSelectedOpnames([]);
      setMessage("Sesi terpilih dibatalkan tanpa adjustment.");
      await refresh();
    });
  }

  async function markReady() {
    await run(async () => {
      if (!owner || !verified || state?.phase !== "PREPARATION" || !cutover?.applied || readiness?.technical_approved !== true || readiness.normal_confirmations < 1 || readyConfirmation !== "SIAP GO LIVE NORMAL") return;
      if (!window.confirm("Tandai WMS READY? Transaksi masih terkunci hingga aktivasi resmi.")) return;
      await rpc("wms_v474_mark_ready", { p_confirmation: readyConfirmation });
      setMessage("WMS READY. Transaksi belum diaktifkan.");
      await refresh();
    });
  }

  async function returnPreparation() {
    await run(async () => {
      if (!owner || state?.phase !== "READY") return;
      if (window.prompt("Ketik KEMBALI PREPARATION untuk membatalkan status READY.") !== "KEMBALI PREPARATION") return;
      await rpc("wms_v474_return_preparation", { p_confirmation: "KEMBALI PREPARATION" });
      setMessage("WMS kembali ke PREPARATION. Go Live terkunci.");
      await refresh();
    });
  }

  async function activate() {
    await run(async () => {
      if (
        !owner || !verified ||
        state?.phase !== "READY" ||
        cutover?.ready !== true ||
        liveConfirmation !== "GO LIVE"
      ) return;

      if (!window.confirm(
        "Aktifkan transaksi WMS untuk kedua gudang?"
      )) return;

      await rpc("wms_activate_go_live", {
        p_confirmation: liveConfirmation
      });

      setLiveConfirmation("");
      setMessage("WMS sekarang LIVE.");
      await refresh();
    });
  }

  const visibleTabs = tabs.filter(([id]) =>
    id === "overview" ||
    (id === "transfer" && state?.role !== "viewer") ||
    (admin && id !== "transfer")
  );

  return (
    <div className="hiprima-wcc min-h-screen w-full bg-slate-50 text-slate-900">
      <div className="flex min-h-screen w-full">
        <Sidebar />

        <main data-wms-module="warehouse" className="min-w-0 flex-1 p-4 md:p-8">
          <div className="mx-auto max-w-[1400px] space-y-5">

            <WmsPageHeader
              eyebrow="OPERASI GUDANG"
              title="Pusat Kontrol Gudang"
              description="Kelola kesiapan, transfer, dan akses gudang."
              actions={
                <Link href="/stock-movement" className={secondary}>
                  Pergerakan Stok
                </Link>
              }
            />

            {error && (
              <div className="break-words rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-800">
                {error}
              </div>
            )}

            {message && (
              <div className="rounded-xl border border-green-200 bg-green-50 p-4 text-sm text-green-800">
                {message}
              </div>
            )}

            {!state ? (
              <section className={panel}>
                Memuat Pusat Kontrol Gudang...
                <button className={secondary + " ml-3"}
                  onClick={() => void run(refresh)}>
                  Coba lagi
                </button>
              </section>
            ) : (
              <>
                <section className={panel}>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <p className="text-xs text-slate-500">Status Operasional</p>
                      <h2 className={"text-xl font-bold " +
                        (live ? "text-green-700" : "text-amber-700")}>
                        {state.phase}
                      </h2>
                    </div>
                    <button className={secondary} disabled={busy}
                      onClick={() => void run(refresh)}>
                      Perbarui
                    </button>
                  </div>

                  <p className="mt-2 text-sm text-slate-600">
                    {live
                      ? "Transaksi operasional aktif."
                      : "Transaksi stok belum diaktifkan."}
                  </p>

                  {!verified && (
                    <p className="mt-2 text-sm text-red-700">
                      Pemeriksaan akhir belum terverifikasi.
                    </p>
                  )}
                </section>

                <nav className="flex flex-wrap gap-2">
                  {visibleTabs.map(([id, label]) => (
                    <button key={id} type="button" data-hp-tab={id}
                      disabled={busy}
                      className={tab === id ? btn : secondary}
                      onClick={() => setTab(id)}>
                      {id === "qty-refresh" && (
                        <Upload aria-hidden="true" className="pointer-events-none absolute top-1/2 left-[10px] size-[17px] -translate-y-1/2 sm:left-[13px] sm:size-[19px]" />
                      )}
                      {label}
                    </button>
                  ))}
                </nav>

                {tab === "overview" && (
                  <>
                    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
                      {warehouses.map(w => (
                        <section key={w.id} className={panel}>
                          <p className="text-sm text-slate-500">{w.name}</p>
                          <p className="mt-2 text-3xl font-bold">{fmt(w.qty)}</p>
                          <p className="text-xs text-slate-500">
                            pcs - {w.is_active ? "Aktif" : "Nonaktif"}
                          </p>
                        </section>
                      ))}
                      <section className={panel}>
                        <p className="text-sm text-slate-500">In Transit</p>
                        <p className="mt-2 text-3xl font-bold">{fmt(state.in_transit)}</p>
                        <p className="text-xs text-slate-500">pcs dalam perjalanan</p>
                      </section>
                      <section className={panel}>
                        <p className="text-sm text-slate-500">Open Stock Opname</p>
                        <p className="mt-2 text-3xl font-bold">{state.open_opnames}</p>
                        <p className="text-xs text-slate-500">sesi belum ditutup</p>
                      </section>
                    </div>

                    <section className={panel}>
                      <h2 className="font-bold">Kesiapan Operasional WMS</h2>
                      {admin && readinessError && <p role="alert" className="mt-2 text-sm text-red-700">{readinessError}</p>}
                      {admin && <p className="mt-2 text-sm text-slate-600">Normal First · Final hitung Defect dan Reject boleh menyusul; isolasi QC tetap wajib.</p>}
                      {[
                        ["Backend Final Regression", verified],
                        ["Stock Opname lama ditutup", state.open_opnames === 0],
                        ["Audit Opening V4.7.2", admin && cutover?.applied === true],
                        ["Dua gudang aktif", activeWarehouses.length === 2],
                        ...(admin ? [
                          ["Bukti konfirmasi fisik Normal & Sample (perlu validasi akhir)", (readiness?.normal_confirmations ?? 0) > 0],
                          ["Persetujuan teknis (QC isolation, UAT, backup, tim)", readiness?.technical_approved === true],
                          ["Tidak ada transfer dalam perjalanan", state.in_transit === 0]
                        ] : []),
                        ["Owner Go Live Approval", live]
                      ].map(([label, done]) => (
                        <p key={String(label)}
                          className="mt-3 text-sm">
                          <span className={done ? "text-green-700" : "text-amber-700"}>
                            {done ? "PASS" : "PENDING"}
                          </span>
                          {" - "}{label}
                        </p>
                      ))}
                    </section>
                  </>
                )}

                {tab === "transfer" && (
                  <>
                    {!live && (
                      <section className={panel}>
                        Transfer baru dapat dijalankan setelah Go Live.
                      </section>
                    )}

                    <section className={panel}>
                      <h2 className="mb-4 font-bold">Kirim Transfer Multi-SKU</h2>

                      <fieldset disabled={!live || busy || !!pending}
                        className="space-y-4 disabled:opacity-60">

                        <div className="grid gap-3 sm:grid-cols-2">
                          <label className="text-sm">Gudang Asal
                            <select className={field} value={source}
                              onChange={e => changeWarehouse("source", e.target.value)}>
                              <option value="">Pilih gudang</option>
                              {activeWarehouses.filter(w => w.can_operate).map(w => (
                                <option key={w.id} value={w.id}>{w.name}</option>
                              ))}
                            </select>
                          </label>

                          <label className="text-sm">Gudang Tujuan
                            <select className={field} value={destination}
                              onChange={e => changeWarehouse("destination", e.target.value)}>
                              <option value="">Pilih gudang</option>
                              {activeWarehouses.filter(w => w.id !== source).map(w => (
                                <option key={w.id} value={w.id}>{w.name}</option>
                              ))}
                            </select>
                          </label>
                        </div>

                        <div className="flex flex-wrap gap-2">
                          <WmsSearchField className={field + " flex-1"}
                            placeholder="Cari SKU"
                            value={search}
                            onChange={e => setSearch(e.target.value)}  onClear={()=>{setSearch("");}}/>
                          <button className={secondary}
                            disabled={!source}
                            onClick={() => void findSku()}>
                            Cari SKU
                          </button>
                        </div>

                        {skus.map(item => (
                          <button key={item.variant_id}
                            className={secondary + " mr-2 mb-2"}
                            onClick={() => void chooseSku(item)}>
                            {item.sku}
                          </button>
                        ))}

                        {sku && (
                          <div className="grid gap-2 rounded-xl bg-slate-50 p-3 sm:grid-cols-3">
                            <p className="text-sm font-medium sm:col-span-3">
                              {sku.sku} - {sku.product_name}
                            </p>
                            <select className={field} value={rackId}
                              onChange={e => setRackId(e.target.value)}>
                              <option value="">Pilih rak asal</option>
                              {racks.map(r => (
                                <option key={r.location_id} value={r.location_id}>
                                  {r.location_code} / {r.area_code} / {r.current_qty} pcs
                                </option>
                              ))}
                            </select>

                            <input className={field} type="number" min="1" step="1"
                              placeholder="Qty" value={qty}
                              onChange={e => setQty(e.target.value)} />

                            <button className={secondary} onClick={addLine}><WmsActionIcon name="add"/>
                              Tambah SKU
                            </button>
                          </div>
                        )}

                        {lines.map((line, i) => (
                          <div key={line.variant_id + line.from_location_id}
                            className="flex flex-wrap items-center justify-between gap-2 border-b py-2 text-sm">
                            <span className="break-all">
                              {line.sku} / {line.rack} / {line.qty} pcs
                            </span>
                            <button className={secondary}
                              onClick={() => setLines(prev =>
                                prev.filter((_, j) => i !== j))}><WmsActionIcon name="trash"/>
                              Hapus
                            </button>
                          </div>
                        ))}

                        <textarea className={field} maxLength={500}
                          placeholder="Catatan transfer"
                          value={notes}
                          onChange={e => setNotes(e.target.value)} />
                      </fieldset>

                      {pending && (
                        <p className="mt-3 text-sm text-amber-700">
                          Ada request yang belum terkonfirmasi.
                          Ulangi request yang sama, jangan membuat transfer baru.
                        </p>
                      )}

                      <button className={btn + " mt-4"}
                        disabled={!live || busy || (!pending &&
                          (!source || !destination || !lines.length))}
                        onClick={() => void dispatch()}>
                        {pending ? "Retry Transfer" :
                          `Kirim ${fmt(lines.reduce((n,l) => n+l.qty,0))} pcs`}
                      </button>
                    </section>

                    <section className={panel}>
                      <h2 className="font-bold">Transfer History</h2>
                      {!transfers.length && (
                        <p className="mt-3 text-sm text-slate-500">
                          Belum ada dokumen transfer.
                        </p>
                      )}

                      {transfers.map(doc => (
                        <div key={doc.id}
                          className="mt-3 rounded-xl border p-3">
                          <div className="flex flex-wrap justify-between gap-2">
                            <p className="font-semibold">{doc.transfer_no}</p>
                            <p className="text-sm">{doc.status}</p>
                          </div>
                          <p className="mt-2 text-sm">
                            {doc.source_name} - {doc.destination_name}
                          </p>
                          {doc.lines.map(l => (
                            <p key={l.line_id}
                              className="mt-1 text-sm text-slate-600">
                              {l.sku} / {l.qty} pcs / {l.qc}
                            </p>
                          ))}
                          {doc.status === "IN_TRANSIT" && doc.can_receive && (
                            <button className={btn + " mt-3"}
                              disabled={!live || busy}
                              onClick={() => void prepareReceipt(doc)}>
                              Terima Barang
                            </button>
                          )}
                        </div>
                      ))}
                    </section>

                    {receipt && (
                      <section className={panel}>
                        <h2 className="font-bold">
                          Penerimaan {receipt.transfer_no}
                        </h2>

                        {receipt.lines.map(l => (
                          <label key={l.line_id}
                            className="mt-3 block text-sm">
                            {l.sku} - {l.qty} pcs - {l.qc}
                            <select className={field}
                              disabled={busy}
                              value={receiptSelection[l.line_id] ?? ""}
                              onChange={e => setReceiptSelection(prev => ({
                                ...prev,
                                [l.line_id]: e.target.value
                              }))}>
                              <option value="">Pilih rak tujuan</option>
                              {(receiptRacks[l.line_id] ?? []).map(r => (
                                <option key={r.location_id} value={r.location_id}>
                                  {r.location_code}
                                </option>
                              ))}
                            </select>
                          </label>
                        ))}

                        <button className={btn + " mt-4"}
                          disabled={!live || busy}
                          onClick={() => void receive()}>
                          Konfirmasi Penerimaan
                        </button>
                        <button className={secondary + " ml-2"}
                          disabled={busy}
                          onClick={() => setReceipt(null)}><WmsActionIcon name="close"/>
                          Tutup
                        </button>
                      </section>
                    )}
                  </>
                )}

                {tab === "staff" && admin && (
                  <section className={panel}>
                    <h2 className="font-bold">Penugasan Staf Gudang</h2>
                    <p className="mt-2 text-sm text-slate-600">
                      Owner dan Admin dapat mengatur akses transaksi setiap staf.
                    </p>
                    {state.staff.map(person => (
                      <StaffAssignment
                        key={person.id + person.warehouse_ids.join(",")}
                        person={person}
                        warehouses={warehouses}
                        busy={busy}
                        save={ids => void run(async () => {
                          await rpc("wms_set_staff_warehouses", {
                            p_profile_id: person.id,
                            p_warehouse_ids: ids
                          });
                          setMessage("Penugasan berhasil disimpan.");
                          await refresh();
                        })}
                      />
                    ))}
                  </section>
                )}

                {tab === "import" && admin && (
                  <IntegratedOpeningImport
                    owner={owner}
                    prep={prep}
                    busy={busy}
                    openOpnames={state.open_opnames}
                    inTransit={state.in_transit}
                    batch={integrated}
                    setBatch={setIntegrated}
                    rpc={rpc}
                    run={run}
                    refresh={refresh}
                  />
                )}
                {tab === "qty-refresh" && admin && <QtyRefreshV473 owner={owner} phase={state.phase} rpc={rpc} refresh={refresh}/> }
                {tab === "opname" && admin && (
                  <section className={panel}>
                    <h2 className="font-bold">Review Stock Opname Lama</h2>
                    <p className="my-3 text-sm text-slate-600">
                      Pilih hanya sesi lama yang memang tidak akan digunakan.
                      Pembatalan tidak membuat adjustment stok.
                    </p>

                    {!opnames.length && (
                      <p className="text-sm text-green-700">
                        Tidak ada sesi persiapan yang perlu ditampilkan.
                      </p>
                    )}

                    {opnames.map(o => (
                      <label key={o.id}
                        className="mb-3 flex gap-3 rounded-xl border p-3">
                        <input type="checkbox"
                          disabled={!owner || !prep || busy}
                          checked={selectedOpnames.includes(o.id)}
                          onChange={e => setSelectedOpnames(prev =>
                            e.target.checked
                              ? [...prev,o.id]
                              : prev.filter(id => id !== o.id)
                          )} />
                        <div className="min-w-0 text-sm">
                          <p className="font-semibold">
                            {o.session_code ?? o.id}
                          </p>
                          <p>{o.opname_type} / {o.status} / {o.total_lines} baris</p>
                          <p>{new Date(o.created_at).toLocaleString("id-ID")}</p>
                          {o.notes && <p className="break-words">{o.notes}</p>}
                        </div>
                      </label>
                    ))}

                    {owner && (
                      <button className={btn}
                        disabled={!prep || busy || !selectedOpnames.length}
                        onClick={() => void cancelOpnames()}>
                        Batalkan Sesi Terpilih
                      </button>
                    )}
                  </section>
                )}

                {tab === "live" && admin && (
                  <section className={panel}>
                    <h2 className="font-bold">Owner Go Live Approval</h2>
                    <p className="mt-3 text-sm">
                      Status sekarang: {state.phase}
                    </p>

                    <p className="my-3 text-sm text-slate-600">
                      Aktivasi hanya setelah opening stock benar,
                      sistem telah di-deploy dan staf siap bekerja.
                    </p>

                    {cutover?.appliedAt && cutover.applied && (
                      <p className="mt-2 text-sm text-slate-600">
                        Audit V4.7.2 tercatat pada {new Date(cutover.appliedAt).toLocaleString("id-ID", { timeZone: "Asia/Jakarta" })} WIB.
                      </p>
                    )}
                    {readinessError && <p role="alert" className="mt-2 text-sm text-red-700">{readinessError}</p>}
                    <div className="my-3 space-y-2 rounded-xl border border-wms-teal/20 bg-wms-mint/15 p-4 text-sm">
                      <p className="font-semibold text-wms-ocean">Normal First</p>
                      <p>Defect &amp; Reject: penghitungan final menyusul. Isolasi dari penjualan wajib.</p>
                      <p>Konfirmasi fisik Normal &amp; Sample: {(readiness?.normal_confirmations ?? 0) > 0 ? "Tercatat (akan divalidasi ulang oleh backend)" : "Belum terverifikasi"}</p>
                      <p>Persetujuan teknis: {readiness?.technical_approved === true ? "Tercatat" : "Belum disetujui"}</p>
                      {readiness?.go_live_at && <p>Go Live: {new Date(readiness.go_live_at).toLocaleString("id-ID", {timeZone:"Asia/Jakarta"})} WIB</p>}
                    </div>
                    {state.phase === "PREPARATION" && owner && <div className="space-y-3">
                      <button type="button" className={secondary} disabled={busy} onClick={() => setTab("qty-refresh")}>Buka Pembaruan Stok Akhir</button>
                      {verified && cutover?.applied && readiness?.technical_approved === true && readiness.normal_confirmations > 0 && <div className="space-y-2">
                        <label className="block text-sm" htmlFor="v474-ready">Ketik SIAP GO LIVE NORMAL</label>
                        <input id="v474-ready" className={field} value={readyConfirmation} disabled={busy} onChange={e => setReadyConfirmation(e.target.value)} />
                        <button type="button" className={btn} disabled={busy || readyConfirmation !== "SIAP GO LIVE NORMAL"} onClick={() => void markReady()}>Tandai READY</button>
                      </div>}
                    </div>}
                    {state.phase === "READY" && owner && <button type="button" className={secondary + " my-3"} disabled={busy} onClick={() => void returnPreparation()}>Kembali ke PREPARATION</button>}
                    {state.phase !== "LIVE" && !cutover?.ready && <p className="mt-2 text-sm text-amber-800">Aktivasi terkunci sampai tiket kesiapan valid.</p>}
                    {owner && state.phase === "READY" && verified && cutover?.ready === true && (
                      <>
                        <input className={field}
                          placeholder="Ketik GO LIVE"
                          value={liveConfirmation}
                          onChange={e => setLiveConfirmation(e.target.value)} />

                        <button className={btn + " mt-3"}
                          disabled={busy || liveConfirmation !== "GO LIVE"}
                          onClick={() => void activate()}>
                          Activate Go Live
                        </button>
                      </>
                    )}
                  </section>
                )}
              </>
            )}
          </div>
        </main>
      </div>
    </div>
  );
}

function StaffAssignment({
  person, warehouses, busy, save
}: {
  person: Staff;
  warehouses: Warehouse[];
  busy: boolean;
  save: (ids: string[]) => void;
}) {
  const [selected, setSelected] =
    useState<string[]>(person.warehouse_ids);

  return (
    <div className="mt-4 rounded-xl border p-4">
      <p className="font-semibold">{person.name || "Tanpa nama profil"}</p>
      <p className="text-xs text-slate-500">
        {person.role} - {person.is_active ? "Aktif" : "Nonaktif"}
      </p>

      <div className="my-3 flex flex-wrap gap-4">
        {warehouses.map(w => (
          <label className="flex items-center gap-2 text-sm" key={w.id}>
            <input type="checkbox"
              disabled={busy}
              checked={selected.includes(w.id)}
              onChange={e => setSelected(prev =>
                e.target.checked
                  ? [...prev,w.id]
                  : prev.filter(id => id !== w.id)
              )} />
            {w.name}
          </label>
        ))}
      </div>

      <button className={secondary}
        disabled={busy}
        onClick={() => {
          if (window.confirm("Simpan penugasan gudang staf?")) {
            save(selected);
          }
        }}>
        Simpan Penugasan
      </button>
    </div>
  );
}
