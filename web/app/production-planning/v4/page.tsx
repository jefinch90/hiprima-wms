"use client";
import ProductionFlowNav from "@/components/production/ProductionFlowNav";
import {skuCodeContains} from "@/utils/sku-search";


import { useMemo, useState, useCallback, useEffect, useRef } from "react";
import Link from "next/link";
import { createClient } from "@/utils/supabase/client";
import {WmsSearchField,WmsActionIcon} from "@/components/wms/SearchControls";
import "../production-ui.css";
import "../productionLinks.css";
import {readActivePo} from "../productionLinks";
import {qty as poQty,type OpenPoIndex} from "../productionLinkModel";
import "../../stock-movement/stock-fx.css";
import { StockFx, FxNum } from "../../stock-movement/StockFx";


type PlanningRow = {
  demand_basis?: string;
  demand_as_of_date?: string;
  demand_source_days?: number;
  demand_unmapped_iseller_units?: number;
  demand_unknown_iseller_units?: number;
  variant_id?: string;
  sku_master?: string;
  product_name?: string;
  vendor_name?: string;
  production_policy?: string;
  v4_status?: string;
  v4_stock_normal_units?: number | null;
  v4_incoming_po_final_units?: number | null;
  target_stock_position_units?: number | null;
  v4_net_need_before_moq?: number | null;
  effective_lead_time_days?: number | null;
  vendor_moq_quantity?: number | null;
  vendor_moq_type?: string;
};

const demandSourceKey = (r: PlanningRow) => [r.demand_basis||"LEGACY",r.demand_as_of_date||"",r.demand_source_days??""].join("|");
function DemandSourceNote({rows}:{rows:PlanningRow[]}) {
  const row=rows[0];
  if(!row || row.demand_basis!=="REGULAR_AFTER_VOID")return <span>Forecast iSeller belum mencakup POS WMS.</span>;
  const date=row.demand_as_of_date?.split("-").reverse().join("/")||"—";
  const unmapped=row.demand_unmapped_iseller_units??0, unknown=row.demand_unknown_iseller_units??0;
  return <><span className="font-semibold text-teal-800">Demand reguler setelah void · s.d. {date} WIB ({row.demand_source_days??"—"}/90 hari)</span><span className="block">iSeller + POS WMS reguler sejak 20 Des. POS Event, clearance dan gift POS tidak dihitung; retur untuk evaluasi terpisah.</span>{(unmapped>0||unknown>0)&&<span className="block text-amber-800">Perlu review data iSeller: {format(unmapped)} pcs fashion belum terpetakan · {format(unknown)} pcs klasifikasi belum pasti.</span>}</>;
}
const format = (value: unknown) => {
  const n = Number(value);
  return value === null || value === undefined || !Number.isFinite(n)
    ? "—"
    : new Intl.NumberFormat("id-ID", {
        maximumFractionDigits: 2,
      }).format(n);
};

const numberValue = (value: unknown) => {
  const n = Number(value);
  return value === null || value === undefined || !Number.isFinite(n)
    ? 0
    : n;
};

const planningQty = (v: unknown): number | null => {
  if (typeof v !== "number" && typeof v !== "string") return null;
  if (typeof v === "string" && !v.trim()) return null;
  const n = Number(v);
  return Number.isSafeInteger(n) && n >= 0 ? n : null;
};
const planningStatus = (r: PlanningRow) => {
  const stock = planningQty(r.v4_stock_normal_units);
  const incoming = planningQty(r.v4_incoming_po_final_units);
  const need = planningQty(r.v4_net_need_before_moq);
  if (typeof r.variant_id !== "string" || !r.variant_id.trim() || typeof r.sku_master !== "string" || !r.sku_master.trim() || typeof r.vendor_name !== "string" || !r.vendor_name.trim() || r.v4_status !== "SIMULATION_ONLY" || r.production_policy !== "ACTIVE_SIMULATION_ONLY" || stock === null || incoming === null || need === null) return "REVIEW";
  if (need > 0) return "NEED";
  if (incoming > 0) return "INCOMING";
  return "NO_NEED";
};

type DecisionFields = {sold_7?:unknown;sold_30?:unknown;sold_90?:unknown;velocity_30?:unknown;forecast_daily?:unknown;sales_trend?:unknown;forecast_quality?:unknown;abc_class?:unknown;vendor_lead_time_days?:unknown;lead_time_source?:unknown;vendor_lifecycle_status?:unknown;vendor_review_status?:unknown;safety_days?:unknown};
const decisionFields=(r:PlanningRow)=>r as PlanningRow & DecisionFields;
const decisionNum=(v:unknown):number|null=>{if(typeof v!=="number"&&typeof v!=="string")return null;if(typeof v==="string"&&!v.trim())return null;const n=Number(v);return Number.isFinite(n)&&n>=0?n:null;};
const decisionADS=(r:PlanningRow)=>{const sales=decisionNum(decisionFields(r).sold_90);return sales===null?null:sales/90;};
const decisionForecast=(r:PlanningRow)=>decisionNum(decisionFields(r).forecast_daily);
const decisionSCD=(r:PlanningRow)=>{const forecast=decisionForecast(r),stock=decisionNum(r.v4_stock_normal_units);return forecast!==null&&forecast>0&&stock!==null&&r.v4_status==="SIMULATION_ONLY"?stock/forecast:null;};
const decisionTrendRatio=(r:PlanningRow,short:7|30,long:30|90)=>{const d=decisionFields(r),a=decisionNum(short===7?d.sold_7:d.sold_30),b=decisionNum(long===30?d.sold_30:d.sold_90);return a===null||b===null||b===0?null:(a/short/(b/long)-1)*100;};
const decisionGap=(r:PlanningRow)=>{const d=decisionFields(r),scd=decisionSCD(r),lt=decisionNum(d.vendor_lead_time_days);return scd===null||lt===null||lt<=0||d.lead_time_source!=="VERIFIED_VENDOR"?null:Math.max(0,lt-scd);};
const decisionRisk=(r:PlanningRow)=>{const gap=decisionGap(r),incoming=decisionNum(r.v4_incoming_po_final_units);if(planningStatus(r)==="REVIEW")return "Periksa data";if(gap===null||incoming===null)return "Belum dinilai";if(gap>0)return incoming>0?"Cek ETA PO":"Risiko kekurangan";return "Cukup selama LT";};
const decisionReason=(r:PlanningRow)=>{const risk=decisionRisk(r),gap=decisionGap(r);if(risk==="Risiko kekurangan"&&gap!==null)return "Potensi gap "+format(gap)+" hari; cek saldo & sales.";if(risk==="Cek ETA PO")return "SCD di bawah LT; cek jadwal kedatangan PO.";if(risk==="Cukup selama LT"&&planningStatus(r)==="NEED")return "SCD mencapai LT; kebutuhan mengikuti target engine.";return tableReason(r);};
const decisionTrend=(r:PlanningRow)=>{const v=tableText(decisionFields(r).sales_trend);return ({RISING:"Naik",STABLE:"Stabil",DECLINING:"Turun",NO_RECENT_SALES:"Tanpa sales baru"} as Record<string,string>)[v]||v||"—";};

const decisionRiskQty=(r:PlanningRow):number|null=>{const d=decisionFields(r),stock=decisionNum(r.v4_stock_normal_units),forecast=decisionForecast(r),lt=decisionNum(d.vendor_lead_time_days);if(planningStatus(r)==="REVIEW"||r.v4_status!=="SIMULATION_ONLY"||d.lead_time_source!=="VERIFIED_VENDOR"||stock===null||forecast===null||forecast<=0||lt===null||lt<=0||decisionNum(r.v4_incoming_po_final_units)===null)return null;return Math.max(0,Math.ceil(forecast*lt-stock));};
const priorityRank=(r:PlanningRow)=>planningStatus(r)==="NEED"?0:decisionRisk(r)==="Cek ETA PO"?1:planningStatus(r)==="REVIEW"?2:3;
const priorityCompare=(a:PlanningRow,b:PlanningRow)=>{const rank=priorityRank(a)-priorityRank(b);if(rank)return rank;const ra=decisionRiskQty(a),rb=decisionRiskQty(b);if((ra===null)!==(rb===null))return ra===null?1:-1;return (rb??0)-(ra??0)||(planningQty(b.v4_net_need_before_moq)??0)-(planningQty(a.v4_net_need_before_moq)??0)||(decisionGap(b)??0)-(decisionGap(a)??0)||tableText(a.sku_master).localeCompare(tableText(b.sku_master))||tableText(a.variant_id).localeCompare(tableText(b.variant_id));};
const moqIdentity=(r:PlanningRow)=>{const d=r as PlanningRow & {product_code?:unknown;color?:unknown};return {code:tableText(d.product_code),vendor:tableText(r.vendor_name),color:tableText(d.color),type:tableText(r.vendor_moq_type)};};
function selectionMoq(chosen:PlanningRow[],all:PlanningRow[]){
 const groups=new Map<string,{label:string;vendor:string;scope:string;qty:number;count:number;min:number|null;note:string}>();
 for(const r of chosen){const id=moqIdentity(r),d=decisionFields(r);const typeValid=["PER_PRODUCT","PER_COLOR","BY_REQUEST"].includes(id.type);const identity=!!id.code&&!!id.vendor&&typeValid&&(id.type!=="PER_COLOR"||!!id.color);const key=identity?JSON.stringify([id.code,id.vendor,id.type,id.type==="PER_COLOR"?id.color:""]):JSON.stringify(["unknown",r.variant_id]);
 const qty=planningQty(r.v4_net_need_before_moq);const min=planningQty(r.vendor_moq_quantity);const related=identity?all.filter(x=>{const a=moqIdentity(x);return a.code===id.code&&a.vendor===id.vendor&&(id.type!=="PER_COLOR"||a.color===id.color||!a.color);}):[];
 const sameModel=identity?all.filter(x=>{const a=moqIdentity(x);return a.code===id.code&&a.vendor===id.vendor;}):[];
 const consistent=identity&&sameModel.every(x=>moqIdentity(x).type===id.type)&&related.length>0&&related.every(x=>{const a=moqIdentity(x),f=decisionFields(x);return a.type===id.type&&(id.type!=="PER_COLOR"||a.color===id.color)&&f.lead_time_source==="VERIFIED_VENDOR"&&f.vendor_review_status==="VERIFIED"&&(id.type==="BY_REQUEST"||planningQty(x.vendor_moq_quantity)===min);});
 const valid=consistent&&d.lead_time_source==="VERIFIED_VENDOR"&&d.vendor_review_status==="VERIFIED"&&qty!==null&&(id.type==="BY_REQUEST"||(min!==null&&min>0));
 const note=!valid?"Cakupan / parameter perlu verifikasi":id.type==="BY_REQUEST"?"Konfirmasi vendor":"";
 const scope=id.type==="PER_PRODUCT"?"Per produk":id.type==="PER_COLOR"?"Warna: "+(id.color||"—"):id.type==="BY_REQUEST"?"By Request":"Belum diketahui";
 const existing=groups.get(key);if(existing){existing.qty+=(qty??0);existing.count++;if(note||existing.min!==(valid&&id.type!=="BY_REQUEST"?min:null)){existing.min=null;existing.note=note||"Parameter tidak konsisten";}}else groups.set(key,{label:id.code||tableText(r.sku_master),vendor:id.vendor||"Vendor belum tersedia",scope,qty:qty??0,count:1,min:valid&&id.type!=="BY_REQUEST"?min:null,note});
 }return Array.from(groups.values());
}

