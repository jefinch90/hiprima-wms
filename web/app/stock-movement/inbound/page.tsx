"use client";
import {skuCodeContains} from "@/utils/sku-search";

import { PostingProof } from "../PostingProof";
import "./inbound.css";
import "../stock-fx.css";
import { StockFx, FxNum, useExitAnim, useExitIds } from "../StockFx";
import { CountMemory } from "@/components/hiprima/lib/motion";
import {Activity,Boxes as UXBoxes,Package as UXPackage,ClipboardCheck as UXCheck,AlertTriangle as UXAlert, CornerUpLeft, ChevronDown, ShieldCheck, PackageCheck, History, ChevronRight} from "lucide-react";
import {normalizeQty661,RackPicker661} from "@/components/StaffUX661";
import {
  WarehouseScope,
  type WarehousePageProps
} from "@/components/WarehouseScope";

import { Fragment, FormEvent, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import Sidebar from "@/components/Sidebar";
import { createClient } from "@/utils/supabase/client";
import {WmsSearchField,WmsActionIcon} from "@/components/wms/SearchControls";


// Hi.PRIMA V4.3M — satu vendor + Surat Jalan, banyak SKU, satu transaksi atomik.
// Backend wajib tersedia sebelum tombol POSTED dapat digunakan.
type Qc = "NORMAL" | "DEFECT" | "REJECT";
type Vendor = { id: string; name: string };
type PoSku = {variant_id:string;sku:string;product_name:string;barcode:string|null;ordered:number;received:number;remaining:number};
type SmartPo = {id:string;po_number:string;vendor_id:string;vendor_name:string;order_date:string;ordered:number;received:number;remaining:number;lines:PoSku[]};
function validatePoSelection(po:SmartPo|undefined, payload:Payload) {
  if(!po||po.id!==payload.p_po_id||po.vendor_id!==payload.p_vendor_id||po.po_number!==payload.p_po_reference) throw Error("PO tidak tersedia atau vendor berubah. Muat ulang PO.");
  for(const line of payload.p_lines){const item=po.lines.find(x=>x.variant_id===line.variant_id);if(!item||line.total_qty>item.remaining) throw Error((item?.sku??"SKU")+" melebihi sisa PO ("+(item?.remaining??0)+" pcs).");}
}

type ReceiptKind = "PURCHASE" | "LEGACY_BAZAR" | "LEGACY_ONLINE_RETURN";
const receiptLabels: Record<ReceiptKind,string> = {PURCHASE:"Pembelian / Produksi",LEGACY_BAZAR:"Kembalian Bazar — sebelum Go Live",LEGACY_ONLINE_RETURN:"Retur Online — sebelum Go Live"};
function validKind(k:unknown): k is ReceiptKind {return k==="PURCHASE"||k==="LEGACY_BAZAR"||k==="LEGACY_ONLINE_RETURN";}
type SupplierInfo = {variant_id:string;master_supplier_id:string|null;master_supplier_name:string|null};
type Sku = {
  variant_id: string;
  sku: string;
  product_name: string;
  color: string | null;
  size: string | null;
  total_qty: number;
  master_supplier_name?: string|null;
};
type Rack = {
  location_id: string;
  location_code: string;
  location_name: string;
  area_code: string;
  current_qty: number;
};
type RackTip = {
  location_id: string;
  location_code: string;
  location_name: string;
  current_qty: number;
  last_used_at: string | null;
  last_movement_no: number | null;
  recommendation_reason: "CURRENT" | "HISTORY" | "IMPORT" | "DEFAULT";
};
type Line = {
  sku: Sku;
  rackTip: RackTip | null;
  rackTipError: boolean;
  total: string;
  defect: string;
  reject: string;
  racks: Record<Qc, Rack[]>;
  destinations: Record<Qc, string>;
};
type PostedLine = {
  sku: string;
  variant_id: string;
  total_qty: number;
  master_supplier_name?: string|null;
  items: Array<{qc: Qc; qty: number; movement_no: number}>;
};
type Posted = {
 confirmedAt?: string;
  receipt_kind?: ReceiptKind;
  receipt_no: string;
  po_id?: string;
  po_number?: string;
  po_allocated_qty?: number;
  po_received_qty?: number;
  po_remaining_qty?: number;
  request_id: string;
  total_qty: number;
  line_count: number;
  lines: PostedLine[];
};

const qcs: Qc[] = ["NORMAL", "DEFECT", "REJECT"];
const formatQty = (n: number) => n.toLocaleString("id-ID");
const field = "w-full min-w-0 rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-sm outline-none focus:border-slate-600";
const secondary = "rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm hover:bg-slate-50 disabled:opacity-50";
const newRequestId = () => globalThis.crypto?.randomUUID?.() ?? "";
function wibDate(now=new Date()){const p=new Intl.DateTimeFormat("en-GB",{timeZone:"Asia/Jakarta",year:"numeric",month:"2-digit",day:"2-digit"}).formatToParts(now);const part=(k:string)=>p.find(x=>x.type===k)?.value??"";return `${part("year")}-${part("month")}-${part("day")}`;}
function displayDate(iso:string){return /^\d{4}-\d{2}-\d{2}$/.test(iso)?iso.split("-").reverse().join("/"):"Tanggal tidak valid";}
function useWibDay(){const [day,setDay]=useState(wibDate);useEffect(()=>{const sync=()=>setDay(wibDate());sync();const timer=window.setInterval(sync,15000);window.addEventListener("focus",sync);return()=>{window.clearInterval(timer);window.removeEventListener("focus",sync);};},[]);return day;}
const todayLocal=wibDate;
function parsed(line: Line) {
  const texts = [line.total, line.defect, line.reject];
  if (texts.some(t => !/^\d+$/.test(t.trim()))) return null;
  const [total, defect, reject] = texts.map(Number);
  if (![total, defect, reject].every(Number.isSafeInteger) || total <= 0 || total > 999999999 || defect + reject > total) return null;
  const quantities: Record<Qc, number> = { NORMAL: total - defect - reject, DEFECT: defect, REJECT: reject };
  const racksValid = qcs.every(qc => quantities[qc] === 0 || line.racks[qc].some(r => r.location_id === line.destinations[qc]));
  return { total, quantities, racksValid };
}
type Control = { phase?: string; role?: string; warehouses?: Array<{key?: string; warehouse_id?: string; is_active?: boolean; can_operate?: boolean}> };
type Payload = {p_po_id?:string;receiptKind?:ReceiptKind;confirmNotInOpening?:boolean;p_request_id:string;p_vendor_id:string;p_delivery_note:string;p_received_date:string;p_po_reference:string|null;p_notes:string|null;p_lines:Array<{variant_id:string;total_qty:number;items:Array<{qc:Qc;qty:number;location_id:string}>}>};
type Pending = {warehouseId:string;payload:Payload};
const allowedRoles = ["owner","admin","warehouse_manager","operational_manager","sales_coordinator","warehouse_staff"];
const section = "min-w-0 rounded-2xl border border-slate-200 bg-white p-4 md:p-5 shadow-sm";
const primary = "rounded-xl bg-teal-700 px-5 py-3 text-sm font-bold text-white disabled:cursor-not-allowed disabled:bg-slate-200 disabled:text-slate-600";
function message(e:unknown) {return e && typeof e === "object" && "message" in e ? String(e.message) : String(e);}
export default function InboundMultiSkuPage() {
  return <WarehouseScope render={props => <ScopedPage key={props.warehouseId || "ALL"} {...props} />} />;
}
function ScopedPage({warehouseId,warehouseName,renderWarehousePicker}:WarehousePageProps) {
 const router=useRouter(); const supabase=useMemo(()=>createClient(),[]);
 const [control,setControl]=useState<Control>({}); const [backendReady,setBackendReady]=useState(false);
 const [kind,setKind]=useState<ReceiptKind>("PURCHASE"); const [legacyReady,setLegacyReady]=useState(false); const [confirmed,setConfirmed]=useState(false); const legacy=kind!=="PURCHASE";
 const [specialOpen,setSpecialOpen]=useState(false); const specialExit=useExitAnim(specialOpen);
 const canStartLegacy=legacyReady&&["owner","admin"].includes(control.role??"");
 const legacyRestricted=legacy&&!canStartLegacy;
 const [vendors,setVendors]=useState<Vendor[]>([]); const [vendorId,setVendorId]=useState(""); const [sj,setSj]=useState("");
 const [receivedDate,setReceivedDate]=useState(todayLocal); const [poReference,setPoReference]=useState(""); const [notes,setNotes]=useState("");
 const [poId,setPoId]=useState(""); const [poOptions,setPoOptions]=useState<SmartPo[]>([]); const [poQuery,setPoQuery]=useState("");
 const [poLoadError,setPoLoadError]=useState(""); const [poLoading,setPoLoading]=useState(false);
 const selectedPo=poOptions.find(p=>p.id===poId);

 const [search,setSearch]=useState(""); const [searchResults,setSearchResults]=useState<Sku[]>([]); const [searchNote,setSearchNote]=useState("");
 const [lines,setLines]=useState<Line[]>([]); const [requestId,setRequestId]=useState(newRequestId); const [busy,setBusy]=useState(false); const [loading,setLoading]=useState(false);
 const [errorText,setErrorText]=useState(""); const [posted,setPosted]=useState<Posted|null>(null); const [pending,setPending]=useState<Pending|null>(null);
 const [draftKey,setDraftKey]=useState(""); const [pendingKey,setPendingKey]=useState(""); const [storageError,setStorageError]=useState(""); const [hydrated,setHydrated]=useState(false);
 const [online,setOnline]=useState(true); const [advanced,setAdvanced]=useState(false); const [expanded,setExpanded]=useState<string[]>([]); const advancedExit=useExitAnim(advanced); const closingRacks=useExitIds(expanded); const [review,setReview]=useState("");
 const [listQuery,setListQuery]=useState(""); const [listFilter,setListFilter]=useState<"all"|"incomplete"|"complete">("all");
 const gridRef=useRef<HTMLDivElement>(null);
 const lock=useRef(false); const scan=useRef<HTMLInputElement>(null); const focusScan=useRef(false); const focusQty=useRef<string|null>(null);
 const currentDay=useWibDay();
 const dateNeedsReview=receivedDate!==currentDay;
 const allowed=allowedRoles.includes(control.role??"");
 const warehouseAllowed=(c:Control)=>!!c.warehouses?.some(w=>w.is_active&&w.can_operate&&(w.warehouse_id===warehouseId||(!w.warehouse_id&&((w.key==="UTAMA"&&warehouseName==="Gudang Utama")||(w.key==="STORE"&&warehouseName==="Gudang Offline Store")))));
 const canRead=backendReady&&allowed&&warehouseAllowed(control)&&hydrated&&online&&!storageError;
 const activeDraft=!!(legacy||vendorId||sj||poReference||poId||notes||lines.length||dateNeedsReview);
 async function readPoOptions(){const r=await supabase.rpc("wms_po_smart_inbound_options_v1",{p_warehouse_id:warehouseId});if(r.error)throw r.error;if(!Array.isArray(r.data))throw Error("Daftar PO tidak valid");return r.data as SmartPo[];}
 async function refreshPoOptions(){setPoLoading(true);setPoLoadError("");try{setPoOptions(await readPoOptions());}catch(e){setPoLoadError("Daftar PO belum tersedia. "+message(e));}finally{setPoLoading(false);}}
 useEffect(()=>{if(!canRead||legacy||pending||posted)return;let active=true;setPoLoading(true);setPoLoadError("");void readPoOptions().then(result=>{if(active)setPoOptions(result);}).catch(e=>{if(active)setPoLoadError("Daftar PO belum tersedia. "+message(e));}).finally(()=>{if(active)setPoLoading(false);});return()=>{active=false;};},[canRead,legacy,pending,posted,warehouseId]);
 function selectPo(id:string){if(frozen||legacy||id===poId)return;const next=poOptions.find(x=>x.id===id);if(id&&!next)return;if((lines.length||sj)&&!window.confirm("Ganti PO akan mengosongkan daftar barang dan nomor surat jalan, agar tidak salah penerimaan. Lanjut?"))return;setPoId(id);setVendorId(next?.vendor_id??"");setPoReference(next?.po_number??"");setSj("");setLines([]);setSearch("");setSearchResults([]);setSearchNote("");setExpanded([]);invalidate();}

 useEffect(()=>{if(hydrated&&!pending&&!posted&&!busy&&!loading&&!vendorId&&!sj&&!poReference&&!notes&&!lines.length)setReceivedDate(currentDay);},[currentDay,hydrated,pending,posted,busy,loading,vendorId,sj,poReference,notes,lines.length]);
 const frozen=busy||loading||!!pending||!!posted||!hydrated||!!storageError||!allowed;
 useEffect(()=>{const sync=()=>{setOnline(navigator.onLine);if(!navigator.onLine)setReview("");};sync();window.addEventListener("online",sync);window.addEventListener("offline",sync);return()=>{window.removeEventListener("online",sync);window.removeEventListener("offline",sync);};},[]);
 useEffect(()=>{if(loading||busy)return;if(focusQty.current){const id=focusQty.current;focusQty.current=null;const el=Array.from(gridRef.current?.querySelectorAll<HTMLInputElement>('input[data-qty-kind="total"]')??[]).find(x=>x.closest("tr")?.getAttribute("data-variant")===id&&!x.disabled);el?.focus();el?.select();return;}if(focusScan.current){focusScan.current=false;scan.current?.focus();}},[loading,busy,lines]);
 async function readControl(){const r=await supabase.rpc("wms_control_state");if(r.error)throw r.error;const c=r.data as Control;if(!c?.role||!c?.phase||!Array.isArray(c.warehouses))throw Error("Status WMS tidak tersedia");setControl(c);return c;}
 useEffect(()=>{let active=true;void(async()=>{try{
  const auth=await supabase.auth.getUser();if(auth.error)throw auth.error;if(!auth.data.user){router.replace("/login");return;}if(!active)return;
  const dk="hiprima-inbound-draft-v1:"+auth.data.user.id+":"+warehouseId;const pk="hiprima-inbound-pending-v1:"+auth.data.user.id;
  try{const saved=localStorage.getItem(dk),p=localStorage.getItem(pk);if(saved){const d=JSON.parse(saved);if(d.warehouseId!==warehouseId||!Array.isArray(d.lines)||typeof d.requestId!=="string"||![d.vendorId,d.sj,d.receivedDate,d.poReference,d.notes].every(v=>typeof v==="string")||!d.lines.every((l:Line)=>l?.sku?.variant_id&&[l.total,l.defect,l.reject].every(v=>typeof v==="string")&&qcs.every(q=>Array.isArray(l.racks?.[q])&&typeof l.destinations?.[q]==="string")))throw Error("Draf tidak valid");if(d.kind!==undefined&&!validKind(d.kind))throw Error("Jenis draf tidak valid");setKind(d.kind??"PURCHASE");setConfirmed(d.confirmed===true);setVendorId(d.vendorId);setSj(d.sj);setReceivedDate(d.receivedDate);setPoReference(d.poReference);setPoId(typeof d.poId==="string"?d.poId:"");setNotes(d.notes);setLines(d.lines);setRequestId(d.requestId);setAdvanced(!!(d.poReference||d.notes));setPosted(d.posted??null);}
   if(p){const v=JSON.parse(p) as Pending;if(!v.warehouseId||!v.payload?.p_request_id||!Array.isArray(v.payload.p_lines)||(v.payload.receiptKind!==undefined&&!validKind(v.payload.receiptKind)))throw Error("Permintaan transaksi tertunda tidak valid");setPending(v);}
   setDraftKey(dk);setPendingKey(pk);setHydrated(true);
  }catch(e){setStorageError("Penyimpanan draf tidak dapat dibaca. Hubungi Admin; jangan hapus data browser. "+message(e));return;}
  const [version,vendorResult,c,ev7]=await Promise.all([supabase.rpc("wms_inbound_multi_version"),supabase.rpc("wms_inbound_multi_vendors"),supabase.rpc("wms_control_state"),supabase.rpc("wms_ev7_inbound_version")]);if(!active)return;
  if(c.error)throw c.error;const state=c.data as Control;if(!state?.phase||!state?.role||!Array.isArray(state.warehouses))throw Error("Status WMS tidak tersedia");setControl(state);
  if(version.error||version.data!=="V4.3M"||vendorResult.error)throw Error("Penerimaan belum dapat dijalankan");setVendors((vendorResult.data??[]) as Vendor[]);setBackendReady(true);setLegacyReady(state.role!=="sales_coordinator"&&!ev7.error&&ev7.data==="EV7-001");
 }catch(e){if(active){setBackendReady(false);setErrorText(message(e));}}})();return()=>{active=false;};},[router,supabase,warehouseId]);
 function draftObject(receipt:Posted|null=posted){return {warehouseId,kind,confirmed,vendorId,sj,receivedDate,poReference,poId,notes,lines,requestId,posted:receipt};}
 useEffect(()=>{if(!hydrated||!draftKey||storageError||pending)return;try{if(activeDraft||posted)localStorage.setItem(draftKey,JSON.stringify(draftObject()));else localStorage.removeItem(draftKey);}catch(e){setStorageError("Draft gagal disimpan. Posting dikunci. "+message(e));}},[hydrated,draftKey,storageError,pending,kind,confirmed,vendorId,sj,receivedDate,poReference,poId,notes,lines,requestId,posted]);
 useEffect(()=>{if(!draftKey||!pendingKey)return;const changed=(e:StorageEvent)=>{if(e.key===null||e.key===draftKey||e.key===pendingKey){setReview("");setStorageError("Penerimaan berubah di tab lain. Muat ulang sebelum melanjutkan.");}};window.addEventListener("storage",changed);return()=>window.removeEventListener("storage",changed);},[draftKey,pendingKey]);
 function changeKind(k:ReceiptKind){if(frozen||legacyRestricted||k===kind||(k!=="PURCHASE"&&!canStartLegacy))return;if((sj||poReference||lines.length)&&!window.confirm("Ganti jenis penerimaan? Daftar SKU dipertahankan, referensi/vendor/PO dikosongkan dan harus diperiksa ulang."))return;setKind(k);setSpecialOpen(false);setConfirmed(false);setVendorId("");setPoReference("");setPoId("");setSj("");setBazarHint(null);invalidate();}
 function invalidate(){setReview("");setErrorText("");setRequestId(newRequestId());}
 function reset(){if(frozen&&!posted)return;if(pending)return;if(activeDraft&&!posted&&!window.confirm("Kosongkan seluruh penerimaan yang belum diposting?"))return;try{if(draftKey)localStorage.removeItem(draftKey);}catch(e){setStorageError(message(e));return;}setKind("PURCHASE");setSpecialOpen(false);setConfirmed(false);setVendorId("");setSj("");setReceivedDate(todayLocal());setPoReference("");setPoId("");setNotes("");setSearch("");setSearchResults([]);setSearchNote("");setLines([]);setPosted(null);setExpanded([]);setAdvanced(false);setListQuery("");setListFilter("all");invalidate();}
 async function searchSku(){if(!canRead||!search.trim()||frozen||lock.current)return;
 if(poId){
   if(!selectedPo){setSearchNote("PO belum tersedia. Muat ulang daftar PO.");return;}
   const raw=search.trim().toUpperCase();
   const exact=selectedPo.lines.filter(x=>x.remaining>0&&(x.sku.toUpperCase()===raw||x.barcode?.toUpperCase()===raw));
   if(exact.length===1){const poLine=exact[0],existing=lines.find(l=>l.sku.variant_id===poLine.variant_id);
     if(existing){const qty=existing.total.trim()===""?0:Number(existing.total);if(!Number.isSafeInteger(qty)||qty<0||qty>=poLine.remaining){setSearchNote("Sisa PO SKU sudah tercapai atau qty belum valid.");return;}setLines(prev=>prev.map(l=>l.sku.variant_id===poLine.variant_id?{...l,total:String(qty+1)}:l));setSearch("");setSearchResults([]);setSearchNote(poLine.sku+" · +1 pcs");invalidate();scan.current?.focus();return;}
     await addSku(poLine.variant_id,1,true);return;
   }
   if(exact.length>1){setSearchNote("Barcode terhubung lebih dari satu SKU. Pilih SKU dengan nama yang tepat.");}
 }
 lock.current=true;setLoading(true);setSearchResults([]);setSearchNote("");setErrorText("");try{const {data,error}=await supabase.rpc("search_inbound_skus",{p_search:search.trim(),p_limit:30});if(error)throw error;const all=(data??[]) as Sku[];const result=poId?all.filter(s=>selectedPo?.lines.some(l=>l.variant_id===s.variant_id&&l.remaining>0)):all;setSearchResults(result);if(!result.length)setSearchNote(poId?"SKU tidak ditemukan atau tidak memiliki sisa di PO ini.":"Barang tidak ditemukan. Coba SKU atau nama produk.");else if(result.length>=30)setSearchNote("Maksimal 30 hasil ditampilkan. Gunakan SKU lebih spesifik bila barang belum terlihat.");}catch(e){setSearchNote("Pencarian gagal: "+message(e));}finally{lock.current=false;setLoading(false);}}
 async function addSku(variantId:string,initialQty?:number,scanAgain=false){if(!canRead||frozen||lock.current||lines.some(l=>l.sku.variant_id===variantId))return;
 if(poId&&!selectedPo?.lines.some(l=>l.variant_id===variantId&&l.remaining>0)){setSearchNote("SKU tidak ada atau sudah habis pada PO ini.");return;}lock.current=true;setLoading(true);setErrorText("");try{
  const [product,...rackResponses]=await Promise.all([supabase.rpc("get_inbound_variant",{p_variant_id:variantId}),...qcs.map(qc=>supabase.rpc("wms_scoped_racks",{p_warehouse_id:warehouseId,p_variant_id:variantId,p_area_code:qc}))]);if(product.error)throw product.error;const sku=((product.data??[]) as Sku[])[0];if(!sku||sku.variant_id!==variantId)throw Error("SKU tidak ditemukan");
  if(legacy&&legacyReady){const info=await readSuppliers([variantId]);sku.master_supplier_name=info.get(variantId)?.master_supplier_name??null;}
  const options:Record<Qc,Rack[]>={NORMAL:[],DEFECT:[],REJECT:[]};for(let i=0;i<qcs.length;i++){if(rackResponses[i].error)throw rackResponses[i].error;options[qcs[i]]=((rackResponses[i].data??[]) as Rack[]).filter(r=>r.area_code===qcs[i]);}options.NORMAL.sort((a,b)=>Number(b.current_qty)-Number(a.current_qty));
  let rackTip:RackTip|null=null,rackTipError=false;try{const suggestion=await supabase.rpc("wms_rack_tips_scoped",{p_warehouse_id:warehouseId,p_variant_id:variantId,p_area_code:"NORMAL"});if(suggestion.error||!Array.isArray(suggestion.data))rackTipError=true;else{const tips=(suggestion.data as RackTip[]).filter(t=>["DEFAULT","CURRENT","HISTORY","IMPORT"].includes(t.recommendation_reason)&&options.NORMAL.some(r=>r.location_id===t.location_id));rackTip=tips.find(t=>t.recommendation_reason==="DEFAULT")??tips[0]??null;}}catch{rackTipError=true;}
  setLines(prev=>prev.some(l=>l.sku.variant_id===variantId)?prev:[...prev,{sku,rackTip,rackTipError,total:initialQty===undefined?"":String(initialQty),defect:"0",reject:"0",racks:options,destinations:{NORMAL:"",DEFECT:"",REJECT:""}}]);setListQuery("");setListFilter("all");setSearch("");setSearchResults([]);setSearchNote("SKU berhasil ditambahkan");focusQty.current=scanAgain?null:variantId;focusScan.current=scanAgain;invalidate();
 }catch(e){setSearchNote("Gagal menambah barang: "+message(e));}finally{lock.current=false;setLoading(false);}}
 useEffect(()=>{if(searchNote!=="SKU berhasil ditambahkan")return;const t=window.setTimeout(()=>setSearchNote(""),2200);return()=>window.clearTimeout(t);},[searchNote]);
 function editQuantity(id:string,key:"total"|"defect"|"reject",value:string){if(frozen)return;setLines(prev=>prev.map(l=>l.sku.variant_id===id?{...l,[key]:value}:l));invalidate();}
 function editRack(id:string,qc:Qc,locationId:string){if(frozen)return;const current=lines.find(l=>l.sku.variant_id===id);if(!current)return;const next={...current,destinations:{...current.destinations,[qc]:locationId}};setLines(prev=>prev.map(l=>l.sku.variant_id===id?next:l));if(parsed(next)?.racksValid)setExpanded(prev=>prev.filter(x=>x!==id));invalidate();}
 function deleteSku(id:string){if(frozen)return;setLines(prev=>prev.filter(l=>l.sku.variant_id!==id));invalidate();}
 const validLines=lines.length>0&&lines.every(l=>{const r=parsed(l);return !!r&&r.racksValid;});
 const totalPcs=lines.reduce((s,l)=>s+(parsed(l)?.total??0),0);const sums=qcs.map(q=>lines.reduce((s,l)=>s+(parsed(l)?.quantities[q]??0),0));
 const vendorName=vendors.find(v=>v.id===vendorId)?.name??"";
 const poValid=!poId||(!legacy&&!poLoading&&!poLoadError&&!!selectedPo&&selectedPo.vendor_id===vendorId&&selectedPo.po_number===poReference&&lines.every(l=>{const remaining=selectedPo.lines.find(x=>x.variant_id===l.sku.variant_id)?.remaining??0;return !!parsed(l)&&parsed(l)!.total<=remaining;}));
 const recognizedPoWithoutSelection=!legacy&&!poId&&!!poReference.trim()&&poOptions.some(o=>o.po_number.toUpperCase()===poReference.trim().toUpperCase());
 const documentValid=poValid&&!recognizedPoWithoutSelection&&(legacy?canStartLegacy&&confirmed:!!vendorName)&&!!sj.trim()&&sj.trim().length<=120&&!dateNeedsReview&&poReference.length<=120&&notes.length<=500&&!!requestId&&validLines;
 function payload():Payload{return {...(legacy?{receiptKind:kind,confirmNotInOpening:confirmed}:poId?{p_po_id:poId}:{}),p_request_id:requestId,p_vendor_id:legacy?"":vendorId,p_delivery_note:sj.trim(),p_received_date:receivedDate,p_po_reference:legacy?null:poReference.trim()||null,p_notes:notes.trim()||null,p_lines:lines.map(l=>{const v=parsed(l)!;return {variant_id:l.sku.variant_id,total_qty:v.total,items:qcs.filter(q=>v.quantities[q]>0).map(q=>({qc:q,qty:v.quantities[q],location_id:l.destinations[q]}))};})};}
 const signature=documentValid?JSON.stringify(payload()):"";
 async function verifyLocations(p:Payload){let missing=false;const updates=new Map<string,Partial<Record<Qc,Rack[]>>>();for(const l of p.p_lines){const responses=await Promise.all(l.items.map(async i=>({item:i,result:await supabase.rpc("wms_scoped_racks",{p_warehouse_id:warehouseId,p_variant_id:l.variant_id,p_area_code:i.qc})})));const rackUpdates:Partial<Record<Qc,Rack[]>>={};for(const {item,result} of responses){if(result.error)throw result.error;const list=((result.data??[]) as Rack[]).filter(r=>r.area_code===item.qc);rackUpdates[item.qc]=list;if(!list.some(r=>r.location_id===item.location_id))missing=true;}updates.set(l.variant_id,rackUpdates);}
 if(missing){setLines(prev=>prev.map(l=>{const u=updates.get(l.sku.variant_id);if(!u)return l;const racks={...l.racks,...u};const destinations={...l.destinations};for(const q of qcs)if(!racks[q].some(r=>r.location_id===destinations[q]))destinations[q]="";return {...l,racks,destinations,rackTip:racks.NORMAL.some(r=>r.location_id===l.rackTip?.location_id)?l.rackTip:null};}));setReview("");setExpanded(p.p_lines.map(l=>l.variant_id));throw Error("Rak tidak lagi tersedia. Pilih ulang lokasi dari daftar terbaru.");}}
 async function readSuppliers(ids:string[]){const r=await supabase.rpc("wms_ev7_master_suppliers",{p_variant_ids:ids});if(r.error)throw r.error;const entries=(r.data??[]) as SupplierInfo[];const map=new Map(entries.map(e=>[e.variant_id,e]));if(ids.some(id=>!map.has(id)))throw Error("Vendor master SKU tidak dapat diverifikasi");return map;}

 const duplicateBazar="Referensi Bazar sudah tercatat. Periksa bukti penerimaan bersama Admin. Jangan ganti nomor untuk barang yang sama.";
 async function availableBazar(id:string,reference:string){
   const r=await supabase.rpc("wms_bazar_reference_available",{
     p_warehouse_id:warehouseId,p_request_id:id,p_delivery_note:reference.trim()
   });
   if(r.error||typeof r.data!=="boolean")throw Error("Status referensi belum dapat diperiksa.");
   return r.data;
 }
 const [bazarHint,setBazarHint]=useState<{ref:string;message:string}|null>(null);
 async function previewBazar(){
   if(kind!=="LEGACY_BAZAR"||!canRead||frozen||!sj.trim())return;
   try{
     const ok=await availableBazar(requestId,sj);
     setBazarHint({ref:sj,message:ok?"":duplicateBazar});
   }catch{setBazarHint({ref:sj,message:"Periksa ulang referensi sebelum posting."});}
 }
 async function checkDocument(){if(!canRead||frozen||lock.current||!documentValid)return;lock.current=true;setBusy(true);setErrorText("");setReview("");try{const p=payload();if(p.p_received_date!==wibDate())throw Error("Tanggal transaksi berubah. Periksa tanggal draf.");const c=await readControl();if(!allowedRoles.includes(c.role??"")||!warehouseAllowed(c))throw Error("Akses gudang tidak tersedia");if(p.receiptKind&&p.receiptKind!=="PURCHASE"&&!["owner","admin"].includes(c.role??""))throw Error("Penerimaan transaksi sebelum Go Live hanya oleh Owner/Admin");if(p.receiptKind==="LEGACY_BAZAR"&&!await availableBazar(p.p_request_id,p.p_delivery_note))throw Error(duplicateBazar);if(legacy){const m=await readSuppliers(p.p_lines.map(l=>l.variant_id));setLines(prev=>prev.map(l=>({...l,sku:{...l.sku,master_supplier_name:m.get(l.sku.variant_id)?.master_supplier_name??null}})));}else{const v=await supabase.rpc("wms_inbound_multi_vendors");if(v.error)throw v.error;if(!((v.data??[]) as Vendor[]).some(x=>x.id===p.p_vendor_id))throw Error("Vendor tidak aktif");}if(p.p_po_id){const current=await readPoOptions();setPoOptions(current);validatePoSelection(current.find(x=>x.id===p.p_po_id),p);}await verifyLocations(p);setReview(JSON.stringify(p));}catch(e){setErrorText("Pemeriksaan gagal: "+message(e));}finally{lock.current=false;setBusy(false);}}
 const canPost=canRead&&control.phase==="LIVE"&&documentValid&&review===signature&&!frozen;
 async function submit(event:FormEvent<HTMLFormElement>){event.preventDefault();/* Enter in form never posts; explicit button only. */}

 async function resolveBazar(p:Payload){
   const unknown="Status belum pasti. Request tetap terkunci. Periksa bersama Admin tanpa membuat dokumen baru.";
   const same=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b);
   const verify=()=>{
     const current=JSON.parse(localStorage.getItem(pendingKey)??"null") as Pending|null;
     const d=JSON.parse(localStorage.getItem(draftKey)??"null");
     if(!current||current.warehouseId!==warehouseId||!same(current.payload,p)||
       p.receiptKind!=="LEGACY_BAZAR"||!p.confirmNotInOpening||!same(payload(),p)||
       !d||d.kind!==kind||d.requestId!==p.p_request_id||d.warehouseId!==warehouseId||
       !same(d.lines,lines)||d.sj!==sj||d.receivedDate!==receivedDate||d.notes!==notes||
       d.confirmed!==true||d.vendorId!==vendorId||d.poReference!==poReference)throw Error(unknown);
     return d;
   };
   verify();
   const response=await supabase.rpc("wms_bazar_pending_status",{
     p_warehouse_id:warehouseId,p_request_id:p.p_request_id,p_delivery_note:p.p_delivery_note,
     p_received_date:p.p_received_date,p_notes:p.p_notes,p_lines:p.p_lines
   });
   if(response.error)throw Error(unknown);
   const draft=verify();
   const result=response.data;
   if(result?.status==="duplicate"&&!draft.posted){
     localStorage.setItem(pendingKey+":duplicate:"+p.p_request_id,JSON.stringify({
       warehouseId,requestId:p.p_request_id,status:"duplicate",checkedAt:new Date().toISOString()
     }));
     localStorage.removeItem(pendingKey);
     setReview("");setPending(null);setErrorText(duplicateBazar);return;
   }
   const receipt=result?.receipt as (Posted & {sj_number:string})|undefined;
   if(result?.status!=="posted"||!receipt?.receipt_no||receipt.request_id!==p.p_request_id||
      receipt.receipt_kind!=="LEGACY_BAZAR"||receipt.sj_number!==p.p_delivery_note||
      receipt.total_qty!==p.p_lines.reduce((n,l)=>n+l.total_qty,0)||
      receipt.line_count!==p.p_lines.length||!Array.isArray(receipt.lines)||receipt.lines.length!==p.p_lines.length||
      !p.p_lines.every((l,i)=>{
        const row=receipt.lines[i];
        return row.variant_id===l.variant_id&&row.total_qty===l.total_qty&&Array.isArray(row.items)&&
          row.items.length===l.items.length&&l.items.every((item,k)=>{
            const found=row.items[k] as PostedLine["items"][number]&{location_id:string};
            return found.qc===item.qc&&found.qty===item.qty&&found.location_id===item.location_id&&!!found.movement_no;
          });
      }))throw Error(unknown);
   const checked={...receipt,confirmedAt:new Date().toISOString()};
   localStorage.setItem(draftKey,JSON.stringify({...draft,posted:checked}));
   localStorage.removeItem(pendingKey);
   setPosted(checked);setPending(null);setReview("");setErrorText("");
 }
 async function checkBazarStatus(){
   if(!pending||busy||lock.current||!canRead||pending.warehouseId!==warehouseId)return;
   lock.current=true;setBusy(true);
   try{
     await navigator.locks.request(pendingKey,{ifAvailable:true},async held=>{
       if(!held)throw Error();
       const session=await supabase.auth.getUser();
       if(session.error||!session.data.user||pendingKey!=="hiprima-inbound-pending-v1:"+session.data.user.id)throw Error();
       await resolveBazar(pending.payload);
     });
   }catch{setErrorText("Status belum pasti. Pertahankan request dan periksa bersama Admin.");}
   finally{lock.current=false;setBusy(false);}
 }
 async function postDocument(){
   if(kind!=="LEGACY_BAZAR"&&pending?.payload.receiptKind!=="LEGACY_BAZAR")return sendDocument();
   if(pending&&(kind!=="LEGACY_BAZAR"||pending.payload.receiptKind!==kind)){
     setErrorText("Jenis request dan draft berbeda. Pertahankan data untuk verifikasi Admin.");return;
   }
   if(!navigator.locks){setErrorText("Gunakan browser dengan dukungan Web Locks. Pertahankan draft.");return;}
   try{await navigator.locks.request(pendingKey,{ifAvailable:true},async held=>{
     if(!held)throw Error("Tab lain sedang memproses penerimaan.");
     const session=await supabase.auth.getUser();
     if(session.error||!session.data.user||pendingKey!=="hiprima-inbound-pending-v1:"+session.data.user.id){
       setErrorText("Sesi berubah. Pertahankan draft dan muat ulang.");return;
     }
     await sendDocument();
   });}catch{setErrorText("Periksa tab lain dan muat ulang. Jangan buat penerimaan baru.");}
 }
 async function sendDocument(){if(lock.current||busy||!canRead||control.phase!=="LIVE"||(!pending&&!canPost)||pending&&pending.warehouseId!==warehouseId)return;const p=pending?.payload??payload();if(!pending&&!window.confirm(`Posting ${totalPcs} pcs? Stok akan bertambah. Pastikan barang fisik dan rak sesuai.${legacy?" Pastikan barang belum masuk stok awal WMS atau transaksi WMS lainnya.":""}`))return;lock.current=true;setBusy(true);setErrorText("");try{const c=await readControl();if(c.phase!=="LIVE"||!allowedRoles.includes(c.role??"")||!warehouseAllowed(c))throw Error("Posting terkunci: status atau akses berubah");if(!pending&&p.receiptKind&&p.receiptKind!=="PURCHASE"&&!["owner","admin"].includes(c.role??""))throw Error("Penerimaan transaksi sebelum Go Live hanya oleh Owner/Admin");const bazar=p.receiptKind==="LEGACY_BAZAR";
  const assertDraft=()=>{
    const draft=JSON.parse(localStorage.getItem(draftKey)??"null");
    if(draft?.posted||draft?.requestId!==p.p_request_id||draft?.warehouseId!==warehouseId||
       draft?.kind!=="LEGACY_BAZAR"||draft.sj.trim()!==p.p_delivery_note)
      throw Error("Draft berbeda. Pertahankan request dan hubungi Admin.");
  };
  const assertPending=()=>{
    const value=JSON.parse(localStorage.getItem(pendingKey)??"null");
    if(value?.warehouseId!==warehouseId||JSON.stringify(value.payload)!==JSON.stringify(p))
      throw Error("Request berubah. Muat ulang dan periksa bersama Admin.");
  };
  if(bazar){
    if(pending)assertPending();
    else if(!await availableBazar(p.p_request_id,p.p_delivery_note)){
      setReview("");setErrorText(duplicateBazar);return;
    }
    assertDraft();
  }
  const existing=localStorage.getItem(pendingKey);if(existing&&(!pending||JSON.stringify(JSON.parse(existing).payload)!==JSON.stringify(p)))throw Error("Request penerimaan lain masih tertunda; muat ulang");if(!pending){await verifyLocations(p);if(p.p_received_date!==wibDate())throw Error("Tanggal transaksi berubah. Periksa tanggal draf.");if(bazar){
    assertDraft();
    if(localStorage.getItem(pendingKey))throw Error("Request lain masih diproses.");
  }
  const next={warehouseId,payload:p};localStorage.setItem(draftKey,JSON.stringify(draftObject()));localStorage.setItem(pendingKey,JSON.stringify(next));setPending(next);}
  const {receiptKind,confirmNotInOpening,p_po_id,...purchasePayload}=p;
  if(receiptKind&&receiptKind!=="PURCHASE"&&!legacyReady)throw Error("Penerimaan kembalian belum aktif; pertahankan transaksi tertunda");
  const r=receiptKind&&receiptKind!=="PURCHASE"?await supabase.rpc("wms_receive_legacy_inbound_ev7",{p_request_id:p.p_request_id,p_receipt_kind:receiptKind,p_delivery_note:p.p_delivery_note,p_received_date:p.p_received_date,p_notes:p.p_notes,p_lines:p.p_lines,p_confirm_not_in_opening:confirmNotInOpening===true}):p_po_id?await supabase.rpc("wms_po_smart_receive_v1",{...purchasePayload,p_po_id,p_warehouse_id:warehouseId}):await supabase.rpc("wms_receive_inbound_document",purchasePayload);
  if(bazar&&r.error){
    const rejected=(r.error.code==="23505"&&r.error.message.includes("wms_ev7_legacy_ref_unique"))||
      (r.error.code==="P0001"&&(r.error.message==="SKU dan referensi sudah tercatat pada movement Inbound/Return In"||
      /^SKU .+ dan Surat Jalan .+ sudah tercatat melalui Inbound lama$/.test(r.error.message)));
    // Only a confirmed server rejection plus a different, committed document
    // holding this unique key makes the original request impossible to commit.
    if(rejected){await resolveBazar(p);return;}
    throw Error(rejected?"Transaksi ditolak. Admin perlu memeriksa status dokumen.":"Respons belum terverifikasi.");
  }
  if(p_po_id&&r.error&&r.error.code==="P0001"&&/^PO_SMART: (jumlah SKU melebihi sisa PO|PO final, vendor atau nomor referensi tidak sesuai|rak bukan gudang dan QC yang dipilih)/.test(r.error.message)){
    // Only a definitive server rejection before stock change may unlock the draft.
    const current=JSON.parse(localStorage.getItem(pendingKey)??"null") as Pending|null;
    if(current?.warehouseId===warehouseId&&JSON.stringify(current.payload)===JSON.stringify(p)){localStorage.removeItem(pendingKey);setPending(null);invalidate();setErrorText("Penerimaan ditolak tanpa perubahan stok: "+r.error.message);void refreshPoOptions();return;}
  }
  if(r.error)throw r.error;const saved=r.data as Posted|null;const expected=p.p_lines.reduce((n,l)=>n+l.total_qty,0);if(!saved?.receipt_no||saved.request_id!==p.p_request_id||saved.total_qty!==expected||saved.line_count!==p.p_lines.length||!Array.isArray(saved.lines)||saved.lines.length!==p.p_lines.length||(p_po_id&&(saved.po_id!==p_po_id||saved.po_number!==p.p_po_reference||saved.po_allocated_qty!==expected||!Number.isSafeInteger(saved.po_remaining_qty)||saved.po_remaining_qty!<0))||(receiptKind&&receiptKind!=="PURCHASE"&&saved.receipt_kind!==receiptKind))throw Error("Balasan penerimaan belum dapat diverifikasi");
  if(bazar){assertDraft();assertPending();}
  const checked={...saved,confirmedAt:new Date().toISOString()};
  localStorage.setItem(draftKey,JSON.stringify(draftObject(checked)));localStorage.removeItem(pendingKey);setPosted(checked);setPending(null);setReview("");
 }catch(e){setErrorText("Penerimaan belum dapat dipastikan: "+message(e)+". Jangan buat dokumen baru untuk penerimaan yang sama. Jika request tertunda, ulangi request yang sama atau hubungi Admin.");}finally{lock.current=false;setBusy(false);}}
 function printReceipt(){if(!posted)return;const win=window.open("","_blank","width=900,height=700");if(!win){setErrorText("Jendela cetak diblokir browser.");return;}win.opener=null;win.document.title="Bukti Penerimaan "+posted.receipt_no;const h=win.document.createElement("h1");h.textContent="Hi.PRIMA — Bukti Penerimaan";win.document.body.appendChild(h);const detail=win.document.createElement("pre");detail.style.whiteSpace="pre-wrap";detail.style.fontFamily="sans-serif";detail.textContent=[posted.receipt_no,"Gudang: "+warehouseName,"Jenis: "+receiptLabels[posted.receipt_kind??"PURCHASE"],...(posted.receipt_kind&&posted.receipt_kind!=="PURCHASE"?[]:["Vendor: "+vendorName]),...(posted.po_id?["PO: "+posted.po_number,"Sisa PO: "+posted.po_remaining_qty+" pcs"]:[]),"Referensi: "+sj,"Tanggal: "+receivedDate,posted.line_count+" SKU / "+posted.total_qty+" pcs",...posted.lines.map(l=>l.sku+(posted.receipt_kind&&posted.receipt_kind!=="PURCHASE"?" | Vendor master: "+(l.master_supplier_name??"Belum diisi"):"")+" | "+l.total_qty+" pcs | "+l.items.map(i=>i.qc+" "+i.qty+" (#"+i.movement_no+")").join("; "))].join("\n");win.document.body.appendChild(detail);win.focus();win.print();}
 const toggleRack=(id:string)=>setExpanded(prev=>prev.includes(id)?prev.filter(x=>x!==id):[...prev,id]);
 const remaining=lines.filter(l=>!parsed(l)?.racksValid).length;
 const completeCount=lines.length-remaining;
 const visibleLines=lines.filter(l=>{const term=listQuery.trim().toLocaleLowerCase();const matches=skuCodeContains(l.sku.sku,listQuery)||[l.sku.sku,l.sku.product_name,l.sku.color,l.sku.size].some(v=>String(v??"").toLocaleLowerCase().includes(term));const complete=!!parsed(l)?.racksValid;return matches&&(listFilter==="all"||(listFilter==="complete"?complete:!complete));});
 function advanceQty(current:HTMLInputElement){const inputs=Array.from(gridRef.current?.querySelectorAll<HTMLInputElement>("input[data-inbound-qty]")??[]).filter(x=>!x.matches(":disabled")&&x.getClientRects().length>0);const next=inputs[inputs.indexOf(current)+1];if(next&&next!==current&&next.closest("tr")===current.closest("tr")){next.focus();next.select();}else scan.current?.focus();}

 return <div className="min-h-screen w-full overflow-x-clip bg-slate-50 text-slate-900"><div className="flex min-h-screen w-full max-w-full"><Sidebar/><main data-wms-v661="wms-v661-inbound-ready" id="hiprima-inbound-compact" className="in-root sfx-root min-w-0 flex-1 overflow-x-clip p-3 md:p-5"><style>{`
 #hiprima-inbound-compact .inbound-header { padding: 14px 22px !important; min-height: 0 !important; }
 #hiprima-inbound-compact .inbound-header h1 { color: #ffffff !important; font-size: var(--sfx-title-fs, 1.625rem) !important; line-height: 1.2 !important; margin-top: 4px !important; }
 #hiprima-inbound-compact .inbound-header p { margin-bottom: 0 !important; }
 #hiprima-inbound-compact .inbound-warehouse > section { margin: 0 !important; padding: 10px 14px !important; }
 #hiprima-inbound-compact .inbound-warehouse select { margin-top: 4px !important; padding: 7px 12px !important; min-height: 36px !important; }
 #hiprima-inbound-compact .inbound-warehouse p { margin-top: 4px !important; }
 #hiprima-inbound-compact .inbound-document, #hiprima-inbound-compact .inbound-search { padding: 12px 16px !important; }
 #hiprima-inbound-compact .inbound-qty { max-width: 720px; }
 #hiprima-inbound-compact .inbound-qty input { padding: 6px 8px !important; min-height: 36px !important; }
 @media (max-width: 640px) { #hiprima-inbound-compact .inbound-header { padding: 12px 14px !important; } #hiprima-inbound-compact .inbound-qty { grid-template-columns: repeat(2,minmax(0,1fr)); } }

 #hiprima-inbound-compact .inbound-grid-scroll {max-height:min(56vh,640px); min-width:0; overflow:auto; overscroll-behavior:contain; border:1px solid #dbe4eb; border-radius:12px; scroll-padding-top:44px;}
 #hiprima-inbound-compact .inbound-grid {width:100%; table-layout:fixed; border-collapse:separate; border-spacing:0; font-size:13px;}
 #hiprima-inbound-compact .inbound-grid th {position:sticky; top:0; z-index:2; background:#eaf1f4; color:#264653; text-align:left; font-size:11px; font-weight:700; padding:10px 8px; border-bottom:1px solid #cbd5e1;}
 #hiprima-inbound-compact .inbound-grid td {padding:7px 8px; vertical-align:middle; border-bottom:1px solid #e2e8f0; overflow-wrap:anywhere;}
 #hiprima-inbound-compact .inbound-grid th.num {text-align:center;}
 #hiprima-inbound-compact .inbound-grid .data-row[data-zebra="odd"] {background:#f7fafb;}
 #hiprima-inbound-compact .inbound-grid .data-row[data-zebra="even"] {background:white;}
 #hiprima-inbound-compact .inbound-grid .data-row:focus-within {background:#edf7f6;}
 #hiprima-inbound-compact .inbound-grid input[data-inbound-qty] {width:100%; min-width:0; min-height:36px; height:36px; padding:4px 5px!important; border:1px solid #cbd5e1; border-radius:7px; background:white; color:#172b35; text-align:center; font:inherit; font-variant-numeric:tabular-nums;}
 #hiprima-inbound-compact .inbound-grid input:focus-visible, #hiprima-inbound-compact .inbound-grid button:focus-visible {outline:2px solid #087e80; outline-offset:1px;}
 #hiprima-inbound-compact .inbound-grid .qty-label {display:none;}
 #hiprima-inbound-compact .inbound-grid .qty-normal {display:block; text-align:center; background:#e9f7f4; color:#086b63; font-weight:700; border-radius:7px; padding:8px 3px; font-variant-numeric:tabular-nums;}
 #hiprima-inbound-compact .inbound-grid .rack-summary {font-size:11px; line-height:1.4;}
 #hiprima-inbound-compact .inbound-grid .rack-toggle {border:1px solid #cbd5e1; border-radius:7px; padding:5px 8px; background:white; color:#164e63; font-size:12px; margin-bottom:3px;}
 #hiprima-inbound-compact .inbound-grid .rack-toggle:disabled {opacity:.5;}
 #hiprima-inbound-compact .inbound-grid .rack-detail td {background:#eef4f6; padding:10px;}
 #hiprima-inbound-compact .inbound-grid .sku-name {font-size:13px; font-weight:700; line-height:1.25;}
 #hiprima-inbound-compact .inbound-grid .sku-desc {font-size:11px; line-height:1.35; color:#475569; margin-top:2px;}
 #hiprima-inbound-compact .inbound-grid .delete-line {font-size:12px; color:#b91c1c; padding:6px 2px;}
 #hiprima-inbound-compact .inbound-grid-actions {position:sticky; bottom:0; z-index:4; background:white; border-top:1px solid #cbd5e1; padding:12px 0 4px;}
 #hiprima-inbound-compact .inbound-list-toolbar {display:flex; flex-wrap:wrap; align-items:center; gap:8px; margin:10px 0;}
 #hiprima-inbound-compact .inbound-list-toolbar input {flex:1 1 200px; min-width:0;}
 #hiprima-inbound-compact .inbound-list-toolbar button {border:1px solid #cbd5e1; border-radius:8px; padding:7px 10px; font-size:12px;}
 #hiprima-inbound-compact .inbound-list-toolbar button[aria-pressed="true"] {background:#e1f2f0; border-color:#087e80; color:#075e5a; font-weight:700;}
 #hiprima-inbound-compact .inbound-progress {height:5px; border-radius:8px; overflow:hidden; background:#e2e8f0;}
 #hiprima-inbound-compact .inbound-progress span {height:100%; display:block; background:#087e80;}
 @media(max-width:1100px){
  #hiprima-inbound-compact .inbound-grid-scroll {max-height:56vh; scroll-padding-top:8px;}
  #hiprima-inbound-compact .inbound-grid, #hiprima-inbound-compact .inbound-grid tbody {display:block; width:100%;}
  #hiprima-inbound-compact .inbound-grid thead, #hiprima-inbound-compact .inbound-grid colgroup {display:none;}
  #hiprima-inbound-compact .inbound-grid .data-row {display:grid; grid-template-columns:repeat(4,minmax(0,1fr)); gap:5px; padding:8px; border-bottom:1px solid #dbe4eb;}
  #hiprima-inbound-compact .inbound-grid td {display:block; min-width:0; border:0; padding:2px;}
  #hiprima-inbound-compact .inbound-grid .sku-cell {grid-column:1/-1;}
  #hiprima-inbound-compact .inbound-grid .qty-label {display:block; font-size:10px; color:#475569; margin-bottom:3px; text-align:center;}
  #hiprima-inbound-compact .inbound-grid .rack-cell {grid-column:1/4;}
  #hiprima-inbound-compact .inbound-grid .delete-cell {grid-column:4; text-align:right;}
  #hiprima-inbound-compact .inbound-grid .rack-detail {display:block;}
  #hiprima-inbound-compact .inbound-grid .rack-detail td {display:block; padding:8px;}
 }

 #hiprima-inbound-compact .inbound-qc-panel {background:#eff4f5 !important; padding:12px !important; border:1px solid #dae5e9; border-radius:14px; overflow:hidden; min-width:0;}
 #hiprima-inbound-compact .inbound-qc-head {background:#153d46; color:#fff; border-radius:9px; padding:12px 16px; margin-bottom:10px;}
 #hiprima-inbound-compact .inbound-qc-head h2 {color:#fff !important; font-size:18px !important; line-height:1.25; margin:0 !important;}
 #hiprima-inbound-compact .inbound-qc-head p {color:#d1e5e5 !important; font-size:12px; margin:4px 0 0;}
 #hiprima-inbound-compact .inbound-qc-head .draft-label {color:#f3dc94; font-size:11px;}
 #hiprima-inbound-compact .inbound-metrics {display:grid; grid-template-columns:repeat(4,minmax(0,1fr)); gap:8px; margin:0 0 10px;}
 #hiprima-inbound-compact .inbound-metric {background:white; border-radius:9px; padding:9px 12px; min-width:0; border:1px solid #e3ecee;}
 #hiprima-inbound-compact .inbound-metric span {display:block; font-size:11px; color:#536773; line-height:1.3;}
 #hiprima-inbound-compact .inbound-metric strong {display:block; color:#153d46; font-size:25px; line-height:1.22; font-weight:650; font-variant-numeric:tabular-nums; overflow-wrap:anywhere; margin-top:3px;}
 #hiprima-inbound-compact .inbound-metric[data-metric=normal] strong {color:#087e80;}
 #hiprima-inbound-compact .inbound-metric[data-metric=qc] strong {color:#b45309;}
 #hiprima-inbound-compact .inbound-table-panel {background:white; border:1px solid #e1e8eb; border-radius:9px; padding:10px; min-width:0;}
 #hiprima-inbound-compact .inbound-grid-scroll {max-height:min(50vh,560px); border-color:#e0e8ec; border-radius:7px; scroll-padding-top:36px;}
 #hiprima-inbound-compact .inbound-grid th {padding:6px 8px !important; height:32px; background:#f2f6f7; color:#344b55; font-weight:600;}
 #hiprima-inbound-compact .inbound-grid .data-row td {padding:4px 8px !important; height:43px;}
 #hiprima-inbound-compact .inbound-grid .sku-name {font-size:12px; font-weight:600; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;}
 #hiprima-inbound-compact .inbound-grid .data-row .sku-desc {display:block; font-size:11px; line-height:14px; margin-top:1px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; color:#536875;}
 #hiprima-inbound-compact .inbound-grid input[data-inbound-qty] {box-sizing:border-box !important; width:100% !important; min-height:28px !important; height:28px !important; max-height:28px !important; border:1px solid transparent !important; background:transparent !important; box-shadow:none !important; border-radius:5px; padding:2px 4px !important; font-size:13px !important;}
 #hiprima-inbound-compact .inbound-grid input[data-inbound-qty]:hover {border-color:#b7cdd2 !important; background:#fff !important;}
 #hiprima-inbound-compact .inbound-grid input[data-inbound-qty]:focus {border-color:#087e80 !important; background:white !important; outline:1px solid #087e80 !important; outline-offset:0;}
 #hiprima-inbound-compact .inbound-grid input[data-inbound-qty][aria-invalid=true] {border-color:#b91c1c !important; color:#b91c1c !important;}
 #hiprima-inbound-compact .inbound-grid td:nth-child(3) input {color:#b45309;}
 #hiprima-inbound-compact .inbound-grid td:nth-child(4) input {color:#b91c1c;}
 #hiprima-inbound-compact .inbound-grid .qty-normal {background:transparent; padding:4px 0; color:#087e80; font-size:13px;}
 #hiprima-inbound-compact .inbound-grid .rack-summary {display:flex; flex-direction:column; gap:1px; align-items:flex-start; min-width:0;}
 #hiprima-inbound-compact .inbound-grid .rack-toggle {display:inline-flex; align-items:center; gap:5px; border:0; background:transparent; padding:2px 0; margin:0; font-weight:600; font-size:12px; line-height:1.3; text-align:left; max-width:100%;}
 #hiprima-inbound-compact .inbound-grid .rack-toggle span {overflow:hidden; text-overflow:ellipsis; white-space:nowrap;}
 #hiprima-inbound-compact .inbound-grid .rack-summary small {font-size:10px; line-height:1.2; color:#64748b; white-space:nowrap; max-width:100%; overflow:hidden; text-overflow:ellipsis;}
 #hiprima-inbound-compact .inbound-grid .rack-toggle[data-state=done] {color:#087e80;}
 #hiprima-inbound-compact .inbound-grid .rack-toggle[data-state=tip] {color:#087e80;}
 #hiprima-inbound-compact .inbound-grid .rack-toggle[data-state=missing] {color:#b45309;}
 #hiprima-inbound-compact .inbound-grid .rack-toggle[data-state=error] {color:#b91c1c;}
 #hiprima-inbound-compact .inbound-grid .delete-line {display:inline-flex; padding:6px; border-radius:5px; align-items:center; justify-content:center;}
 #hiprima-inbound-compact .inbound-grid .delete-line:hover {background:#fee2e2;}
 #hiprima-inbound-compact .inbound-list-toolbar {gap:6px; margin:8px 0;}
 #hiprima-inbound-compact .inbound-list-toolbar input {box-sizing:border-box !important; height:34px !important; min-height:34px !important; padding:5px 9px !important; font-size:12px !important;}
 #hiprima-inbound-compact .inbound-list-toolbar button {padding:6px 9px;}
 #hiprima-inbound-compact .inbound-grid-actions {position:sticky; bottom:0; z-index:1; background:#eff4f5; border-top:0; padding:8px 0 0; margin-top:0 !important;}
 #hiprima-inbound-compact .inbound-action-buttons {display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:8px;}
 #hiprima-inbound-compact .inbound-action-buttons button {box-sizing:border-box !important; width:100%; min-width:0; min-height:38px; border-radius:8px; font-size:13px; font-weight:600;}
 #hiprima-inbound-compact .inbound-action-buttons button:first-child {background:white; border:1px solid #dce6e8; color:#153d46;}
 #hiprima-inbound-compact .inbound-action-buttons button:last-child {background:#087e80; color:#fff; border:1px solid #087e80;}
 #hiprima-inbound-compact .inbound-action-buttons button:last-child:disabled {background:#dceaea !important; color:#087e80 !important; border-color:#dceaea !important; opacity:1 !important; cursor:not-allowed;}
 #hiprima-inbound-compact .inbound-action-buttons button:first-child:disabled {opacity:.65; cursor:not-allowed;}
 #hiprima-inbound-compact .inbound-action-buttons svg {display:inline-block; margin-right:5px; vertical-align:-2px;}
 #hiprima-inbound-compact .inbound-action-note {display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:4px 10px;}
 @media(max-width:1100px){
  #hiprima-inbound-compact .inbound-grid .data-row td {height:auto; padding:2px !important;}
  #hiprima-inbound-compact .inbound-grid .data-row .sku-desc {display:block;}
  #hiprima-inbound-compact .inbound-grid input[data-inbound-qty] {min-height:44px !important; height:44px !important; max-height:44px !important; border:1px solid #d4e0e3 !important;}
  #hiprima-inbound-compact .inbound-grid .rack-toggle {min-height:34px;}
  #hiprima-inbound-compact .inbound-grid .delete-line {min-height:34px;}
 }
 @media(max-width:640px){
  #hiprima-inbound-compact .inbound-qc-panel {padding:8px !important;}
  #hiprima-inbound-compact .inbound-metrics {grid-template-columns:repeat(2,minmax(0,1fr)); gap:6px;}
  #hiprima-inbound-compact .inbound-metric strong {font-size:22px;}
  #hiprima-inbound-compact .inbound-table-panel {padding:6px;}
  #hiprima-inbound-compact .inbound-grid-scroll {max-height:48vh;}
  #hiprima-inbound-compact .inbound-qc-head h2 {font-size:16px !important;}
 }
 
 #hiprima-inbound-compact .inbound-grid .data-row td {white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
 #hiprima-inbound-compact .inbound-grid .data-row .sku-desc {display:block;margin:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-size:12px;line-height:1.3;}
 #hiprima-inbound-compact .inbound-grid input[data-inbound-qty] {border:1px solid #c3d4d9!important;background:#fff!important;max-width:92px;}
 #hiprima-inbound-compact .inbound-grid input[data-required-empty=true] {background:#fff3cd!important;border-color:#e2ad39!important;}
 #hiprima-inbound-compact .inbound-grid input[data-required-empty=true]::placeholder {color:#935b08;opacity:1;}
 #hiprima-inbound-compact .inbound-grid input[data-inbound-qty]:focus {border-color:#087e80!important;outline:1px solid #087e80!important;}
 #hiprima-inbound-compact .inbound-grid input[data-inbound-qty][aria-invalid=true] {border-color:#b91c1c!important;}
 #hiprima-inbound-compact .inbound-grid input[data-qty-kind=total] {color:#153d46;}
 #hiprima-inbound-compact .inbound-grid .rack-summary {flex-wrap:wrap;} #hiprima-inbound-compact .inbound-grid tbody tr {scroll-margin-top:48px;}
 #hiprima-inbound-compact .inbound-grid input[data-qty-kind=defect] {color:#b45309;}
 #hiprima-inbound-compact .inbound-grid input[data-qty-kind=reject] {color:#b91c1c;}
 #hiprima-inbound-compact .inbound-grid .qty-normal {background:#edf8f6;border-radius:5px;}
 #hiprima-inbound-compact .inbound-grid .qty-error {color:#b91c1c!important;}
 @media(min-width:1101px){#hiprima-inbound-compact .inbound-grid .rack-summary {flex-direction:row;align-items:center;gap:7px;} #hiprima-inbound-compact .inbound-grid .rack-summary small {min-width:0;flex:1;}}
 @media(max-width:1100px){#hiprima-inbound-compact .inbound-grid .sku-cell {grid-column:1/3;} #hiprima-inbound-compact .inbound-grid .product-cell {grid-column:3/5;} #hiprima-inbound-compact .inbound-grid .data-row td {overflow:visible;} #hiprima-inbound-compact .inbound-grid input[data-inbound-qty] {max-width:100%;}}

 #hiprima-inbound-compact .wms-date-readonly {background:#f1f5f6!important;color:#153d46!important;cursor:default;}
 #hiprima-inbound-compact .wms-date-warning {display:flex;flex-wrap:wrap;align-items:center;gap:8px;padding:8px 10px;margin:8px 0;background:#fff7df;border:1px solid #e5bd58;border-radius:8px;font-size:12px;color:#854d0e;}
 #hiprima-inbound-compact .wms-date-warning span {flex:1 1 240px;}
 #hiprima-inbound-compact .inbound-document h2,#hiprima-inbound-compact .inbound-search h2 {font-size:16px!important;font-weight:700!important;line-height:1.4!important;}
 #hiprima-inbound-compact .inbound-document label,#hiprima-inbound-compact .inbound-search label {font-size:14px!important;line-height:1.4!important;}
 #hiprima-inbound-compact .inbound-document input,#hiprima-inbound-compact .inbound-document select,#hiprima-inbound-compact .inbound-search input {box-sizing:border-box!important;font-size:14px!important;line-height:20px!important;min-height:40px!important;height:40px!important;padding:8px 12px!important;}
 #hiprima-inbound-compact .inbound-document button,#hiprima-inbound-compact .inbound-search button {font-size:13px!important;line-height:18px!important;}
 #hiprima-inbound-compact .inbound-search button {min-height:40px!important;padding:8px 12px!important;}
 #hiprima-inbound-compact .inbound-document p,#hiprima-inbound-compact .inbound-search p {font-size:12px!important;line-height:1.4!important;}
 @media(max-width:640px){#hiprima-inbound-compact .inbound-document input,#hiprima-inbound-compact .inbound-document select,#hiprima-inbound-compact .inbound-search input,#hiprima-inbound-compact .inbound-search button {height:44px!important;min-height:44px!important;} #hiprima-inbound-compact .inbound-search > div:first-of-type {flex-wrap:wrap;}}
`}</style><CountMemory><StockFx /><div className="in-wrap sfx-stagger mx-auto grid max-w-[1600px] gap-3">
 <header className="inbound-header sfx-band flex flex-wrap items-center justify-between gap-2 rounded-2xl bg-gradient-to-r from-[#15313b] via-[#087e80] to-[#15313b] p-5 text-white md:p-7"><div><p className="sfx-hide-scrolled text-xs font-bold tracking-widest text-amber-300">PERGERAKAN STOK</p><h1 className="mt-1 text-2xl font-bold text-white" style={{color:"#ffffff"}}>Barang Masuk</h1><p className="sfx-hide-scrolled mt-1 text-sm">Terima barang, periksa kondisi, tentukan rak, lalu posting.</p></div><div className="flex flex-wrap items-center gap-2"><span className="in-phase inline-flex items-center gap-1.5 rounded-full bg-amber-300 px-3 py-2 text-xs font-bold text-slate-900" data-live={control.phase==="LIVE"||undefined}><Activity size={14} aria-hidden="true"/>{control.phase==="LIVE"?"Aktif":control.phase==="PREPARATION"?"Mode Persiapan":control.phase||"Memuat status"}</span><Link className={secondary+" text-slate-900"} href="/stock-movement"><WmsActionIcon name="back"/>Kembali</Link></div></header>
 {!canRead?<p role="status" data-loading={(!storageError&&online&&!hydrated)||undefined} className="in-status rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">{storageError||(!online?"Koneksi terputus. Draft dipertahankan.":!hydrated?"Memuat penerimaan...":"Akses atau sistem belum siap. Posting terkunci.")}</p>:control.phase!=="LIVE"&&<p role="status" className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-1.5 text-xs text-amber-900">{control.phase==="PREPARATION"?<><b>Persiapan — Transaksi stok terkunci</b> — Sistem sedang dalam tahap persiapan operasional. Posting transaksi akan tersedia setelah WMS resmi Go Live, sesuai hak akses.</>:<>Transaksi stok terkunci — Status sistem: {control.phase||"belum terverifikasi"}.</>}</p>}
 <div className="inbound-warehouse in-wh">{renderWarehousePicker(busy||loading||!hydrated||!!storageError||(!pending&&!!posted)||((!pending||pending.warehouseId===warehouseId)&&(activeDraft||!!pending)))}</div>
 {pending&&<section className={section}><b className="text-amber-800">Status penerimaan belum pasti.</b><p className="mt-2 text-sm">Request: {pending.payload.p_request_id}. {pending.warehouseId===warehouseId?"Jangan ubah atau hapus penerimaan ini. Cek status atau ulangi request yang sama jika diperlukan.":"Pilih gudang asal request tertunda sebelum melanjutkan."}</p>{pending.payload.receiptKind==="LEGACY_BAZAR"&&<button type="button" className={secondary+" mt-3 mr-2"} disabled={busy||!canRead||pending.warehouseId!==warehouseId} onClick={()=>void checkBazarStatus()}>Cek status tanpa posting</button>}<button type="button" className={primary+" mt-3"} disabled={busy||!canRead||control.phase!=="LIVE"||pending.warehouseId!==warehouseId} onClick={()=>void postDocument()}>Coba ulang request yang sama</button>{errorText&&<p role="alert" className="mt-2 text-sm text-red-800">{errorText}</p>}</section>}
 {!pending&&!posted&&canRead&&<><Link href="/stock-movement/return-in/" className="in-retur sfx-card sfx-lift flex items-center justify-between gap-3 rounded-2xl border border-teal-200 bg-teal-50 p-3 text-teal-900"><div className="flex items-center gap-3"><CornerUpLeft aria-hidden="true" size={22} className="shrink-0"/><div><b className="text-sm">Retur penjualan online?</b><p className="text-xs text-teal-800">Gunakan menu Retur Masuk.</p></div></div><ChevronRight aria-hidden="true" size={20} className="shrink-0"/></Link>
 {canStartLegacy&&<section className={section+" in-special sfx-card"}><button type="button" disabled={frozen} aria-expanded={specialOpen} aria-controls="legacy-receipt-options" onClick={()=>setSpecialOpen(v=>!v)} className="flex w-full items-center justify-between gap-3 text-left"><div className="flex items-center gap-3"><ShieldCheck aria-hidden="true" size={22} className="shrink-0 text-teal-700"/><div><b className="text-sm">Penerimaan Khusus</b><p className="text-xs text-slate-500">Khusus Owner / Admin</p></div></div><ChevronDown aria-hidden="true" size={20} className={specialOpen?"rotate-180":""}/></button>
 {specialExit.render&&<div id="legacy-receipt-options" inert={specialExit.closing||undefined} className={"sfx-drop"+(specialExit.closing?" is-closing":"")+" mt-3 grid gap-2 border-t pt-3 sm:grid-cols-2"}>{(["LEGACY_BAZAR","LEGACY_ONLINE_RETURN"] as const).map(k=><button key={k} type="button" disabled={frozen} aria-pressed={kind===k} onClick={()=>changeKind(k)} className={"flex items-center justify-between gap-2 rounded-xl border p-3 text-left "+(kind===k?"border-teal-600 bg-teal-50":"border-slate-200 hover:bg-slate-50")}><History size={20} aria-hidden="true" className="shrink-0 text-teal-700"/><span className="min-w-0 flex-1"><b className="block text-sm">{k==="LEGACY_BAZAR"?"Kembalian Bazar":"Retur Online"}</b><span className="text-xs text-slate-600">{k==="LEGACY_BAZAR"?"Transaksi sebelum Go Live":"Penjualan sebelum Go Live"}</span></span><ChevronRight size={18} aria-hidden="true" className="shrink-0"/></button>)}{legacy&&<button type="button" className={secondary+" sm:col-span-2"} disabled={frozen} onClick={()=>changeKind("PURCHASE")}>Kembali ke Pembelian / Produksi</button>}</div>}</section>}
 {legacyRestricted&&<section role="alert" className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900"><b>Draf penerimaan lama dipertahankan.</b><p>Hubungi Owner/Admin untuk memeriksa draf ini. Jangan buat penerimaan lain untuk barang yang sama.</p><button type="button" className={secondary+" mt-2"} disabled={frozen} onClick={reset}>Kosongkan draf setelah diperiksa</button></section>}</>}
 {posted&&!pending?<section className={section}><PostingProof proof={{status:"Penerimaan tercatat",reference:posted.receipt_no,quantity:posted.total_qty,confirmedAt:posted.confirmedAt,note:formatQty(posted.line_count)+" SKU"}}/>{posted.po_id&&<div className="mt-3 rounded-xl border border-teal-200 bg-teal-50 p-3 text-sm text-teal-900"><b>PO {posted.po_number} · {formatQty(posted.po_allocated_qty??0)} pcs tertaut otomatis</b><p>Diterima kumulatif {formatQty(posted.po_received_qty??0)} pcs · Sisa PO {formatQty(posted.po_remaining_qty??0)} pcs. Tidak perlu tautkan manual.</p></div>}{posted.lines.map(l=><div key={l.variant_id} className="mt-2 border-t pt-2 text-sm"><b>{l.sku}</b>{posted.receipt_kind&&posted.receipt_kind!=="PURCHASE"&&<span> · Vendor master: {l.master_supplier_name??"Belum diisi"}</span>} · {formatQty(l.total_qty)} pcs · {l.items.map(i=>`${i.qc} ${formatQty(i.qty)} (#${i.movement_no})`).join(" | ")}</div>)}<div className="mt-4 flex flex-wrap gap-2"><button type="button" className={secondary} onClick={printReceipt}>Cetak bukti</button><button type="button" className={primary} onClick={reset}>Mulai penerimaan baru</button></div></section>:<form onSubmit={submit} className="grid gap-3"><fieldset disabled={frozen||legacyRestricted} className="in-flow grid min-w-0 gap-3 disabled:opacity-80">
 <section className={section+" inbound-document sfx-card"}><div className="in-head01"><h2 className="font-bold">01 · Informasi penerimaan</h2><span className="in-kind" title="Jenis penerimaan"><span className="sr-only">Jenis penerimaan: </span><PackageCheck size={15} aria-hidden="true"/>{receiptLabels[kind]}</span></div>{!legacy&&<div className="mt-3 rounded-xl border border-teal-200 bg-teal-50/70 p-3" aria-label="Smart Penerimaan PO"><div className="flex flex-wrap items-center justify-between gap-2"><b className="text-sm text-teal-900">Smart Penerimaan PO</b><button type="button" className={secondary} disabled={poLoading||frozen} onClick={()=>void refreshPoOptions()}>{poLoading?"Memuat PO…":"Muat ulang PO"}</button></div><div role="radiogroup" aria-label="Pilih PO aktif" className="mt-2 grid gap-2"><p className="text-xs font-semibold text-teal-900">Barang ini dari PO mana? (opsional)</p>{poOptions.length>4&&<input type="search" className={field} value={poQuery} onChange={e=>setPoQuery(e.target.value)} placeholder="Cari nomor PO atau vendor" aria-label="Cari PO"/>}<div className="grid max-h-[320px] gap-2 overflow-y-auto">{poId&&!selectedPo&&<p className="rounded-lg bg-amber-50 p-2 text-xs text-amber-900">PO terpilih belum tersedia. Muat ulang PO.</p>}{poOptions.filter(o=>!poQuery.trim()||(o.po_number+" "+o.vendor_name).toLowerCase().includes(poQuery.trim().toLowerCase())||o.id===poId).map(o=><label key={o.id} className={"flex min-h-[52px] cursor-pointer items-center gap-3 rounded-xl border bg-white px-3 py-2 text-sm "+(poId===o.id?"border-2 border-teal-700 bg-teal-50":"border-teal-100")}><input type="radio" name="smart-po" className="h-4 w-4 shrink-0 accent-teal-700" checked={poId===o.id} onChange={()=>selectPo(o.id)}/><span className="min-w-0 flex-1"><b className="block break-all text-slate-900">{o.po_number}</b><span className="block break-words text-xs text-slate-600">{o.vendor_name} · {formatQty(o.lines.filter(x=>x.remaining>0).length)} SKU</span></span><b className="shrink-0 tabular-nums text-teal-900">{formatQty(o.remaining)} pcs</b></label>)}<label className={"flex min-h-[52px] cursor-pointer items-center gap-3 rounded-xl border bg-white px-3 py-2 text-sm "+(!poId?"border-2 border-teal-700 bg-teal-50":"border-teal-100")}><input type="radio" name="smart-po" className="h-4 w-4 shrink-0 accent-teal-700" checked={!poId} onChange={()=>selectPo("")}/><span className="min-w-0 flex-1"><b className="block text-slate-900">Tanpa PO WMS</b><span className="block text-xs text-slate-600">Penerimaan biasa, vendor dipilih manual</span></span></label></div></div>{poLoadError&&<p className="mt-2 text-xs text-amber-900" role="status">{poLoadError} {poId?"Posting PO dikunci.":"Penerimaan biasa tetap tersedia."}</p>}{selectedPo&&<><div className="mt-2 grid grid-cols-3 gap-2 text-xs"><div className="rounded-lg bg-white p-2">Qty PO <b className="block text-lg"><FxNum value={selectedPo.ordered} format={formatQty} duration={450} memKey="in:po:ordered"/></b></div><div className="rounded-lg bg-white p-2">Diterima <b className="block text-lg"><FxNum value={selectedPo.received} format={formatQty} duration={450} memKey="in:po:done"/></b></div><div className="rounded-lg bg-teal-100 p-2">Sisa setelah ini <b className="block text-lg"><FxNum value={Math.max(0,selectedPo.remaining-totalPcs)} format={formatQty} duration={450} memKey="in:po:rest"/></b></div></div><div className="inbound-progress mt-2" role="progressbar" aria-label="Estimasi progres PO setelah posting" aria-valuemin={0} aria-valuemax={selectedPo.ordered} aria-valuenow={Math.min(selectedPo.ordered,selectedPo.received+totalPcs)}><span style={{width:`${selectedPo.ordered>0?Math.min(100,(selectedPo.received+totalPcs)/selectedPo.ordered*100):0}%`}}/></div><p className="mt-1 text-xs text-teal-900">Estimasi setelah posting; stok belum berubah. Referensi dan vendor otomatis.</p><div className="mt-3 overflow-hidden rounded-xl border border-teal-100 bg-white" aria-label={"Isi "+selectedPo.po_number}><div className="flex flex-wrap items-center justify-between gap-2 border-b border-teal-100 px-3 py-2"><b className="text-sm text-slate-900">Isi {selectedPo.po_number}</b><span className="text-xs text-slate-600">Scan barcode: +1 pcs pada baris yang cocok</span></div><ul className="divide-y divide-teal-50">{selectedPo.lines.map(x=>{const row=lines.find(l=>l.sku.variant_id===x.variant_id);const raw=row?.total.trim()??"";const now=raw===""?0:Number(raw);const valid=Number.isSafeInteger(now)&&now>=0;const state=x.remaining<=0?["Sudah lengkap","bg-slate-100 text-slate-600"]:!valid?["Qty belum valid","bg-amber-50 text-amber-900"]:now>x.remaining?["Melebihi sisa","bg-red-50 text-red-800"]:now===x.remaining?["✓ Sesuai sisa","bg-emerald-50 text-emerald-800"]:now>0?["Sebagian","bg-amber-50 text-amber-900"]:["Belum discan","bg-slate-100 text-slate-600"];return <li key={x.variant_id} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 px-3 py-2 text-sm"><span className="min-w-0"><b className="block break-all">{x.sku}</b><span className="block break-words text-xs text-slate-600">{x.product_name} · sisa {formatQty(x.remaining)} pcs</span></span><span className="text-right"><b className="block tabular-nums">{valid?formatQty(now):"—"} / {formatQty(x.remaining)}</b><span className={"mt-1 inline-block rounded-md px-2 py-0.5 text-[11px] font-bold "+state[1]}>{state[0]}</span></span></li>;})}</ul></div><p className="mt-2 rounded-lg border border-amber-200 bg-amber-50 p-2 text-xs text-amber-900"><b>Fisik lebih banyak dari sisa PO?</b> Terima dan posting paling banyak sebesar sisa PO. Pisahkan kelebihannya untuk persetujuan Admin/Owner; jangan dimasukkan ke penerimaan ini.</p></>}</div>}{legacy&&<div className="mt-2 rounded-lg bg-amber-50 p-2 text-xs text-amber-900">Hanya barang fisik di luar stok awal WMS. Vendor mengikuti master setiap SKU; bukan pembelian baru.<label className="mt-2 flex items-start gap-2"><input type="checkbox" checked={confirmed} onChange={e=>{setConfirmed(e.target.checked);invalidate();}}/> Saya sudah memastikan barang ini belum tercatat dalam stok awal atau penerimaan WMS lain.</label>{!legacyReady&&<p>Sistem penerimaan belum aktif. Posting dikunci.</p>}{legacyRestricted&&<p>Posting baru hanya untuk Owner/Admin.</p>}</div>}<div className="in-docgrid mt-2 grid gap-2 sm:grid-cols-3">{!legacy?(poId?<div className="text-sm font-medium">Vendor (dari PO)<div className={field+" mt-1 flex items-center gap-2 bg-slate-50 text-slate-700"} aria-label="Vendor terkunci mengikuti PO"><svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V7a4 4 0 018 0v3"/></svg><span className="min-w-0 break-words">{vendorName||selectedPo?.vendor_name||"—"}</span></div></div>:<label className="text-sm font-medium">Vendor (wajib)<select className={field+" mt-1"} value={vendorId} onChange={e=>{setVendorId(e.target.value);invalidate();}}><option value="">Pilih vendor aktif</option>{vendors.map(v=><option key={v.id} value={v.id}>{v.name}</option>)}</select></label>):<div className="text-sm font-medium">Vendor<div className={field+" mt-1 bg-slate-50"}>Otomatis per SKU</div></div>}<label className="text-sm font-medium">{legacy?"Referensi unik bazar / retur (wajib)":"Nomor surat jalan (wajib)"}<input className={field+" mt-1"} value={sj} onBlur={()=>void previewBazar()} maxLength={120} onChange={e=>{setSj(e.target.value);setBazarHint(null);invalidate();}}/>{kind==="LEGACY_BAZAR"&&bazarHint?.ref===sj&&bazarHint.message&&<span role="alert" className="block text-amber-800">{bazarHint.message}</span>}</label><label className="text-sm font-medium">Tanggal penerimaan (WIB)<input className={field+" mt-1 wms-date-readonly"} aria-label="Tanggal transaksi WIB" value={displayDate(pending?.payload.p_received_date??receivedDate)} readOnly/></label></div>{dateNeedsReview&&!pending&&!posted&&<div role="alert" className="wms-date-warning"><span>Tanggal draf berbeda dari hari ini. Jangan ubah jika barang sebenarnya diterima pada tanggal lama; hubungi Admin.</span><button type="button" className={secondary} onClick={()=>{if(window.confirm("Barang benar-benar diterima hari ini (WIB)? Tanggal draf akan diperbarui dan pemeriksaan diulang.")){setReceivedDate(wibDate());invalidate();}}}>Gunakan tanggal hari ini</button></div>}<button type="button" className="mt-2 rounded-lg border border-slate-300 px-3 py-1.5 text-xs text-slate-700" onClick={()=>setAdvanced(!advanced)}>{advanced?"Sembunyikan detail tambahan":"Detail tambahan (opsional)"}</button>{advancedExit.render&&<div inert={advancedExit.closing||undefined} className={"sfx-drop"+(advancedExit.closing?" is-closing":"")+" mt-3 grid gap-3 sm:grid-cols-2"}>{!legacy&&<label className="text-sm">Referensi PO<input className={field} maxLength={120} value={poReference} readOnly={!!poId} onChange={e=>{setPoReference(e.target.value);invalidate();}}/></label>}<label className="text-sm">Catatan<input className={field} maxLength={500} value={notes} onChange={e=>{setNotes(e.target.value);invalidate();}}/></label></div>}<p className="mt-2 text-xs text-slate-500">{legacy?"Satu referensi kembalian hanya dapat diposting sekali, lintas gudang. Masukkan seluruh SKU lintas vendor terlebih dahulu.":"Satu vendor dan satu surat jalan hanya dapat diposting sekali. Masukkan semua barang terlebih dahulu."}</p></section>
 <section className={section+" inbound-search sfx-card"}><h2 className="font-bold">02 · Cari barang</h2><div className="in-searchrow mt-2 flex gap-2"><WmsSearchField ref={scan} className={field+" flex-1"} value={search} onChange={e=>setSearch(e.target.value)} onKeyDown={e=>{if(e.key==="Enter"){e.preventDefault();void searchSku();}}} placeholder="Ketik SKU atau nama produk" onClear={()=>{setSearch("");setSearchResults([]);setSearchNote("");}} clearDisabled={frozen}/><button type="button" className={primary} disabled={!canRead||!search.trim()} onClick={()=>void searchSku()}><WmsActionIcon name="search"/>Cari</button><button type="button" className={secondary+" shrink-0"} aria-label="Reset pencarian barang" disabled={frozen||(!search&&!searchResults.length&&!searchNote)} onClick={()=>{setSearch("");setSearchResults([]);setSearchNote("");scan.current?.focus();}}>Reset</button></div><p className="mt-2 text-xs text-slate-500">{poId?"Scan atau ketik SKU persis: +1 pcs. Hanya SKU dengan sisa PO. Anda juga dapat mencari nama dan isi qty fisik.":"Scan dengan scanner keyboard atau cari SKU. Isi jumlah fisik per SKU."}</p>{searchNote&&<p role="status" className="mt-2 text-sm">{searchNote}</p>}{searchResults.map(r=><div key={r.variant_id} className="mt-2 flex items-center justify-between gap-2 border-t pt-2"><div><b>{r.sku}</b><p className="text-xs text-slate-600">{r.product_name} · {r.color??"-"} · {r.size??"-"}</p></div><button type="button" className={secondary} disabled={lines.some(l=>l.sku.variant_id===r.variant_id)} onClick={()=>void addSku(r.variant_id)}>{lines.some(l=>l.sku.variant_id===r.variant_id)?"Sudah ditambah":"Tambah"}</button></div>)}</section>
 <section aria-label="Pemeriksaan barang" className={section+" inbound-qc-panel in-qc"}><div className="inbound-qc-head flex flex-wrap items-start justify-between gap-2"><div><h2>03 · Pemeriksaan Barang Masuk</h2><p>{warehouseName} · QC dan rak</p></div>{activeDraft&&<span className="draft-label">Draft — belum diposting</span>}</div>
 <div className="inbound-metrics sfx-kpis" aria-label="Total seluruh penerimaan"><div className="inbound-metric sfx-card sfx-lift" data-metric="sku"><span><UXBoxes aria-hidden="true" size={14} className="mr-1 inline text-teal-700"/>Total SKU</span><strong><FxNum value={lines.length} format={formatQty} duration={450} memKey="in:sku"/></strong></div><div className="inbound-metric sfx-card sfx-lift" data-metric="received"><span><UXPackage aria-hidden="true" size={14} className="mr-1 inline text-teal-700"/>Diterima (pcs)</span><strong><FxNum value={totalPcs} format={formatQty} duration={450} memKey="in:pcs"/></strong></div><div className="inbound-metric sfx-card sfx-lift" data-metric="normal"><span><UXCheck aria-hidden="true" size={14} className="mr-1 inline text-teal-700"/>Normal (pcs)</span><strong><FxNum value={sums[0]} format={formatQty} duration={450} memKey="in:normal"/></strong></div><div className="inbound-metric sfx-card sfx-lift" data-metric="qc"><span><UXAlert aria-hidden="true" size={14} className="mr-1 inline text-teal-700"/>Defect / Reject</span><strong><FxNum value={sums[1]} format={formatQty} duration={450} memKey="in:defect"/> / <FxNum value={sums[2]} format={formatQty} duration={450} memKey="in:reject"/></strong></div></div>
 <div className="inbound-table-panel">
 {lines.length>0&&<><p className="mb-1 text-xs text-slate-600">{completeCount} dari {lines.length} SKU lengkap (QC dan rak)</p><div className="inbound-progress" role="progressbar" aria-label="SKU lengkap" aria-valuemin={0} aria-valuemax={lines.length} aria-valuenow={completeCount}><span style={{width:`${completeCount/lines.length*100}%`}}/></div>
 <div className="inbound-list-toolbar"><WmsSearchField className={field} aria-label="Cari dalam penerimaan" placeholder="Cari SKU dalam penerimaan…" value={listQuery} onChange={e=>setListQuery(e.target.value)} onKeyDown={e=>{if(e.key==="Enter")e.preventDefault();}} onClear={()=>{setListQuery("");}}/><button type="button" aria-label="Reset pencarian daftar" disabled={!listQuery&&listFilter==="all"} onClick={()=>{setListQuery("");setListFilter("all");}}>Reset</button>{([ ["all","Semua"],["incomplete","Belum lengkap"],["complete","Lengkap"] ] as const).map(([key,label])=><button key={key} type="button" aria-pressed={listFilter===key} onClick={()=>setListFilter(key)}>{label}</button>)}</div>
 <div className="mb-2 flex flex-wrap justify-between gap-1 text-xs text-slate-600"><span aria-live="polite">{visibleLines.length} dari {lines.length} SKU ditampilkan</span><span>Tab / Enter: lanjut kolom qty · Total tetap seluruh SKU</span></div></>}
 {!lines.length&&<p className="py-4 text-sm text-slate-500">Belum ada barang.</p>}
 {lines.length>0&&<div ref={gridRef} className="inbound-grid-scroll" aria-label="Daftar QC dan rak"><table className="inbound-grid" aria-label="Tabel penerimaan SKU"><colgroup><col style={{width:"14%"}}/><col style={{width:"24%"}}/><col style={{width:"10%"}}/><col style={{width:"8%"}}/><col style={{width:"8%"}}/><col style={{width:"8%"}}/><col style={{width:"23%"}}/><col style={{width:"5%"}}/></colgroup><thead><tr><th scope="col">SKU</th><th scope="col">Nama Produk</th><th scope="col" className="num">Diterima</th><th scope="col" className="num">Defect</th><th scope="col" className="num">Reject</th><th scope="col" className="num">Normal</th><th scope="col">Rak / Status</th><th scope="col">Aksi</th></tr></thead><tbody>
 {visibleLines.map((l,index)=>{const v=parsed(l),id=l.sku.variant_id;const open=expanded.includes(id);const normalTip=l.rackTip??l.racks.NORMAL.find(r=>Number(r.current_qty)>0);return <Fragment key={id}><tr className="data-row" data-zebra={index%2?"odd":"even"} data-sku={l.sku.sku} data-variant={id}><td className="sku-cell"><div className="sku-name" title={`${l.sku.sku} · ${l.sku.product_name} · ${l.sku.color??"-"} · ${l.sku.size??"-"}`}>{l.sku.sku}</div>{poId&&<small className={(parsed(l)?.total??0)>(selectedPo?.lines.find(p=>p.variant_id===id)?.remaining??0)?"text-red-700 font-bold":"text-teal-800"}>Sisa PO: {selectedPo?formatQty(selectedPo.lines.find(p=>p.variant_id===id)?.remaining??0):"—"} pcs</small>}</td><td className="product-cell"><div className="sku-desc" title={l.sku.product_name||"Nama produk belum tersedia"}>{l.sku.product_name||"Nama produk belum tersedia"}</div>{legacy&&<div className="text-xs text-slate-500">Vendor: {l.sku.master_supplier_name===undefined?"Otomatis saat periksa":l.sku.master_supplier_name??"Belum diisi"}</div>}</td>
 {(["total","defect","reject"] as const).map(k=>{const label=k==="total"?"Diterima":k==="defect"?"Defect":"Reject";return <td key={k}><span className="qty-label">{label}</span><input data-inbound-qty="true" data-qty-kind={k} data-required-empty={k==="total"&&!l.total.trim()} placeholder={k==="total"?"Isi qty":undefined} aria-label={label+" "+l.sku.sku} inputMode="numeric" onFocus={e=>e.currentTarget.select()} aria-invalid={!!l.total.trim()&&!v} value={l[k]} onChange={e=>editQuantity(id,k,normalizeQty661(e.target.value))} onKeyDown={e=>{if(e.key==="Enter"){e.preventDefault();advanceQty(e.currentTarget);}}}/></td>})}<td><span className="qty-label">Normal</span><span className="qty-normal">{v?formatQty(v.quantities.NORMAL):"—"}</span></td>
 <td className="rack-cell"><div className="rack-summary">{v?<><button type="button" className="rack-toggle" data-state={v.racksValid?"done":normalTip?"tip":l.rackTipError?"error":"missing"} aria-label={(open?"Tutup rak ":"Atur rak ")+l.sku.sku} aria-expanded={open} title={v.racksValid?"Rak telah dipilih untuk semua kondisi":normalTip?`Rekomendasi NORMAL ${normalTip.location_code} — stok ${formatQty(normalTip.current_qty)} pcs; konfirmasi rak fisik`:l.rackTipError?"Gagal membaca rekomendasi; pilih rak secara manual":v.quantities.NORMAL>0&&!l.racks.NORMAL.length?"Tidak ada rak NORMAL aktif; hubungi Admin":"Pilih rak sesuai kondisi"} onClick={()=>toggleRack(id)}><span>{v.racksValid?(v.quantities.NORMAL>0?l.racks.NORMAL.find(r=>r.location_id===l.destinations.NORMAL)?.location_code??"Lengkap":"Lengkap"):v.quantities.NORMAL>0?(l.racks.NORMAL.find(r=>r.location_id===l.destinations.NORMAL)?.location_code??normalTip?.location_code??"Pilih rak"):"Pilih rak"}</span><svg aria-hidden="true" width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5"><path d={open?"M4 10l4-4 4 4":"M4 6l4 4 4-4"}/></svg></button><small title={v.racksValid?qcs.filter(q=>v.quantities[q]>0).map(q=>q+": "+l.racks[q].find(r=>r.location_id===l.destinations[q])?.location_code+" ("+formatQty(v.quantities[q])+" pcs)").join(" · "):undefined}>{v.racksValid?"✓ Lengkap":v.quantities.NORMAL>0&&normalTip?"Saran · belum lengkap":v.quantities.NORMAL>0&&l.rackTipError?"Saran gagal · pilih rak":v.quantities.NORMAL>0&&!l.racks.NORMAL.length?"Rak NORMAL tidak ada":"Belum lengkap"}</small>{v.racksValid&&<span className="flex flex-wrap gap-1 text-[11px]">{qcs.filter(q=>v.quantities[q]>0).map(q=><span key={q} className={q==="NORMAL"?"text-teal-700":q==="DEFECT"?"text-amber-700":"text-red-700"}>{q[0]} · {l.racks[q].find(r=>r.location_id===l.destinations[q])?.location_code} ({formatQty(v.quantities[q])})</span>)}</span>}</>:<small className={l.total.trim()?"qty-error":""} title={l.total.trim()?"QC tidak valid. Defect + Reject tidak boleh melebihi total.":"Isi total barang fisik"}>{l.total.trim()?"QC tidak valid":"Isi qty"}</small>}</div></td><td className="delete-cell"><button type="button" className="delete-line" aria-label={"Hapus "+l.sku.sku} title="Hapus SKU" onClick={()=>deleteSku(id)}><svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14M10 10v6M14 10v6"/></svg></button></td></tr>
 {(open||closingRacks.includes(id))&&v&&<tr className="rack-detail" inert={!open||undefined}><td colSpan={8}><div className={"sfx-drop"+(open?"":" is-closing")+" grid gap-2 rounded-lg bg-slate-50 p-2"}><p className="text-xs text-slate-600"><b>{l.sku.sku}</b> · {l.sku.product_name} · {l.sku.color??"-"} · {l.sku.size??"-"}</p> {v&&v.quantities.NORMAL>0&&<div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs" aria-label={"Status rekomendasi rak "+l.sku.sku}>{normalTip?<span className="font-medium text-teal-800">Rekomendasi NORMAL: {normalTip.location_code} — stok {formatQty(normalTip.current_qty)} pcs{l.rackTip?" · "+({DEFAULT:"Lokasi default",CURRENT:"Stok aktif",HISTORY:"Histori lokasi",IMPORT:"Referensi import"}[l.rackTip.recommendation_reason]):" · Stok aktif"}</span>:<span className={l.rackTipError?"text-red-700":"text-amber-800"}>{l.rackTipError?"Gagal membaca rekomendasi — pilih rak secara manual.":l.racks.NORMAL.length?"Belum ada rekomendasi — pilih rak NORMAL.":"Tidak ada rak NORMAL aktif — hubungi Admin."}</span>}{normalTip&&l.rackTipError&&<span className="text-amber-800">Referensi tambahan gagal dibaca; saran memakai stok aktif.</span>}</div>}{qcs.filter(q=>v.quantities[q]>0).map(q=>{return <div key={q} className="grid items-center gap-2 md:grid-cols-[130px_minmax(0,1fr)]"><b className={"text-sm "+(q==="NORMAL"?"text-teal-700":q==="DEFECT"?"text-amber-700":"text-red-700")}>{q} · {v.quantities[q]} pcs</b><RackPicker661 label={"Pilih rak "+q+" · "+l.sku.sku} options={l.racks[q].map(r=>({id:r.location_id,code:r.location_code,qc:q,qty:Number(r.current_qty)}))} value={l.destinations[q]} onChange={idRak=>editRack(id,q,idRak)} disabled={frozen}/>{!l.racks[q].length&&<p className="text-xs text-red-700">Tidak ada rak aktif. Hubungi Admin.</p>}</div>})}<p className="text-xs text-slate-600">Pastikan kapasitas dan lokasi fisik. Satu rak per kategori QC untuk setiap SKU.</p></div></td></tr>}</Fragment>})}
 {!visibleLines.length&&<tr><td colSpan={8} className="text-sm text-slate-500">Tidak ada SKU sesuai filter. <button type="button" className="underline" onClick={()=>{setListFilter("all");setListQuery("");}}>Tampilkan semua</button></td></tr>}
 </tbody></table></div>}
 <p className="mt-2 text-xs text-slate-600">Rekomendasi rak tetap memerlukan konfirmasi fisik.</p></div>
 <div className="inbound-grid-actions mt-3"><p className="mb-2 text-sm text-slate-600">{dateNeedsReview?"Periksa tanggal draf. ":""}{!legacy&&!vendorName?"Pilih vendor. ":""}{legacy&&!confirmed?"Konfirmasi stok awal. ":""}{!sj.trim()?(legacy?"Isi referensi unik. ":"Isi surat jalan. "):""}{remaining?"Lengkapi QC dan rak. ":""}{poId&&!poValid?"Periksa sisa PO atau pilih PO yang valid. ":""}{recognizedPoWithoutSelection?"Pilih nomor PO tersebut di Smart Penerimaan PO. ":""}{!lines.length?"Tambahkan barang.":""}</p>{review&&review===signature&&<p role="status" className="mb-3 rounded-xl bg-teal-50 p-3 text-sm text-teal-900"><b>Pemeriksaan awal berhasil — {formatQty(totalPcs)} pcs.</b> Stok belum bertambah. Duplikasi surat jalan dan aturan transaksi diperiksa saat posting.</p>}<div className="inbound-action-buttons"><button type="button" className={secondary} disabled={!canRead||!documentValid||frozen} onClick={()=>void checkDocument()}>{busy?"Memeriksa...":"Periksa barang"}</button><button type="button" className={primary} disabled={!canPost} onClick={()=>void postDocument()}>{control.phase!=="LIVE"&&<svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V7a4 4 0 018 0v3"/></svg>}Posting {formatQty(totalPcs)} pcs</button></div><div className="inbound-action-note">{control.phase!=="LIVE"&&<p className="mt-2 text-xs text-slate-600">Posting terkunci hingga Go Live.</p>}<button type="button" className="ml-auto p-2 text-xs text-slate-600 underline disabled:opacity-40" disabled={!activeDraft||frozen} onClick={reset}>Kosongkan formulir</button></div>{errorText&&!pending&&<p role="alert" className="mt-2 rounded-lg bg-red-50 p-3 text-sm text-red-800">{errorText}</p>}</div></section>
 </fieldset></form>}
 {errorText&&(pending||posted)&&<div role="alert" className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800">{errorText}</div>}
 </div></CountMemory></main></div></div>;
}