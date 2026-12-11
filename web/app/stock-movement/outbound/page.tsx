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
const TYPES=[["sale","Penjualan"],["sample","Sampel"],["giveaway","Hadiah"],["internal_use","Pemakaian internal"],["other","Lainnya"]];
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
 const [orderDetails,setOrderDetails]=useState<boolean|null>(null);
 const [dailyOpen,setDailyOpen]=useState(false);
 const [online,setOnline]=useState(true);
 const [hydrated,setHydrated]=useState(false);
 const [searchMessage,setSearchMessage]=useState("");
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
 const focusAfterScan=useRef(false);
 const transactionDate=todayJakarta();
 const allowed=["owner","admin","warehouse_manager","warehouse_staff"].includes(control.role??"");
 const scope=type==="sale"?route(channel):warehouse;
 const ready=allowed&&hydrated&&online&&backendReady===true&&(type!=="sale"||!!channel)&&!!control.warehouses?.some(w=>w.key===scope&&w.is_active&&w.can_operate);

 useEffect(()=>{const sync=()=>{setOnline(navigator.onLine);if(!navigator.onLine)setReview(null);};sync();window.addEventListener("online",sync);window.addEventListener("offline",sync);return()=>{window.removeEventListener("online",sync);window.removeEventListener("offline",sync);};},[]);
 useEffect(()=>{if(!busy&&ready&&!pending&&focusAfterScan.current){focusAfterScan.current=false;searchInput.current?.focus();}},[busy,ready,pending]);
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
   setHydrated(true);
   await loadDaily();
  }catch(e){
   if(active){
    if(isBackendMissingError(e)){setBackendReady(false);setStorageIssue(friendlyBackendError(e));}
    else setStorageIssue(friendlyBackendError(e));
   }
  }
 })();return()=>{active=false};},[db,loadDaily,refresh]);

 function persistDraft(next:Line[]){
  if(!draftKey||pending||!hydrated||storageIssue)return false;
  try{
   if(!next.length){localStorage.removeItem(draftKey);setDraftStatus("");return true;}
   const draft:Draft={project:"hiprima-wms",account_id:draftKey.split(":")[1],type,channel,warehouse,order,transaction_date:transactionDate,lines:next};
   localStorage.setItem(draftKey,JSON.stringify(draft));setDraftStatus("Draft tersimpan - belum diposting");return true;
  }catch{setStorageIssue("Draft tidak dapat disimpan. Jangan tutup halaman; periksa penyimpanan browser.");return false;}
 }
 useEffect(()=>{persistDraft(lines);},[draftKey,lines,type,channel,warehouse,order,transactionDate,pending,hydrated,storageIssue]);

 async function run(fn:()=>Promise<void>,searchAction=false){if(lock.current)return;lock.current=true;setBusy(true);setMessage("");if(searchAction)setSearchMessage("");try{await fn();}catch(e){(searchAction?setSearchMessage:setMessage)(friendlyBackendError(e));}finally{setBusy(false);lock.current=false;}}
 function change(next:Line[]){if(!persistDraft(next))return;setLines(next);setReview(null);setReceipt(null);setMessage("");return true;}
 function clearSearch(){setCatalog([]);setSearch("");setSearchMessage("");setReview(null);}
 async function find(t:string,c:string|null,w:string,q:string){const {data,error}=await db.rpc("wms_outbound_batch_catalog_v1",{p_type:t,p_channel:c,p_warehouse:w,p_search:q});if(error)throw error;if(!Array.isArray(data))throw Error("Respons katalog tidak valid");return data as Catalog[];}
 async function lookup(scan=false){
  if(!ready||!search.trim())return;
  await run(async()=>{
   const rs=(await find(type,type==="sale"?channel:null,scope,search)).sort((a,b)=>Number(b.available)-Number(a.available)||a.rack.localeCompare(b.rack,undefined,{numeric:true}));setCatalog(rs);
   if(!rs.length)throw Error("Tidak ada stok normal sesuai gudang/channel");
   if(scan){
    const exact=rs.filter(x=>norm(x.sku)===norm(search)||x.barcode===search.trim());
    if(exact.length===1){add(exact[0]);}
    else if(exact.length>1)setSearchMessage("SKU tersedia di beberapa rak. Pilih rak fisik yang akan diambil.");
   }
  },true);
 }
 function add(x:Catalog){
  if(!ready||x.warehouse_key!==scope)return;
  if(pending)return;
  const found=lines.find(l=>l.variant_id===x.variant_id&&l.location_id===x.location_id&&norm(l.order_ref)===norm(order)&&l.transaction_type===type&&l.channel===(type==="sale"?channel:null));
  if(found){change(lines.map(l=>l.key===found.key?{...l,qty:String(Number(l.qty||0)+1)}:l));clearSearch();focusAfterScan.current=true;if(!lock.current){focusAfterScan.current=false;searchInput.current?.focus();}return;}
  if(lines.length>=500){setMessage("Maksimal 500 baris");return;}
  change([...lines,{...x,key:crypto.randomUUID(),transaction_type:type,channel:type==="sale"?channel:null,order_ref:order.trim(),qty:"1",notes:""}]);
  clearSearch();focusAfterScan.current=true;if(!lock.current){focusAfterScan.current=false;searchInput.current?.focus();}
 }
 function update(key:string,patch:Partial<Line>){change(lines.map(l=>l.key===key?{...l,...patch}:l));}
 function payload():Payload[]{return lines.map(l=>({variant_id:l.variant_id,location_id:l.location_id,qty:num(l.qty,true),transaction_type:l.transaction_type,channel:l.channel,warehouse_key:l.warehouse_key,order_ref:l.order_ref.trim(),notes:l.notes.trim(),transaction_date:transactionDate}));}
 const totals=new Map<string,number>();
 for(const l of lines){const k=l.variant_id+"/"+l.location_id;totals.set(k,(totals.get(k)||0)+Number(l.qty));}
 const total=lines.reduce((s,l)=>s+(Number(l.qty)||0),0);
 const uniqSku=new Set(lines.map(l=>l.variant_id)).size;
 const uniqLocations=new Set(lines.map(l=>l.location_id)).size;
 const refs=new Set(lines.map(l=>l.order_ref.trim()).filter(Boolean)).size;
 const hasDetails=!!order.trim()||lines.some(l=>!!l.order_ref.trim()||!!l.notes.trim());
 const showDetails=orderDetails??hasDetails;
 const orderLabel=(items:Line[])=>{const byOrder=new Map<string,number>();for(const l of items){const k=l.order_ref.trim()||"Tanpa order";byOrder.set(k,(byOrder.get(k)||0)+Number(l.qty));}return [...byOrder].map(([k,q])=>k+" ("+q+" pcs)").join("; ");};
 function lineError(l:Line){
  const qty=num(l.qty,true);
  if(!Number.isSafeInteger(qty)||qty<1||qty>100000)return "Qty tidak valid";
  if(l.order_ref.length>120||l.notes.length>500)return "Order/catatan terlalu panjang";
  if((totals.get(l.variant_id+"/"+l.location_id)||0)>l.available)return "Total permintaan melebihi stok rak";
  return "";
 }
 const invalid=lines.length===0||lines.some(l=>!!lineError(l));
 const picking=[...new Map(lines.map(l=>[l.variant_id+"/"+l.location_id,l])).entries()].map(([k,l])=>({...l,pick:totals.get(k)||0,orderSummary:orderLabel(lines.filter(x=>x.variant_id+"/"+x.location_id===k))})).sort((a,b)=>a.rack.localeCompare(b.rack)||a.sku.localeCompare(b.sku));

 async function preview(){if(invalid||pending||backendReady!==true||!online||storageIssue||lock.current)return;setReview(null);await run(async()=>{const {data,error}=await db.rpc("wms_outbound_batch_validate_v1",{p_rows:payload()});if(error)throw error;const r=data as Review;if(!r.validated||r.lines!==lines.length||Number(r.qty)!==total)throw Error("Preview tidak cocok");await refresh();if(!navigator.onLine)throw Error("Koneksi terputus. Periksa stok kembali.");setReview(r);});}
 async function post(){
  if(!allowed||(!review&&!pending)||(!pending&&invalid)||!storageKey||storageIssue||!online||backendReady!==true)return;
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
   setReceipt(r);setPending(null);setReview(null);setLines([]);setCatalog([]);setDraftStatus("");setOrder("");setOrderDetails(null);setPickingOpen(false);
   setMessage("POSTED — batch berhasil dan saldo direkonsiliasi.");
   await loadDaily();
  });
 }
 function clearCart(){
  if(pending||busy)return;
  if(!window.confirm("Kosongkan keranjang dan hapus draft yang belum diposting?"))return;
  if(!change([]))return;setOrder("");setOrderDetails(null);clearSearch();setPickingOpen(false);
 }
 function nextTransaction(){if(pending||busy)return;setReceipt(null);setMessage("");setOrder("");setOrderDetails(null);clearSearch();setPickingOpen(false);searchInput.current?.focus();}
 function printPicking(){
  const win=window.open("","_blank","width=960,height=700");if(!win){setMessage("Popup diblokir.");return;}
  const d=win.document;d.title="Hi.PRIMA — Picking List";
  d.body.innerHTML=`<h1>Hi.PRIMA — Picking List</h1><p>${printText(fmt(total))} pcs · DRAFT — bukan bukti posting</p><table border="1" cellpadding="8" cellspacing="0"><thead><tr><th>Gudang</th><th>Rak</th><th>SKU</th><th>Produk</th><th>Qty</th><th>Order</th></tr></thead><tbody>${picking.map(l=>`<tr><td>${printText(wh(l.warehouse_key))}</td><td>${printText(l.rack)}</td><td>${printText(l.sku)}</td><td>${printText(l.product_name)}</td><td>${printText(l.pick)}</td><td>${printText(l.orderSummary)}</td></tr>`).join("")}</tbody></table>`;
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
 <OutboundPageHeader eyebrow="PERGERAKAN STOK" title="Barang Keluar" description="Scan atau cari SKU, masukkan jumlah, lalu periksa stok sebelum posting." actions={<div className="flex flex-wrap items-center gap-2"><span className="inline-flex items-center gap-2 rounded-full bg-amber-300 px-3 py-2 text-xs font-bold text-wms-ocean"><PackageMinus size={15}/>{control.phase==="LIVE"?"Aktif":control.phase==="PREPARATION"?"Mode Persiapan":control.phase||"Memuat status"}</span><button className="rounded-xl border border-white/40 bg-white/10 px-3 py-2 text-sm font-semibold text-white" disabled={busy} onClick={()=>void run(async()=>{await refresh();await loadDaily();})}>Muat ulang</button><Link className="inline-flex min-h-10 items-center gap-2 rounded-xl border border-white/40 bg-white px-3 py-2 text-sm font-semibold text-wms-ocean" href="/stock-movement/"><ArrowLeftRight aria-hidden="true" size={16} style={{color:"#d6a64f"}}/>Kembali</Link></div>}/>
 {storageIssue&&<div role="alert" className="rounded-xl border border-red-300 bg-red-50 p-4 text-sm text-red-800">Posting dinonaktifkan: {storageIssue}</div>}
 {backendReady===false&&!storageIssue&&<div role="status" className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900"><b>Backend belum aktif.</b> Pencarian, review dan posting belum tersedia.</div>}
 {!allowed?<div className={section}>Akses batch belum terverifikasi.</div>:<>
 {control.phase!=="LIVE"&&backendReady===true&&!storageIssue&&<div role="status" className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900"><b>Mode persiapan.</b> Pencarian dan review tersedia. Posting terkunci hingga Go Live.</div>}
 {!online&&<div role="alert" className="rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm">Koneksi terputus. Draft tetap di browser ini jika penyimpanan tersedia. Sambungkan internet sebelum melanjutkan.</div>}
 <fieldset disabled={busy||!!pending} className="grid min-w-0 gap-5 print:hidden disabled:opacity-80">
 <section className={section}><h2 className="text-lg font-bold">01 · Informasi transaksi</h2><div className="mt-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
  <label>Jenis transaksi<select className={field} disabled={lines.length>0} value={type} onChange={e=>{setType(e.target.value);clearSearch();}}>{TYPES.map(([v,l])=><option key={v} value={v}>{l}</option>)}</select></label>
  {type==="sale"?<label>Channel penjualan<select className={field} disabled={lines.length>0} value={channel} onChange={e=>{setChannel(e.target.value);clearSearch();}}><option value="">Pilih channel dahulu</option>{CHANNELS.map(c=><option key={c}>{c}</option>)}</select></label>:<label>Gudang<select className={field} disabled={lines.length>0} value={warehouse} onChange={e=>{setWarehouse(e.target.value);clearSearch();}}><option value="UTAMA">Gudang Utama</option><option value="STORE">Gudang Offline Store</option></select></label>}
  <div>Gudang asal{type==="sale"?" (otomatis)":""}<div className="mt-1 rounded-xl bg-teal-50 px-3 py-2.5 text-sm font-semibold text-teal-900">{type!=="sale"||channel?wh(scope):"Pilih channel dahulu"}</div></div>
  <label>Tanggal transaksi<input className={field} value={transactionDate} readOnly/></label>
 </div>{lines.length>0&&<p className="mt-2 text-xs text-slate-500">Channel dan gudang terkunci selama keranjang berisi barang. Selesaikan atau kosongkan keranjang untuk mengganti.</p>}
 <div className="mt-3"><button type="button" className={secondary+" text-xs"} aria-expanded={showDetails} onClick={()=>setOrderDetails(!showDetails)}>{showDetails?"Sembunyikan detail tambahan":"Detail tambahan (opsional)"}</button>{!showDetails&&hasDetails&&<span className="ml-2 text-xs text-slate-600">Detail tersimpan{order.trim()?"; order SKU berikutnya: "+order:""}</span>}</div>
 {showDetails&&<label className="mt-3 block max-w-lg text-sm">Nomor order untuk SKU berikutnya (opsional)<input className={field} value={order} maxLength={120} onChange={e=>setOrder(e.target.value)} placeholder="Kosongkan untuk referensi otomatis"/></label>}</section>
 <section className={section}><h2 className="text-lg font-bold">02 · Scan atau cari barang</h2><div className="mt-3 flex flex-wrap gap-2"><input ref={searchInput} className={field+" flex-1 min-w-[160px]"} disabled={!ready||!!storageIssue} value={search} onChange={e=>{setSearch(e.target.value);setCatalog([]);setSearchMessage("");}} onKeyDown={e=>{if(e.key==="Enter"){e.preventDefault();void lookup(true);}}} placeholder="Scan barcode atau cari SKU, nama produk"/><button className={btn} disabled={!ready||!!storageIssue||search.trim().length<2} onClick={()=>void lookup()}>Cari SKU</button></div>
 <p className="mt-2 text-xs text-slate-500">{!channel&&type==="sale"?"Pilih channel dahulu untuk mulai scan.":"Scan berulang menambah jumlah pada SKU, rak dan order yang sama. Jika ada beberapa rak, pilih lokasi fisik."}</p>{searchMessage&&<p role="status" className="mt-2 rounded-lg bg-amber-50 p-3 text-sm text-amber-900">{searchMessage}</p>}
 <div className="mt-3 max-h-80 overflow-y-auto">{catalog.map(x=><div key={x.variant_id+"/"+x.location_id} className="flex flex-wrap items-center justify-between gap-2 border-b py-3"><div className="min-w-0 break-words"><strong>{x.sku} · {x.product_name}</strong><p className="text-sm text-slate-500">{x.color} / {x.size} · Rak {x.rack} · Stok {x.available}{catalog.filter(r=>r.variant_id===x.variant_id).length>1&&catalog.find(r=>r.variant_id===x.variant_id)?.location_id===x.location_id&&<span className="ml-2 font-semibold text-teal-700">Rekomendasi: stok terbanyak</span>}</p></div><button className={secondary} onClick={()=>add(x)}>+ Tambah</button></div>)}</div></section>
 </fieldset>
 <section className={section+" print:hidden"} aria-label="Keranjang barang keluar"><fieldset disabled={busy||!!pending} className="min-w-0 disabled:opacity-80"><div className="flex flex-wrap items-center justify-between gap-2"><h2 className="text-lg font-bold">03 · Keranjang barang keluar</h2>{lines.length>0&&!pending&&<span className="rounded-full bg-amber-50 px-3 py-1 text-xs font-semibold text-amber-900">{draftStatus||"Belum diposting"}</span>}</div>
 <p className="my-3 text-sm text-slate-600"><b>{uniqSku} SKU · {fmt(total)} pcs</b> · {uniqLocations} lokasi rak{showDetails?" · "+refs+" referensi":""}</p>
 <div className="w-full overflow-x-auto"><table className={"w-full text-left text-sm "+(showDetails?"min-w-[850px]":"min-w-[570px]")}><thead><tr className="bg-slate-100"><th className="p-2">SKU / Produk</th><th className="p-2">Gudang / Rak</th><th className="p-2">Stok</th><th className="w-[180px] p-2">Qty</th><th className="p-2">Sisa estimasi</th>{showDetails&&<><th className="p-2">Nomor order</th><th className="p-2">Catatan</th></>}<th></th></tr></thead><tbody>{lines.map(l=>{const err=lineError(l);const remaining=l.available-(totals.get(l.variant_id+"/"+l.location_id)||0);const q=num(l.qty,true);return <tr key={l.key} className={err?"border-b bg-red-50 align-top":"border-b align-top"}><td className="p-2"><strong>{l.sku}</strong><p>{l.product_name}</p><small>{l.color} / {l.size}</small></td><td className="p-2">{wh(l.warehouse_key)} / <b>{l.rack}</b></td><td className="p-2">{l.available}</td><td className="p-2"><div className="inline-flex w-[164px] items-center gap-1"><button type="button" aria-label={"Kurangi "+l.sku} className={secondary+" px-2"} disabled={!Number.isSafeInteger(q)||q<=1} onClick={()=>update(l.key,{qty:String(q-1)})}>−</button><input aria-label="Qty" className="w-[76px] min-w-0 rounded-xl border border-slate-300 bg-white px-1 py-2.5 text-center text-sm tabular-nums text-slate-900" inputMode="numeric" value={l.qty} onChange={e=>update(l.key,{qty:e.target.value})}/><button type="button" aria-label={"Tambah "+l.sku} className={secondary+" px-2"} disabled={!Number.isSafeInteger(q)||q<1||q>=100000||remaining<=0} onClick={()=>update(l.key,{qty:String(q+1)})}>+</button></div>{err&&<div className="mt-1 text-xs text-red-700">{err}</div>}</td><td className="p-2">{remaining}</td>{showDetails&&<><td className="p-2"><input aria-label="Order" className={field} value={l.order_ref} onChange={e=>update(l.key,{order_ref:e.target.value})} placeholder="Opsional" maxLength={120}/></td><td className="p-2"><input aria-label="Catatan" className={field} maxLength={500} value={l.notes} onChange={e=>update(l.key,{notes:e.target.value})}/></td></>}<td className="p-2"><button className="font-semibold text-red-700" onClick={()=>change(lines.filter(x=>x.key!==l.key))}>Hapus</button></td></tr>;})}</tbody></table></div>
 {!lines.length&&<p className="py-6 text-center text-sm text-slate-500">Belum ada barang. Scan atau cari SKU untuk mulai.</p>}
 </fieldset>
 <section aria-label="Validasi dan posting" className="mt-4 border-t border-slate-200 pt-4">
 {review?<p role="status" className="rounded-xl border border-teal-200 bg-teal-50 p-3 text-teal-900"><b>Stok valid</b> — {review.lines} baris, {review.qty} pcs. Stok belum dikurangi; database memeriksa ulang saat posting.</p>:lines.length>0&&!pending&&<p className="text-sm text-slate-600">{invalid?"Perbaiki jumlah atau detail barang sebelum periksa stok.":"Periksa stok sebelum posting. Perubahan keranjang memerlukan pemeriksaan ulang."}</p>}
 {pending&&<p role="alert" className="my-3 break-all rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">Status posting belum pasti. Jangan buat transaksi baru. Ulangi request yang sama: {pending.id}</p>}
 {message&&!(backendReady===false&&message==="Backend Smart Outbound belum diaktifkan. Posting dan rekap massal masih terkunci.")&&<div role="status" className="my-3 break-words rounded-xl border border-slate-300 bg-white p-3 text-sm">{message}</div>}
 <div className="mt-3 flex flex-wrap items-center gap-3">
 <button type="button" className={secondary+" min-h-12"} disabled={busy||invalid||!!pending||backendReady!==true||!online||!!storageIssue} onClick={()=>void preview()}>Periksa stok</button>
 <button className="min-h-12 rounded-xl bg-teal-700 px-5 py-3 text-sm font-bold text-white disabled:cursor-not-allowed disabled:border disabled:border-teal-700 disabled:bg-teal-50 disabled:text-teal-900" disabled={busy||!allowed||!storageKey||!!storageIssue||!online||backendReady!==true||control.phase!=="LIVE"||(!review&&!pending)||(!pending&&invalid)} onClick={()=>void post()}>{!pending&&control.phase!=="LIVE"&&<span aria-hidden="true" className="mr-1">🔒</span>}{pending?"Coba ulang request yang sama":"Posting "+fmt(total)+" pcs"}</button>
 <button type="button" className="ml-auto rounded-lg px-3 py-2 text-sm font-medium text-slate-600 underline decoration-slate-300 underline-offset-4 hover:text-red-700 disabled:opacity-40" disabled={busy||!lines.length||!!pending} onClick={clearCart}>Kosongkan keranjang</button>
 </div>
 {control.phase!=="LIVE"&&<p className="mt-2 text-xs text-slate-600">Posting terkunci hingga Go Live.</p>}
 {receipt&&<div className="mt-3 flex flex-wrap gap-2"><button className={secondary} onClick={printReceipt}><Printer size={15} className="mr-2 inline"/>Cetak bukti</button><button className={secondary} onClick={nextTransaction}>Mulai transaksi baru</button></div>}
 {receipt&&<div className="mt-4 rounded-xl bg-teal-50 p-3"><strong>POSTED · {receipt.batch_reference||receipt.request_id}</strong><p>{receipt.lines} baris / {fmt(receipt.qty)} pcs</p></div>}</section></section>
 {lines.length>0&&<section className={section}><div className="flex flex-wrap items-center justify-between gap-3"><div><h2 className="text-lg font-bold">Daftar Pengambilan Barang</h2><p className="text-sm text-slate-500">Opsional · draft, bukan bukti posting.</p></div><button className={secondary} onClick={()=>setPickingOpen(v=>!v)}>{pickingOpen?"Sembunyikan":"Tampilkan"}</button></div>{pickingOpen&&<><div className="my-3"><button className={secondary} disabled={invalid||!!pending||busy} onClick={printPicking}><Printer size={15} className="mr-2 inline"/>Cetak Draft</button></div><div className="overflow-x-auto"><table className="w-full min-w-[500px] text-left text-sm"><thead><tr className="bg-slate-100"><th className="p-2">Gudang</th><th>Rak</th><th>SKU</th><th>Produk</th><th>Qty</th>{hasDetails&&<th>Order</th>}</tr></thead><tbody>{picking.map(l=><tr className="border-b" key={l.variant_id+"/"+l.location_id}><td className="p-2">{wh(l.warehouse_key)}</td><td>{l.rack}</td><td>{l.sku}</td><td>{l.product_name}</td><td>{l.pick}</td>{hasDetails&&<td>{l.orderSummary}</td>}</tr>)}</tbody></table></div></>}</section>}
 <section className={section+" print:hidden"}><div className="flex flex-wrap items-center justify-between gap-2"><div><h2 className="text-lg font-bold">Rekap Barang Keluar Hari Ini</h2><p className="mt-1 text-sm text-slate-500">{daily?daily.batch_count+" batch · "+dailySkuCount+" SKU · "+fmt(daily.batch_qty)+" pcs":"Rekap belum tersedia"}</p></div><button className={secondary} aria-expanded={dailyOpen} onClick={()=>setDailyOpen(v=>!v)}>{dailyOpen?"Tutup rekap":"Buka rekap"}</button></div>{dailyOpen&&<><button className={secondary+" mt-3"} disabled={dailyLoading||!online} onClick={()=>void loadDaily()}>Muat ulang rekap</button><div className="mt-3 flex flex-wrap gap-2">{[...channelSummary].map(([k,v])=><span key={k} className="rounded-full bg-slate-100 px-3 py-2 text-xs">{k}: {fmt(v)}</span>)}{[...warehouseSummary].map(([k,v])=><span key={k} className="rounded-full bg-teal-50 px-3 py-2 text-xs">{wh(k)}: {fmt(v)}</span>)}</div>{dailyLoading&&<p className="mt-2 text-sm">Memuat rekap hari ini...</p>}{daily&&daily.batch_count===0&&<p className="mt-3 text-sm text-slate-500">Belum ada transaksi yang diposting hari ini.</p>}<div className="mt-3 max-h-72 overflow-y-auto">{daily?.batches.map(b=><details className="border-b py-2" key={b.request_id}><summary className="cursor-pointer font-semibold">{b.batch_reference||b.request_id} · {fmt(b.qty)} pcs · {wh(b.warehouse_key)} · {b.channel}</summary><p className="mt-2 text-xs text-slate-500">{new Date(b.posted_at).toLocaleString("id-ID")} · {b.lines} movement</p><div className="mt-2 overflow-x-auto"><table className="w-full min-w-[650px] text-left text-sm"><thead><tr><th>Movement</th><th>Referensi</th><th>SKU</th><th>Qty</th></tr></thead><tbody>{b.receipt.map(r=><tr className="border-b" key={r.movement_no}><td>{r.movement_no}</td><td>{r.order_ref}</td><td>{r.sku}</td><td>{r.qty}</td></tr>)}</tbody></table></div></details>)}</div></>}</section>
 </>}</div></main></div></div>;
}