type TableSortKey = "priority" | "product" | "sku" | "vendor" | "stock" | "incoming" | "target" | "need" | "lead" | "moq" | "status" | "s7" | "s30" | "s90" | "ads" | "scd" | "trend" | "vendorlt" | "lifecycle" | "risk" | "forecast" | "abc" | "trend90" | "trend7" | "safety" | "riskqty";
const tableText=(v:unknown)=>String(v??"").trim();
const tableNumber=(r:PlanningRow,k:TableSortKey):number|null=>{
  switch(k){case "riskqty":return decisionRiskQty(r);case "trend90":return decisionTrendRatio(r,30,90);case "trend7":return decisionTrendRatio(r,7,30);case "safety":return decisionNum(decisionFields(r).safety_days);case "s7":return decisionNum(decisionFields(r).sold_7);case "s30":return decisionNum(decisionFields(r).sold_30);case "s90":return decisionNum(decisionFields(r).sold_90);case "ads":return decisionADS(r);case "scd":return decisionSCD(r);case "vendorlt":return decisionNum(decisionFields(r).vendor_lead_time_days);case "forecast":return decisionNum(decisionFields(r).forecast_daily);case "stock":return planningQty(r.v4_stock_normal_units);case "incoming":return planningQty(r.v4_incoming_po_final_units);case "target":return planningQty(r.target_stock_position_units);case "need":return planningQty(r.v4_net_need_before_moq);case "lead":return planningQty(r.effective_lead_time_days);case "moq":return planningQty(r.vendor_moq_quantity);default:return null;}
};
function tableRows(input:PlanningRow[],vendor:string,zero:boolean,only:boolean,picked:string[],sort:TableSortKey,desc:boolean){
  const set=new Set(picked);
  const result=input.filter(r=>(!vendor||tableText(r.vendor_name)===vendor)&&(!zero||planningQty(r.v4_stock_normal_units)===0)&&(!only||set.has(r.variant_id||"")));
  if(sort==="priority")return result.sort(priorityCompare);
  const text=(r:PlanningRow)=>sort==="product"?tableText(r.product_name):sort==="sku"?tableText(r.sku_master):sort==="vendor"?tableText(r.vendor_name):sort==="trend"?decisionTrend(r):sort==="lifecycle"?tableText(decisionFields(r).vendor_lifecycle_status):sort==="risk"?decisionRisk(r):sort==="abc"?tableText(decisionFields(r).abc_class):planningStatus(r);
  return result.sort((a,b)=>{
    let d=0;
    if(["product","sku","vendor","status","trend","lifecycle","risk","abc"].includes(sort)){const x=text(a),y=text(b);if(!x||!y){if(x!==y)return x?-1:1;}d=x.localeCompare(y,"id",{numeric:true,sensitivity:"base"});}
    else {const x=tableNumber(a,sort),y=tableNumber(b,sort);if(x===null||y===null){if(x!==y)return x===null?1:-1;}else d=x-y;}
    return (desc?-d:d)||tableText(a.sku_master).localeCompare(tableText(b.sku_master),"id",{numeric:true})||tableText(a.variant_id).localeCompare(tableText(b.variant_id));
  });
}
const tableReason=(r:PlanningRow)=>{
  const status=planningStatus(r),stock=planningQty(r.v4_stock_normal_units);
  if(status==="REVIEW"){
 const policy=String(r.production_policy??""),engine=String(r.v4_status??"");
 const policies:Record<string,string>={BLOCKED_HOLD:"Hold: jangan restock",BLOCKED_DISCONTINUE:"Discontinue: jangan restock",SEASONAL_APPROVAL_REQUIRED:"Seasonal: perlu persetujuan",AMBIGUOUS_VENDOR_MATCH:"Mapping vendor ganda",VENDOR_REVIEW_REQUIRED:"Verifikasi parameter vendor",NO_VERIFIED_VENDOR:"Vendor belum terverifikasi"};
 const issues:Record<string,string>={SKU_NOT_MATCHED:"Cocokkan SKU master",NEGATIVE_STOCK:"Periksa saldo negatif",RECEIPT_REVIEW:"Rekonsiliasi penerimaan PO",TARGET_NOT_AVAILABLE:"Target stok belum tersedia"};
 return issues[engine]||policies[policy]||(!r.vendor_name?.trim()?"Vendor belum tersedia":engine!=="SIMULATION_ONLY"?"Periksa status engine":"Periksa identitas SKU dan angka");}
  if(status==="NEED")return stock===0?"Saldo tercatat nol; cek kesiapan":"Kebutuhan tambahan menurut perhitungan";
  if(status==="INCOMING")return "PO final tersedia; kebutuhan nol";
  return "Kebutuhan bersih tercatat nol";
};
const tableLabel=(r:PlanningRow)=>({NEED:"Perlu ditinjau",REVIEW:"Perlu pemeriksaan",INCOMING:"Ada pesanan masuk",NO_NEED:"Belum perlu tambahan"}[planningStatus(r)]);
const tableMoq=(r:PlanningRow)=>r.vendor_moq_type==="PER_PRODUCT"?"per produk":r.vendor_moq_type==="PER_COLOR"?"per warna":r.vendor_moq_type==="BY_REQUEST"?"sesuai permintaan":r.vendor_moq_type||"—";

