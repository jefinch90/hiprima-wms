"use client";

import {useRef,useState,type FormEvent} from "react";
import {createClient} from "@/utils/supabase/client";

type Client=ReturnType<typeof createClient>;
export type RepairStatus={
 revision:string; repair_qty:number; cannot_qty:number; repaired_qty:number;
 back_repaired:number; back_unrepaired:number; eta:string|null; vendor_evidence:string;
 arrival_reference:string|null; arrival_on:string|null; created_at:string; actor_name?:string|null;
};
export type VendorLine={sku:string;product:string;qc:string;quantity:number;source_rack?:string|null;defect_note?:string|null;hpp?:number|null;repair?:RepairStatus|null;repair_history?:RepairStatus[];timing?:{age_days:number;approved_days?:number|null;follow_on?:string|null;follow_due:boolean}};
export type VendorDocument={reference:string;posted_at:string;vendor_doc:string|null;vendor_name?:string|null;lines:VendorLine[];can_view_hpp?:boolean;defect_saved_at_post?:boolean};
export const vendorDefectMax=160;
export const isVendorDefect=(qc:string)=>qc.trim().toUpperCase()==="DEFECT";

const fmt=new Intl.NumberFormat("id-ID");
const money=new Intl.NumberFormat("id-ID",{style:"currency",currency:"IDR",maximumFractionDigits:2});
const day=new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Jakarta",year:"numeric",month:"2-digit",day:"2-digit"});
const field="mt-1 block w-full min-w-0 rounded-lg border border-slate-300 bg-white px-2 py-2 text-sm";
const btn="rounded-lg border border-teal-700 px-3 py-2 text-sm font-semibold text-teal-900 disabled:opacity-50";
const errorText=(e:unknown)=>(e&&typeof e==="object"&&"message" in e)?String(e.message):"Belum bisa menyimpan. Buka ulang dokumen, lalu cek statusnya.";

