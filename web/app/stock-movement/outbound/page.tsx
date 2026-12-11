"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { ArrowLeftRight, PackageMinus, Printer } from "lucide-react";
import Sidebar from "@/components/Sidebar";
import { createClient } from "@/utils/supabase/client";
import type { ReactNode } from "react";

// Outbound-specific header: independent of unreleased global DesignSystem changes.
function OutboundPageHeader({eyebrow,title,description,actions}:{eyebrow:string;title:ReactNode;description?:ReactNode;actions?:ReactNode}) {
 return <header className="min-w-0 rounded-2xl px-6 py-6 md:px-7 md:py-7" style={{background:"linear-gradient(105deg,#15313b,#087c80 52%,#15313b)",color:"#fff"}}>
  <div className="flex flex-wrap items-start justify-between gap-4">
   <div className="min-w-0 flex-1"><p className="text-xs font-bold tracking-widest" style={{color:"#fde047"}}>{eyebrow}</p><h1 className="mt-2 text-2xl font-bold tracking-tight md:text-3xl" style={{color:"#fff"}}>{title}</h1>{description&&<p className="mt-2 text-sm" style={{color:"#fff"}}>{description}</p>}</div>
   {actions&&<div className="shrink-0 max-w-full">{actions}</div>}
  </div>
 </header>;
}

type Catalog = {
  variant_id:string; sku:string; product_code:string; product_name:string;
  color:string; size:string; barcode:string|null; location_id:string; rack:string;
  available:number; warehouse_key:string;
};
type Line = Catalog & {
  key:string; transaction_type:string; channel:string|null; order_ref:string;
  qty:string; notes:string;
};
type Control = { role?:string; phase?:string; warehouses?:{key:string;is_active:boolean;can_operate:boolean}[] };
type Payload = {
  variant_id:string; location_id:string; qty:number; transaction_type:string;
  channel:string|null; warehouse_key:string; order_ref:string; notes:string;
  transaction_date:string;
};
type Pending = { id:string; payload:Payload[] };
type Draft = {
  project:string; account_id:string; type:string; channel:string; warehouse:string;
  order:string; lines:Line[]; transaction_date:string;
};
type Review = { lines:number; qty:number; phase:string; validated:boolean };
type ReceiptLine = { movement_no:number; order_ref:string; sku:string; warehouse_key:string; location_id:string; qty:number; stock_before:number; stock_after:number };
type Receipt = Review & { request_id:string; batch_reference?:string; transaction_date?:string; status:string; receipt:ReceiptLine[] };
type DailyBatch = { request_id:string; batch_reference:string; transaction_date:string; posted_at:string; actor:string; channel:string; warehouse_key:string; qty:number; lines:number; receipt:ReceiptLine[] };
type Daily = { date:string; batch_count:number; batch_qty:number; total_lines:number; batches:DailyBatch[] };

