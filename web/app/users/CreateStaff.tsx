"use client";

import { FormEvent, useEffect, useRef, useState, useMemo } from "react";
import { createClient } from "@/utils/supabase/client";

type StaffRole = "warehouse_staff" | "warehouse_manager" | "viewer" | "operational_manager" | "sales_coordinator";
type Warehouse = { warehouse_id: string; warehouse_name: string; warehouse_key: string; is_active: boolean };
type Created = { created: boolean; email_sent: boolean; message: string };
const input = "w-full min-w-0 rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-sm text-slate-900 outline-none focus:border-[#087f80] focus:ring-2 focus:ring-[#087f80]/20";

export default function CreateStaff({ onCreated }: { onCreated: () => Promise<void> }) {
  const db = useMemo(() => createClient(), []);
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<StaffRole>("warehouse_staff");
  const [warehouses, setWarehouses] = useState<Warehouse[]>([]);
  const [ids, setIds] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [warehouseReady, setWarehouseReady] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<Created | null>(null);
  const submitLock = useRef(false);
  const needsWarehouse = role !== "viewer" && role !== "sales_coordinator";
  const allWarehouse = role === "operational_manager";
  const selectedIds = allWarehouse ? warehouses.map(w => w.warehouse_id) : ids;

  useEffect(() => {
    if (!open) return;
    let mounted = true;
    void (async () => {
      try {
        const response = await db.rpc("wms_list_warehouses");
        if (!mounted) return;
        if (response.error) throw response.error;
        setWarehouses(((response.data ?? []) as Warehouse[]).filter(w => w.is_active && ["UTAMA", "STORE"].includes(w.warehouse_key)));
        setWarehouseReady(true);
      } catch {
        if (mounted) setError("Daftar gudang tidak dapat dimuat. Tutup dan buka kembali formulir.");
      }
    })();
    return () => { mounted = false; };
  }, [db, open]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitLock.current) return;
    setError(""); setResult(null);
    if (name.trim().length < 2 || !email.trim() || (needsWarehouse && (allWarehouse ? selectedIds.length !== 2 : !selectedIds.length))) {
      setError("Lengkapi nama, email dan minimal satu gudang untuk staf atau manajer."); return;
    }
    submitLock.current = true; setBusy(true);
    try {
      const response = await db.functions.invoke("wms-create-staff", {
        body: { full_name: name.trim(), email: email.trim().toLowerCase(), role, warehouse_ids: needsWarehouse ? selectedIds : [] }
      });
      if (response.error) {
        let message = "Pembuatan akun belum dapat dikonfirmasi. Periksa daftar pengguna sebelum mencoba lagi.";
        const context = (response.error as { context?: Response }).context;
        if (context && typeof context.json === "function") {
          try { const body = await context.json(); if (typeof body?.message === "string") message = body.message; } catch { /* retain safe message */ }
        }
        throw new Error(message);
      }
      const data = response.data as Created | null;
      if (!data?.created) throw new Error("Hasil pembuatan belum dapat dikonfirmasi. Periksa daftar pengguna.");
      setResult(data); setName(""); setEmail(""); setIds([]); setOpen(false);
      try { await onCreated(); } catch { /* account already created; no retry */ }
    } catch (e) { setError(e instanceof Error ? e.message : "Gagal membuat akun."); }
    finally { submitLock.current = false; setBusy(false); }
  }

  return <section className="mb-6 min-w-0 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="min-w-0"><div className="flex items-center gap-2"><span aria-hidden="true" className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-violet-100 text-lg font-bold text-violet-700">+</span><h2 className="font-bold text-slate-900">Tambah akun staf</h2></div><p className="mt-1 text-sm text-slate-500">Buat akun personal dan tentukan akses gudangnya.</p></div>
      <button type="button" aria-expanded={open} aria-controls="staff-create-form" disabled={busy} onClick={() => { setOpen(!open); setError(""); setResult(null); if (!open) { setWarehouseReady(false); setIds([]); } }} className="rounded-xl bg-[#087f80] px-4 py-2.5 text-sm font-semibold !text-white hover:bg-[#09666b] focus-visible:ring-2 focus-visible:ring-[#087f80] disabled:opacity-50">{open ? "Tutup formulir" : "+ Tambah akun"}</button>
    </div>
    {result && <div role="status" className={`mt-4 rounded-xl border p-3 text-sm ${result.email_sent ? "border-emerald-200 bg-emerald-50 text-emerald-800" : "border-amber-200 bg-amber-50 text-amber-900"}`}>{result.message}</div>}
    {open && <form id="staff-create-form" onSubmit={submit} className="mt-5 space-y-4 border-t border-slate-100 pt-4" aria-busy={busy}>
      <fieldset disabled={busy} className="grid min-w-0 gap-4 sm:grid-cols-2">
        <label className="block text-sm font-medium text-slate-700">Nama lengkap<input className={`${input} mt-1.5`} required minLength={2} maxLength={100} value={name} onChange={e => setName(e.target.value)} autoComplete="off" placeholder="Nama staf" /></label>
        <label className="block text-sm font-medium text-slate-700">Email staf<input className={`${input} mt-1.5`} type="email" required maxLength={254} value={email} onChange={e => setEmail(e.target.value)} autoComplete="off" placeholder="nama@perusahaan.com" /></label>
        <label className="block text-sm font-medium text-slate-700">Hak akses<select className={`${input} mt-1.5`} value={role} onChange={e => { setRole(e.target.value as StaffRole); setIds([]); }}><option value="warehouse_staff">Warehouse Staff</option><option value="warehouse_manager">Warehouse Manager</option><option value="operational_manager">Operational Manager</option><option value="sales_coordinator">Sales Coordinator</option><option value="viewer">Viewer</option></select></label>
        {needsWarehouse && <fieldset className="min-w-0 rounded-xl border border-slate-200 p-3"><legend className="px-1 text-sm font-medium text-slate-700">Penempatan gudang</legend>{!warehouseReady && <p className="text-xs text-slate-500">Memuat gudang...</p>}{warehouseReady && !warehouses.length && <p className="text-xs text-red-700">Tidak ada gudang aktif.</p>}{warehouses.map(w => <label key={w.warehouse_id} className="flex items-center gap-2 py-1.5 text-sm"><input type="checkbox" disabled={allWarehouse} checked={selectedIds.includes(w.warehouse_id)} onChange={e => setIds(old => e.target.checked ? [...old, w.warehouse_id] : old.filter(id => id !== w.warehouse_id))} className="h-4 w-4 accent-[#087f80]" />{w.warehouse_name}</label>)}</fieldset>}
      </fieldset>
      <p className="rounded-xl bg-slate-50 p-3 text-xs text-slate-600">Akun dibuat tanpa password yang diketahui admin. Staf menerima email untuk mengatur password sendiri. Operational Manager mencakup kedua gudang aktif. Sales Coordinator dan Viewer tidak diberi penempatan gudang operasional.</p>
      {error && <div role="alert" className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800">{error}</div>}
      <button type="submit" disabled={busy || (needsWarehouse && (!warehouseReady || (allWarehouse ? selectedIds.length !== 2 : !selectedIds.length)))} className="w-full rounded-xl bg-[#087f80] px-4 py-3 text-sm font-semibold !text-white hover:bg-[#09666b] disabled:opacity-50 sm:w-auto">{busy ? "Membuat akun..." : "Buat akun & kirim email"}</button>
    </form>}
  </section>;
}