export function VendorRepairLine({line,index,movementId,client,canViewHpp,onSaved}:{
 line:VendorLine;index:number;movementId:string;client:Client;canViewHpp:boolean;onSaved:(doc:VendorDocument)=>void
}){
 const [edit,setEdit]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState("");
 const running=useRef(false);
 const r=line.repair, repair=r?.repair_qty??0,cannot=r?.cannot_qty??0,repaired=r?.repaired_qty??0,br=r?.back_repaired??0,bu=r?.back_unrepaired??0;
 const open=line.quantity-br-bu;
 const fields=[["Akan / disetujui diperbaiki","repair",repair,line.quantity],["Tidak bisa diperbaiki","cannot",cannot,line.quantity],["Sudah diperbaiki","repaired",repaired,line.quantity],["Kembali setelah diperbaiki","br",br,line.quantity],["Kembali tanpa perbaikan","bu",bu,line.quantity]] as const;
 async function save(e:FormEvent<HTMLFormElement>){
  e.preventDefault();if(running.current)return;
  const f=new FormData(e.currentTarget),v=(key:string)=>String(f.get(key)??"").trim(),n=(key:string)=>v(key)===""?-1:Number(v(key));
  const [rp,cn,rd,rb,ub]=["repair","cannot","repaired","br","bu"].map(n);
  if(![rp,cn,rd,rb,ub].every(x=>Number.isInteger(x)&&x>=0)||rp+cn>line.quantity||rd>rp||rb>rd||ub>cn||rb<br||ub<bu){
   setError("Periksa jumlah: hasil vendor tidak boleh melebihi Qty dikirim, dan Qty kembali harus sesuai hasilnya.");return;
  }
  const newArrival=rb>br||ub>bu, today=day.format(new Date());
  if(newArrival&&(!v("arrivalRef")||!v("arrivalOn")||v("arrivalOn")>today)){setError("Isi tanggal dan nomor bukti terima untuk tambahan Qty kembali.");return;}
  running.current=true;setBusy(true);setError("");
  try{
   const res=await client.rpc("wms_update_vendor_repair",{p_movement_id:movementId,p_line_no:index+1,p_expected_revision:r?.revision??null,p_repair_qty:rp,p_cannot_qty:cn,p_repaired_qty:rd,p_back_repaired:rb,p_back_unrepaired:ub,p_eta:rp>rb?v("eta")||null:null,p_vendor_evidence:v("evidence"),p_arrival_reference:newArrival?v("arrivalRef"):null,p_arrival_on:newArrival?v("arrivalOn"):null});
   if(res.error)throw res.error;
   const doc=res.data as VendorDocument;
   if(!doc?.lines?.[index]?.repair)throw Error("Status belum bisa diverifikasi. Buka ulang dokumen sebelum menyimpan lagi.");
   onSaved(doc);setEdit(false);
  }catch(e){setError(errorText(e));}finally{setBusy(false);running.current=false;}
 }
 const dateLabel=(iso:string)=>new Intl.DateTimeFormat("id-ID",{day:"numeric",month:"short",year:"numeric",timeZone:"UTC"}).format(new Date(iso+"T12:00:00Z"));
 const waiting=line.quantity-repair-cannot;
 const next=line.timing?.follow_on;
 return <section className="rounded-xl border border-slate-200 bg-white p-3 sm:p-4">
   <div className="flex flex-wrap items-start justify-between gap-2">
     <div><h3 className="font-semibold">Progres barang</h3>
       {line.timing&&<p className="text-xs text-slate-600">{open>0?"Sejak posting keluar":"Sampai kembali lengkap"}: {fmt.format(line.timing.age_days)} hari</p>}
     </div>
     <button type="button" className={btn} disabled={busy} onClick={()=>{setEdit(!edit);setError("");}}>{edit?"Batal":"Update status"}</button>
   </div>
   <dl className="mt-3 grid grid-cols-3 gap-1.5 sm:gap-2">
     {[["Dikirim",line.quantity,"bg-slate-50 text-slate-900"],["Sudah kembali",br+bu,"bg-teal-50 text-teal-950"],["Belum kembali",open,"bg-amber-50 text-amber-950"]].map(([label,value,tone])=>
       <div key={label} className={"min-w-0 rounded-lg px-2 py-2 sm:px-3 "+tone}><dt className="min-h-8 text-xs font-medium sm:min-h-0">{label}</dt>
         <dd className="text-xl font-bold tabular-nums sm:text-2xl">{fmt.format(Number(value))}<span className="ml-1 text-xs font-medium">pcs</span></dd>
       </div>)}
   </dl>
   {next&&<div className={"mt-3 flex flex-wrap items-baseline justify-between gap-x-3 rounded-lg px-3 py-2 "+
     (line.timing?.follow_due?"bg-rose-50 text-rose-900":"bg-slate-50 text-slate-800")}>
     <b>{line.timing?.follow_due?"Perlu follow-up":"Follow-up berikutnya"}</b><span className="font-medium">{dateLabel(next)}</span>
   </div>}
   <div className="mt-3 border-t border-slate-200 pt-3">
     <h4 className="text-sm font-semibold">Jawaban vendor</h4>
     <dl className="mt-1 divide-y divide-slate-100 text-sm">
       <div className="flex justify-between gap-3 py-1"><dt>Belum dijawab</dt><dd className="font-semibold">{fmt.format(waiting)} pcs</dd></div>
       <div className="flex justify-between gap-3 py-1"><dt>Disetujui untuk diperbaiki</dt><dd className="font-semibold">{fmt.format(repair)} pcs</dd></div>
       <div className="flex justify-between gap-3 py-1"><dt>Tidak bisa diperbaiki</dt><dd className="font-semibold">{fmt.format(cannot)} pcs</dd></div>
     </dl>
     {repair>0&&<p className="mt-2 text-xs font-medium text-slate-700">Selesai diperbaiki: {fmt.format(repaired)} dari {fmt.format(repair)} pcs</p>}
     {repair>br&&r?.eta&&r.eta!==next&&<p className="mt-1 text-xs text-slate-700">Estimasi balik: {dateLabel(r.eta)}</p>}
     {repair>br&&r?.eta&&r.eta===next&&<p className="mt-1 text-xs text-slate-700">Tanggal follow-up mengikuti estimasi balik vendor.</p>}
     {repair>br&&!r?.eta&&<p className="mt-1 text-xs text-slate-700">Estimasi balik belum diberikan.</p>}
   </div>
   {(canViewHpp||line.defect_note||r||!!line.repair_history?.length)&&<details className="mt-3 border-t border-slate-100 pt-2 text-xs">
     <summary className="cursor-pointer font-semibold text-teal-900">Bukti, riwayat{canViewHpp?" & HPP":""}</summary>
     <div className="mt-2 space-y-1">
       {line.defect_note&&<p className="break-words">Defect: {line.defect_note}</p>}
       {line.timing?.approved_days!=null&&<p>Persetujuan perbaikan dicatat {fmt.format(line.timing.approved_days)} hari lalu.</p>}
       {r?.arrival_reference&&<p className="break-words">Bukti terima terakhir: {r.arrival_reference}{r.arrival_on?" · "+dateLabel(r.arrival_on):""}</p>}
       {canViewHpp&&<p className="font-medium">{line.hpp!=null?"HPP/pcs "+money.format(line.hpp)+" · Nilai belum kembali "+money.format(line.hpp*open):"HPP saat posting tidak tersedia"}</p>}
       {!!line.repair_history?.length&&<ol className="divide-y divide-slate-200">{line.repair_history.map(h=><li key={h.revision} className="py-1.5">
         <b>{h.actor_name||"Petugas tidak tersedia"}</b> · {new Date(h.created_at).toLocaleString("id-ID",{timeZone:"Asia/Jakarta"})} WIB
         <p>Perbaikan {fmt.format(h.repair_qty)} · Tidak bisa {fmt.format(h.cannot_qty)} · Sudah kembali {fmt.format(h.back_repaired+h.back_unrepaired)} pcs</p>
         <p className="break-words">{h.vendor_evidence}{h.arrival_reference?" · Bukti terima "+h.arrival_reference:""}</p>
       </li>)}</ol>}
     </div>
   </details>}
   {edit&&<form onSubmit={save} className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
     {fields.map(([label,name,value,max])=><label key={name} className="text-xs">{label} (pcs)<input className={field} type="number" name={name} defaultValue={value} min={0} max={max} step={1} required disabled={busy}/></label>)}
     <label className="text-xs">Estimasi balik perbaikan<input className={field} type="date" name="eta" defaultValue={r?.eta??""} disabled={busy}/></label>
     <label className="text-xs sm:col-span-2">Bukti / konfirmasi vendor<input className={field} name="evidence" maxLength={160} defaultValue={r?.vendor_evidence??""} placeholder="Contoh: WA vendor 20 Des, disetujui 6 pcs" required disabled={busy}/></label>
     <label className="text-xs">Tanggal terima fisik <span>(jika Qty kembali bertambah)</span><input className={field} type="date" name="arrivalOn" max={day.format(new Date())} disabled={busy}/></label>
     <label className="text-xs">No. bukti terima fisik<input className={field} name="arrivalRef" maxLength={100} disabled={busy}/></label>
     <p className="text-xs text-slate-600 sm:col-span-2">Isi jumlah kumulatif, bukan tambahan hari ini. Stok tetap dicatat melalui penerimaan barang.</p>
     {error&&<p role="alert" className="text-xs text-rose-800 sm:col-span-2">{error}</p>}
     <button className={btn+" sm:col-span-2"} disabled={busy}>{busy?"Menyimpan…":"Simpan status"}</button>
   </form>}
 </section>;
}