const CHANNELS=["TikTok Shop","Shopee","Tokopedia","Lazada","Website","WhatsApp","Offline Store","Bazaar/Event","Wholesale/Reseller","Other"];
const TYPES=[["sale","Sale"],["sample","Sample"],["giveaway","Giveaway"],["internal_use","Internal Use"],["other","Other"]];
const field="min-w-0 w-full rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-sm text-slate-900";
const btn="rounded-xl bg-teal-700 px-4 py-2.5 text-sm font-semibold text-white disabled:bg-slate-200 disabled:text-slate-600 disabled:cursor-not-allowed";
const secondary="rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold disabled:opacity-40";
const section="min-w-0 rounded-2xl border border-slate-200 bg-white p-4 md:p-6 shadow-sm";
const fmt=(n:number)=>n.toLocaleString("id-ID");
const norm=(x:string)=>x.trim().toLowerCase();
const wh=(x:string)=>x==="STORE"?"Gudang Offline Store":"Gudang Utama";
const route=(c:string)=>c==="Offline Store"?"STORE":"UTAMA";
function isBackendMissingError(error:unknown){
 const text=typeof error==="object"&&error!==null&&"message" in error?String((error as {message?:unknown}).message??""):String(error);
 const code=typeof error==="object"&&error!==null&&"code" in error?String((error as {code?:unknown}).code??""):"";
 return code==="PGRST202"||/Could not find the function|schema cache|PGRST202/i.test(text);
}
function friendlyBackendError(error:unknown){
 if(isBackendMissingError(error))return "Backend Smart Outbound belum diaktifkan. Posting dan rekap massal masih terkunci.";
 return typeof error==="object"&&error!==null&&"message" in error?String((error as {message?:unknown}).message??"Permintaan gagal"):String(error);
}
function num(s:string,integer=false){if(!/^\d+(?:\.\d{1,2})?$/.test(s.trim()))return NaN;const n=Number(s);return Number.isFinite(n)&&(!integer||Number.isSafeInteger(n))?n:NaN;}
function printText(value:unknown){return String(value??"").replace(/[&<>"']/g,c=>(({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"} as Record<string,string>)[c]??c));}
function todayJakarta(){return new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Jakarta",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date()).replaceAll("/","-");}
export default function SmartOutbound(){
 const [db]=useState(()=>createClient());
 const [control,setControl]=useState<Control>({});
 const [type,setType]=useState("sale");
 const [channel,setChannel]=useState("");
 const [warehouse,setWarehouse]=useState("UTAMA");
 const [order,setOrder]=useState("");
 const [search,setSearch]=useState("");
 const [catalog,setCatalog]=useState<Catalog[]>([]);
 const [lines,setLines]=useState<Line[]>([]);
 const [busy,setBusy]=useState(false);
 const [message,setMessage]=useState("");
 const [review,setReview]=useState<Review|null>(null);
 const [receipt,setReceipt]=useState<Receipt|null>(null);
 const [pending,setPending]=useState<Pending|null>(null);
 const [storageKey,setStorageKey]=useState("");
 const [draftKey,setDraftKey]=useState("");
 const [storageIssue,setStorageIssue]=useState("");
 const [draftStatus,setDraftStatus]=useState("");
 const [pickingOpen,setPickingOpen]=useState(false);
 const [daily,setDaily]=useState<Daily|null>(null);
 const [dailyLoading,setDailyLoading]=useState(false);
 const [backendReady,setBackendReady]=useState<boolean|null>(null);
 const lock=useRef(false);
 const searchInput=useRef<HTMLInputElement>(null);
 const transactionDate=todayJakarta();
 const allowed=["owner","admin","warehouse_manager","warehouse_staff"].includes(control.role??"");
 const scope=type==="sale"?route(channel):warehouse;
 const ready=allowed&&backendReady!==false&&(type!=="sale"||!!channel)&&!!control.warehouses?.some(w=>w.key===scope&&w.is_active&&w.can_operate);

 const refresh=useCallback(async()=>{
  const {data,error}=await db.rpc("wms_control_state");
  if(error)throw error;
  const d=data as Control;if(!d?.role||!d?.phase)throw Error("Status tidak tersedia");
  setControl(d);return d;
 },[db]);
 const loadDaily=useCallback(async()=>{
  setDailyLoading(true);
  try{
   const {data,error}=await db.rpc("wms_outbound_batch_daily_v1",{p_date:todayJakarta()});
    if(error){
     if(isBackendMissingError(error)){setBackendReady(false);setDaily(null);setMessage(friendlyBackendError(error));return;}
     throw error;
    }
    setBackendReady(true);
   setDaily((data??null) as Daily|null);
   }catch(e){setDaily(null);setMessage(friendlyBackendError(e));}finally{setDailyLoading(false);}
 },[db]);
 useEffect(()=>{let active=true;void(async()=>{
  try{
   await refresh();if(!active)return;
   const {data:auth,error:authError}=await db.auth.getUser();
   if(authError||!auth.user)throw Error("Sesi login tidak dapat diverifikasi");
   if(!active)return;
   const pendingKey="hiprima-outbound-pending-v1:"+auth.user.id;
   const localDraftKey="hiprima-outbound-draft-v2:"+auth.user.id+":hiprima-wms";
   setStorageKey(pendingKey);setDraftKey(localDraftKey);
   const rawPending=localStorage.getItem(pendingKey);
   if(rawPending){
    const saved=JSON.parse(rawPending) as Pending;
    if(!saved||typeof saved.id!=="string"||!Array.isArray(saved.payload)||saved.payload.length<1||saved.payload.length>500)throw Error("Request tersimpan tidak valid");
    setPending(saved);
   }
   const rawDraft=localStorage.getItem(localDraftKey);
   if(rawDraft){
    const draft=JSON.parse(rawDraft) as Draft;
    if(draft.project!=="hiprima-wms"||draft.account_id!==auth.user.id)throw Error("Draft tidak sesuai akun atau project");
    if(!Array.isArray(draft.lines)||draft.lines.length>500)throw Error("Draft tidak valid");
    setType(draft.type||"sale");setChannel(draft.channel||"");setWarehouse(draft.warehouse||"UTAMA");
    setOrder(draft.order||"");setLines(draft.lines||[]);
    setDraftStatus("Draft dipulihkan — belum diposting");
   }
   await loadDaily();
  }catch(e){
   if(active){
    if(isBackendMissingError(e)){setBackendReady(false);setStorageIssue(friendlyBackendError(e));}
    else setStorageIssue(friendlyBackendError(e));
   }
  }
 })();return()=>{active=false};},[db,loadDaily,refresh]);

 useEffect(()=>{
  if(!draftKey||pending) return;
  const timer=window.setTimeout(()=>{
   if(lines.length>0){
    const draft:Draft={project:"hiprima-wms",account_id:draftKey.split(":")[1],type,channel,warehouse,order,transaction_date:transactionDate,lines};
    localStorage.setItem(draftKey,JSON.stringify(draft));setDraftStatus("Draft tersimpan — belum diposting");
   }
  },250);return()=>window.clearTimeout(timer);
 },[draftKey,lines,type,channel,warehouse,order,transactionDate,pending]);

 async function run(fn:()=>Promise<void>){if(lock.current)return;lock.current=true;setBusy(true);setMessage("");try{await fn();}catch(e){setMessage(friendlyBackendError(e));}finally{setBusy(false);lock.current=false;}}
 function change(next:Line[]){setLines(next);setReview(null);setReceipt(null);}
 function clearSearch(){setCatalog([]);setSearch("");setReview(null);}
 async function find(t:string,c:string|null,w:string,q:string){const {data,error}=await db.rpc("wms_outbound_batch_catalog_v1",{p_type:t,p_channel:c,p_warehouse:w,p_search:q});if(error)throw error;if(!Array.isArray(data))throw Error("Respons katalog tidak valid");return data as Catalog[];}
 async function lookup(scan=false){
  if(!ready||!search.trim())return;
  await run(async()=>{
   const rs=await find(type,type==="sale"?channel:null,scope,search);setCatalog(rs);
   if(!rs.length)throw Error("Tidak ada stok normal sesuai gudang/channel");
   if(scan){
    const exact=rs.filter(x=>norm(x.sku)===norm(search)||x.barcode===search.trim());
    if(exact.length===1){add(exact[0]);clearSearch();searchInput.current?.focus();}
    else if(exact.length>1)setMessage("SKU ditemukan pada beberapa rak; pilih rak yang diambil.");
   }
  });
 }
 function add(x:Catalog){
  if(!ready||x.warehouse_key!==scope)return;
  if(pending)return;
  const found=lines.find(l=>l.variant_id===x.variant_id&&l.location_id===x.location_id&&norm(l.order_ref)===norm(order)&&l.transaction_type===type&&l.channel===(type==="sale"?channel:null));
  if(found){change(lines.map(l=>l.key===found.key?{...l,qty:String(Number(l.qty||0)+1)}:l));clearSearch();searchInput.current?.focus();return;}
  if(lines.length>=500){setMessage("Maksimal 500 baris");return;}
  change([...lines,{...x,key:crypto.randomUUID(),transaction_type:type,channel:type==="sale"?channel:null,order_ref:order.trim(),qty:"1",notes:""}]);
  clearSearch();searchInput.current?.focus();
 }
 function update(key:string,patch:Partial<Line>){change(lines.map(l=>l.key===key?{...l,...patch}:l));}
 function payload():Payload[]{return lines.map(l=>({variant_id:l.variant_id,location_id:l.location_id,qty:num(l.qty,true),transaction_type:l.transaction_type,channel:l.channel,warehouse_key:l.warehouse_key,order_ref:l.order_ref.trim(),notes:l.notes.trim(),transaction_date:transactionDate}));}
 const totals=new Map<string,number>();
 for(const l of lines){const k=l.variant_id+"/"+l.location_id;totals.set(k,(totals.get(k)||0)+Number(l.qty));}
 const total=lines.reduce((s,l)=>s+(Number(l.qty)||0),0);
 const uniqSku=new Set(lines.map(l=>l.variant_id)).size;
 const uniqLocations=new Set(lines.map(l=>l.location_id)).size;
 const refs=new Set(lines.map(l=>l.order_ref.trim()).filter(Boolean)).size;
 function lineError(l:Line){
  const qty=num(l.qty,true);
  if(!Number.isSafeInteger(qty)||qty<1||qty>100000)return "Qty tidak valid";
  if(l.order_ref.length>120||l.notes.length>500)return "Order/catatan terlalu panjang";
  if((totals.get(l.variant_id+"/"+l.location_id)||0)>l.available)return "Total permintaan melebihi stok rak";
  return "";
 }
 const invalid=lines.length===0||lines.some(l=>!!lineError(l));
 const picking=[...new Map(lines.map(l=>[l.variant_id+"/"+l.location_id,l])).entries()].map(([k,l])=>({...l,pick:totals.get(k)||0})).sort((a,b)=>a.rack.localeCompare(b.rack)||a.sku.localeCompare(b.sku));

 async function preview(){if(invalid||pending||backendReady!==true)return;await run(async()=>{const {data,error}=await db.rpc("wms_outbound_batch_validate_v1",{p_rows:payload()});if(error)throw error;const r=data as Review;if(!r.validated||r.lines!==lines.length||Number(r.qty)!==total)throw Error("Preview tidak cocok");setReview(r);await refresh();await loadDaily();});}
 async function post(){
  if(!allowed||(!review&&!pending)||!storageKey||storageIssue||backendReady!==true)return;
  await run(async()=>{
   const state=await refresh();if(state.phase!=="LIVE")throw Error("Transaksi terkunci sampai Go Live");
   const {data:auth,error:authError}=await db.auth.getUser();
   if(authError||!auth.user||storageKey!== "hiprima-outbound-pending-v1:"+auth.user.id)throw Error("Sesi berubah. Muat ulang tanpa menghapus penyimpanan browser.");
   const savedRaw=localStorage.getItem(storageKey);const saved=savedRaw?JSON.parse(savedRaw) as Pending:null;
   if(saved&&!pending){setPending(saved);throw Error("Ada request belum terselesaikan. Ulangi request yang sama.");}
   if(saved&&pending&&JSON.stringify(saved)!==JSON.stringify(pending))throw Error("Request berubah di tab lain. Muat ulang.");
   if(!pending&&!window.confirm(`Posting ${lines.length} baris / ${fmt(total)} pcs?`))return;
   const p=pending||{id:crypto.randomUUID(),payload:payload()};
   localStorage.setItem(storageKey,JSON.stringify(p));setPending(p);
   const {data,error}=await db.rpc("wms_outbound_batch_post_v1",{p_request_id:p.id,p_rows:p.payload});
   if(error){
    throw Error(error.message+" | Request ID dipertahankan. Ulangi request yang sama; jangan buat batch baru.");
   }
   const r=data as Receipt;
   if(!r||r.status!=="POSTED"||r.request_id!==p.id||r.lines!==p.payload.length||Number(r.qty)!==p.payload.reduce((n,l)=>n+l.qty,0)||!Array.isArray(r.receipt)||r.receipt.length!==p.payload.length)throw Error("Receipt belum terverifikasi. Ulangi request yang sama.");
   localStorage.removeItem(storageKey);if(draftKey)localStorage.removeItem(draftKey);
   setReceipt(r);setPending(null);setReview(null);setLines([]);setCatalog([]);setDraftStatus("");
   setMessage("POSTED — batch berhasil dan saldo direkonsiliasi.");
   await loadDaily();
  });
 }
 function clearCart(){
  if(pending)return;
  if(!window.confirm("Kosongkan keranjang dan draft yang belum diposting?"))return;
  if(draftKey)localStorage.removeItem(draftKey);
  change([]);setDraftStatus("");
 }
 function cancelDraft(){
  if(pending){setMessage("Draft pending tidak boleh dibatalkan sampai status posting diketahui.");return;}
  if(!window.confirm("Batalkan draft yang belum diposting?"))return;
  if(draftKey)localStorage.removeItem(draftKey);
  change([]);setDraftStatus("");
 }
 function printPicking(){
  const win=window.open("","_blank","width=960,height=700");if(!win){setMessage("Popup diblokir.");return;}
  const d=win.document;d.title="Hi.PRIMA — Picking List";
  d.body.innerHTML=`<h1>Hi.PRIMA — Picking List</h1><p>${printText(fmt(total))} pcs · DRAFT — bukan bukti posting</p><table border="1" cellpadding="8" cellspacing="0"><thead><tr><th>Gudang</th><th>Rak</th><th>SKU</th><th>Produk</th><th>Qty</th><th>Order</th></tr></thead><tbody>${picking.map(l=>`<tr><td>${printText(wh(l.warehouse_key))}</td><td>${printText(l.rack)}</td><td>${printText(l.sku)}</td><td>${printText(l.product_name)}</td><td>${printText(l.pick)}</td><td>${printText(l.order_ref||"-")}</td></tr>`).join("")}</tbody></table>`;
  win.opener=null;win.focus();win.print();
 }
 function printReceipt(){
  if(!receipt)return;
  const win=window.open("","_blank","width=960,height=700");if(!win){setMessage("Popup diblokir.");return;}
  const d=win.document;d.title="Hi.PRIMA — Bukti Barang Keluar";
  d.body.innerHTML=`<h1>Hi.PRIMA — Bukti Barang Keluar</h1><p>Batch: ${printText(receipt.batch_reference||receipt.request_id)}<br/>Tanggal: ${printText(receipt.transaction_date||transactionDate)}<br/>Total: ${printText(fmt(receipt.qty))} pcs</p><table border="1" cellpadding="8" cellspacing="0"><thead><tr><th>Movement</th><th>Referensi</th><th>SKU</th><th>Qty</th><th>Stok sebelum</th><th>Stok sesudah</th></tr></thead><tbody>${receipt.receipt.map(r=>`<tr><td>${printText(r.movement_no)}</td><td>${printText(r.order_ref)}</td><td>${printText(r.sku)}</td><td>${printText(r.qty)}</td><td>${printText(r.stock_before)}</td><td>${printText(r.stock_after)}</td></tr>`).join("")}</tbody></table>`;
  win.opener=null;win.focus();win.print();
 }
 const channelSummary=new Map<string,number>();const warehouseSummary=new Map<string,number>();
 for(const b of daily?.batches||[]){channelSummary.set(b.channel,(channelSummary.get(b.channel)||0)+b.qty);warehouseSummary.set(b.warehouse_key,(warehouseSummary.get(b.warehouse_key)||0)+b.qty);}
 const dailySkuCount=new Set((daily?.batches||[]).flatMap(b=>b.receipt.map(r=>r.sku))).size;

 return <div className="min-h-screen w-full max-w-full overflow-x-hidden bg-slate-50"><div className="flex min-h-screen w-full max-w-full"><Sidebar/><main className="min-w-0 max-w-full flex-1 overflow-x-hidden p-4 md:p-8"><div className="mx-auto grid w-full min-w-0 max-w-[1600px] gap-5">
 <OutboundPageHeader eyebrow="PERGERAKAN STOK" title="Barang Keluar" description="Scan atau cari SKU, masukkan jumlah, lalu periksa stok sebelum posting." actions={<div className="flex flex-wrap items-center gap-2"><span className="inline-flex items-center gap-2 rounded-full bg-amber-300 px-3 py-2 text-xs font-bold text-wms-ocean"><PackageMinus size={15}/>{control.phase||"Status belum tersedia"}</span><button className="rounded-xl border border-white/40 bg-white/10 px-3 py-2 text-sm font-semibold text-white" disabled={busy} onClick={()=>void run(async()=>{await refresh();await loadDaily();})}>Muat ulang</button><Link className="inline-flex min-h-10 items-center gap-2 rounded-xl border border-white/40 bg-white px-3 py-2 text-sm font-semibold text-wms-ocean" href="/stock-movement/"><ArrowLeftRight aria-hidden="true" size={16} style={{color:"#d6a64f"}}/>Kembali</Link></div>}/>
 {storageIssue&&<div role="alert" className="rounded-xl border border-red-300 bg-red-50 p-4 text-sm text-red-800">Posting dinonaktifkan: {storageIssue}</div>}
 {backendReady===false&&!storageIssue&&<div role="status" className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900"><b>Backend belum aktif.</b> Pencarian, review dan posting belum tersedia.</div>}
 {draftStatus&&<div className="rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">{draftStatus}</div>}
 {message&&!(backendReady===false&&message==="Backend Smart Outbound belum diaktifkan. Posting dan rekap massal masih terkunci.")&&<div role="status" className="break-words rounded-xl border border-slate-300 bg-white p-4 text-sm print:hidden">{message}</div>}
 {!allowed?<div className={section}>Akses batch belum terverifikasi.</div>:<>
 {control.phase!=="LIVE"&&backendReady===true&&!storageIssue&&<div role="status" className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900"><b>Mode persiapan.</b> Pencarian dan review tersedia. Posting terkunci hingga Go Live.</div>}
 <fieldset disabled={busy||!!pending} className="grid min-w-0 gap-5 print:hidden disabled:opacity-80">
 <section className={section}><h2 className="text-lg font-bold">01 · Informasi transaksi</h2><div className="mt-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
  <label>Jenis transaksi<select className={field} disabled={lines.length>0} value={type} onChange={e=>{setType(e.target.value);clearSearch();}}>{TYPES.map(([v,l])=><option key={v} value={v}>{l}</option>)}</select></label>
  {type==="sale"?<label>Sales Channel<select className={field} disabled={lines.length>0} value={channel} onChange={e=>{setChannel(e.target.value);clearSearch();}}><option value="">Pilih channel dahulu</option>{CHANNELS.map(c=><option key={c}>{c}</option>)}</select></label>:<label>Gudang<select className={field} disabled={lines.length>0} value={warehouse} onChange={e=>{setWarehouse(e.target.value);clearSearch();}}><option value="UTAMA">Gudang Utama</option><option value="STORE">Gudang Offline Store</option></select></label>}
  <label>Gudang asal<div className={field}>{type!=="sale"||channel?wh(scope):"Pilih channel dahulu"}</div></label>
  <label>Tanggal transaksi<input className={field} value={transactionDate} readOnly/></label>
  <label>Nomor order asli (opsional)<input className={field} value={order} maxLength={120} onChange={e=>setOrder(e.target.value)} placeholder="Opsional"/></label>
 </div></section>
 <section className={section}><h2 className="text-lg font-bold">02 · Cari atau scan SKU</h2><div className="mt-3 flex flex-wrap gap-2"><input ref={searchInput} className={field+" flex-1 min-w-[160px]"} disabled={!ready} value={search} onChange={e=>{setSearch(e.target.value);setCatalog([]);}} onKeyDown={e=>{if(e.key==="Enter"){e.preventDefault();void lookup(true);}}} placeholder="Scan barcode atau cari SKU, nama produk"/><button className={btn} disabled={!ready||search.trim().length<2} onClick={()=>void lookup()}>Cari SKU</button></div><div className="mt-3 max-h-80 overflow-y-auto">{catalog.map(x=><div key={x.variant_id+"/"+x.location_id} className="flex flex-wrap items-center justify-between gap-2 border-b py-3"><div className="min-w-0 break-words"><strong>{x.sku} · {x.product_name}</strong><p className="text-sm text-slate-500">{x.color} / {x.size} · Rak {x.rack} · Stok {x.available}</p></div><button className={secondary} onClick={()=>add(x)}>+ Tambah</button></div>)}</div></section>
 <section className={section}><h2 className="text-lg font-bold">03 · Keranjang barang keluar</h2><p className="my-2 text-sm text-slate-500">{uniqSku} SKU unik · {lines.length} baris · {fmt(total)} pcs · {refs} referensi · {uniqLocations} lokasi rak</p><div className="w-full overflow-x-auto"><table className="w-full min-w-[880px] text-left text-sm"><thead><tr className="bg-slate-100"><th className="p-2">Order / Channel</th><th className="p-2">SKU / Produk</th><th className="p-2">Gudang / Rak</th><th className="p-2">Stok</th><th className="p-2">Qty</th><th className="p-2">Sisa estimasi</th><th className="p-2">Catatan</th><th></th></tr></thead><tbody>{lines.map(l=>{const err=lineError(l);const remaining=l.available-(totals.get(l.variant_id+"/"+l.location_id)||0);return <tr key={l.key} className={err?"border-b bg-red-50 align-top":"border-b align-top"}><td className="p-2"><input aria-label="Order" className={field} value={l.order_ref} onChange={e=>update(l.key,{order_ref:e.target.value})}/><small>{l.channel||l.transaction_type}</small></td><td className="p-2"><strong>{l.sku}</strong><p>{l.product_name}</p><small>{l.color} / {l.size}</small></td><td className="p-2">{wh(l.warehouse_key)} / {l.rack}</td><td className="p-2">{l.available}</td><td className="p-2"><input aria-label="Qty" className={field+" w-20"} inputMode="numeric" value={l.qty} onChange={e=>update(l.key,{qty:e.target.value})}/>{err&&<div className="mt-1 text-xs text-red-700">{err}</div>}</td><td className="p-2">{remaining}</td><td className="p-2"><input aria-label="Catatan" className={field} maxLength={500} value={l.notes} onChange={e=>update(l.key,{notes:e.target.value})}/></td><td className="p-2"><button className="font-semibold text-red-700" onClick={()=>change(lines.filter(x=>x.key!==l.key))}>Hapus</button></td></tr>;})}</tbody></table></div>{!lines.length&&<p className="py-6 text-center text-sm text-slate-500">Belum ada barang.</p>}<div className="mt-4 flex flex-wrap gap-2"><button className={btn} disabled={invalid||!!pending} onClick={()=>void preview()}>Periksa stok</button><button className={secondary} disabled={!lines.length||!!pending} onClick={clearCart}>Kosongkan</button>{draftStatus&&<button className={secondary} disabled={!!pending} onClick={cancelDraft}>Batalkan draft</button>}</div></section>
 </fieldset>
 {lines.length>0&&<section className={section}><div className="flex flex-wrap items-center justify-between gap-3"><div><h2 className="text-lg font-bold">Picking List</h2><p className="text-sm text-slate-500">Opsional — draft pengambilan, bukan bukti posting.</p></div><button className={secondary} onClick={()=>setPickingOpen(v=>!v)}>{pickingOpen?"Sembunyikan":"Tampilkan"}</button></div>{pickingOpen&&<><div className="my-3 flex flex-wrap gap-2"><button className={secondary} disabled={invalid} onClick={printPicking}><Printer size={15} className="mr-2 inline"/>Cetak Draft</button></div><div className="overflow-x-auto"><table className="w-full min-w-[500px] text-left text-sm"><thead><tr className="bg-slate-100"><th className="p-2">Gudang</th><th>Rak</th><th>SKU</th><th>Produk</th><th>Qty</th><th>Order</th></tr></thead><tbody>{picking.map(l=><tr className="border-b" key={l.variant_id+"/"+l.location_id}><td className="p-2">{wh(l.warehouse_key)}</td><td>{l.rack}</td><td>{l.sku}</td><td>{l.product_name}</td><td>{l.pick}</td><td>{l.order_ref||"-"}</td></tr>)}</tbody></table></div></>}</section>}
 <section className={section+" print:hidden"}><h2 className="text-lg font-bold">04 · Daily monitoring & posting</h2><div className="mt-3 grid gap-3 sm:grid-cols-3"><div className="rounded-xl border p-3"><span className="text-xs text-slate-500">Batch hari ini</span><div className="text-xl font-bold">{daily?.batch_count??0}</div></div><div className="rounded-xl border p-3"><span className="text-xs text-slate-500">SKU unik hari ini</span><div className="text-xl font-bold">{dailySkuCount}</div></div><div className="rounded-xl border p-3"><span className="text-xs text-slate-500">Qty hari ini</span><div className="text-xl font-bold">{fmt(daily?.batch_qty??0)}</div></div></div><div className="mt-3 flex flex-wrap gap-2">{[...channelSummary].map(([k,v])=><span key={k} className="rounded-full bg-slate-100 px-3 py-2 text-xs">{k}: {fmt(v)}</span>)}{[...warehouseSummary].map(([k,v])=><span key={k} className="rounded-full bg-wms-mint px-3 py-2 text-xs">{wh(k)}: {fmt(v)}</span>)}</div>{dailyLoading&&<p className="mt-2 text-sm text-slate-500">Memuat rekap hari ini...</p>}<div className="mt-3 max-h-72 overflow-y-auto">{daily?.batches.map(b=><details className="border-b py-2" key={b.request_id}><summary className="cursor-pointer font-semibold">{b.batch_reference||b.request_id} · {fmt(b.qty)} pcs · {wh(b.warehouse_key)} · {b.channel}</summary><p className="mt-2 text-xs text-slate-500">{new Date(b.posted_at).toLocaleString("id-ID")} · {b.lines} movement</p><div className="mt-2 overflow-x-auto"><table className="w-full min-w-[650px] text-left text-sm"><thead><tr><th>Movement</th><th>Referensi</th><th>SKU</th><th>Qty</th></tr></thead><tbody>{b.receipt.map(r=><tr className="border-b" key={r.movement_no}><td>{r.movement_no}</td><td>{r.order_ref}</td><td>{r.sku}</td><td>{r.qty}</td></tr>)}</tbody></table></div></details>)}</div>{review&&<p className="my-3 rounded-xl border border-teal-200 bg-teal-50 p-3 text-teal-800">Preview valid: {review.lines} baris, {review.qty} pcs.</p>}{pending&&<p className="my-3 break-all rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">Request terkunci {pending.id}. Ulangi request yang sama jika respons belum jelas.</p>}<div className="mt-3 flex flex-wrap gap-2"> <button className={btn} disabled={busy||!allowed||!storageKey||!!storageIssue||backendReady!==true||control.phase!=="LIVE"||(!review&&!pending)} onClick={()=>void post()}>{pending?"Coba ulang request yang sama":"Posting barang keluar"}</button>{receipt&&<button className={secondary} onClick={printReceipt}><Printer size={15} className="mr-2 inline"/>Cetak bukti</button>}</div>{receipt&&<div className="mt-4"><strong>POSTED · {receipt.batch_reference||receipt.request_id}</strong><p>{receipt.lines} baris / {fmt(receipt.qty)} pcs</p></div>}</section>
 </>}</div></main></div></div>;
}
