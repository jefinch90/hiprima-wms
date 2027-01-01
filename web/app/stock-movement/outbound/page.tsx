"use client";
import {skuCodeContains,sameSkuCode} from "@/utils/sku-search";

import {Boxes as UXBoxes,Package as UXPackage,ClipboardCheck as UXCheck,AlertTriangle as UXAlert} from "lucide-react";
import {normalizeQty661} from "@/components/StaffUX661";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { ArrowLeftRight, PackageMinus, Printer } from "lucide-react";
import Sidebar from "@/components/Sidebar";
import { createClient } from "@/utils/supabase/client";
import type { ReactNode } from "react";
import {WmsSearchField,WmsActionIcon} from "@/components/wms/SearchControls";
import "./outbound.css";
import "../stock-fx.css";
import { StockFx, FxNum, useExitAnim } from "../StockFx";
import { CountMemory } from "@/components/hiprima/lib/motion";
import { PostingProof } from "../PostingProof";


// Outbound-specific header: independent of unreleased global DesignSystem changes.
function OutboundPageHeader({eyebrow,title,description,actions}:{eyebrow:string;title:ReactNode;description?:ReactNode;actions?:ReactNode}) {
 return <header className="outbound-header sfx-band min-w-0 rounded-2xl px-6 py-6 md:px-7 md:py-7" style={{background:"linear-gradient(105deg,#15313b,#087c80 52%,#15313b)",color:"#fff"}}>
  <div className="flex flex-wrap items-start justify-between gap-4">
   <div className="min-w-0 flex-1"><p className="sfx-hide-scrolled text-xs font-bold tracking-widest" style={{color:"#fde047"}}>{eyebrow}</p><h1 className="mt-2 text-2xl font-bold tracking-tight md:text-3xl" style={{color:"#fff"}}>{title}</h1>{description&&<p className="sfx-hide-scrolled mt-2 text-sm" style={{color:"#fff"}}>{description}</p>}</div>
   {actions&&<div className="shrink-0 max-w-full">{actions}</div>}
  </div>
 </header>;
}