type QueueRow={reference:string;warehouse:string;vendor:string|null;movement_id:string;qty:number;waiting:number;repair:number;cannot:number;repaired:number;back:number;eta:string|null;age_days?:number;follow_on?:string|null;follow_due?:boolean;value_open?:number|null;hpp_missing_qty?:number|null};
export function VendorRepairQueue({client,warehouseId,onOpen}:{client:Client;warehouseId:string;onOpen:(id:string,reference:string)=>void}){
 const [items,setItems]=useState<QueueRow[]|null>(null),[busy,setBusy]=useState(false),[err,setErr]=useState(""),[page,setPage]=useState(0),[status,setStatus]=useState("all");
 async function load(p:number,filter=status){
  setBusy(true);setErr("");
  try{const r=await client.rpc("wms_vendor_repair_queue",{p_warehouse_id:warehouseId||null,p_offset:p*40,p_status:filter});
   if(r.error)throw r.error;if(!Array.isArray(r.data))throw Error("Daftar tracking belum tersedia");
   setItems(r.data as QueueRow[]);setPage(p);
  }catch(e){setErr(errorText(e));}finally{setBusy(false);}
 }
 return <details className="rounded-2xl border border-teal-200 bg-white px-4 py-3 shadow-sm sm:px-5">
  <summary className="cursor-pointer text-base font-semibold text-wms-ocean">Pantau Retur Vendor</summary>
  <div className="mt-2 space-y-2"><p className="text-xs text-slate-600">Patokan follow-up: 3 hari kalender jika belum ada jawaban atau estimasi. Jika ada estimasi, cek saat jatuh tempo dan barang belum kembali.</p><button type="button" disabled={busy} className={btn} onClick={()=>void load(items?page:0)}>{busy?"Memuat…":items?"Muat ulang tracking":"Muat daftar retur defect"}</button>
  <label className="block text-xs font-medium">Saring status<select className={field+" max-w-xs"} value={status} disabled={busy}
    onChange={e=>{const next=e.target.value;setStatus(next);setItems(null);void load(0,next);}}>
    <option value="all">Semua retur defect</option><option value="follow">Perlu follow-up</option><option value="waiting">Menunggu jawaban vendor</option>
    <option value="late">Lewat estimasi</option><option value="open">Belum kembali lengkap</option>
    <option value="cannot">Ada yang tidak bisa diperbaiki</option><option value="closed">Sudah kembali lengkap</option>
  </select></label>
  {err&&<p role="alert" className="text-sm text-rose-800">{err}</p>}
  {items&&!items.length&&<p className="text-sm">Belum ada retur DEFECT pada halaman ini.</p>}
  {items?.slice(0,40).map(r=><article key={r.movement_id} className="rounded-lg border border-slate-200 p-2.5 text-sm">
    <button type="button" className="break-all font-semibold text-teal-900 underline" onClick={()=>onOpen(r.movement_id,r.reference)}>{r.reference}</button>
    <p className="text-xs">{r.warehouse} · {r.vendor||"Vendor belum tercatat"}</p>
    <p className="mt-1 text-xs">Kirim {fmt.format(r.qty)} · Menunggu jawaban {fmt.format(r.waiting)} · Tidak bisa {fmt.format(r.cannot)} · Kembali {fmt.format(r.back)} pcs</p>
    {r.age_days!=null&&<p className="mt-1 text-xs">{r.back===r.qty?"Sampai kembali lengkap":"Sejak posting keluar"}: {fmt.format(r.age_days)} hari</p>}
    {r.follow_on&&<p className={r.follow_due?"mt-1 text-xs font-semibold text-rose-800":"mt-1 text-xs text-slate-600"}>
      {r.follow_due?"Perlu follow-up":"Follow-up berikutnya"}: {r.follow_on}
    </p>}
    <p className="mt-1 text-xs font-medium">Belum kembali {fmt.format(r.qty-r.back)} pcs{r.eta?" · Estimasi terdekat "+r.eta:""}{r.eta&&r.eta<day.format(new Date())?" · Lewat estimasi":""}</p>
    {r.hpp_missing_qty!=null&&r.hpp_missing_qty>0?<p className="text-xs">HPP belum tersedia untuk {fmt.format(r.hpp_missing_qty)} pcs yang belum kembali.</p>:
     r.value_open!=null&&<p className="text-xs">Nilai belum kembali: {money.format(r.value_open)}</p>}
  </article>)}
  {items&&<div className="flex flex-wrap items-center gap-2 text-xs"><button type="button" className={btn} disabled={busy||page===0} onClick={()=>void load(page-1)}>Sebelumnya</button> Halaman {page+1} <button type="button" className={btn} disabled={busy||items.length<=40} onClick={()=>void load(page+1)}>Berikutnya</button></div>}
  </div>
 </details>;
}
