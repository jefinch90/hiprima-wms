import assert from "node:assert/strict";
import test from "node:test";
import {addCalendarDays,parsePlannedShip,deriveEta,derivePoPriority,deriveArrival,isPriorityEligible,needsPoFollowUp,summarizePriorities,type EtaContext} from "../app/production-planning/orders/etaModel";
const today="2027-01-02";
const ctx=(extra:Partial<EtaContext>={}):EtaContext=>({line_id:"fixture",product_code:"P",verified_lead_days:37,vendor_median_days:30,vendor_min_days:30,vendor_max_days:40,vendor_sample_count:7,planned_ship_hint:null,wait_material:false,auto_eta_origin:false,...extra});
function make(options:{order?:string;context?:EtaContext;variant?:string|null;stage?:string;stored?:string|null;shipped?:string|null;date?:string;status?:string;eligible?:boolean}={}){
 const order=options.order??"2026-11-14",stage=options.stage??"IN_PRODUCTION",date=options.date??today;
 const eta=deriveEta({orderDate:order,etaDate:options.stored??null,shippedDate:options.shipped??null,variantId:options.variant===undefined?"sku":options.variant,stage,context:options.context??ctx(),today:date});
 return {eta,priority:derivePoPriority({eta,today:date,eligible:options.eligible??true,status:options.status??"FINAL",stage}),arrival:deriveArrival(eta,date)};
}
test("calendar days cross year and leap day exactly",()=>{assert.equal(addCalendarDays("2026-12-12",56),"2027-02-06");assert.equal(addCalendarDays("2028-02-28",1),"2028-02-29");assert.equal(addCalendarDays("2027-02-29",1),null);assert.equal(addCalendarDays("2026-11-14",0),null);assert.equal(parsePlannedShip("Kirim tgl 11 Januari","2026-11-14"),"2027-01-11")});
test("new planned ship date does not erase verified overdue baseline or become arrival",()=>{const r=make({context:ctx({verified_lead_days:36,planned_ship_hint:"Kirim tgl 11 Januari"})});assert.equal(r.eta.baseline,"2026-12-20");assert.equal(r.priority?.key,"P1");assert.equal(r.priority?.label,"Lewat +13 hari");assert.equal(r.arrival.date,null);assert.match(r.priority!.reason,/bukan bukti terlambat kirim/)});
test("later team ETA remains separately visible and does not remove P1",()=>{const r=make({context:ctx({planned_ship_hint:"Kirim tgl 11 Januari"}),stored:"2027-01-14"});assert.equal(r.priority?.key,"P1");assert.equal(r.arrival.source,"team");assert.equal(r.arrival.date,"2027-01-14")});
test("waiting material risk with future baseline",()=>{const r=make({order:"2026-12-12",stage:"UNCONFIRMED",context:ctx({verified_lead_days:35,wait_material:true}),stored:"2027-01-16"});assert.equal(r.priority?.key,"P2");assert.equal(r.arrival.date,null);assert.match(r.priority!.action,/bahan/)});
test("overdue verified baseline outranks material risk",()=>{const r=make({stage:"UNCONFIRMED",context:ctx({wait_material:true})});assert.equal(r.priority?.key,"P1");assert.match(r.priority!.action,/bahan/)});
test("<=7-day due includes exact day, more than 7 is on schedule",()=>{assert.equal(make({context:ctx({verified_lead_days:56})}).priority?.key,"P3");assert.equal(make({context:ctx({verified_lead_days:49})}).priority?.label,"Jatuh tempo hari ini");assert.equal(make({context:ctx({verified_lead_days:57})}).priority?.key,"P4")});
test("median vendor is provisional even if stale, mapped or draft",()=>{const r=make({variant:null,status:"DRAFT",context:ctx({verified_lead_days:null})});assert.equal(r.priority?.key,"P5");assert.equal(r.arrival.date,null);assert.match(r.priority!.action,/Verifikasi draf/);const next=make({order:"2026-12-22",context:ctx({verified_lead_days:null})});assert.equal(next.priority?.key,"P5");assert.equal(next.arrival.source,"vendor");assert.equal(next.arrival.date,"2027-01-21")});
test("zero/missing/invalid lead or PO date is unknown, not on schedule",()=>{for(const n of [null,0,-4,366])assert.equal(make({context:ctx({verified_lead_days:n,vendor_median_days:null,vendor_sample_count:null})}).priority?.key,"P5");assert.equal(make({order:"2027-02-29"}).priority?.key,"P5")});
test("missing context partial data cannot be rated green",()=>{const eta=deriveEta({orderDate:"2026-11-14",etaDate:null,shippedDate:null,variantId:"sku",stage:"IN_PRODUCTION",context:undefined,today});assert.equal(derivePoPriority({eta,today,eligible:true,status:"FINAL",stage:"IN_PRODUCTION"})?.key,"P5");assert.equal(deriveArrival(eta,today).date,null)});
test("actual dispatch does not imply arrived; overdue action asks for receipt/ETA",()=>{const r=make({stage:"IN_TRANSIT",shipped:"2026-12-30"});assert.equal(r.priority?.key,"P1");assert.equal(r.arrival.date,null);assert.match(r.priority!.action,/resi/);assert.equal(make({stage:"IN_TRANSIT",shipped:"2026-12-30",stored:"2027-01-04",context:ctx({auto_eta_origin:true})}).arrival.date,null)});
test("planned ship passed but not recorded prompts verification, never claims shipment",()=>{const r=make({order:"2026-12-16",context:ctx({planned_ship_hint:"Kirim 1 Januari",verified_lead_days:30})});assert.equal(r.priority?.key,"P2");assert.match(r.priority!.reason,/tanpa pengiriman aktual tercatat/);assert.equal(r.arrival.date,null)});
test("planned dispatch later than baseline is risk before baseline passes",()=>{const r=make({order:"2026-12-16",context:ctx({planned_ship_hint:"Kirim 17 Januari",verified_lead_days:30})});assert.equal(r.priority?.key,"P2");assert.equal(r.arrival.date,null)});
test("conflicting or stale stored ETA is not shown as current",()=>{const r=make({order:"2026-12-16",context:ctx({planned_ship_hint:"Kirim 17 Januari",verified_lead_days:30}),stored:"2027-01-14"});assert.equal(r.priority?.key,"P2");assert.equal(r.arrival.date,null);assert.match(r.arrival.note,/sebelum tanggal kirim/);assert.equal(make({order:"2026-12-16",stored:"2026-12-29"}).arrival.date,null)});
const balanced={ordered:100,cancelled:5,received:20,remaining:75,status:"FINAL",headerStatus:"FINAL",duplicate:false};
test("outstanding eligibility handles partial receipts and Draft/Final only",()=>{assert.equal(isPriorityEligible(balanced),true);assert.equal(isPriorityEligible({...balanced,status:"DRAFT",headerStatus:"DRAFT"}),true);assert.equal(isPriorityEligible({...balanced,received:95,remaining:0}),false);for(const status of ["CLOSED","CANCELLED"])assert.equal(isPriorityEligible({...balanced,status,headerStatus:status}),false)});
test("duplicate, inconsistent quantities, missing headers and status conflict excluded",()=>{for(const x of [{duplicate:true},{remaining:80},{received:null},{ordered:""},{ordered:-10},{remaining:1.5},{headerStatus:"DRAFT"},{headerStatus:undefined}])assert.equal(isPriorityEligible({...balanced,...x}),false);assert.equal(make({eligible:false}).priority,null)});
test("summary aggregates approved production fixture exactly and doesn't assume Draft incoming",()=>{const rows=[
 [65,make({context:ctx({verified_lead_days:36,planned_ship_hint:"Kirim tgl 11 Januari"})}).priority,"FINAL","Mitra Cipta"],
 [310,make({context:ctx({verified_lead_days:37,planned_ship_hint:"Kirim tgl 11 Januari"})}).priority,"FINAL","Mitra Cipta"],
 [80,make({context:ctx({verified_lead_days:42,planned_ship_hint:"Kirim tgl 11 Januari"})}).priority,"FINAL","Mitra Cipta"],
 [361,make({context:ctx({verified_lead_days:56})}).priority,"FINAL","Mitra Cipta"],
 [1890,make({order:"2026-12-12",stage:"UNCONFIRMED",context:ctx({verified_lead_days:35,wait_material:true})}).priority,"FINAL","Mitra Cipta"],
 [1701,make({order:"2026-12-16",context:ctx({verified_lead_days:30})}).priority,"FINAL","Raja Jahit"],
 [480,make({order:"2026-12-08",context:ctx({verified_lead_days:40})}).priority,"FINAL","FEM Garment"],
 [348,make({order:"2026-12-21",context:ctx({verified_lead_days:40})}).priority,"FINAL","FEM Garment"],
 [225,make({order:"2026-12-16",context:ctx({verified_lead_days:null})}).priority,"FINAL","Raja Jahit"],
 [66,make({order:"2026-12-16",variant:null,status:"DRAFT",context:ctx({verified_lead_days:null})}).priority,"DRAFT","Raja Jahit"],
 [360,make({order:"2026-12-22",variant:null,status:"DRAFT",context:ctx({verified_lead_days:null})}).priority,"DRAFT","Ada Jahit"],
 [999,null,"FINAL","ignored-duplicate"]
] as const;const s=summarizePriorities(rows.map(([remaining,priority,status,vendor])=>({remaining,priority,status,vendor})));assert.deepEqual(s.counts,[455,1890,361,2529,651]);assert.equal(s.total,5886);assert.equal(s.final,5460);assert.equal(s.draft,426);assert.deepEqual(s.vendors[0],[["Mitra Cipta",455]])});
test("partial receipts are not counted as remaining full PO and excluded duplicate",()=>{const priority=make().priority;const remaining=isPriorityEligible(balanced)?balanced.remaining:0;const s=summarizePriorities([{priority,remaining,status:"FINAL",vendor:"A"},{priority:isPriorityEligible({...balanced,duplicate:true})?priority:null,remaining,status:"FINAL",vendor:"A"},{priority:null,remaining:100,status:"CLOSED",vendor:"B"}]);assert.equal(s.total,75);assert.equal(s.final,75)});

test("FOLLOW keeps flagged invalid source rows visible but excludes them from priority totals",()=>{
 const invalid=make({eligible:false,context:ctx({planned_ship_hint:"Kirim tgl 11 Januari"})});
 assert.equal(invalid.priority,null);assert.equal(needsPoFollowUp(invalid.priority,invalid.eta,"FINAL",65),true);
 assert.equal(needsPoFollowUp(null,invalid.eta,"CLOSED",0),false);
 const validDue=make({context:ctx({verified_lead_days:56})});
 assert.equal(needsPoFollowUp(validDue.priority,validDue.eta,"FINAL",361),true);
 const scheduled=make({order:"2026-12-16",context:ctx({verified_lead_days:30,planned_ship_hint:"Kirim 10 Januari"})});
 assert.equal(scheduled.priority?.key,"P4");assert.match(scheduled.priority!.action,/Konfirmasi perkiraan tiba/);
 assert.equal(needsPoFollowUp(scheduled.priority,scheduled.eta,"FINAL",100),true);
});