type QuickState = "empty" | "urgent" | "buffer" | "review" | "safe";
type QuickFilter = "urgent" | "empty" | "soon" | "buffer" | "review" | "safe" | "all";
const quickLabel: Record<QuickState,string> = {empty:"Stok kosong",urgent:"Habis sebelum produksi tiba",buffer:"Tambah cadangan",review:"Perlu review",safe:"Cukup menurut perhitungan"};
function quickCategory(r:PlanningRow):QuickState {
  if(planningStatus(r)==="REVIEW") return "review";
  const cover=decisionSCD(r),lt=decisionNum(decisionFields(r).vendor_lead_time_days),gap=decisionRiskQty(r);
  if(cover===null || lt===null || lt<=0 || gap===null || !Number.isFinite(cover)) return "review";
  if(cover===0) return "empty";
  if(cover<lt) return "urgent";
  return (planningQty(r.v4_net_need_before_moq)??0)>0?"buffer":"safe";
}
const quickUrgent=(r:PlanningRow)=>["empty","urgent"].includes(quickCategory(r));
const quickMatch=(r:PlanningRow,f:QuickFilter)=>f==="all"||(f==="urgent"?quickUrgent(r):f==="soon"?quickCategory(r)==="urgent":quickCategory(r)===f);
const quickCode=(r:PlanningRow)=>tableText((r as PlanningRow & {product_code?:unknown}).product_code);
function quickKey(r:PlanningRow):string{
 const code=quickCode(r),vendor=tableText(r.vendor_name);
 return code&&vendor?JSON.stringify([code,vendor]):JSON.stringify(["unmapped",tableText(r.variant_id),tableText(r.sku_master)]);
}
function quickGroups(rows:PlanningRow[]){
 const groups=new Map<string,PlanningRow[]>();
 for(const r of rows){const key=quickKey(r);const arr=groups.get(key);if(arr)arr.push(r);else groups.set(key,[r]);}
 return Array.from(groups,([key,variants])=>({key,variants,title:tableText(variants[0]?.product_name)||tableText(variants[0]?.sku_master)||"Produk belum teridentifikasi",code:quickCode(variants[0]),vendor:tableText(variants[0]?.vendor_name),risk:variants.filter(quickUrgent).length,empty:variants.filter(r=>quickCategory(r)==="empty").length,riskQty:variants.reduce((n,r)=>n+(quickUrgent(r)?decisionRiskQty(r)??0:0),0),need:variants.reduce((n,r)=>n+(quickCategory(r)!=="review"?planningQty(r.v4_net_need_before_moq)??0:0),0),incoming:variants.reduce((n,r)=>n+(planningQty(r.v4_incoming_po_final_units)??0),0),aRisk:variants.filter(r=>quickUrgent(r)&&decisionFields(r).abc_class==="A").length}));
}
type QuickGroup=ReturnType<typeof quickGroups>[number];
const coverText=(r:PlanningRow)=>{const v=decisionSCD(r);return v===null||!Number.isFinite(v)?"—":v===0?"Kosong":v<1?"< 1 hari":format(Math.round(v*10)/10)+" hari";};
const riskTone=(r:PlanningRow)=>["empty","urgent"].includes(quickCategory(r))?"text-red-700":quickCategory(r)==="review"?"text-amber-800":"text-slate-800";
const qtyText=(v:number|null)=>v===null?"—":format(v)+" pcs";
function QuickProductionView({rows,busy,complete,error,progress,refresh,onTechnical,onTransfer,canTransfer,linkedPo,linkedPoState}:{rows:PlanningRow[];busy:boolean;complete:boolean;error:string;progress:string;refresh:()=>void;onTechnical:()=>void;onTransfer:(selection:PlanningRow[])=>boolean;canTransfer:boolean;linkedPo:OpenPoIndex|null;linkedPoState:"loading"|"ready"|"error"}) {
 const [scope,setScope]=useState<QuickFilter>("urgent");
 const [search,setSearch]=useState("");
 const [vendor,setVendor]=useState("");
 const [limit,setLimit]=useState(12);
 const [groupId,setGroupId]=useState<string|null>(null);
 const [step,setStep]=useState<1|2|3>(1);
 const [picked,setPicked]=useState<string[]>([]);
 const [stockChecked,setStockChecked]=useState(false);
 const [poChecked,setPoChecked]=useState(false);
 const [notice,setNotice]=useState("");
 const ready=complete&&!busy&&!error;
 const groups=useMemo(()=>quickGroups(rows),[rows]);
 const counts=useMemo(()=>rows.reduce((n,r)=>{n[quickCategory(r)]++;return n;},{empty:0,urgent:0,buffer:0,review:0,safe:0}),[rows]);
 const totalIncoming=rows.reduce((s,r)=>s+(planningQty(r.v4_incoming_po_final_units)??0),0);
 const vendors=useMemo(()=>Array.from(new Set(groups.map(g=>g.vendor).filter(Boolean))).sort((a,b)=>a.localeCompare(b,"id")),[groups]);
 const filtered=useMemo(()=>groups.filter(g=>(!vendor||g.vendor===vendor)&&g.variants.some(r=>quickMatch(r,scope))&&(!search.trim()||[g.title,g.code,g.vendor,...g.variants.map(r=>r.sku_master??"")].some(x=>x.toLowerCase().includes(search.trim().toLowerCase())))).sort((a,b)=>scope==="urgent"||scope==="empty"||scope==="soon"?b.riskQty-a.riskQty||b.aRisk-a.aRisk||b.empty-a.empty||a.title.localeCompare(b.title):scope==="buffer"?b.need-a.need||a.title.localeCompare(b.title):a.title.localeCompare(b.title)),[groups,scope,search,vendor]);
 const group=groups.find(g=>g.key===groupId);
 const selected=group?.variants.filter(r=>picked.includes(r.variant_id??"")&&planningStatus(r)==="NEED"&&quickCategory(r)!=="review")??[];
 const selectedNeed=selected.reduce((s,r)=>s+(planningQty(r.v4_net_need_before_moq)??0),0);
 const selectedIncoming=selected.reduce((s,r)=>s+(planningQty(r.v4_incoming_po_final_units)??0),0);
 const moq=selectionMoq(selected,rows);
 const moqReady=moq.length>0&&moq.every(g=>!g.note&&g.min!==null&&g.qty>=g.min);
 const selectionValid=ready&&selected.length>0&&selected.length===picked.length&&selectedNeed>0;
 const canSubmit=selectionValid&&stockChecked&&poChecked&&canTransfer&&moqReady;
 const selectScope=(f:QuickFilter)=>{setScope(f);setLimit(12);};
 const changeStep=(s:1|2|3)=>{setStep(s);setNotice("");if(typeof window!=="undefined")window.scrollTo({top:0,behavior:"smooth"});};
 const choose=(g:QuickGroup)=>{
  setGroupId(g.key);setPicked(g.variants.filter(r=>quickMatch(r,scope)&&planningStatus(r)==="NEED"&&quickCategory(r)!=="review"&&!!r.variant_id).map(r=>r.variant_id!));
  setStockChecked(false);setPoChecked(false);changeStep(2);
 };
 const returnList=()=>{setGroupId(null);setPicked([]);setStockChecked(false);setPoChecked(false);changeStep(1);};
 const updatePicked=(r:PlanningRow,checked:boolean)=>{if(!r.variant_id||planningStatus(r)!=="NEED"||quickCategory(r)==="review")return;setPicked(old=>checked?Array.from(new Set([...old,r.variant_id!])):old.filter(id=>id!==r.variant_id));setStockChecked(false);setPoChecked(false);};
 const refreshSafe=()=>{returnList();refresh();};
 const steps=["Prioritas","Pilih SKU & cek stok/PO"];
 const tabs:{key:QuickFilter;label:string}[]=[{key:"urgent",label:"Segera"},{key:"buffer",label:"Cadangan"},{key:"review",label:"Review"},{key:"safe",label:"Cukup"},{key:"all",label:"Semua"}];
 return <main data-wms-module="production" data-wms-production-view="quick" className="pp-root sfx-root min-w-0 w-full max-w-full bg-slate-50 px-3 py-4 sm:px-6">
 <StockFx/>
 <div className="sfx-stagger mx-auto max-w-[1500px] space-y-3">
 <header className="sfx-band relative isolate overflow-hidden rounded-2xl bg-gradient-to-br from-[#07393f] via-[#09615e] to-[#0f766e] p-3! text-white shadow-sm md:p-7!">
 <span aria-hidden="true" className="pointer-events-none absolute -right-12 -top-28 h-72 w-72 rounded-full border border-white/15 shadow-[0_0_0_25px_rgba(255,255,255,0.035),0_0_0_50px_rgba(255,255,255,0.025)]"/>
 <div className="relative flex flex-col gap-2.5 sm:gap-4 sm:flex-row sm:items-start sm:justify-between"><div className="min-w-0"><p className="sfx-hide-scrolled text-[11px] font-semibold tracking-[.18em] text-teal-100">PERENCANAAN PRODUKSI · TAHAP 1</p><h1 data-wms-page-title="" className="mt-2 text-2xl font-bold tracking-tight md:text-3xl">Prioritas Produksi</h1><p className="sfx-hide-scrolled mt-2 text-sm text-teal-50">Cegah stok habis. <span className="font-semibold">Rekomendasi produksi, belum menjadi PO.</span></p></div>
 <div className="flex flex-wrap gap-2"><button type="button" onClick={refreshSafe} disabled={busy} className="min-h-11 rounded-xl bg-white px-4 py-2 text-sm font-semibold text-teal-900 disabled:opacity-50">{busy?"Memuat data…":"Perbarui data"}</button><button type="button" onClick={onTechnical} className="sfx-hide-scrolled min-h-11 rounded-xl border border-white/30 bg-white/10 px-4 py-2 text-sm font-medium">Tabel lengkap</button></div></div></header>
 <ProductionFlowNav active="prioritas"/>
 {step!==1&&<div className="flex items-center justify-between gap-2 rounded-lg bg-teal-50 px-3 py-2 text-xs text-teal-900" aria-label="Langkah review rekomendasi"><span><strong>Review model</strong> · langkah {step}/2 · {steps[step-1]}</span><span className="font-semibold">Cek stok &amp; PO</span></div>}
 <div className="pp-info"><i aria-hidden="true"/><details><summary><strong>{ready&&totalIncoming===0?"Belum ada PO Final tercatat pada SKU yang dianalisis":"Periksa stok dan PO berjalan sebelum membuat usulan"}</strong><em>Rincian</em></summary><div className="pp-info-body"><span>Cek stok fisik, PO berjalan dan ETA; saldo belum resmi pada tahap persiapan.</span>{ready&&<span><DemandSourceNote rows={rows}/></span>}</div></details></div>
 {!ready?<section className="rounded-2xl border border-slate-200 bg-white p-5 text-sm text-slate-700" role={error?"alert":"status"} aria-busy={busy||undefined}>{error?<><p className="font-semibold text-red-700">{error}</p><p className="mt-2">Data belum lengkap. Jangan digunakan untuk membuat PO.</p><button type="button" onClick={refreshSafe} disabled={busy} className="mt-3 rounded-lg bg-teal-700 px-4 py-2 font-semibold text-white">Coba lagi</button></>:busy?<div className="pp-skeleton"><p className="text-xs text-slate-600">{progress||"Menyiapkan rekomendasi lengkap…"}</p><div className="pp-skel-kpis">{[0,1,2,3].map(i=><div key={i} className="pp-skel-card"><span className="sfx-skel" style={{width:"55%"}}/><span className="sfx-skel" style={{width:"30%",height:26,marginTop:12}}/></div>)}</div>{[0,1,2,3].map(i=><div key={i} className="pp-skel-row"><span className="sfx-skel" style={{width:"42%"}}/><span className="sfx-skel" style={{width:"16%"}}/></div>)}</div>:<p>Perbarui data untuk mulai.</p>}</section>:step===1?<>
 <section className="grid grid-cols-3 gap-1.5 sm:gap-3" aria-label="Ringkasan prioritas">{([{label:"Sudah kosong",value:counts.empty,scope:"empty",tone:"border-t-red-600 text-red-700"},{label:"Habis sebelum barang tiba",value:counts.urgent,scope:"soon",tone:"border-t-amber-500 text-amber-800"},{label:"Tambah cadangan",value:counts.buffer,scope:"buffer",tone:"border-t-teal-600 text-teal-800"}] as const).map(k=><button type="button" key={k.label} aria-pressed={scope===k.scope} onClick={()=>selectScope(k.scope)} className={"min-w-0 rounded-xl border border-slate-200 border-t-4 bg-white p-2 text-left shadow-sm sm:p-4 "+k.tone+(scope===k.scope?" ring-2 ring-teal-200":"")}><span className="block min-h-[1.5rem] text-[10px] font-semibold leading-tight text-slate-600 sm:min-h-0 sm:text-sm">{k.label}</span><span className="mt-0.5 block text-2xl font-bold tabular-nums sm:text-3xl"><FxNum value={k.value} format={n=>format(n)} memKey={"pp:kpi:"+k.scope}/></span><span className="block text-[10px] text-slate-500 sm:text-xs">SKU</span></button>)}</section>
 <div className="flex flex-wrap justify-between gap-1 text-xs text-slate-600"><span><strong>{format(rows.length)}</strong> SKU dianalisis · <strong>{format(groups.filter(g=>g.risk>0).length)}</strong> model berisiko</span><span>{format(counts.safe)} cukup · {format(counts.review)} perlu review/kebijakan</span></div>
 <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm"><div className="space-y-2 border-b border-slate-200 p-3 sm:p-4"><div><h2 className="text-lg font-bold tracking-tight text-slate-900">Prioritas tindakan</h2><p className="mt-1 text-xs text-slate-600">Pilih model untuk melihat warna, ukuran dan kebutuhan masing-masing SKU.</p></div><div className="flex flex-wrap gap-1">{tabs.map(t=><button type="button" key={t.key} aria-pressed={scope===t.key} onClick={()=>selectScope(t.key)} className={"min-h-11 rounded-lg px-3 py-2 text-sm font-semibold "+(scope===t.key?"bg-teal-700 text-white":"bg-slate-100 text-slate-700")}>{t.label}</button>)}</div><div className="flex flex-col gap-2 sm:flex-row"><input type="search" aria-label="Cari model, SKU atau vendor" value={search} onChange={e=>{setSearch(e.target.value);setLimit(12);}} placeholder="Cari model, SKU, vendor" className="min-w-0 flex-1 rounded-lg border border-slate-300 px-3 py-2.5 text-sm"/><select aria-label="Filter vendor" value={vendor} onChange={e=>{setVendor(e.target.value);setLimit(12);}} className="max-w-full rounded-lg border border-slate-300 px-3 py-2.5 text-sm"><option value="">Semua vendor</option>{vendors.map(x=><option key={x}>{x}</option>)}</select></div></div>
 <div className="divide-y divide-slate-200">{filtered.slice(0,limit).map((g,i)=>{
 const risk=g.variants.filter(quickUrgent);const cover= risk.length?Math.min(...risk.map(r=>decisionSCD(r)??Infinity)):null;const lt=Array.from(new Set(g.variants.filter(r=>quickCategory(r)!=="review").map(r=>decisionNum(decisionFields(r).vendor_lead_time_days)).filter((v):v is number=>v!==null)));
 const coverLabel=cover===null||!Number.isFinite(cover)?"—":cover===0?"Kosong":cover<1?"< 1 hari":format(Math.round(cover*10)/10)+" hari";
 return <article key={g.key} className="p-4 hover:bg-slate-50"><div className="grid items-center gap-3 md:grid-cols-[minmax(0,2fr)_repeat(4,minmax(0,1fr))_auto]"><div className="flex min-w-0 items-start gap-3"><span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-teal-50 text-xs font-bold text-teal-800">{i+1}</span><div className="min-w-0"><h3 className="break-words text-base font-bold text-slate-900">{g.title}</h3><p className="mt-0.5 break-words text-xs text-slate-500">{g.code||"Kode belum ada"} · {g.vendor||"Vendor belum terverifikasi"}</p><p className={"mt-1 text-xs font-medium "+(g.risk?"text-red-700":"text-slate-600")}>{g.risk?format(g.risk)+" varian berisiko"+(g.empty?" · "+format(g.empty)+" kosong":""):format(g.variants.filter(r=>quickMatch(r,scope)).length)+" varian"}</p></div></div>
 <div className="grid grid-cols-2 gap-3 md:contents">{[{label:"Habis tercepat",value:coverLabel,color:g.risk?"text-red-700":"text-slate-800"},{label:"Lead time vendor",value:lt.length===1?format(lt[0])+" hari":lt.length>1?"Berbeda":"—",color:"text-slate-800"},{label:"Potensi kekurangan",value:g.variants.every(r=>quickCategory(r)==="review")?"—":qtyText(g.riskQty),color:"text-slate-800"},{label:"Usulan awal*",value:g.variants.every(r=>quickCategory(r)==="review")?"—":qtyText(g.need),color:"text-teal-800"}].map(m=><div key={m.label} className="min-w-0"><p className="text-[11px] text-slate-500">{m.label}</p><p className={"mt-1 text-base font-bold tabular-nums "+m.color}>{m.value}</p></div>)}</div>
 <button type="button" onClick={()=>choose(g)} className="min-h-10 rounded-lg bg-teal-700 px-4 py-2 text-sm font-semibold text-white md:whitespace-nowrap">Review →</button></div></article>;
 })}</div>{filtered.length===0&&<p className="p-5 text-sm text-slate-600">Tidak ada model yang sesuai filter.</p>}{limit<filtered.length&&<div className="border-t border-slate-200 p-3 text-center"><button type="button" onClick={()=>setLimit(x=>x+12)} className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-semibold">Tampilkan lebih banyak ({format(filtered.length-limit)} model)</button></div>}<p className="border-t border-slate-200 p-4 text-xs leading-relaxed text-slate-500">*Usulan seluruh varian layak per model, sebelum MOQ; kebutuhan sudah dikurangi PO Final yang tercatat. Potensi kekurangan selama lead time dihitung tanpa incoming. ETA harus dicek terpisah.</p></section>
 </>:!group?<section className="rounded-xl bg-white p-5 text-sm">Data model berubah. <button type="button" onClick={returnList} className="text-teal-800 underline">Kembali ke prioritas</button></section>:step===2?
 <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5"><div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-4"><div><button type="button" onClick={returnList} className="mb-2 inline-flex min-h-11 items-center text-sm font-semibold text-teal-800">← Daftar model</button><h2 className="text-xl font-bold">{group.title}</h2><p className="mt-1 text-xs text-slate-600">{group.code} · {group.vendor||"Vendor belum terverifikasi"}</p></div><Link href="/production-planning/orders/" target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center rounded-lg border border-teal-200 bg-teal-50 px-3 py-2 text-sm font-semibold text-teal-900">Cek PO &amp; Pantau ↗</Link></div>
 <p className="py-3 text-xs leading-relaxed text-slate-600">Pilih SKU yang perlu diproduksi. Data PO di bawah hanya incoming Final dari WMS. Buka rincian PO untuk nomor, sisa, ETA awal dan prioritas vendor; tanggal tiba tetap dikonfirmasi di PO &amp; Pantau.</p><div className="divide-y divide-slate-200">{[...group.variants].sort((a,b)=>(decisionSCD(a)??Infinity)-(decisionSCD(b)??Infinity)||tableText(a.sku_master).localeCompare(tableText(b.sku_master))).map(r=>{const eligible=planningStatus(r)==="NEED"&&quickCategory(r)!=="review";const incoming=planningQty(r.v4_incoming_po_final_units);return <article key={r.variant_id??r.sku_master} className="py-3"><div className="flex items-start justify-between gap-3"><label className="flex min-w-0 items-start gap-2"><input type="checkbox" className="mt-1 h-4 w-4 shrink-0 accent-teal-700" aria-label={"Pilih "+(r.sku_master??"SKU")} checked={picked.includes(r.variant_id??"")} disabled={!eligible} onChange={e=>updatePicked(r,e.target.checked)}/><span className="min-w-0"><span className="block break-all font-semibold">{r.sku_master||"SKU belum tersedia"}</span><span className={"mt-1 block text-xs "+riskTone(r)}>{quickLabel[quickCategory(r)]}{decisionSCD(r)!==null?" · "+coverText(r):""}</span></span></label><span className="shrink-0 text-sm font-bold text-teal-800">{quickCategory(r)==="review"?"Review":qtyText(planningQty(r.v4_net_need_before_moq))}</span></div>
 <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3"><div className="rounded-lg bg-slate-50 p-2.5"><p className="text-[11px] text-slate-500">Stok normal</p><p className="font-semibold">{qtyText(planningQty(r.v4_stock_normal_units))}</p></div><div className="rounded-lg bg-slate-50 p-2.5"><p className="text-[11px] text-slate-500">PO Final tercatat</p><p className="font-semibold">{qtyText(incoming)}</p><OpenPoDetails variant={r.variant_id} incoming={r.v4_incoming_po_final_units} index={linkedPo} state={linkedPoState}/></div><div className="col-span-2 rounded-lg bg-slate-50 p-2.5 sm:col-span-1"><p className="text-[11px] text-slate-500">Tanggal tiba</p><p className={"text-sm font-medium "+((incoming??0)>0&&quickUrgent(r)?"text-amber-800":"text-slate-600")}>{(incoming??0)>0?(quickUrgent(r)?"Cek ETA segera":"Cek PO Tracking"):"Tidak tercatat"}</p></div></div>{!eligible&&quickCategory(r)==="review"&&<p className="mt-2 text-xs text-amber-800">{tableReason(r)}</p>}</article>;})}</div>
 <div className="mt-4 rounded-xl border border-teal-200 bg-teal-50 p-4"><div className="flex items-baseline justify-between gap-3"><span className="text-sm font-semibold text-teal-900">Sisa usulan · {format(selected.length)} SKU</span><strong className="text-xl font-bold text-teal-800">{qtyText(selectedNeed)}</strong></div><p className="mt-1 text-xs text-teal-900">Sudah dikurangi incoming Final {qtyText(selectedIncoming)} yang tercatat. Belum tentu mencakup semua PO berjalan.</p></div>
 <div className="mt-4 space-y-2 text-sm"><label className="flex items-start gap-2"><input type="checkbox" checked={stockChecked} onChange={e=>setStockChecked(e.target.checked)} className="mt-1 h-4 w-4 shrink-0 accent-teal-700"/><span>Stok normal SKU terpilih sudah diperiksa.</span></label><label className="flex items-start gap-2"><input type="checkbox" checked={poChecked} onChange={e=>setPoChecked(e.target.checked)} className="mt-1 h-4 w-4 shrink-0 accent-teal-700"/><span>Seluruh PO berjalan dan ETA sudah dicocokkan; tidak ada PO yang belum tercatat untuk SKU terpilih.</span></label></div>
 <div className="mt-4 rounded-xl border border-teal-200 bg-white p-4"><p className="font-semibold text-teal-900">Pemeriksaan MOQ</p>{!selected.length&&<p className="mt-2 text-xs text-slate-600">Pilih SKU untuk melihat MOQ.</p>}{moq.map((m,i)=><div key={i} className="mt-2 flex flex-wrap justify-between gap-1 text-xs text-teal-900"><span>{m.scope} · {m.min===null?"Perlu konfirmasi":format(m.min)+" pcs minimum"}</span><strong>{m.note||m.min===null?"Perlu review":m.qty>=m.min?"Terpenuhi":"Kurang "+format(m.min-m.qty)+" pcs"}</strong></div>)}</div>
 {selected.some(r=>quickUrgent(r))&&<p className="mt-3 text-xs font-semibold leading-relaxed text-amber-900">Ada varian berisiko habis sebelum barang tiba. Cek kemungkinan percepatan vendor atau suplai alternatif.</p>}
 {selected.length>0&&!moqReady&&<p className="mt-2 text-xs text-amber-900">MOQ belum siap. Gunakan tabel lengkap atau tahap Usulan untuk validasi vendor atau cakupan MOQ; jumlah tidak dibulatkan otomatis.</p>}{!canTransfer&&<p className="mt-2 text-xs text-amber-900">Untuk meneruskan pilihan, gunakan parameter perencanaan standar 30 hari / 7 hari.</p>}
 <button type="button" disabled={!canSubmit} onClick={()=>{if(!canSubmit)return;if(!onTransfer(selected))setNotice("Pilihan belum dapat diteruskan. Perbarui data atau buka tahap Usulan secara manual.");}} className="pp-hit mt-4 w-full rounded-xl bg-teal-700 px-4 py-3 text-sm font-semibold text-white disabled:opacity-40">Lanjut ke Usulan →</button>{notice&&<p className="mt-2 text-xs text-slate-600" role="status">{notice}</p>}<p className="mt-2 text-xs leading-relaxed text-slate-500">Pilihan diteruskan ke tahap Usulan. Untuk meneruskan, kedua pemeriksaan harus dicentang dan MOQ terpenuhi. Belum membuat PO, belum persetujuan dan tidak mengubah stok.</p></section>:null}
 <details className="rounded-xl border border-slate-200 bg-white p-3 text-xs text-slate-600"><summary className="cursor-pointer font-semibold text-teal-800">Pengaturan lanjutan</summary><div className="mt-2 flex flex-wrap gap-2"><Link className="rounded-lg border border-slate-200 bg-white px-3 py-2 font-medium" href="/production-planning/vendors/">Kelola Vendor</Link><button type="button" onClick={onTechnical} className="rounded-lg border border-slate-200 bg-white px-3 py-2 font-medium">Tampilan detail</button></div></details>
 </div></main>;
}

function OpenPoDetails({variant,incoming,index,state}:{variant:string|undefined;incoming:unknown;index:OpenPoIndex|null;state:"loading"|"ready"|"error"}){
 const expected=poQty(incoming),items=index&&variant?index.byVariant.get(variant)??[]:[],total=items.reduce((n,r)=>n+r.remaining,0);
 if(expected===0&&items.length===0&&state==="ready"&&!!index&&!!variant&&!index.invalidVariants.has(variant))return null;
 if(expected===null&&!items.length)return <small className="prod-po-link-status">PO belum dapat dinilai</small>;
 if(state!=="ready"||!index)return <small className="prod-po-link-status">{state==="error"?"Rincian PO tidak tersedia":"Memuat rincian PO…"}</small>;
 const consistent=!!variant&&!index.invalidVariants.has(variant)&&expected!==null&&expected===total;
 if(!items.length)return <small className="prod-po-link-warning">{consistent?"Tidak ada PO Final tersisa":"Rincian PO belum cocok; perbarui data"}</small>;
 return <details className="prod-po-link"><summary>{new Set(items.map(x=>x.poId)).size} PO · {format(total)} pcs</summary>
 <div className="prod-po-link-list">{!consistent&&<p className="prod-po-link-warning">Jumlah rincian berbeda dari incoming engine. Perbarui data; angka engine tidak diubah.</p>}
 {!index.complete&&<p className="prod-po-link-warning">Sebagian ETA belum tersedia.</p>}
 {items.map(x=><div key={x.id}><a href={"/production-planning/orders/?trackingPo="+encodeURIComponent(x.number)+"#r10-tracking"}>{x.number} · {format(x.remaining)} pcs →</a><p>{x.vendor}</p><p>{x.priority?x.priority.key+" · "+x.priority.label:"Prioritas belum tersedia"}</p><p>ETA awal: {x.eta.baseline??"Belum diketahui"} {x.eta.source==="vendor"?"(median vendor)":x.eta.source==="product"?"(lead time produk)":""}</p></div>)}</div></details>
}
export default function SmartPlanningV4Page() {
  const [quickMode,setQuickMode]=useState(true);
  const [r10Freeze,setR10Freeze]=useState(true);

  const [rows, setRows] = useState<PlanningRow[]>([]);
  const [workspacePicked,setWorkspacePicked] = useState<string[]>([]);
  const [workspaceSnapshot,setWorkspaceSnapshot] = useState<{actor:string;lead:number;review:number}|null>(null);
  const [workspaceNotice,setWorkspaceNotice] = useState("");
  const [workspaceOnly,setWorkspaceOnly] = useState(false);
  const [busy, setBusy] = useState(false);
  const [complete, setComplete] = useState(false);
  const [linkedPo,setLinkedPo]=useState<OpenPoIndex|null>(null);
  const [linkedPoState,setLinkedPoState]=useState<"loading"|"ready"|"error">("loading");
  useEffect(()=>{let active=true;setLinkedPo(null);setLinkedPoState("loading");if(complete)void readActivePo(createClient()).then(result=>{if(active){setLinkedPo(result);setLinkedPoState("ready");}}).catch(()=>{if(active)setLinkedPoState("error");});return()=>{active=false;};},[complete]);
  const [progress, setProgress] = useState("");
  const [error, setError] = useState("");
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState("NEED");
  const [tablePage, setTablePage] = useState(1);
  const [tablePageSize, setTablePageSize] = useState(25);
  const [leadTime, setLeadTime] = useState(30);
  const [reviewDays, setReviewDays] = useState(7);

  const requestInFlight = useRef(false);
  const autoStarted = useRef(false);
  const runSimulation = useCallback(async () => {
    if (busy || requestInFlight.current) return;

    if (
      !Number.isInteger(leadTime) ||
      leadTime < 1 ||
      leadTime > 365 ||
      !Number.isInteger(reviewDays) ||
      reviewDays < 1 ||
      reviewDays > 90
    ) {
      setError("Parameter lead time atau review tidak valid.");
      return;
    }

    const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const key =
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||
      process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;

    if (!url || !key) {
      setError("Konfigurasi public Supabase belum ditemukan.");
      return;
    }

    requestInFlight.current = true;
    setBusy(true);
    setComplete(false);
    setWorkspacePicked([]); setWorkspaceSnapshot(null); setWorkspaceNotice(""); setWorkspaceOnly(false);
    setRows([]);
    setTablePage(1);
    setError("");
    setProgress("Memulai pembacaan data V4...");

    try {
      const client = createClient();

      // Gunakan sesi login WMS yang sudah aktif.
      const { data: authData, error: authError } =
        await client.auth.getUser();

      if (authError || !authData.user) {
        throw new Error(
          "Sesi login WMS tidak aktif. Login kembali, lalu perbarui rekomendasi."
        );
      }
      const collected: PlanningRow[] = [];
      const seen = new Set<string>();
      const pageSize = 100;
      let finished = false;

      for (let page = 0; page < 100; page++) {
        const offset = page * pageSize;

        const { data, error: rpcError } = await client.rpc(
          "get_fashion_production_preview_v4",
          {
            p_lead_time_days: leadTime,
            p_review_days: reviewDays,
            p_limit: pageSize,
            p_offset: offset,
          }
        );

        if (rpcError) throw new Error(rpcError.message);

        if (!Array.isArray(data)) {
          throw new Error("Format response V4 tidak sesuai.");
        }

        const chunk = data as PlanningRow[];

        if (chunk.length === 0) {
          finished = true;
          break;
        }

        for (let i = 0; i < chunk.length; i++) {
          const item = chunk[i];
          const key = String(
            item.variant_id || item.sku_master || `row-${offset + i}`
          );

          if (collected.length && demandSourceKey(item)!==demandSourceKey(collected[0])) {
            throw new Error("Sumber atau tanggal forecast berubah saat membaca data. Perbarui rekomendasi.");
          }
          if (seen.has(key)) {
            throw new Error(
              `SKU duplikat pada pagination: ${key}. Data belum lengkap.`
            );
          }

          seen.add(key);
          collected.push(item);
        }

        setRows([...collected]);
        setProgress(`${collected.length} SKU berhasil dibaca...`);

        if (chunk.length < pageSize) {
          finished = true;
          break;
        }
      }

      if (!finished) {
        throw new Error(
          "Batas pengambilan tercapai. Periksa pagination sebelum memakai hasil."
        );
      }

      setWorkspaceSnapshot({actor:authData.user.id,lead:leadTime,review:reviewDays});
      setComplete(true);
      setProgress(
        `${collected.length} SKU selesai diproses. Rekomendasi produksi, bukan PO.`
      );
    } catch (e) {
      setError(
        e instanceof Error ? e.message : "Gagal mengambil data V4."
      );
      setProgress("Data belum lengkap. Jangan digunakan untuk membuat PO.");
    } finally {
      requestInFlight.current = false;
      setBusy(false);
    }
  }, [busy, leadTime, reviewDays]);

  useEffect(() => {
    if (autoStarted.current) return;
    const timer = window.setTimeout(() => {
      autoStarted.current = true;
      void runSimulation();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [runSimulation]);

  const summary = useMemo(() => ({
    need: rows.filter(r => planningStatus(r) === "NEED").length,
    review: rows.filter(r => planningStatus(r) === "REVIEW").length,
    incoming: rows.filter(r => planningStatus(r) === "INCOMING").length,
    noNeed: rows.filter(r => planningStatus(r) === "NO_NEED").length,
  }), [rows]);

  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    const rank = { NEED: 0, REVIEW: 1, INCOMING: 2, NO_NEED: 3 };
    return rows.filter(r => (!q || (skuCodeContains(r.sku_master,q)||[r.sku_master, r.product_name, r.vendor_name].some(v => String(v || "").toLowerCase().includes(q)))) && (filter === "ALL" || planningStatus(r) === filter)).sort((a,b) => {
      const status = rank[planningStatus(a)] - rank[planningStatus(b)];
      if (status) return status;
      if (planningStatus(a) === "NEED") {
        const zero = Number(planningQty(b.v4_stock_normal_units) === 0) - Number(planningQty(a.v4_stock_normal_units) === 0);
        if (zero) return zero;
        const difference = numberValue(b.v4_net_need_before_moq) - numberValue(a.v4_net_need_before_moq);
        if (difference) return difference;
      }
      return String(a.sku_master || "").localeCompare(String(b.sku_master || ""));
    });
  }, [rows, search, filter]);

  const workspaceChoices = useMemo(() => rows.filter(r=>planningStatus(r)==="NEED" && typeof r.variant_id==="string" && workspacePicked.includes(r.variant_id)),[rows,workspacePicked]);
  const workspaceCanTransfer = complete && !busy && !error && workspaceSnapshot?.lead===30 && workspaceSnapshot?.review===7 && leadTime===30 && reviewDays===7;
  const workspaceTotal = workspaceChoices.reduce((sum,r)=>sum+(planningQty(r.v4_net_need_before_moq)??0),0);
  const workspaceToggle = (variants:PlanningRow[],checked:boolean) => {
    const ids=variants.filter(r=>planningStatus(r)==="NEED"&&typeof r.variant_id==="string").map(r=>r.variant_id as string);
    setWorkspaceNotice("");
    setWorkspacePicked(old=>checked?Array.from(new Set([...old,...ids])):old.filter(id=>!ids.includes(id)));
  };
  const transferRows = (selection:PlanningRow[], expectedCount:number) => {
    if(!workspaceCanTransfer || !workspaceSnapshot || !selection.length || selection.length!==expectedCount || selection.some(r=>planningStatus(r)!=="NEED"||!r.variant_id||!rows.includes(r)) || new Set(selection.map(r=>r.variant_id)).size!==selection.length)return false;
    try {
      const payload={version:1,actor:workspaceSnapshot.actor,at:Date.now(),lead:30,review:7,lines:selection.map(r=>({id:r.variant_id,sku:r.sku_master,vendor:r.vendor_name,qty:planningQty(r.v4_net_need_before_moq),stock:planningQty(r.v4_stock_normal_units),incoming:planningQty(r.v4_incoming_po_final_units)}))};
      window.sessionStorage.setItem("hiprima.planning.v68.shortlist.v1",JSON.stringify(payload));
      window.location.assign("/production-planning/v4/review/?from=workspace");
      return true;
    }catch{setWorkspaceNotice("Pilihan belum dapat diteruskan. Coba lagi atau buka Draft Review secara manual.");return false;}
  };
  const workspaceTransfer = () => transferRows(workspaceChoices,workspacePicked.length);
  const [tableVendor,setTableVendor]=useState("");
  const [tableZero,setTableZero]=useState(false);
  const [tableSort,setTableSort]=useState<TableSortKey>("priority");
  const [tableDesc,setTableDesc]=useState(false);
  const [decisionView,setDecisionView]=useState<"full"|"focus">("focus");
  const [quickScope,setQuickScope]=useState<"all"|"abcA"|"abcB"|"abcC"|"incoming">("all");
  const [showMoq,setShowMoq]=useState(false);
  const [salesPeriod,setSalesPeriod]=useState<"all"|"s7"|"s30"|"s90">("s90");
  const [decisionRiskFilter,setDecisionRiskFilter]=useState("");
  const [decisionLifeFilter,setDecisionLifeFilter]=useState("");
  const decisionLifecycles=useMemo(()=>Array.from(new Set(rows.map(r=>tableText(decisionFields(r).vendor_lifecycle_status)).filter(Boolean))).sort(),[rows]);
  const tableVendors=useMemo(()=>Array.from(new Set(rows.map(r=>tableText(r.vendor_name)).filter(Boolean))).sort((a,b)=>a.localeCompare(b,"id")),[rows]);
  const flatRows=useMemo(()=>tableRows(visible.filter(r=>(quickScope==="all"||(quickScope==="abcA"&&decisionFields(r).abc_class==="A")||(quickScope==="abcB"&&decisionFields(r).abc_class==="B")||(quickScope==="abcC"&&decisionFields(r).abc_class==="C")||(quickScope==="incoming"&&(planningQty(r.v4_incoming_po_final_units)??0)>0))&&(!decisionRiskFilter||decisionRisk(r)===decisionRiskFilter)&&(!decisionLifeFilter||tableText(decisionFields(r).vendor_lifecycle_status)===decisionLifeFilter)),tableVendor,tableZero,workspaceOnly,workspacePicked,tableSort,tableDesc),[visible,tableVendor,tableZero,workspaceOnly,workspacePicked,tableSort,tableDesc,decisionRiskFilter,decisionLifeFilter,quickScope]);
  const moqGroups=useMemo(()=>selectionMoq(workspaceChoices,rows),[workspaceChoices,rows]);
  const totalPages=Math.max(1,Math.ceil(flatRows.length/tablePageSize));
  const activePage=Math.min(tablePage,totalPages);
  const startIndex=(activePage-1)*tablePageSize;
  const pageRows=flatRows.slice(startIndex,startIndex+tablePageSize);
  const pageEligible=pageRows.filter(r=>planningStatus(r)==="NEED");
  const pagePicked=pageEligible.filter(r=>workspacePicked.includes(r.variant_id||"")).length;
  const syncSortColumn=(key:TableSortKey)=>{if(key==="s7"||key==="s30"||key==="s90")setSalesPeriod(old=>old==="all"?old:key);if(["abc","lead","safety","trend7","vendor","target","lifecycle"].includes(key))setDecisionView("full");};
  const sortTable=(key:TableSortKey)=>{syncSortColumn(key);setTableDesc(tableSort===key?!tableDesc:["need","target","incoming","s7","s30","s90","ads","forecast","trend90","trend7","safety","riskqty"].includes(key));setTableSort(key);setTablePage(1);};
  const resetTable=()=>{setSalesPeriod("s90");setQuickScope("all");setDecisionRiskFilter("");setDecisionLifeFilter("");setTableVendor("");setTableZero(false);setTableSort("priority");setTableDesc(false);setSearch("");setFilter("ALL");setWorkspaceOnly(false);setTablePage(1);};
  const r7Columns=([{label:"",key:null,width:"w-[36px]",hint:"Pilihan"},{label:"Produk / SKU",key:"product",width:"w-[205px]",hint:"Nama produk dan SKU"},{label:"Vendor",key:"vendor",width:"w-[115px]",hint:"Vendor produksi",detail:true},{label:"Jual 7 hari",key:"s7",width:"w-[74px]",hint:"Demand 7 hari dari sumber forecast"},{label:"Jual 30 hari",key:"s30",width:"w-[80px]",hint:"Demand 30 hari dari sumber forecast"},{label:"Jual 90 hari",key:"s90",width:"w-[80px]",hint:"Demand 90 hari dari sumber forecast"},{label:"Tren 30/90 hari",key:"trend90",width:"w-[92px]",hint:"Perubahan ADS 30D terhadap ADS 90D"},{label:"Tren 7/30 hari",key:"trend7",width:"w-[92px]",hint:"Perubahan ADS 7D terhadap ADS 30D; label tren engine",detail:true},{label:"ABC",key:"abc",width:"w-[50px]",hint:"Kelas ABC engine",detail:true},{label:"ADS 90D",key:"ads",width:"w-[76px]",hint:"Rata-rata = penjualan 90 hari ÷ 90"},{label:"Proyeksi ADS",key:"forecast",width:"w-[94px]",hint:"Forecast harian engine: bobot 30/50/20 pada ADS 7/30/90"},{label:"Stok",key:"stock",width:"w-[66px]",hint:"Saldo normal tercatat; belum resmi pada PREPARATION"},{label:"Stok dalam perjalanan",key:"incoming",width:"w-[76px]",hint:"Sisa PO Final"},{label:"SCD",key:"scd",width:"w-[66px]",hint:"Stock Cover Days = Stock / Forecast ADS; tanpa Incoming"},{label:"Waktu tunggu vendor",key:"vendorlt",width:"w-[76px]",hint:"Lead time vendor dari master terverifikasi"},{label:"Waktu tunggu efektif",key:"lead",width:"w-[77px]",hint:"effective_lead_time_days dari engine, bukan SCD",detail:true},{label:"Stok pengaman",key:"safety",width:"w-[64px]",hint:"Safety days dari engine",detail:true},{label:"Target",key:"target",width:"w-[66px]",hint:"Target stock engine",detail:true},{label:"Qty berisiko",key:"riskqty",width:"w-[78px]",hint:"Potensi kekurangan unit selama LT tanpa Incoming; bukan PO atau lost sales"},{label:"Kebutuhan bersih",key:"need",width:"w-[85px]",hint:"Kebutuhan sebelum MOQ; bukan jumlah PO"},{label:"MOQ",key:"moq",width:"w-[83px]",hint:"Minimum vendor per cakupan produk/warna"},{label:"Siklus produk",key:"lifecycle",width:"w-[95px]",hint:"Lifecycle vendor terverifikasi",detail:true},{label:"Prioritas",key:"risk",width:"w-[120px]",hint:"Indikasi risiko dari SCD vs LT vendor; bukan persetujuan resmi"},{label:"Alasan / Status",key:"status",width:"w-[230px]",hint:"Alasan dan status engine"}] as {label:string;key:TableSortKey|null;width:string;hint:string;detail?:boolean}[]).filter(c=>(decisionView==="full"||!c.detail)&&(!["s7","s30","s90"].includes(c.key||"")||salesPeriod==="all"||c.key===salesPeriod));
  const r7Width=r7Columns.reduce((sum,c)=>sum+Number(c.width.match(/\d+/)?.[0]??80),0);
  const r7Groups=r7Columns.reduce<{label:string;count:number}[]>((groups,c)=>{const k=c.key||"";const label=!k||k==="product"?"PRODUK":k==="vendor"?"VENDOR":["s7","s30","s90","trend90","trend7","abc","ads","forecast"].includes(k)?"DEMAND":["stock","incoming","scd"].includes(k)?"STOCK":["lifecycle","risk","status"].includes(k)?"KEPUTUSAN":"PRODUCTION";const last=groups[groups.length-1];if(last?.label===label)last.count++;else groups.push({label,count:1});return groups;},[]);


  if(quickMode)return <QuickProductionView rows={rows} busy={busy} complete={complete} error={error} progress={progress} refresh={runSimulation} canTransfer={!!workspaceCanTransfer} linkedPo={linkedPo} linkedPoState={linkedPoState} onTechnical={()=>setQuickMode(false)} onTransfer={selection=>transferRows(selection,selection.length)}/>;
  return (
    <main data-wms-module="production" className="min-w-0 w-full max-w-full overflow-x-hidden px-4 py-6 md:px-8">
      <div className="mx-auto flex max-w-[1600px] min-w-0 flex-col gap-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <button type="button" onClick={()=>setQuickMode(true)} className="mb-2 min-h-11 rounded-lg border border-teal-200 bg-teal-50 px-3 py-2 text-sm font-semibold text-teal-900">← Tampilan ringkas</button>
            <p className="text-sm font-medium text-slate-500">
              PERENCANAAN PRODUKSI · TAHAP 1
            </p>
            <h1 data-wms-page-title="" className="mt-1 text-2xl font-bold text-slate-900 md:text-3xl">
              Prioritas Produksi · tabel lengkap
            </h1>
            <p className="mt-2 text-sm text-slate-600">
              Perhitungan stok normal, incoming PO Final dan kebutuhan produksi bersih.
            </p>
          </div>
        </div>
        <ProductionFlowNav active="prioritas"/>

        <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
          <strong>PERENCANAAN — BELUM PERSETUJUAN ATAU PO.</strong>{" "}
          Perhitungan stok dan kebutuhan ini hanya untuk referensi. Keputusan operasional
          dilakukan melalui Usulan &amp; Persetujuan; perhitungan ini tidak mengubah stok
          maupun PO.
        </div>

        {complete&&!busy&&!error&&<div className="rounded-xl border border-teal-200 bg-teal-50 px-4 py-3 text-sm leading-relaxed text-slate-700"><DemandSourceNote rows={rows}/></div>}
        <section data-wms-planning="v68-staff-first-r71" className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div><h2 className="text-lg font-bold text-slate-900">Fokus pekerjaan hari ini</h2><p className="mt-1 text-sm text-slate-600">Mulai dari produk yang perlu ditinjau. Klik kategori untuk menyaring. Jika fase PREPARATION, saldo belum resmi.</p></div>
            <button type="button" onClick={runSimulation} disabled={busy} className="min-h-11 rounded-xl bg-teal-700 px-5 py-2.5 text-sm font-semibold text-white disabled:opacity-50">{busy ? "Membaca data..." : "Perbarui rekomendasi"}</button>
          </div>
          <details className="mt-3 rounded-xl border border-slate-200 p-3 text-sm">
            <summary className="cursor-pointer font-medium text-slate-700">Parameter perencanaan · {leadTime} hari produksi / {reviewDays} hari review</summary>
            <div className="mt-3 flex flex-wrap gap-3">
              <label className="flex flex-col gap-1">Waktu produksi cadangan (hari)<input type="number" min={1} max={365} value={leadTime} disabled={busy} onChange={e=>{setLeadTime(Number(e.target.value));setComplete(false);setWorkspacePicked([]); setWorkspaceSnapshot(null); setWorkspaceNotice(""); setWorkspaceOnly(false);setRows([]);setTablePage(1);setProgress("Parameter berubah. Perbarui rekomendasi.");setError("");}} className="w-36 rounded-lg border border-slate-300 p-2"/></label>
              <label className="flex flex-col gap-1">Siklus review (hari)<input type="number" min={1} max={90} value={reviewDays} disabled={busy} onChange={e=>{setReviewDays(Number(e.target.value));setComplete(false);setWorkspacePicked([]); setWorkspaceSnapshot(null); setWorkspaceNotice(""); setWorkspaceOnly(false);setRows([]);setTablePage(1);setProgress("Parameter berubah. Perbarui rekomendasi.");setError("");}} className="w-36 rounded-lg border border-slate-300 p-2"/></label>
            </div><p className="mt-2 text-xs text-slate-500">Hanya untuk perhitungan ini. Tidak mengubah parameter master.</p>
          </details>
          {progress && <p role="status" className="mt-3 text-sm text-slate-600">{progress}</p>}
          {error && <p role="alert" className="mt-3 rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800">{error}</p>}
        </section>
        {complete && !error ? <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          {([{key:"NEED",label:"Perlu ditinjau",value:summary.need},{key:"REVIEW",label:"Perlu pemeriksaan",value:summary.review},{key:"INCOMING",label:"Ada pesanan masuk",value:summary.incoming},{key:"NO_NEED",label:"Belum perlu tambahan",value:summary.noNeed}]).map(item=><button key={item.key} type="button" aria-pressed={filter===item.key} onClick={()=>{setFilter(filter===item.key?"ALL":item.key);setTablePage(1);}} className={"min-w-0 rounded-2xl border bg-white p-4 text-left shadow-sm "+(filter===item.key?"border-teal-600 ring-2 ring-teal-100":"border-slate-200")}><p className="text-xs font-medium text-slate-600">{item.label}</p><p className="mt-1 text-2xl font-bold text-slate-900">{format(item.value)} <span className="text-xs font-normal text-slate-500">SKU</span></p></button>)}
        </div>:<p className="rounded-xl border border-slate-200 bg-slate-50 p-4 text-sm text-slate-600">{busy?"Menyiapkan rekomendasi lengkap...":"Rekomendasi belum tersedia. Perbarui data untuk mulai."}</p>}
        <div className="min-w-0 rounded-2xl border border-slate-200 bg-white shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 p-4">
            <div><h2 className="font-bold text-slate-900">Daftar rekomendasi</h2><p className="text-xs text-slate-500">{complete && !error ? format(flatRows.length)+" SKU sesuai filter" : "Menunggu hasil lengkap"} · Satu baris per SKU · kebutuhan sebelum MOQ.</p></div>
            <div className="flex min-w-0 flex-wrap gap-2"><WmsSearchField type="search" aria-label="Cari produk atau SKU" value={search} onChange={e=>{setSearch(e.target.value);setTablePage(1);}} placeholder="Cari produk, SKU, vendor" className="min-w-0 max-w-full rounded-xl border border-slate-300 px-3 py-2 text-sm" onClear={()=>{setSearch("");setTablePage(1);}}/><select aria-label="Filter rekomendasi" value={filter} onChange={e=>{setFilter(e.target.value);setTablePage(1);}} className="max-w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"><option value="ALL">Semua</option><option value="NEED">Perlu ditinjau</option><option value="REVIEW">Perlu pemeriksaan</option><option value="INCOMING">Ada pesanan masuk</option><option value="NO_NEED">Belum perlu tambahan</option></select></div>
          </div>
          <details className="border-b border-slate-200 bg-white px-4 py-3"><summary className="inline-flex cursor-pointer select-none items-center gap-2 rounded-lg border border-teal-200 bg-teal-50 px-3 py-2 text-sm font-semibold text-teal-800">Panduan perhitungan PO <span aria-hidden="true">▾</span></summary><div className="mt-4 space-y-4 text-sm leading-relaxed text-slate-700"><p className="text-slate-600">Panduan untuk staf: baca permintaan, cek stok, lalu siapkan Draft Review. Angka rekomendasi bukan PO final. Semua qty dalam pcs; waktu dalam hari.</p><div className="grid gap-3 lg:grid-cols-2"><section className="rounded-xl border border-slate-200 p-4"><h3 className="font-semibold text-teal-800">1. Sales &amp; tren</h3><p>Sales 7D/30D/90D adalah unit permintaan dari sumber forecast yang tertera di atas. ADS 90D = Sales 90D ÷ 90. Trend 30/90 membandingkan ADS 30D dengan ADS 90D; Trend 7/30 membandingkan ADS 7D dengan ADS 30D. Persentase = (ADS pendek ÷ ADS panjang − 1) × 100%. Jika baseline nol, hasil tidak dapat dihitung.</p><p className="mt-2 text-xs text-slate-500">Periode tampilan tidak mengubah forecast. Trend engine: naik jika ADS 7D &gt; 130% ADS 30D, turun jika &lt; 70%, selain itu stabil; jika Sales 30D nol, tanpa sales baru.</p></section><section className="rounded-xl border border-slate-200 p-4"><h3 className="font-semibold text-teal-800">2. Forecast ADS</h3><p className="my-2 rounded-lg bg-slate-50 p-2 font-medium">30% × ADS 7D + 50% × ADS 30D + 20% × ADS 90D</p><p>Ini formula engine yang digunakan untuk menghitung target. ADS 90D adalah baseline historis, bukan pengganti Forecast ADS. Perhatikan promo, barang baru, dan periode stok kosong yang dapat membuat penjualan historis kurang representatif.</p></section><section className="rounded-xl border border-slate-200 p-4"><h3 className="font-semibold text-teal-800">3. SCD &amp; waktu produksi</h3><p className="my-2 rounded-lg bg-slate-50 p-2 font-medium">SCD = Stock normal tercatat ÷ Forecast ADS</p><p>LT vendor adalah lead time terverifikasi. LT efektif menggunakan LT vendor jika valid, atau lead time cadangan. SCD tidak memasukkan Incoming. Risk Qty = maks(0, pembulatan ke atas [Forecast ADS × LT vendor − Stock]); indikator risiko sebelum Incoming, bukan jumlah PO atau lost sales. Prioritas mengurutkan SKU layak berdasarkan Risk Qty terbesar; cek ETA jika ada pesanan masuk. Jika SCD lebih kecil dari LT vendor, ada potensi kekurangan; jika ada Incoming, cek ETA. Jika data tidak valid atau forecast nol, SCD tidak dihitung.</p></section><section className="rounded-xl border border-slate-200 p-4"><h3 className="font-semibold text-teal-800">4. Target Stock &amp; Net Need</h3><p className="my-2 rounded-lg bg-slate-50 p-2 font-medium">Target = pembulatan ke atas [Forecast ADS × (LT efektif + siklus review + safety days)]</p><p className="my-2 rounded-lg bg-slate-50 p-2 font-medium">Net Need = maks(0, pembulatan ke atas [Target − Stock − Incoming Final])</p><p>Safety days dari engine berdasarkan ABC dan tren. Parameter perencanaan saat ini: cadangan {leadTime} hari, review {reviewDays} hari. Incoming merupakan sisa PO Final, bukan draft; ETA tetap harus diperiksa.</p></section><section className="rounded-xl border border-slate-200 p-4"><h3 className="font-semibold text-teal-800">5. MOQ &amp; PO final</h3><p>MOQ per produk berlaku untuk total model; MOQ per warna berlaku untuk seluruh ukuran warna tersebut. Jangan menjumlahkan MOQ per SKU. By Request memerlukan konfirmasi vendor. Periksa lifecycle, vendor, jumlah dan kesiapan melalui Draft Review serta persetujuan resmi. Tidak ada pembulatan MOQ atau PO otomatis di halaman ini.</p></section><section className="rounded-xl border border-slate-200 p-4 lg:col-span-2"><h3 className="font-semibold text-teal-800">6. ABC &amp; Safety Days</h3><p className="mt-1">ABC mengelompokkan SKU berdasarkan kontribusi kumulatif unit terjual 30 hari, bukan omzet atau laba. A mencakup sekitar 80% pertama, B sekitar 15% berikutnya, C sisanya. Batas dapat terlewati oleh satu SKU. Safety Days adalah tambahan hari cadangan pada target stok, bukan lead time.</p><div className="mt-3 overflow-x-auto rounded-lg border border-slate-200"><table className="w-full text-left text-sm"><thead className="bg-slate-50 text-slate-700"><tr><th className="px-3 py-2">Kategori</th><th className="px-3 py-2 text-right">Tren naik</th><th className="px-3 py-2 text-right">Tren lain</th><th className="px-3 py-2">Tindakan</th></tr></thead><tbody>{[{label:"A · Produk utama",up:14,other:10,action:"Jaga ketersediaan"},{label:"B · Reguler",up:10,other:7,action:"Review kebutuhan rutin"},{label:"C · Selektif",up:7,other:3,action:"Hindari stok berlebih"}].map(row=><tr key={row.label} className="border-t border-slate-100"><td className="px-3 py-2 font-medium">{row.label}</td><td className="px-3 py-2 text-right tabular-nums">{row.up} hari</td><td className="px-3 py-2 text-right tabular-nums">{row.other} hari</td><td className="px-3 py-2">{row.action}</td></tr>)}</tbody></table></div><p className="mt-2 text-xs text-slate-600">Mulai dengan A dan Risk Qty, kemudian review B dan C. ABC A tidak berarti wajib PO. Periksa Net Need, Incoming, ETA, MOQ, lifecycle, dan kesiapan saldo. Produk C dengan permintaan meningkat juga perlu ditinjau. Filter ABC tidak mengubah formula engine.</p></section><section className="rounded-xl border border-teal-200 bg-teal-50/50 p-4"><h3 className="font-semibold text-teal-800">Contoh simulasi (bukan data aktual)</h3><p>Sales 7D = 70, 30D = 210, 90D = 450. ADS = 10, 7, 5; Forecast ADS = 7,5 pcs/hari. Stock 100, Incoming 0, LT 30, review 7, safety 14 (contoh ABC A, tren naik).</p><p className="mt-2 font-medium">SCD = 100 ÷ 7,5 = 13,3 hari.<br/>Target = ceil(7,5 × 51) = 383 pcs.<br/>Net Need = 383 − 100 − 0 = 283 pcs.</p><p className="mt-2">Tinjau risiko gap sekitar 16,7 hari, validasi MOQ, lalu ajukan melalui Draft Review.</p></section></div><p className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-amber-900">PREPARATION: saldo belum resmi. Pastikan data penjualan terbaru, saldo, mapping SKU dan ETA PO valid. Lihat tanggal sumber forecast di atas; cek Sales Analytics bila data perlu diperbarui. Panduan ini tidak mengizinkan transaksi atau PO otomatis.</p></div></details>
          {complete&&!error&&<div className="sticky top-0 z-10 flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-white p-3 shadow-sm"><div className="min-w-0"><p className="text-sm font-bold text-slate-900">{format(workspaceChoices.length)} SKU dipilih · {format(workspaceTotal)} pcs</p><p className="text-xs text-slate-500">Kebutuhan awal sebelum MOQ · {moqGroups.length} cakupan indikatif · belum draft</p></div><div className="flex flex-wrap items-center gap-2"><button type="button" aria-pressed={workspaceOnly} onClick={()=>{if(!workspaceOnly){setQuickScope("all");setSearch("");setFilter("ALL");setTableVendor("");setTableZero(false);setDecisionRiskFilter("");setDecisionLifeFilter("");}setWorkspaceOnly(x=>!x);setTablePage(1);}} className="rounded-lg border border-slate-300 px-3 py-2 text-sm">{workspaceOnly?"Tampilkan semua sesuai filter":"Lihat pilihan"}</button><button type="button" disabled={!workspaceChoices.length} aria-expanded={showMoq&&workspaceChoices.length>0} onClick={()=>setShowMoq(v=>!v)} className="rounded-lg border border-slate-300 px-3 py-2 text-sm">{showMoq?"Tutup ringkasan":"Ringkasan & MOQ"}</button><button type="button" disabled={!workspaceChoices.length} onClick={()=>{setShowMoq(false);setWorkspacePicked([]);setWorkspaceOnly(false);setTablePage(1);setWorkspaceNotice("");}} className="rounded-lg px-3 py-2 text-sm text-slate-600 disabled:opacity-40">Kosongkan</button><button type="button" disabled={!workspaceCanTransfer||!workspaceChoices.length} onClick={workspaceTransfer} className="rounded-xl bg-teal-700 px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-40">Lanjut ke Draft Produksi →</button></div>{!workspaceCanTransfer&&<p className="basis-full text-xs text-amber-800">Untuk meneruskan pilihan, gunakan parameter standar 30/7 hari dan perbarui rekomendasi.</p>}{workspaceNotice&&<p role="alert" className="basis-full text-sm text-red-700">{workspaceNotice}</p>}</div>}
          {complete&&!error&&showMoq&&workspaceChoices.length>0&&<section className="border-b border-slate-200 bg-slate-50 px-4 py-3"><h3 className="text-sm font-semibold text-slate-900">Ringkasan pilihan · indikasi MOQ</h3><p className="mb-2 text-xs text-slate-600">Subtotal SKU terpilih berdasarkan kode produk, nama vendor dan warna jika berlaku. Bukan validasi MOQ resmi; konfirmasi vendor/parameter di Draft Produksi. Tidak menambah qty otomatis.</p><div className="max-h-[32vh] overflow-auto rounded-lg border border-slate-200 bg-white"><table className="w-full text-left text-xs"><thead className="sticky top-0 bg-slate-100"><tr>{["Produk / Vendor","Cakupan","SKU","Net Need","MOQ","Indikasi"].map(v=><th key={v} className="px-3 py-2">{v}</th>)}</tr></thead><tbody>{moqGroups.map((g,i)=><tr key={i} className="border-t border-slate-100"><td className="px-3 py-2"><strong>{g.label}</strong><span className="block text-slate-500">{g.vendor}</span></td><td className="px-3 py-2">{g.scope}</td><td className="px-3 py-2 tabular-nums">{g.count}</td><td className="px-3 py-2 tabular-nums font-semibold">{format(g.qty)}</td><td className="px-3 py-2 tabular-nums">{g.min===null?"—":format(g.min)}</td><td className="px-3 py-2 text-slate-700">{g.note||(g.min===null?"Perlu konfirmasi":g.qty>=g.min?"Subtotal mencapai minimum":"Kurang "+format(g.min-g.qty)+" pcs")}</td></tr>)}</tbody></table></div></section>}
          {complete && !error ? <div data-planning-flat="true">
  <div className="flex flex-wrap items-center gap-1.5 border-b border-slate-200 px-4 py-2 text-xs"><span className="mr-1 font-medium text-slate-500">Fokus:</span>{[{key:"priority",label:"Prioritas",status:"NEED"},{key:"abcA",label:"A · Produk utama",status:"NEED"},{key:"abcB",label:"B · Reguler",status:"NEED"},{key:"abcC",label:"C · Selektif",status:"NEED"},{key:"incoming",label:"Cek stok masuk",status:"ALL"},{key:"review",label:"Periksa data",status:"REVIEW"},{key:"selected",label:"Pilihan saya",status:"ALL"}].map(task=><button type="button" key={task.key} onClick={()=>{resetTable();setFilter(task.status);if(task.key==="abcA")setQuickScope("abcA");if(task.key==="abcB")setQuickScope("abcB");if(task.key==="abcC")setQuickScope("abcC");if(task.key==="incoming")setQuickScope("incoming");if(task.key==="selected")setWorkspaceOnly(true);}} className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-medium text-slate-700 hover:border-teal-400 hover:bg-teal-50">{task.label}</button>)}{quickScope!=="all"&&<button type="button" onClick={()=>{setQuickScope("all");setTablePage(1);}} className="rounded-md bg-teal-50 px-2 py-1 text-teal-800">{quickScope==="abcA"?"A · Produk utama":quickScope==="abcB"?"B · Reguler":quickScope==="abcC"?"C · Selektif":"Incoming > 0"} ×</button>}<a href="/sales-analytics/" className="ml-auto text-xs text-teal-800 underline underline-offset-2">Cek data penjualan terbaru</a></div>
  <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 bg-slate-50/70 px-4 py-2.5 text-xs">
    <select aria-label="Filter vendor" value={tableVendor} onChange={e=>{setTableVendor(e.target.value);setTablePage(1);}} className="max-w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm"><option value="">Semua vendor</option>{tableVendors.map(v=><option key={v} value={v}>{v}</option>)}</select>
    <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm"><input type="checkbox" checked={tableZero} onChange={e=>{setTableZero(e.target.checked);setTablePage(1);}} className="h-4 w-4 accent-teal-700"/> Saldo tercatat nol</label>
    <label className="flex items-center gap-1 text-slate-600">Sales <select aria-label="Periode penjualan" value={salesPeriod} onChange={e=>{const p=e.target.value as typeof salesPeriod;setSalesPeriod(p);if(p!=="all"&&["s7","s30","s90"].includes(tableSort)){setTableSort(p);}setTablePage(1);}} className="rounded-lg border border-slate-200 bg-white px-2 py-2 text-sm"><option value="all">Semua</option><option value="s7">7D</option><option value="s30">30D</option><option value="s90">90D</option></select></label><select aria-label="Urutkan tabel" value={tableSort} onChange={e=>{const k=e.target.value as TableSortKey;syncSortColumn(k);setTableSort(k);setTableDesc(["need","target","incoming","s7","s30","s90","ads","forecast","trend90","trend7","safety","riskqty"].includes(k));setTablePage(1);}} className="max-w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm"><option value="priority">Prioritas (Risk Qty)</option><option value="riskqty">Qty berisiko</option><option value="product">Nama produk</option><option value="sku">SKU</option><option value="vendor">Vendor</option><option value="need">Kebutuhan</option><option value="stock">Stok</option><option value="incoming">PO masuk</option><option value="target">Target</option><option value="s7">Jual 7 hari</option><option value="s30">Jual 30 hari</option><option value="s90">Jual 90 hari</option><option value="ads">ADS 90D</option><option value="scd">SCD</option><option value="vendorlt">Waktu tunggu vendor</option><option value="lead">Waktu tunggu efektif</option><option value="forecast">Proyeksi ADS</option><option value="trend90">Tren 30/90 hari</option><option value="trend7">Tren 7/30 hari</option><option value="safety">Safety days</option><option value="lifecycle">Siklus produk</option><option value="abc">ABC</option><option value="risk">Indikasi risiko</option><option value="moq">MOQ</option><option value="status">Status</option></select>
    <select aria-label="Filter indikasi SCD" value={decisionRiskFilter} onChange={e=>{setDecisionRiskFilter(e.target.value);setTablePage(1);}} className="rounded-lg border border-slate-200 bg-white px-2 py-2 text-sm"><option value="">Semua indikasi</option>{["Risiko kekurangan","Cek ETA PO","Cukup selama LT","Periksa data","Belum dinilai"].map(v=><option key={v}>{v}</option>)}</select><select aria-label="Filter siklus produk" value={decisionLifeFilter} onChange={e=>{setDecisionLifeFilter(e.target.value);setTablePage(1);}} className="rounded-lg border border-slate-200 bg-white px-2 py-2 text-sm"><option value="">Semua lifecycle</option>{decisionLifecycles.map(v=><option key={v}>{v}</option>)}</select><button type="button" onClick={resetTable} className="rounded-lg px-3 py-2 font-medium text-teal-800 hover:bg-teal-50"><WmsActionIcon name="reset"/>Reset filter</button>
    <label className="ml-auto flex items-center gap-2 text-slate-600">Kolom <select aria-label="Mode kolom" value={decisionView} onChange={e=>{const view=e.target.value==="focus"?"focus":"full";setDecisionView(view);if(view==="focus"&&["abc","lead","safety","trend7","vendor","target","lifecycle"].includes(tableSort)){setTableSort("priority");setTableDesc(false);}setTablePage(1);}} className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm"><option value="full">Lengkap</option><option value="focus">Fokus keputusan</option></select></label><span className="text-slate-500">{format(flatRows.length)} SKU</span>
  </div>
  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-4 py-2 text-xs text-slate-600">
    <label className="flex cursor-pointer items-center gap-2"><input aria-label="Pilih semua SKU layak pada halaman ini" type="checkbox" checked={pageEligible.length>0&&pagePicked===pageEligible.length} ref={el=>{if(el)el.indeterminate=pagePicked>0&&pagePicked<pageEligible.length;}} disabled={!workspaceCanTransfer||!pageEligible.length} onChange={e=>workspaceToggle(pageEligible,e.target.checked)} className="h-4 w-4 accent-teal-700"/> Pilih {pageEligible.length} SKU layak di halaman ini</label>
    <span>{pagePicked} dipilih di halaman ini · pilihan antarhalaman tetap tersimpan</span>
  </div>
  <div className="flex flex-wrap items-center justify-end gap-2 border-b border-slate-200 px-3 py-1.5 text-xs text-slate-600"><span className="mr-auto">Geser tabel mendatar untuk melihat semua kolom.</span><button type="button" aria-pressed={r10Freeze} onClick={()=>setR10Freeze(v=>!v)} className={"rounded-md border px-2 py-1.5 font-medium "+(r10Freeze?"border-teal-700 bg-teal-50 text-teal-800":"border-slate-200 bg-white text-slate-600")}>{r10Freeze?"Lepas kunci produk":"Kunci produk"}</button><button type="button" onClick={()=>document.getElementById("r10-plan-table")?.scrollTo({left:0})} className="rounded-md border border-slate-200 bg-white px-2 py-1.5 font-medium text-teal-800">Ke awal tabel</button></div>
<div id="r10-plan-table" key={activePage+":"+tablePageSize+":"+search+":"+filter+":"+tableVendor+":"+tableZero+":"+tableSort+":"+tableDesc+":"+workspaceOnly} tabIndex={0} aria-label="Tabel rekomendasi, dapat digeser" className="max-h-[65vh] max-w-full overflow-auto focus-visible:outline focus-visible:outline-2 focus-visible:outline-teal-700">
    <table className="table-fixed border-separate border-spacing-0 text-left text-[12px] leading-tight" style={{width:r7Width,minWidth:r7Width}}><colgroup>{r7Columns.map(c=><col key={c.label} style={{width:Number(c.width.match(/\d+/)?.[0]??80)}}/>)}</colgroup>
 <thead className="text-xs text-slate-700"><tr>{r7Groups.map((g,i)=><th key={g.label+String(i)} colSpan={g.count} scope="colgroup" style={{height:24}} className={"sticky top-0 border-b border-slate-200 px-2 text-center text-[10px] font-semibold tracking-wide whitespace-nowrap "+(i===0?(r10Freeze?"left-0 z-50 bg-slate-100 shadow-[1px_0_0_#cbd5e1]":"z-20 bg-slate-100"):g.label==="STOCK"?"z-20 bg-amber-50":g.label==="PRODUCTION"?"z-20 bg-teal-50":"z-20 bg-slate-100")}>{g.label}</th>)}</tr><tr>{r7Columns.map((col,i)=><th key={col.label} title={col.hint} scope="col" aria-sort={col.key===tableSort?(tableDesc?"descending":"ascending"):col.key?"none":undefined} className={"sticky top-[24px] border-b border-slate-200 px-2 py-2 font-semibold "+col.width+(["s7","s30","s90","trend90","trend7","abc","ads","forecast"].includes(col.key||"")?" bg-slate-100":["stock","incoming","scd"].includes(col.key||"")?" bg-amber-50":["vendorlt","lead","safety","target","riskqty","need","moq","risk"].includes(col.key||"")?" bg-teal-50":" bg-slate-100")+(r10Freeze&&i===0?" left-0 z-40":r10Freeze&&i===1?" left-[36px] z-40 shadow-[1px_0_0_#cbd5e1]":" z-10")+(["s7","s30","s90","ads","forecast","stock","incoming","scd","vendorlt","lead","target","need","moq","trend90","trend7","safety","riskqty"].includes(col.key||"")?" text-right":"")}>{col.key?<button type="button" onClick={()=>sortTable(col.key!)} className="inline-flex items-center gap-1 whitespace-nowrap hover:text-teal-800">{col.label}<span aria-hidden="true" className="text-[10px] text-slate-500">{tableSort===col.key?(tableDesc?"↓":"↑"):"↕"}</span></button>:<span className="sr-only">Pilihan</span>}</th>)}</tr></thead>
 <tbody>{pageRows.map((r,i)=>{
  const d=decisionFields(r),status=planningStatus(r),stock=planningQty(r.v4_stock_normal_units),picked=workspacePicked.includes(r.variant_id||""),eligible=status==="NEED",risk=decisionRisk(r);
  const num=(v:unknown)=>{const n=decisionNum(v);return n===null?"—":format(n)};
  const fixed=picked?"bg-teal-50":i%2?"bg-slate-50":"bg-white";const cell="border-b border-slate-100 px-2 py-1 align-middle tabular-nums";const numeric=cell+" text-right text-slate-700";const pct=(v:number|null)=>v===null?"—":(v>0?"+":"")+new Intl.NumberFormat("id-ID",{maximumFractionDigits:1}).format(v)+"%";const trend90=decisionTrendRatio(r,30,90),trend7=decisionTrendRatio(r,7,30),scd=decisionSCD(r),gap=decisionGap(r);
  return <tr key={r.variant_id||String(startIndex+i)} className={fixed} data-planning-row="true">
    <td className={cell+" w-[36px] "+(r10Freeze?"sticky left-0 z-[2] ":"")+fixed}>{eligible?<input type="checkbox" aria-label={"Pilih "+r.sku_master} checked={picked} disabled={!workspaceCanTransfer} onChange={e=>workspaceToggle([r],e.target.checked)} className="mt-1 h-4 w-4 accent-teal-700"/>:<span className="text-slate-400">—</span>}</td>
    <td className={cell+" w-[205px] "+(r10Freeze?"sticky left-[36px] z-[2] shadow-[1px_0_0_#cbd5e1] ":"")+fixed}><p className="break-words font-semibold text-slate-900">{r.product_name||"Produk belum teridentifikasi"}</p><p className="break-all text-xs text-slate-600">{r.sku_master||"SKU belum tersedia"}{decisionView==="focus"&&<span className="text-slate-500"> · {r.vendor_name||"Vendor —"}</span>}</p></td>
    {decisionView==="full"&&<td className={cell+" break-words text-xs text-slate-600"}>{r.vendor_name||"Belum tersedia"}</td>}
    {(salesPeriod==="all"||salesPeriod==="s7")&&<td className={numeric}>{num(d.sold_7)}</td>}{(salesPeriod==="all"||salesPeriod==="s30")&&<td className={numeric}>{num(d.sold_30)}</td>}{(salesPeriod==="all"||salesPeriod==="s90")&&<td className={numeric}>{num(d.sold_90)}</td>}
    <td className={numeric+(trend90!==null&&trend90>0?" text-teal-800":trend90!==null&&trend90<0?" text-amber-800":"")}>{pct(trend90)}</td>{decisionView==="full"&&<td className={numeric}>{pct(trend7)}<span className="block text-[11px] text-slate-500">{decisionTrend(r)}</span></td>}{decisionView==="full"&&<td className={cell}>{tableText(d.abc_class)||"—"}</td>}
    <td className={numeric}>{num(decisionADS(r))}</td><td className={numeric+" font-medium"}>{num(decisionForecast(r))}</td>
    <td className={numeric+(stock===0?" font-medium text-amber-800":"")}>{num(r.v4_stock_normal_units)}</td><td className={numeric}>{num(r.v4_incoming_po_final_units)}{complete&&<OpenPoDetails variant={r.variant_id} incoming={r.v4_incoming_po_final_units} index={linkedPo} state={linkedPoState}/>}</td>
    <td className={numeric+" font-medium "+(risk==="Risiko kekurangan"||risk==="Cek ETA PO"?"text-amber-800":"text-slate-700")}>{scd===null?"—":new Intl.NumberFormat("id-ID",{maximumFractionDigits:1}).format(scd)}</td>
    <td className={numeric}>{num(d.vendor_lead_time_days)}</td>{decisionView==="full"&&<td className={numeric}>{num(r.effective_lead_time_days)}<span className="block text-[10px] text-slate-500">{d.lead_time_source==="VERIFIED_VENDOR"?"Vendor":d.lead_time_source==="DEFAULT_ASSUMPTION"?"Cadangan":"—"}</span></td>}
    {decisionView==="full"&&<td className={numeric}>{num(d.safety_days)}</td>}{decisionView==="full"&&<td className={numeric}>{num(r.target_stock_position_units)}</td>}<td className={numeric+" text-amber-800 font-medium"}>{num(decisionRiskQty(r))}</td><td className={numeric+" font-semibold "+(status==="REVIEW"?"text-amber-800":"text-teal-800")}>{status==="REVIEW"?<>Periksa<span className="block text-xs font-normal">{num(r.v4_net_need_before_moq)}</span></>:num(r.v4_net_need_before_moq)}</td>
    <td className={numeric}>{num(r.vendor_moq_quantity)}<span className="block break-words text-[11px] text-slate-500">{tableMoq(r)}</span></td>{decisionView==="full"&&<td className={cell+" text-xs"}>{tableText(d.vendor_lifecycle_status)||"—"}</td>}
    <td className={cell+" text-xs font-medium "+(risk==="Risiko kekurangan"||risk==="Cek ETA PO"||risk==="Periksa data"?"text-amber-800":"text-slate-600")}>{risk}{gap!==null&&gap>0&&risk!=="Periksa data"&&risk!=="Belum dinilai"&&<span className="block text-[11px] font-normal">Gap {new Intl.NumberFormat("id-ID",{maximumFractionDigits:1}).format(gap)} hari</span>}</td>
    <td className={cell}><p className={"font-medium "+(status==="REVIEW"?"text-amber-800":status==="NEED"?"text-teal-800":"text-slate-600")}>{tableLabel(r)}</p><p className="text-xs text-slate-600">{decisionReason(r)}</p><p className="break-words text-[10px] text-slate-500">{decisionView==="focus"&&tableText(d.vendor_lifecycle_status)&&<>{tableText(d.vendor_lifecycle_status)} · </>}{r.v4_status==="SIMULATION_ONLY"?"Rekomendasi":r.v4_status||"Status belum tersedia"} · {r.production_policy==="ACTIVE_SIMULATION_ONLY"?"Kebijakan aktif":r.production_policy||"Kebijakan belum tersedia"}</p></td>
  </tr>;
 })}{pageRows.length===0&&<tr><td colSpan={r7Columns.length} className="p-8 text-center text-sm text-slate-500">Tidak ada SKU sesuai filter.</td></tr>}</tbody></table>
  </div>
  <div className="border-t border-slate-200 px-4 py-2 text-xs text-slate-500">Qty dalam pcs; SCD/LT dalam hari. ADS 90D = Sales 90D / 90. SCD = Stock / Forecast ADS. Risk Qty = maks(0, ceil(Forecast ADS × LT vendor − Stock)), tanpa Incoming; cek ETA jika ada. Periode Sales hanya mengatur tampilan; formula engine tetap. Lihat tanggal sumber forecast di atas. — = tidak tersedia/tidak dapat dihitung. Net Need sebelum MOQ. Saldo PREPARATION belum resmi.</div>
</div>:<p className="p-8 text-center text-sm text-slate-500">{busy?"Memuat hasil lengkap...":"Belum ada hasil yang dapat digunakan."}</p>}
          {complete && !error && <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 p-4"><p className="text-sm text-slate-600">Jika fase PREPARATION, saldo belum resmi. Lanjutkan melalui review; pilihan tidak otomatis menjadi PO.</p></div>}
          {complete && !error && (<div id="planning-pagination" className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 p-4 text-sm">
            <p className="text-slate-600">
              Menampilkan {flatRows.length ? startIndex + 1 : 0}
              {" - "}
              {Math.min(startIndex + tablePageSize, flatRows.length)}
              {" dari "}{format(flatRows.length)} SKU
            </p>

            <div className="flex flex-wrap items-center gap-2">
              <select
                aria-label="Jumlah SKU per halaman"
                value={tablePageSize}
                onChange={(e) => {
                  setTablePageSize(Number(e.target.value));
                  setTablePage(1);
                }}
                className="rounded-lg border border-slate-300 px-3 py-2"
              >
                <option value={25}>25 / halaman</option>
                <option value={50}>50 / halaman</option>
                <option value={100}>100 / halaman</option>
              </select>

              <button
                type="button"
                disabled={activePage <= 1}
                onClick={() => setTablePage(activePage - 1)}
                className="rounded-lg border border-slate-300 px-3 py-2 disabled:opacity-40"
              >
                Sebelumnya
              </button>

              <select
                aria-label="Pilih halaman"
                value={activePage}
                onChange={(e) => setTablePage(Number(e.target.value))}
                className="rounded-lg border border-slate-300 px-3 py-2"
              >
                {Array.from({ length: totalPages }, (_, i) => (
                  <option key={i + 1} value={i + 1}>
                    Halaman {i + 1} / {totalPages}
                  </option>
                ))}
              </select>

              <button
                type="button"
                disabled={activePage >= totalPages}
                onClick={() => setTablePage(activePage + 1)}
                className="rounded-lg bg-slate-900 px-3 py-2 font-medium text-white disabled:opacity-40"
              >
                Berikutnya
              </button>
            </div>
          </div>)}
        </div>

        <p className="text-xs text-slate-500">
          Ringkasan hanya mencakup SKU yang berhasil dianalisis.
          Jumlah kebutuhan bersih belum dibulatkan mengikuti MOQ.
          Tidak ada fungsi Create PO atau Finalisasi PO pada halaman ini.
        </p>
      </div>
    </main>
  );
}