type Catalog = {
  variant_id:string; sku:string; product_code:string; product_name:string;
  color:string; size:string; barcode:string|null; location_id:string; rack:string;
  available:number; warehouse_key:string; qc?:"NORMAL"|"DEFECT";
};
type Line = Catalog & {
  key:string; transaction_type:string; channel:string|null; order_ref:string;
  qty:string; notes:string;
};
type Control = { role?:string; phase?:string; warehouses?:{key:string;is_active:boolean;can_operate:boolean}[] };
type Payload = {
  variant_id:string; location_id:string; qty:number; transaction_type:string;
  channel:string|null; warehouse_key:string; order_ref:string; notes:string;
  transaction_date:string; qc?:"NORMAL"|"DEFECT";
};
type Pending = { id:string; payload:Payload[] };
type Draft = {
  project:string; account_id:string; type:string; channel:string; warehouse:string;
  order:string; lines:Line[]; transaction_date:string;
};
type Review = { lines:number; qty:number; phase:string; validated:boolean };
type ReceiptLine = { movement_no:number; order_ref:string; sku:string; warehouse_key:string; location_id:string; qty:number; stock_before:number; stock_after:number; qc?:"NORMAL"|"DEFECT" };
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
const qcLabel=(qc?:string)=>qc==="DEFECT"?"Defect":"Normal";
const qcPayload=(rows:Payload[])=>rows.some(r=>r.qc==="DEFECT");
const wh=(x:string)=>x==="STORE"?"Gudang Offline Store":"Gudang Utama";
const route=(c:string)=>c==="Offline Store"?"STORE":"UTAMA";
function isBackendMissingError(error:unknown){
 const text=typeof error==="object"&&error!==null&&"message" in error?String((error as {message?:unknown}).message??""):String(error);
 const code=typeof error==="object"&&error!==null&&"code" in error?String((error as {code?:unknown}).code??""):"";
 return code==="PGRST202"||/Could not find the function|schema cache|PGRST202/i.test(text);
}
function friendlyBackendError(error:unknown){
 if(isBackendMissingError(error))return "Sistem Barang Keluar belum aktif. Posting dan rekap massal masih terkunci.";
 return typeof error==="object"&&error!==null&&"message" in error?String((error as {message?:unknown}).message??"Permintaan gagal"):String(error);
}
function num(s:string,integer=false){if(!/^\d+(?:\.\d{1,2})?$/.test(s.trim()))return NaN;const n=Number(s);return Number.isFinite(n)&&(!integer||Number.isSafeInteger(n))?n:NaN;}
function printText(value:unknown){return String(value??"").replace(/[&<>"']/g,c=>(({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"} as Record<string,string>)[c]??c));}
function wibDate(now=new Date()){const p=new Intl.DateTimeFormat("en-GB",{timeZone:"Asia/Jakarta",year:"numeric",month:"2-digit",day:"2-digit"}).formatToParts(now);const part=(k:string)=>p.find(x=>x.type===k)?.value??"";return `${part("year")}-${part("month")}-${part("day")}`;}
function displayDate(iso:string){return /^\d{4}-\d{2}-\d{2}$/.test(iso)?iso.split("-").reverse().join("/"):"Tanggal tidak valid";}
function useWibDay(){const [day,setDay]=useState(wibDate);useEffect(()=>{const sync=()=>setDay(wibDate());sync();const timer=window.setInterval(sync,15000);window.addEventListener("focus",sync);return()=>{window.clearInterval(timer);window.removeEventListener("focus",sync);};},[]);return day;}
const todayJakarta=wibDate;
export default function SmartOutbound(){
 const [db]=useState(()=>createClient());
 const [control,setControl]=useState<Control>({});
 const [type,setType]=useState("sale");
 const [channel,setChannel]=useState("");
 const [warehouse,setWarehouse]=useState("UTAMA");
 const [order,setOrder]=useState("");
 const [orderDetails,setOrderDetails]=useState<boolean|null>(null);
 const [dailyOpen,setDailyOpen]=useState(false);
 const [cartQuery,setCartQuery]=useState("");
 const [cartFilter,setCartFilter]=useState("all");
 const [online,setOnline]=useState(true);
 const [hydrated,setHydrated]=useState(false);
 const [searchMessage,setSearchMessage]=useState("");
 const [search,setSearch]=useState("");
 const [searchQc,setSearchQc]=useState<"NORMAL"|"DEFECT">("NORMAL");
 const [catalog,setCatalog]=useState<Catalog[]>([]);
 const [lines,setLines]=useState<Line[]>([]);
 const [busy,setBusy]=useState(false);
 const [message,setMessage]=useState("");
 const [review,setReview]=useState<Review|null>(null);
 const [receipt,setReceipt]=useState<Receipt|null>(null);
 const [receiptAt,setReceiptAt]=useState("");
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
 const focusAfterScan=useRef(false);const focusManualQty=useRef<string|null>(null);
 const currentDay=useWibDay();
 const [transactionDate,setTransactionDate]=useState(todayJakarta);
 const dateNeedsReview=transactionDate!==currentDay;
 useEffect(()=>{if(hydrated&&!pending&&!busy&&!lines.length)setTransactionDate(currentDay);},[currentDay,hydrated,pending,busy,lines.length]);
 useEffect(()=>{if(dateNeedsReview)setReview(null);},[dateNeedsReview]);
 const allowed=["owner","admin","warehouse_manager","operational_manager","sales_coordinator","warehouse_staff"].includes(control.role??"");
 const storeOnly=["sales_coordinator","operational_manager"].includes(control.role??"");
 const scope=type==="sale"?route(channel):warehouse;
 const ready=allowed&&(!storeOnly||scope==="STORE")&&hydrated&&online&&backendReady===true&&(type!=="sale"||!!channel)&&!!control.warehouses?.some(w=>w.key===scope&&w.is_active&&w.can_operate);

 useEffect(()=>{const sync=()=>{setOnline(navigator.onLine);if(!navigator.onLine)setReview(null);};sync();window.addEventListener("online",sync);window.addEventListener("offline",sync);return()=>{window.removeEventListener("online",sync);window.removeEventListener("offline",sync);};},[]);
 useEffect(()=>{if(busy||!ready||pending||!focusManualQty.current)return;const el=document.getElementById("v66-out-"+focusManualQty.current);if(el instanceof HTMLInputElement&&!el.disabled){focusManualQty.current=null;el.focus();el.select();}},[busy,ready,pending,lines]);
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
   const initial=await refresh();if(!active)return;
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
   if(!rawDraft&&!rawPending&&["sales_coordinator","operational_manager"].includes(initial.role??"")){
     setChannel("Offline Store");setWarehouse("STORE");
   }
   if(rawDraft){
    const draft=JSON.parse(rawDraft) as Draft;
    if(draft.project!=="hiprima-wms"||draft.account_id!==auth.user.id)throw Error("Draf tidak sesuai akun atau project");
    if(!Array.isArray(draft.lines)||draft.lines.length>500)throw Error("Draf tidak valid");
    setType(draft.type||"sale");setChannel(draft.channel||"");setWarehouse(draft.warehouse||"UTAMA");
    setOrder(draft.order||"");setLines(draft.lines||[]);if(draft.lines.length)setTransactionDate(typeof draft.transaction_date==="string"?draft.transaction_date:"");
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
   localStorage.setItem(draftKey,JSON.stringify(draft));setDraftStatus("Draf tersimpan - belum diposting");return true;
  }catch{setStorageIssue("Draf tidak dapat disimpan. Jangan tutup halaman; periksa penyimpanan browser.");return false;}
 }
 useEffect(()=>{persistDraft(lines);},[draftKey,lines,type,channel,warehouse,order,transactionDate,pending,hydrated,storageIssue]);

 async function run(fn:()=>Promise<void>,searchAction=false){if(lock.current)return;lock.current=true;setBusy(true);setMessage("");if(searchAction)setSearchMessage("");try{await fn();}catch(e){(searchAction?setSearchMessage:setMessage)(friendlyBackendError(e));}finally{setBusy(false);lock.current=false;}}
 function change(next:Line[]){if(!persistDraft(next))return;setPickedKeys([]);setLines(next);setReview(null);setReceipt(null);setMessage("");return true;}
 function clearSearch(){setCatalog([]);setSearch("");setSearchMessage("");setReview(null);}
 async function find(t:string,c:string|null,w:string,q:string){const params={p_type:t,p_channel:c,p_warehouse:w,p_search:q};const {data,error}=searchQc==="NORMAL"?await db.rpc("wms_outbound_batch_catalog_v1",params):await db.rpc("wms_outbound_batch_catalog_qc_v2",{...params,p_qc:"DEFECT"});if(error)throw error;if(!Array.isArray(data))throw Error("Respons katalog tidak valid");return (data as Catalog[]).map(row=>searchQc==="NORMAL"?{...row,qc:"NORMAL" as const}:row);}
 async function lookup(scan=false){
  if(!ready||!search.trim())return;
  await run(async()=>{
   const hits=await find(type,type==="sale"?channel:null,scope,search);const groups=new Map<string,Catalog[]>();for(const x of hits){const g=groups.get(x.variant_id)??[];g.push(x);groups.set(x.variant_id,g);}const rs=[...groups.values()].flatMap(g=>g.sort((a,b)=>Number(b.available)-Number(a.available)||a.rack.localeCompare(b.rack,undefined,{numeric:true})));setCatalog(rs);
   if(!rs.length)throw Error("Tidak ada stok "+qcLabel(searchQc)+" sesuai gudang/channel");
   if(scan){
    let exact=rs.filter(x=>sameSkuCode(x.sku,search)||sameSkuCode(x.barcode,search));
    if(!exact.length){const a=await db.rpc("wms_barcode_alias_resolve_v1",{p_code:search});if(!a.error&&typeof a.data==="string"&&!sameSkuCode(a.data,search))exact=rs.filter(x=>sameSkuCode(x.sku,a.data));}
    if(exact.length===1&&exact[0].qc==="NORMAL"){add(exact[0],true);}
    else if(exact.length===1&&exact[0].qc==="DEFECT")setSearchMessage("Stok Defect tersedia. Cocokkan kondisi fisik dan rak, lalu klik Tambah.");
    else if(exact.length>1)setSearchMessage("SKU tersedia dalam beberapa kondisi atau rak. Pilih QC dan rak sesuai barang fisik.");
   }
  },true);
 }
 function add(x:Catalog,scanner=false){
  if(!ready||x.warehouse_key!==scope||x.qc!==searchQc)return;
  if(pending)return;
  const found=lines.find(l=>l.variant_id===x.variant_id&&l.location_id===x.location_id&&norm(l.order_ref)===norm(order)&&l.transaction_type===type&&l.channel===(type==="sale"?channel:null));
  if(!found&&lines.length>=500){setMessage("Maksimal 500 baris");return;}
  const id=found?.key??crypto.randomUUID();const next=found?lines.map(l=>l.key===id?{...l,qty:String(Number(l.qty||0)+1)}:l):[...lines,{...x,key:id,transaction_type:type,channel:type==="sale"?channel:null,order_ref:order.trim(),qty:"1",notes:""}];
  if(!change(next))return;clearSearch();setCartQuery("");setCartFilter("all");if(scanner){focusAfterScan.current=true;if(!lock.current){focusAfterScan.current=false;searchInput.current?.focus();}}else{focusManualQty.current=id;focusAfterScan.current=false;setSearchMessage("SKU berhasil ditambahkan");}

 }
 useEffect(()=>{if(searchMessage!=="SKU berhasil ditambahkan")return;const t=window.setTimeout(()=>setSearchMessage(""),2200);return()=>window.clearTimeout(t);},[searchMessage]);
 function update(key:string,patch:Partial<Line>){change(lines.map(l=>l.key===key?{...l,...patch}:l));}
 function payload():Payload[]{const useQc=lines.some(l=>l.qc==="DEFECT");return lines.map(l=>({variant_id:l.variant_id,location_id:l.location_id,qty:num(l.qty,true),transaction_type:l.transaction_type,channel:l.channel,warehouse_key:l.warehouse_key,order_ref:l.order_ref.trim(),notes:l.notes.trim(),transaction_date:transactionDate,...(useQc?{qc:l.qc??"NORMAL"}:{})}));}
 const totals=new Map<string,number>();
 for(const l of lines){const k=l.variant_id+"/"+l.location_id;totals.set(k,(totals.get(k)||0)+Number(l.qty));}
 const total=lines.reduce((s,l)=>s+(Number(l.qty)||0),0);
 const uniqSku=new Set(lines.map(l=>l.variant_id)).size;
 const uniqLocations=new Set(lines.map(l=>l.location_id)).size;
 const refs=new Set(lines.map(l=>l.order_ref.trim()).filter(Boolean)).size;
 const hasDetails=!!order.trim()||lines.some(l=>!!l.order_ref.trim()||!!l.notes.trim());
 const showDetails=orderDetails??hasDetails;
 const detailsExit=useExitAnim(showDetails), pickingExit=useExitAnim(pickingOpen), dailyExit=useExitAnim(dailyOpen);
 const orderLabel=(items:Line[])=>{const byOrder=new Map<string,number>();for(const l of items){const k=l.order_ref.trim()||"Tanpa order";byOrder.set(k,(byOrder.get(k)||0)+Number(l.qty));}return [...byOrder].map(([k,q])=>k+" ("+q+" pcs)").join("; ");};
 function lineError(l:Line){
  const qty=num(l.qty,true);
  if(!Number.isSafeInteger(qty)||qty<1||qty>100000)return "Qty tidak valid";
  if(l.order_ref.length>120||l.notes.length>500)return "Order/catatan terlalu panjang";
  if((totals.get(l.variant_id+"/"+l.location_id)||0)>l.available)return "Total permintaan melebihi stok rak";
  return "";
 }
 const invalid=lines.length===0||lines.some(l=>!!lineError(l));
 const issueCount=lines.filter(l=>!!lineError(l)).length;
 const visibleLines=lines.filter(l=>(skuCodeContains(l.sku,cartQuery)||[l.sku,l.product_name,l.rack,l.order_ref,l.color,l.size,qcLabel(l.qc)].some(v=>String(v??"").toLowerCase().includes(cartQuery.trim().toLowerCase())))&&(cartFilter==="all"||(cartFilter==="issue"?!!lineError(l):!lineError(l))));
 useEffect(()=>{if(!lines.length){setCartQuery("");setCartFilter("all");}},[lines.length]);
 const [pickedKeys,setPickedKeys]=useState<string[]>([]);
 const pickingScope=JSON.stringify(lines.map(l=>[l.key,l.qty,l.location_id,l.order_ref]));
 const picking=[...new Map(lines.map(l=>[l.variant_id+"/"+l.location_id,l])).entries()].map(([k,l])=>({...l,pick:totals.get(k)||0,orderSummary:orderLabel(lines.filter(x=>x.variant_id+"/"+x.location_id===k))})).sort((a,b)=>a.rack.localeCompare(b.rack,"id",{numeric:true})||a.sku.localeCompare(b.sku));

 async function preview(){if(dateNeedsReview||transactionDate!==wibDate()||invalid||pending||backendReady!==true||!online||storageIssue||lock.current)return;setReview(null);await run(async()=>{const {data,error}=await db.rpc(qcPayload(payload())?"wms_outbound_batch_validate_qc_v2":"wms_outbound_batch_validate_v1",{p_rows:payload()});if(error)throw error;const r=data as Review;if(!r.validated||r.lines!==lines.length||Number(r.qty)!==total)throw Error("Preview tidak cocok");await refresh();if(!navigator.onLine)throw Error("Koneksi terputus. Periksa stok kembali.");setReview(r);});}
 async function post(){
  if(!allowed||(!review&&!pending)||(!pending&&(invalid||dateNeedsReview||transactionDate!==wibDate()))||!storageKey||storageIssue||!online||backendReady!==true)return;
  await run(async()=>{
   const state=await refresh();if(state.phase!=="LIVE")throw Error("Transaksi terkunci sampai Go Live");
   const {data:auth,error:authError}=await db.auth.getUser();
   if(authError||!auth.user||storageKey!== "hiprima-outbound-pending-v1:"+auth.user.id)throw Error("Sesi berubah. Muat ulang tanpa menghapus penyimpanan browser.");
   const savedRaw=localStorage.getItem(storageKey);const saved=savedRaw?JSON.parse(savedRaw) as Pending:null;
   if(saved&&!pending){setPending(saved);throw Error("Ada request belum terselesaikan. Ulangi request yang sama.");}
   if(saved&&pending&&JSON.stringify(saved)!==JSON.stringify(pending))throw Error("Request berubah di tab lain. Muat ulang.");
   if(!pending&&!window.confirm(`Posting ${lines.length} baris / ${fmt(total)} pcs?`))return;
   if(!pending&&transactionDate!==wibDate())throw Error("Tanggal transaksi berubah. Periksa tanggal draf.");
   const p=pending||{id:crypto.randomUUID(),payload:payload()};
   localStorage.setItem(storageKey,JSON.stringify(p));setPending(p);
   const {data,error}=await db.rpc(qcPayload(p.payload)?"wms_outbound_batch_post_qc_v2":"wms_outbound_batch_post_v1",{p_request_id:p.id,p_rows:p.payload});
   if(error){
    throw Error(error.message+" | Request ID dipertahankan. Ulangi request yang sama; jangan buat batch baru.");
   }
   const r=data as Receipt;
   if(!r||r.status!=="POSTED"||r.request_id!==p.id||r.lines!==p.payload.length||Number(r.qty)!==p.payload.reduce((n,l)=>n+l.qty,0)||!Array.isArray(r.receipt)||r.receipt.length!==p.payload.length)throw Error("Receipt belum terverifikasi. Ulangi request yang sama.");
   localStorage.removeItem(storageKey);if(draftKey)localStorage.removeItem(draftKey);
   setReceiptAt(new Date().toISOString());setReceipt(r);setPending(null);setReview(null);setLines([]);setCatalog([]);setDraftStatus("");setOrder("");setOrderDetails(null);setSearchQc("NORMAL");setPickingOpen(false);
   setMessage("TERCATAT — dokumen berhasil dan saldo sudah dicocokkan.");
   await loadDaily();
  });
 }
 function clearCart(){
  if(pending||busy)return;
  if(!window.confirm("Kosongkan keranjang dan hapus draf yang belum diposting?"))return;
  if(!change([]))return;setOrder("");setOrderDetails(null);clearSearch();setPickingOpen(false);
 }
 function nextTransaction(){if(pending||busy)return;setReceipt(null);setMessage("");setOrder("");setOrderDetails(null);clearSearch();setSearchQc("NORMAL");setPickingOpen(false);searchInput.current?.focus();}
 function printPicking(){
  const win=window.open("","_blank","width=960,height=700");if(!win){setMessage("Popup diblokir.");return;}
  const d=win.document;d.title="Hi.PRIMA — Daftar Pengambilan Barang";
  d.body.innerHTML=`<h1>Hi.PRIMA — Daftar Pengambilan Barang</h1><p>${printText(fmt(total))} pcs · DRAF — bukan bukti posting</p><table border="1" cellpadding="8" cellspacing="0"><thead><tr><th>Gudang</th><th>Rak</th><th>SKU</th><th>Produk</th><th>Qty</th><th>Order</th></tr></thead><tbody>${picking.map(l=>`<tr><td>${printText(wh(l.warehouse_key))}</td><td>${printText(l.rack+" · "+qcLabel(l.qc))}</td><td>${printText(l.sku)}</td><td>${printText(l.product_name)}</td><td>${printText(l.pick)}</td><td>${printText(l.orderSummary)}</td></tr>`).join("")}</tbody></table>`;
  win.opener=null;win.focus();win.print();
 }
 function printReceipt(){
  if(!receipt)return;
  const win=window.open("","_blank","width=960,height=700");if(!win){setMessage("Popup diblokir.");return;}
  const d=win.document;d.title="Hi.PRIMA — Bukti Barang Keluar";
  d.body.innerHTML=`<h1>Hi.PRIMA — Bukti Barang Keluar</h1><p>Batch: ${printText(receipt.batch_reference||receipt.request_id)}<br/>Tanggal: ${printText(receipt.transaction_date||transactionDate)}<br/>Total: ${printText(fmt(receipt.qty))} pcs</p><table border="1" cellpadding="8" cellspacing="0"><thead><tr><th>Movement</th><th>Referensi</th><th>SKU</th><th>Qty</th><th>Stok sebelum</th><th>Stok sesudah</th></tr></thead><tbody>${receipt.receipt.map(r=>`<tr><td>${printText(r.movement_no)}</td><td>${printText(r.order_ref)}</td><td>${printText(r.sku+" · "+qcLabel(r.qc))}</td><td>${printText(r.qty)}</td><td>${printText(r.stock_before)}</td><td>${printText(r.stock_after)}</td></tr>`).join("")}</tbody></table>`;
  win.opener=null;win.focus();win.print();
 }
 const channelSummary=new Map<string,number>();const warehouseSummary=new Map<string,number>();
 for(const b of daily?.batches||[]){channelSummary.set(b.channel,(channelSummary.get(b.channel)||0)+b.qty);warehouseSummary.set(b.warehouse_key,(warehouseSummary.get(b.warehouse_key)||0)+b.qty);}
 const dailySkuCount=new Set((daily?.batches||[]).flatMap(b=>b.receipt.map(r=>r.sku))).size;

 return <div className="min-h-screen w-full max-w-full overflow-x-hidden bg-slate-50"><div className="flex min-h-screen w-full max-w-full"><Sidebar/><main data-wms-v661="wms-v661-outbound-ready" id="hiprima-outbound-compact" className="ob-root sfx-root min-w-0 max-w-full flex-1 overflow-x-hidden p-3 md:p-5"><CountMemory><StockFx /><div className="ob-wrap sfx-stagger mx-auto grid w-full min-w-0 max-w-[1600px] gap-3">
 <OutboundPageHeader eyebrow="PERGERAKAN STOK" title="Barang Keluar" description="Scan atau cari SKU, masukkan jumlah, lalu periksa stok sebelum posting." actions={<div className="flex flex-wrap items-center gap-2"><span className="ob-phase inline-flex items-center gap-2 rounded-full bg-amber-300 px-3 py-2 text-xs font-bold text-wms-ocean" data-live={control.phase==="LIVE"||undefined}><PackageMinus size={15} aria-hidden="true"/>{control.phase==="LIVE"?"Aktif":control.phase==="PREPARATION"?"Mode Persiapan":control.phase||"Memuat status"}</span><button className="rounded-xl border border-white/40 bg-white/10 px-3 py-2 text-sm font-semibold text-white" disabled={busy} onClick={()=>void run(async()=>{await refresh();await loadDaily();})}><WmsActionIcon name="refresh"/>Muat ulang</button><Link className="inline-flex min-h-10 items-center gap-2 rounded-xl border border-white/40 bg-white px-3 py-2 text-sm font-semibold text-wms-ocean" href="/stock-movement/"><ArrowLeftRight aria-hidden="true" size={16} style={{color:"#d6a64f"}}/>Kembali</Link></div>}/>
 {storageIssue&&<div role="alert" className="rounded-xl border border-red-300 bg-red-50 p-4 text-sm text-red-800">Posting dinonaktifkan: {storageIssue}</div>}
 {backendReady===false&&!storageIssue&&<div role="status" className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900"><b>Sistem belum aktif.</b> Pencarian, review dan posting belum tersedia.</div>}
 {!allowed?<div className={section}>Akses transaksi massal belum terverifikasi.</div>:<>
 {control.phase!=="LIVE"&&backendReady===true&&!storageIssue&&<div role="status" className="rounded-xl border border-amber-300 bg-amber-50 px-3 py-1.5 text-xs text-amber-900">{control.phase==="PREPARATION"?<><b>Persiapan — Transaksi stok terkunci</b> — Sistem sedang dalam tahap persiapan operasional. Posting transaksi akan tersedia setelah WMS resmi Go Live, sesuai hak akses.</>:<>Transaksi stok terkunci — Status sistem: {control.phase||"belum terverifikasi"}.</>}</div>}
 {!online&&<div role="alert" className="rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm">Koneksi terputus. Draft tetap di browser ini jika penyimpanan tersedia. Sambungkan internet sebelum melanjutkan.</div>}
 <fieldset disabled={busy||!!pending} className="outbound-form grid min-w-0 gap-3 print:hidden disabled:opacity-80">
 <section className={section+" outbound-document sfx-card"}><h2 className="text-lg font-bold">01 · Informasi transaksi</h2><div className="outbound-fields mt-2 grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
  <label>Jenis transaksi<select className={field} disabled={lines.length>0} value={type} onChange={e=>{setType(e.target.value);clearSearch();}}><optgroup label="PENJUALAN">{TYPES.filter(([v])=>v==="sale").map(([v,l])=><option key={v} value={v}>{l}</option>)}</optgroup><optgroup label="NON-SALE">{TYPES.filter(([v])=>v!=="sale").map(([v,l])=><option key={v} value={v}>{l}</option>)}</optgroup></select></label>
  {type==="sale"?<label>Channel penjualan<select className={field} disabled={lines.length>0} value={channel} onChange={e=>{setChannel(e.target.value);clearSearch();}}><option value="">Pilih channel dahulu</option>{CHANNELS.filter(c=>!storeOnly||c==="Offline Store"||c===channel).map(c=><option key={c}>{c}</option>)}</select></label>:<label>Gudang asal<select className={field} disabled={lines.length>0} value={warehouse} onChange={e=>{setWarehouse(e.target.value);clearSearch();}}>{(!storeOnly||warehouse==="UTAMA")&&<option disabled={storeOnly} value="UTAMA">Gudang Utama</option>}<option value="STORE">Gudang Offline Store</option></select></label>}
  {type==="sale"&&<div>Gudang asal (otomatis)<div className="mt-1 rounded-xl bg-teal-50 px-3 py-2.5 text-sm font-semibold text-teal-900">{type!=="sale"||channel?wh(scope):"Pilih channel dahulu"}</div></div>}
  <label>Tanggal transaksi (WIB)<input className={field+" wms-date-readonly"} aria-label="Tanggal transaksi WIB" value={displayDate(pending?.payload[0]?.transaction_date??transactionDate)} readOnly/></label>
 </div>{type!=="sale"&&<p className="mt-2 text-xs text-slate-600">Non-Sale · mengurangi stok tanpa pencatatan penjualan.</p>}{dateNeedsReview&&lines.length>0&&!pending&&<div role="alert" className="wms-date-warning"><span>Tanggal draf berbeda dari hari ini. Jangan ubah jika barang sebenarnya keluar pada tanggal lama; hubungi Admin.</span><button type="button" className={secondary} onClick={()=>{if(window.confirm("Barang benar-benar keluar hari ini (WIB)? Tanggal draf akan diperbarui dan pemeriksaan diulang.")){setTransactionDate(wibDate());setReview(null);}}}>Gunakan tanggal hari ini</button></div>}{lines.length>0&&<p className="mt-2 text-xs text-slate-500">Channel dan gudang terkunci selama keranjang berisi barang. Selesaikan atau kosongkan keranjang untuk mengganti.</p>}
 <div className="mt-3"><button type="button" className={secondary+" text-xs"} aria-expanded={showDetails} onClick={()=>setOrderDetails(!showDetails)}>{showDetails?"Sembunyikan detail tambahan":"Detail tambahan (opsional)"}</button>{!showDetails&&hasDetails&&<span className="ml-2 text-xs text-slate-600">Detail tersimpan{order.trim()?"; order SKU berikutnya: "+order:""}</span>}</div>
 {detailsExit.render&&<label inert={detailsExit.closing||undefined} className={"sfx-drop"+(detailsExit.closing?" is-closing":"")+" mt-3 block max-w-lg text-sm"}>Nomor order untuk SKU berikutnya (opsional)<input className={field} value={order} maxLength={120} onChange={e=>setOrder(e.target.value)} placeholder="Kosongkan untuk referensi otomatis"/></label>}</section>
 <section className={section+" outbound-search sfx-card"}>
 <h2 className="text-lg font-bold">02 · Scan atau cari barang</h2><div className="outbound-search-row"><div className="outbound-qc" role="group" aria-label="Kondisi fisik barang"><span className="outbound-qc-label">Kondisi fisik</span><div className="outbound-qc-switch">{(["NORMAL","DEFECT"] as const).map(qc=><button key={qc} type="button" disabled={busy||!!pending} aria-pressed={searchQc===qc} data-qc={qc} className="outbound-qc-option" onClick={()=>{setSearchQc(qc);clearSearch();requestAnimationFrame(()=>searchInput.current?.focus());}}>{qc==="NORMAL"?<UXCheck size={16} aria-hidden="true"/>:<UXAlert size={16} aria-hidden="true"/>}{qcLabel(qc)}</button>)}</div></div><WmsSearchField ref={searchInput} className={field+" w-full"} disabled={!ready||!!storageIssue} value={search} onChange={e=>{setSearch(e.target.value);setCatalog([]);setSearchMessage("");}} onKeyDown={e=>{if(e.key==="Enter"){e.preventDefault();void lookup(true);}}} placeholder="Scan barcode atau cari SKU, nama produk" aria-label="Scan barcode atau cari SKU, nama produk" forceClear={!!catalog.length||!!searchMessage} onClear={()=>{setSearch("");setCatalog([]);setSearchMessage("");}}/><button type="button" className={btn+" outbound-find"} disabled={!ready||!!storageIssue||search.trim().length<2} onClick={()=>void lookup()}><WmsActionIcon name="search"/>Cari SKU</button></div>
 <p className="mt-2 text-xs text-slate-500">{!channel&&type==="sale"?"Pilih channel dahulu untuk mulai scan.":searchQc==="DEFECT"?"Defect · Scan barcode asli, pilih rak, lalu Tambah. Tidak otomatis masuk keranjang.":"Normal · Scan barcode asli atau cari SKU. Pastikan kondisi fisik sesuai."}</p>{searchMessage&&<p role="status" className="mt-2 rounded-lg bg-amber-50 p-3 text-sm text-amber-900">{searchMessage}</p>}
 <div className="mt-3 max-h-80 overflow-y-auto">{catalog.map(x=><div key={x.variant_id+"/"+x.location_id} className="flex flex-wrap items-center justify-between gap-2 border-b py-3"><div className="min-w-0 break-words"><strong>{x.sku} · {x.product_name}</strong> <span className={x.qc==="DEFECT"?"rounded-md bg-amber-100 px-2 py-1 text-xs font-semibold text-amber-900":"rounded-md bg-teal-100 px-2 py-1 text-xs font-semibold text-teal-900"}>{qcLabel(x.qc)}</span><p className="text-sm text-slate-500">{x.color} / {x.size} · Rak {x.rack} · Stok {fmt(x.available)}{catalog.filter(r=>r.variant_id===x.variant_id&&r.qc===x.qc).length>1&&catalog.find(r=>r.variant_id===x.variant_id&&r.qc===x.qc)?.location_id===x.location_id&&<span className="ml-2 font-semibold text-teal-700">Rekomendasi: stok terbanyak</span>}</p></div><button className={secondary} onClick={()=>{add(x);setCartQuery("");setCartFilter("all");focusAfterScan.current=false;requestAnimationFrame(()=>{const rows=Array.from(document.querySelectorAll<HTMLTableRowElement>(".op-grid tbody tr"));const row=rows.find(r=>r.dataset.variant===x.variant_id&&r.dataset.rack===x.location_id&&r.dataset.order===order.trim());const el=row?.querySelector<HTMLInputElement>('input[aria-label="Qty"]');if(el&&!el.disabled){el.focus();el.select();}});}}>+ Tambah</button></div>)}</div></section>
 </fieldset>
 <section className="out-premium print:hidden" aria-label="Keranjang barang keluar"><style>{`
 .out-premium {box-sizing:border-box; background:#eff4f5; padding:12px; border:1px solid #dce7e9; border-radius:16px; min-width:0;}
 .out-premium * {box-sizing:border-box;}
 .out-premium fieldset {min-width:0; margin:0; padding:0; border:0;}
 .out-premium .op-head {background:#153d46;color:white;border-radius:10px;padding:12px 16px;display:flex;align-items:flex-start;justify-content:space-between;gap:8px;flex-wrap:wrap;}
 .out-premium .op-head h2 {color:#fff!important;font-size:18px;font-weight:600;margin:0;}
 .out-premium .op-head p {color:#d1e5e5;font-size:12px;margin:4px 0 0;}
 .out-premium .op-draft {color:#fde68a;font-size:11px;}
 .out-premium .op-metrics {display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px;margin:10px 0;}
 .out-premium .op-metric {background:white;border:1px solid #dce7e9;border-radius:9px;padding:9px 12px;min-width:0;}
 .out-premium .op-metric span {display:block;color:#536875;font-size:11px;}
 .out-premium .op-metric strong {display:block;color:#153d46;font-size:26px;line-height:1.25;font-variant-numeric:tabular-nums;overflow-wrap:anywhere;}
 .out-premium .op-metric strong.teal {color:#087e80;}.out-premium .op-metric strong.warn {color:#b45309;}
 .out-premium .op-panel {background:white;border:1px solid #dce7e9;border-radius:10px;padding:10px;min-width:0;}
 .out-premium .op-toolbar {display:flex;align-items:center;flex-wrap:wrap;gap:6px;margin:8px 0;}
 .out-premium .op-search {flex:1 1 180px;min-width:0;border:1px solid #cbd5e1;border-radius:9px;padding:7px 10px;font-size:12px;background:white;color:#153d46;}
 .out-premium .op-filter {padding:6px 9px;border:1px solid #cbd5e1;border-radius:7px;font-size:12px;background:white;color:#153d46;}
 .out-premium .op-filter[aria-pressed=true] {background:#e0f0ef;border-color:#087e80;font-weight:600;}
 .out-premium .op-progress {height:5px;border-radius:10px;background:#dce4eb;overflow:hidden;}.out-premium .op-progress div {background:#087e80;height:100%;}
 .out-premium .op-scroll {max-height: min(52vh,480px);overflow:auto;border:1px solid #dce7e9;border-radius:8px;min-width:0;}
 .out-premium .op-grid {border-collapse:separate;border-spacing:0;width:100%;table-layout:fixed;font-size:12px;color:#153d46;}
 .out-premium .op-grid th {position:sticky;top:0;z-index:2;background:#edf3f5;color:#264653;font-size:11px;font-weight:600;padding:8px 6px;text-align:center;border-bottom:1px solid #cbd5e1;}
 .out-premium .op-grid th:first-child {text-align:left;width:27%;}
 .out-premium .op-grid td {padding:5px 6px;border-bottom:1px solid #e2e8f0;vertical-align:middle;text-align:center;overflow-wrap:anywhere;}
 .out-premium .op-grid td:first-child {text-align:left;}.out-premium .op-grid tr:nth-child(even) {background:#f5f8f9;}.out-premium .op-grid tr:nth-child(odd) {background:white;}.out-premium .op-grid tr[data-issue=true] {background:#fff5f5;}
 .out-premium .op-grid tr:focus-within {background:#eaf6f5;}
 .out-premium .op-grid th:last-child {width:44px;}.out-premium .op-grid th:nth-child(4) {width:125px;}
 .out-premium .op-qty {display:inline-flex;align-items:center;gap:2px;max-width:100%;}
 .out-premium .op-qty input {box-sizing:border-box!important;width:58px;min-width:0;height:28px!important;padding:0 2px!important;border:1px solid transparent!important;background:transparent!important;text-align:center;color:#153d46;font-size:13px;font-variant-numeric:tabular-nums;border-radius:5px;}
 .out-premium .op-qty input:focus {border-color:#087e80!important;background:white!important;outline:2px solid #b8dedc;}
 .out-premium .op-step {width:24px;height:28px;border:1px solid #dce7e9;border-radius:5px;background:white;color:#087e80;flex-shrink:0;}.out-premium .op-step:disabled {opacity:.35;}
 .out-premium .op-product-name {font-size:11px;line-height:14px;color:#536875;margin-top:1px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:100%;}.out-premium .op-detail summary {cursor:pointer;font-weight:650;color:#153d46;list-style:none;}.out-premium .op-detail summary::-webkit-details-marker{display:none;}.out-premium .op-detail summary::after {content:' ▾';color:#087e80;font-size:10px;}.out-premium .op-detail p {font-size:11px;color:#536875;margin:4px 0;}
 .out-premium .op-extra {width:100%;min-width:0;border:1px solid #dce7e9;border-radius:6px;padding:5px;font-size:12px;background:white;}
 .out-premium .op-remove {color:#b91c1c;width:30px;height:30px;display:inline-flex;align-items:center;justify-content:center;border-radius:5px;}.out-premium .op-remove:hover {background:#fee2e2;}
 .out-premium .op-actions {position:sticky;bottom:0;z-index:5;background:#eff4f5;padding:8px 0 0;margin-top:0;}
 .out-premium .op-buttons {display:grid;grid-template-columns:1fr 1fr;gap:8px;margin:8px 0;}.out-premium .op-buttons button {min-height:44px;width:100%;border-radius:8px;font-weight:650;font-size:13px;}
 .out-premium .op-review {border:1px solid #dce7e9;background:white;color:#153d46;}.out-premium .op-post {background:#087e80;color:white;}.out-premium .op-post:disabled {background:#dceaea;color:#087e80;cursor:not-allowed;}.out-premium .op-review:disabled {opacity:.5;}
 @media(max-width:1000px){.out-premium .op-grid th:first-child{width:20%;}.out-premium .op-grid th:nth-child(4){width:110px;}}
 @media(max-width:800px){.out-premium .op-metrics{grid-template-columns:repeat(2,minmax(0,1fr));}.out-premium .op-scroll{max-height:55vh;overflow-y:auto;overflow-x:hidden;}.out-premium .op-grid,.out-premium .op-grid tbody{display:block;width:100%;}.out-premium .op-grid thead{display:none;}.out-premium .op-grid tr{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:5px;padding:8px;border-bottom:1px solid #dce7e9;}.out-premium .op-grid td{display:block;border:0;padding:3px;text-align:left;min-width:0;}.out-premium .op-grid td:first-child{grid-column:1/-1;}.out-premium .op-grid td[data-label]::before{content:attr(data-label);display:block;font-size:10px;color:#536875;margin-bottom:3px;}.out-premium .op-qty input{height:44px!important;width:60px;border-color:#cbd5e1!important;background:white!important;}.out-premium .op-step{height:44px;width:32px;}.out-premium .op-remove{height:44px;width:44px;}.out-premium .op-extra{min-height:44px;}.out-premium .op-actions{position:static;}}

 .out-premium .op-grid th:first-child {width:14%;} .out-premium .op-grid th:nth-child(2){width:25%;text-align:left;} .out-premium .op-grid th:nth-child(4){width:auto;} .out-premium .op-grid th:nth-child(5){width:125px;} .out-premium .op-grid th:last-child{width:44px;}
 .out-premium .op-grid td {white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
 .out-premium .op-grid .op-product-cell {text-align:left;}
 .out-premium .op-product-name {margin:0;font-size:12px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
 .out-premium .op-detail summary {white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
 .out-premium .op-detail[open] p {white-space:normal;overflow-wrap:anywhere;}
 .out-premium .op-qty input {border:1px solid #c3d4d9!important;background:white!important;}
 .out-premium .op-qty input:placeholder-shown {background:#fff3cd!important;border-color:#e2ad39!important;}
 .out-premium .op-qty input[aria-invalid=true] {border-color:#b91c1c!important;}
 .out-premium .op-qty input:focus {border-color:#087e80!important;outline:1px solid #087e80!important;}
 .out-premium .op-issue {color:#b91c1c;}
 @media(max-width:800px){.out-premium .op-grid td:first-child{grid-column:1/2;}.out-premium .op-grid .op-product-cell{grid-column:2/3;}.out-premium .op-grid td{overflow:visible;}.out-premium .op-qty{max-width:100%;}.out-premium .op-qty input{min-width:0;}}

 #hiprima-outbound-compact .wms-date-readonly {background:#f1f5f6!important;color:#153d46!important;cursor:default;}
 #hiprima-outbound-compact .wms-date-warning {display:flex;flex-wrap:wrap;align-items:center;gap:8px;padding:8px 10px;margin:8px 0;background:#fff7df;border:1px solid #e5bd58;border-radius:8px;font-size:12px;color:#854d0e;}
 #hiprima-outbound-compact .wms-date-warning span {flex:1 1 240px;}
 #hiprima-outbound-compact .outbound-document h2,#hiprima-outbound-compact .outbound-search h2 {font-size:16px!important;font-weight:700!important;line-height:1.4!important;}
 #hiprima-outbound-compact .outbound-document label,#hiprima-outbound-compact .outbound-search label {font-size:14px!important;line-height:1.4!important;}
 #hiprima-outbound-compact .outbound-document input,#hiprima-outbound-compact .outbound-document select,#hiprima-outbound-compact .outbound-search input {box-sizing:border-box!important;font-size:14px!important;line-height:20px!important;min-height:40px!important;height:40px!important;padding:8px 12px!important;}
 #hiprima-outbound-compact .outbound-document button,#hiprima-outbound-compact .outbound-search button {font-size:13px!important;line-height:18px!important;}
 #hiprima-outbound-compact .outbound-search button {min-height:40px!important;padding:8px 12px!important;}
 #hiprima-outbound-compact .outbound-document p,#hiprima-outbound-compact .outbound-search p {font-size:12px!important;line-height:1.4!important;}
 @media(max-width:640px){#hiprima-outbound-compact .outbound-document input,#hiprima-outbound-compact .outbound-document select,#hiprima-outbound-compact .outbound-search input,#hiprima-outbound-compact .outbound-search button {height:44px!important;min-height:44px!important;} #hiprima-outbound-compact .outbound-search > div:first-of-type {flex-wrap:wrap;}}

 #hiprima-outbound-compact .outbound-header {padding:14px 22px!important;min-height:0!important;}
 #hiprima-outbound-compact .outbound-header h1 {font-size:var(--sfx-title-fs,26px)!important;line-height:1.2!important;margin-top:4px!important;color:white!important;}
 #hiprima-outbound-compact .outbound-header p {margin-bottom:0!important;}
 #hiprima-outbound-compact .outbound-header p:last-child {margin-top:4px!important;font-size:14px!important;}
 #hiprima-outbound-compact .outbound-header button,#hiprima-outbound-compact .outbound-header a {font-size:13px!important;min-height:0!important;padding:8px 12px!important;}
 #hiprima-outbound-compact .outbound-form {gap:12px!important;}
 #hiprima-outbound-compact .outbound-document,#hiprima-outbound-compact .outbound-search {padding:12px 16px!important;}
 #hiprima-outbound-compact .outbound-fields {font-size:14px!important;gap:8px!important;}
 #hiprima-outbound-compact .outbound-fields label {display:block;}
 #hiprima-outbound-compact .outbound-fields label input,#hiprima-outbound-compact .outbound-fields label select {margin-top:4px!important;}
 #hiprima-outbound-compact .outbound-search .outbound-qc {display:flex;align-items:center;gap:10px;min-width:0;}
 #hiprima-outbound-compact .outbound-search .outbound-qc-label {font-size:12px;font-weight:600;color:#485f66;white-space:nowrap;}
 #hiprima-outbound-compact .outbound-search .outbound-qc-switch {display:inline-flex;align-items:center;padding:3px;gap:3px;background:#f0f5f5;border:1px solid #d8e4e4;border-radius:10px;}
 #hiprima-outbound-compact .outbound-search button.outbound-qc-option {display:inline-flex!important;align-items:center;justify-content:center;gap:6px;min-height:32px!important;height:32px!important;white-space:nowrap;padding:5px 11px!important;border:1px solid transparent!important;border-radius:7px!important;background:transparent!important;color:#47606a!important;box-shadow:none!important;font-weight:600;}
 #hiprima-outbound-compact .outbound-search button.outbound-qc-option[aria-pressed=true][data-qc=NORMAL] {background:#dbeeea!important;color:#185b50!important;border-color:#88b6a9!important;}
 #hiprima-outbound-compact .outbound-search button.outbound-qc-option[aria-pressed=true][data-qc=DEFECT] {background:#fff1d5!important;color:#8b4608!important;border-color:#e9bc6b!important;}
 #hiprima-outbound-compact .outbound-search button.outbound-qc-option:focus-visible {outline:2px solid #087e80!important;outline-offset:2px;}
 #hiprima-outbound-compact .outbound-search .outbound-search-row {display:grid;grid-template-columns:auto minmax(0,1fr) auto;gap:8px;align-items:center;margin-top:9px;}
 #hiprima-outbound-compact .outbound-search .wms-search-field>input {padding:8px 40px 8px 36px!important;}
 #hiprima-outbound-compact .outbound-search .wms-search-field>.wms-search-clear {height:34px!important;min-height:34px!important;padding:0!important;}
 #hiprima-outbound-compact .outbound-search .outbound-find {white-space:nowrap;display:inline-flex;align-items:center;justify-content:center;}
 @media(max-width:1050px){#hiprima-outbound-compact .outbound-search .outbound-search-row {grid-template-columns:minmax(0,1fr) auto;} #hiprima-outbound-compact .outbound-search .outbound-qc {grid-column:1/-1;}}
 @media(max-width:640px){#hiprima-outbound-compact .outbound-search .outbound-qc {width:100%;justify-content:space-between;gap:6px;} #hiprima-outbound-compact .outbound-search .outbound-qc-switch {flex:1;} #hiprima-outbound-compact .outbound-search button.outbound-qc-option {flex:1;min-height:44px!important;height:44px!important;} #hiprima-outbound-compact .outbound-search .outbound-find {padding-inline:10px!important;} #hiprima-outbound-compact .outbound-search .wms-search-field>input {padding-inline:36px 40px!important;}}

 #hiprima-outbound-compact .outbound-search > div:empty {display:none;}
 #hiprima-outbound-compact .out-premium .op-head h2 {font-size:18px!important;font-weight:600!important;}
 #hiprima-outbound-compact .out-premium .op-grid {font-size:13px!important;}
 #hiprima-outbound-compact .out-premium .op-qty input {height:28px!important;min-height:28px!important;max-height:28px!important;border-radius:5px!important;}
 @media(max-width:800px){#hiprima-outbound-compact .out-premium .op-qty input {height:44px!important;min-height:44px!important;max-height:44px!important;}}
 @media(max-width:640px){#hiprima-outbound-compact .outbound-header {padding:12px 14px!important;}}
`}</style><fieldset disabled={busy||!!pending} className="min-w-0 disabled:opacity-80">
 <div className="op-head"><div><h2>03 · Pemeriksaan Barang Keluar</h2><p>{type!=="sale"||channel?wh(scope):"Pilih channel"} · {type==="sale"?channel||"Penjualan":TYPES.find(t=>t[0]===type)?.[1]}</p></div>{lines.length>0&&!pending&&<span className="op-draft">{draftStatus||"Draft — belum diposting"}</span>}</div>
 <div className="op-metrics sfx-kpis" aria-label="Ringkasan barang keluar"><div className="op-metric sfx-card sfx-lift"><span><UXBoxes aria-hidden="true" size={14} className="mr-1 inline text-teal-700"/>Total SKU</span><strong><FxNum value={uniqSku} format={fmt} duration={450} memKey="ob:sku"/></strong></div><div className="op-metric sfx-card sfx-lift"><span><UXPackage aria-hidden="true" size={14} className="mr-1 inline text-teal-700"/>Keluar (pcs)</span><strong className="teal"><FxNum value={total} format={fmt} duration={450} memKey="ob:pcs"/></strong></div><div className="op-metric sfx-card sfx-lift"><span><UXCheck aria-hidden="true" size={14} className="mr-1 inline text-teal-700"/>Lokasi rak</span><strong><FxNum value={uniqLocations} format={fmt} duration={450} memKey="ob:loc"/></strong></div><div className="op-metric sfx-card sfx-lift"><span><UXAlert aria-hidden="true" size={14} className="mr-1 inline text-teal-700"/>Baris perlu koreksi</span><strong className={issueCount?"warn":"teal"}><FxNum value={issueCount} format={fmt} duration={450} memKey="ob:issue"/></strong></div></div>
 <div className="op-panel"><p className="text-xs text-slate-600">{lines.length-issueCount} dari {lines.length} baris siap diperiksa · belum diperiksa ulang</p><div className="op-progress" role="progressbar" aria-label="Baris siap diperiksa" aria-valuemin={0} aria-valuemax={Math.max(1,lines.length)} aria-valuenow={lines.length-issueCount}><div style={{width:(lines.length?(lines.length-issueCount)/lines.length*100:0)+"%"}}/></div>
 <div className="op-toolbar"><WmsSearchField className="op-search" aria-label="Cari dalam keranjang" placeholder="Cari SKU dalam keranjang..." value={cartQuery} onChange={e=>setCartQuery(e.target.value)} onClear={()=>{setCartQuery("");}}/><button type="button" className="op-filter" aria-label="Reset pencarian daftar" disabled={!cartQuery&&cartFilter==="all"} onClick={()=>{setCartQuery("");setCartFilter("all");}}>Reset</button>{[["all","Semua"],["issue","Perlu koreksi"],["ready","Siap diperiksa"]].map(([key,label])=><button key={key} type="button" className="op-filter" aria-pressed={cartFilter===key} onClick={()=>setCartFilter(key)}>{label}</button>)}</div>
 <div className="mb-2 flex flex-wrap justify-between gap-1 text-xs text-slate-600"><span>{visibleLines.length} dari {lines.length} baris ditampilkan</span><span>Tab / Enter: lanjut qty · Total seluruh keranjang</span></div>
 <div className="op-scroll"><table className="op-grid"><thead><tr><th>SKU</th><th>Nama Produk</th><th>Rak asal</th><th>Stok</th><th>Qty</th><th>Sisa estimasi</th>{showDetails&&<><th>Nomor order</th><th>Catatan</th></>}<th>Aksi</th></tr></thead><tbody>{visibleLines.map(l=>{const err=lineError(l);const remaining=l.available-(totals.get(l.variant_id+"/"+l.location_id)||0);const q=num(l.qty,true);return <tr key={l.key} data-issue={!!err} data-variant={l.variant_id} data-rack={l.location_id} data-order={l.order_ref}><td><details className="op-detail"><summary>{l.sku}</summary><p>{l.product_name} · {l.color} / {l.size}</p><p>{wh(l.warehouse_key)}{l.order_ref?" · Order "+l.order_ref:""}{l.notes?" · "+l.notes:""}</p></details></td><td className="op-product-cell"><div className="op-product-name" title={l.product_name||"Nama produk belum tersedia"}>{l.product_name||"Nama produk belum tersedia"}</div></td><td data-label="Rak asal"><b>{l.rack}</b><br/><span className={l.qc==="DEFECT"?"text-xs font-semibold text-amber-800":"text-xs font-semibold text-teal-700"}>{qcLabel(l.qc)}</span></td><td data-label="Stok">{fmt(l.available)}</td><td data-label="Qty"><div className="op-qty"><button type="button" aria-label={"Kurangi "+l.sku} className="op-step" disabled={!Number.isSafeInteger(q)||q<=1} onClick={()=>update(l.key,{qty:String(q-1)})}>−</button><input id={"v66-out-"+l.key} aria-label="Qty" aria-invalid={!!err} placeholder="Isi qty" title={err||("Qty "+l.sku)} inputMode="numeric" onFocus={e=>e.currentTarget.select()} value={l.qty} onChange={e=>update(l.key,{qty:normalizeQty661(e.target.value)})} onKeyDown={e=>{if(e.key!=="Enter")return;e.preventDefault();const fields=Array.from(e.currentTarget.closest("table")?.querySelectorAll<HTMLInputElement>('input[aria-label="Qty"]')??[]);const next=fields[fields.indexOf(e.currentTarget)+1];if(next){next.focus();next.select();}else searchInput.current?.focus();}}/><button type="button" aria-label={"Tambah "+l.sku} className="op-step" disabled={!Number.isSafeInteger(q)||q<1||q>=100000||remaining<=0} onClick={()=>update(l.key,{qty:String(q+1)})}>+</button></div></td><td data-label="Sisa estimasi" style={{color:remaining<0?"#b91c1c":"#087e80",fontWeight:600}} title={err||undefined}>{fmt(remaining)}{err&&<span className="op-issue" role="img" aria-label={err} title={err}> ⚠</span>}{remaining<0&&<small className="block text-red-700">Kurang {fmt(Math.abs(remaining))} pcs</small>}{remaining<0&&Number.isSafeInteger(q)&&q+remaining>0&&<button type="button" className="block text-xs underline" onClick={()=>update(l.key,{qty:String(q+remaining)})}>Maks. {fmt(q+remaining)}</button>}</td>{showDetails&&<><td data-label="Nomor order"><input aria-label="Order" className="op-extra" value={l.order_ref} onChange={e=>update(l.key,{order_ref:e.target.value})} placeholder="Opsional" maxLength={120}/></td><td data-label="Catatan"><input aria-label="Catatan" className="op-extra" maxLength={500} value={l.notes} onChange={e=>update(l.key,{notes:e.target.value})}/></td></>}<td><button type="button" aria-label="Hapus" title={"Hapus "+l.sku} className="op-remove" onClick={()=>change(lines.filter(x=>x.key!==l.key))}><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6M10 10v6M14 10v6"/></svg></button></td></tr>;})}</tbody></table></div>
 {!lines.length?<p className="py-4 text-center text-sm text-slate-500">Belum ada barang. Scan atau cari SKU untuk mulai.</p>:!visibleLines.length&&<p className="py-4 text-center text-sm text-slate-500">Tidak ada barang sesuai filter.</p>}
 <p className="mt-2 text-xs text-slate-600">Sisa stok hanya estimasi. Periksa stok sebelum posting.</p></div>
 </fieldset>
 <section aria-label="Validasi dan posting" className="op-actions">
 {review?<p role="status" className="rounded-xl border border-teal-200 bg-teal-50 p-3 text-teal-900"><b>Stok valid</b> — {review.lines} baris, {review.qty} pcs. Stok belum dikurangi; sistem memeriksa ulang saat posting.</p>:lines.length>0&&!pending&&<p className="text-sm text-slate-600">{dateNeedsReview?"Periksa tanggal draf sebelum periksa stok.":invalid?"Perbaiki jumlah atau detail barang sebelum periksa stok.":"Periksa stok sebelum posting. Perubahan keranjang memerlukan pemeriksaan ulang."}</p>}
 {pending&&<p role="alert" className="my-3 break-all rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">Status posting belum pasti. Jangan buat transaksi baru. Lanjutkan transaksi yang sama: {pending.id}</p>}
 {message&&!(backendReady===false&&message==="Sistem Barang Keluar belum aktif. Posting dan rekap massal masih terkunci.")&&<div role="status" className="my-3 break-words rounded-xl border border-slate-300 bg-white p-3 text-sm">{message}</div>}
 <div className="op-buttons">
 <button type="button" className="op-review" disabled={busy||dateNeedsReview||invalid||!!pending||backendReady!==true||!online||!!storageIssue} onClick={()=>void preview()}>Periksa stok</button>
 <button className="op-post" disabled={busy||!allowed||!storageKey||!!storageIssue||!online||backendReady!==true||control.phase!=="LIVE"||(!review&&!pending)||(!pending&&(invalid||dateNeedsReview))} onClick={()=>void post()}>{!pending&&control.phase!=="LIVE"&&<span aria-hidden="true" className="mr-1">🔒</span>}{pending?"Coba ulang request yang sama":"Posting "+fmt(total)+" pcs"}</button>
 </div><div className="flex justify-end"><button type="button" className="rounded-lg px-3 py-2 text-sm font-medium text-slate-600 underline decoration-slate-300 underline-offset-4 hover:text-red-700 disabled:opacity-40" disabled={busy||!lines.length||!!pending} onClick={clearCart}>Kosongkan keranjang</button>
 </div>
 {control.phase!=="LIVE"&&<p className="mt-2 text-xs text-slate-600">{control.phase==="PREPARATION"?"Posting terkunci hingga Go Live.":`Posting terkunci — fase ${control.phase||"belum terverifikasi"}.`}</p>}
 {receipt&&<div className="ob-proof mt-4"><PostingProof proof={{status:"Barang keluar tercatat",reference:receipt.batch_reference||receipt.request_id,quantity:Number(receipt.qty),confirmedAt:receiptAt||undefined,note:fmt(receipt.lines)+" baris"}}/></div>}
 {receipt&&<div className="ob-proof-actions mt-3 flex flex-wrap gap-2"><button className={secondary} onClick={printReceipt}><Printer size={15} className="mr-2 inline"/>Cetak bukti</button><button className={secondary} onClick={nextTransaction}>Mulai transaksi baru</button></div>}</section></section>
 {lines.length>0&&<section className={section+" ob-picking sfx-card"}><div className="flex flex-wrap items-center justify-between gap-3"><div><h2 className="text-lg font-bold">Daftar Pengambilan Barang</h2><p className="text-sm text-slate-500">Opsional · draft, bukan bukti posting.</p></div><button className={secondary} onClick={()=>setPickingOpen(v=>!v)}>{pickingOpen?"Sembunyikan":"Tampilkan"}</button></div>{pickingExit.render&&<div inert={pickingExit.closing||undefined} className={"sfx-drop"+(pickingExit.closing?" is-closing":"")}><div className="my-3"><button className={secondary} disabled={invalid||!!pending||busy} onClick={printPicking}><Printer size={15} className="mr-2 inline"/>Cetak Draft</button><span className="ml-3 text-xs">{picking.filter(l=>pickedKeys.includes(pickingScope+"|"+l.variant_id+"/"+l.location_id)).length}/{picking.length} baris diambil (checklist sementara)</span></div><div className="overflow-x-auto"><table className="w-full min-w-[500px] text-left text-sm"><thead><tr className="bg-slate-100"><th className="p-2">Gudang</th><th>Rak</th><th>SKU</th><th>Produk</th><th>Qty</th><th>Diambil</th>{hasDetails&&<th>Order</th>}</tr></thead><tbody>{picking.map(l=><tr className="border-b" key={l.variant_id+"/"+l.location_id}><td className="p-2">{wh(l.warehouse_key)}</td><td>{l.rack} · {qcLabel(l.qc)}</td><td>{l.sku}</td><td>{l.product_name}</td><td>{l.pick}</td><td><input type="checkbox" className="h-5 w-5 accent-teal-700" aria-label={"Diambil "+l.sku+" "+l.rack} checked={pickedKeys.includes(pickingScope+"|"+l.variant_id+"/"+l.location_id)} onChange={e=>{const k=pickingScope+"|"+l.variant_id+"/"+l.location_id;setPickedKeys(old=>e.target.checked?[...old,k]:old.filter(x=>x!==k));}}/></td>{hasDetails&&<td>{l.orderSummary}</td>}</tr>)}</tbody></table></div></div>}</section>}
 <section className={section+" print:hidden ob-daily sfx-card"}><div className="flex flex-wrap items-center justify-between gap-2"><div><h2 className="text-lg font-bold">Rekap Barang Keluar Hari Ini</h2><p className="ob-daily-sum mt-1 text-sm text-slate-500" data-loading={(dailyLoading&&!daily)||undefined}>{daily?daily.batch_count+" batch · "+dailySkuCount+" SKU · "+fmt(daily.batch_qty)+" pcs":"Rekap belum tersedia"}</p></div><button className={secondary} aria-expanded={dailyOpen} onClick={()=>setDailyOpen(v=>!v)}>{dailyOpen?"Tutup rekap":"Buka rekap"}</button></div>{dailyExit.render&&<div inert={dailyExit.closing||undefined} className={"sfx-drop"+(dailyExit.closing?" is-closing":"")}><button className={secondary+" mt-3"} disabled={dailyLoading||!online} onClick={()=>void loadDaily()}>Muat ulang rekap</button><div className="mt-3 flex flex-wrap gap-2">{[...channelSummary].map(([k,v])=><span key={k} className="rounded-full bg-slate-100 px-3 py-2 text-xs">{k}: {fmt(v)}</span>)}{[...warehouseSummary].map(([k,v])=><span key={k} className="rounded-full bg-teal-50 px-3 py-2 text-xs">{wh(k)}: {fmt(v)}</span>)}</div>{dailyLoading&&<div role="status" aria-label="Memuat rekap hari ini" className="ob-skel mt-3 grid gap-2">{[0,1,2].map(i=><span key={i} className="sfx-skel"/>)}</div>}{daily&&daily.batch_count===0&&<p className="mt-3 text-sm text-slate-500">Belum ada transaksi yang diposting hari ini.</p>}<div className="mt-3 max-h-72 overflow-y-auto">{daily?.batches.map(b=><details className="border-b py-2" key={b.request_id}><summary className="cursor-pointer font-semibold">{b.batch_reference||b.request_id} · {fmt(b.qty)} pcs · {wh(b.warehouse_key)} · {b.channel}</summary><p className="mt-2 text-xs text-slate-500">{new Date(b.posted_at).toLocaleString("id-ID")} · {b.lines} movement</p><div className="mt-2 overflow-x-auto"><table className="w-full min-w-[650px] text-left text-sm"><thead><tr><th>Movement</th><th>Referensi</th><th>SKU</th><th>Qty</th></tr></thead><tbody>{b.receipt.map(r=><tr className="border-b" key={r.movement_no}><td>{r.movement_no}</td><td>{r.order_ref}</td><td>{r.sku} · {qcLabel(r.qc)}</td><td>{r.qty}</td></tr>)}</tbody></table></div></details>)}</div></div>}</section>
 </>}</div></CountMemory></main></div></div>;
}
