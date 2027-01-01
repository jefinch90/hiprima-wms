"use client";

import {useEffect,useRef,useState,type FormEvent,type ReactNode} from "react";
import {ArrowRight, RefreshCw} from "lucide-react";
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
const shortDate=new Intl.DateTimeFormat("id-ID",{day:"numeric",month:"short",year:"numeric",timeZone:"Asia/Jakarta"});
const dayLabel=(value:string)=>shortDate.format(new Date(value+"T00:00:00+07:00"));
type QueuePage={rows:QueueRow[];error:string;request:string};
export function VendorRepairQueue({client,warehouseId,warehouseFilter,refreshKey,onOpen}:{
 client:Client;warehouseId:string;warehouseFilter:ReactNode;refreshKey:number;onOpen:(id:string,reference:string)=>void
}){
 const [page,setPage]=useState(0),[status,setStatus]=useState("follow"),[retry,setRetry]=useState(0);
 const [result,setResult]=useState<QueuePage|null>(null);
 const request=JSON.stringify([warehouseId,page,status,retry,refreshKey]);
 useEffect(()=>{
  let current=true;
  async function load(){
   try{
    const r=await client.rpc("wms_vendor_repair_queue",{p_warehouse_id:warehouseId||null,p_offset:page*40,p_status:status});
    if(r.error)throw r.error;
    if(!Array.isArray(r.data))throw Error("Daftar tracking belum tersedia.");
    if(current)setResult({rows:r.data as QueueRow[],error:"",request});
   } catch(e){if(current)setResult({rows:[],error:errorText(e),request});}
  }
  void load();
  return ()=>{current=false;};
 },[client,warehouseId,page,status,request]);
 const busy=result?.request!==request;
 const items=busy?[]:result.rows;
 const err=busy?"":result.error;
 const heading=status==="follow"?"Perlu follow-up":status==="closed"?"Sudah kembali lengkap":"Daftar retur vendor";
 return <section aria-label="Daftar pemantauan retur" className="vr-queue sfx-stagger space-y-4">
  <div className="vr-filters sfx-card grid grid-cols-2 gap-2 rounded-2xl border border-slate-200 bg-white p-3 sm:grid-cols-[minmax(0,260px)_minmax(0,260px)_1fr] sm:gap-4 sm:p-4">
   {warehouseFilter}
   <label className="block min-w-0 text-sm font-semibold text-slate-700">Status retur<select className={field+" min-h-11"} value={status}
    onChange={e=>{setPage(0);setStatus(e.target.value);}}>
     <option value="follow">Perlu follow-up</option><option value="all">Semua status</option><option value="waiting">Menunggu jawaban vendor</option>
     <option value="late">Lewat estimasi</option><option value="open">Belum kembali lengkap</option>
     <option value="cannot">Tidak bisa diperbaiki</option><option value="closed">Sudah kembali lengkap</option>
   </select></label>
  </div>
  <div className="vr-head flex min-w-0 items-center justify-between gap-2">
   <h2 className="text-lg font-bold text-wms-ocean">{heading}</h2>
   <button type="button" onClick={()=>setRetry(n=>n+1)} disabled={busy} className="inline-flex min-h-10 shrink-0 items-center gap-2 rounded-lg border border-slate-200 bg-white px-2.5 text-xs font-semibold text-teal-900 disabled:opacity-50"><RefreshCw size={14} aria-hidden="true"/> Muat ulang</button>
  </div>
  {busy&&<div role="status" aria-label="Memuat daftar retur" className="vr-skel space-y-2">{[0,1,2].map(i=><div key={i} className="rounded-2xl border border-slate-200 bg-white p-4"><span className="sfx-skel w-1/2"/><span className="sfx-skel mt-2 w-1/3"/></div>)}</div>}
  {err&&<p role="alert" className="rounded-xl bg-rose-50 p-4 text-sm text-rose-800">{err}</p>}
  {!busy&&!err&&!items.length&&<p className="rounded-xl border border-slate-200 bg-white p-4 text-sm text-slate-700">
   {page>0?"Tidak ada retur pada halaman ini.":status==="follow"?"Tidak ada retur yang perlu follow-up sekarang. Pilih Semua status untuk lihat daftar lainnya.":"Tidak ada retur yang sesuai dengan filter."}</p>}
  {items.slice(0,40).map(r=>{
   const open=r.qty-r.back;
   const late=Boolean(open>0&&r.eta&&r.eta<day.format(new Date()));
   const next=open===0?"Sudah kembali lengkap":late&&r.eta?"Lewat estimasi "+dayLabel(r.eta):
    r.follow_on?(r.follow_due?"Follow-up sejak ":"Follow-up ")+dayLabel(r.follow_on):
    r.eta?"Estimasi "+dayLabel(r.eta):r.waiting>0?"Menunggu jawaban vendor":"Belum ada estimasi";
   return <article key={r.movement_id} className="vr-item sfx-card sfx-lift grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-2 rounded-2xl border border-slate-200 bg-white px-3 py-3 sm:grid-cols-[minmax(0,1.2fr)_minmax(0,.75fr)_minmax(0,1fr)_auto] sm:px-4">
    <div className="min-w-0"><h3 className="break-words text-base font-bold text-wms-ocean">{r.vendor||"Vendor belum tercatat"}</h3><p className="break-words text-xs text-slate-600">{r.reference} · {r.warehouse}</p></div>
    <p className="max-w-32 text-right text-sm font-semibold text-slate-800 sm:max-w-none sm:text-left">{open>0?fmt.format(open)+" pcs belum kembali":fmt.format(r.back)+" pcs kembali"}</p>
    <p className={late||r.follow_due?"text-sm font-semibold text-amber-900":"text-sm text-slate-600"}>{next}</p>
    <button type="button" aria-haspopup="dialog" aria-controls="posted-vendor-print-preview" aria-label={"Lihat detail "+r.reference}
      onClick={()=>onOpen(r.movement_id,r.reference)} className="inline-flex min-h-10 items-center justify-center gap-1.5 rounded-lg border border-teal-200 px-2.5 text-xs font-bold text-teal-900 hover:bg-teal-50">Lihat detail <ArrowRight aria-hidden="true" size={14}/></button>
   </article>;
  })}
  {!busy&&!err&&(page>0||items.length>40)&&<div className="flex flex-wrap items-center gap-2 text-xs"><button type="button" className={btn} disabled={page===0} onClick={()=>setPage(p=>p-1)}>Sebelumnya</button> Halaman {page+1} <button type="button" className={btn} disabled={items.length<=40} onClick={()=>setPage(p=>p+1)}>Berikutnya</button></div>}
  {!busy&&!err&&items.length>0&&<p className="text-xs text-slate-600">Rincian barang, bukti, dan HPP (sesuai akses) ada di Lihat detail.</p>}
 </section>;
}
