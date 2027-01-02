import {test} from "node:test";
import assert from "node:assert/strict";
import {indexOpenPo,assessStockRisk,jakartaToday,type OpenPoRow,type ForecastRow} from "../app/production-planning/productionLinkModel";
import type {EtaContext,ArrivalEstimate} from "../app/production-planning/orders/etaModel";
const today="2025-01-10";
const po=(id:string,extra:Partial<OpenPoRow>={}):OpenPoRow=>({id,po_id:"po-"+id,po_number:"PO-"+id,order_date:"2024-12-28",po_status:"FINAL",vendor_name:"Vendor A",variant_id:"v1",ordered_qty:20,cancelled_qty:2,received_qty:3,remaining_qty:15,progress:"IN_PRODUCTION",eta_date:null,shipped_date:null,...extra});
const cx=(line_id:string,extra:Partial<EtaContext>={}):EtaContext=>({line_id,product_code:"P",verified_lead_days:10,vendor_median_days:20,vendor_min_days:10,vendor_max_days:30,vendor_sample_count:3,planned_ship_hint:null,wait_material:false,auto_eta_origin:false,...extra});
const forecast:ForecastRow={variant_id:"v1",v4_stock_normal_units:10,forecast_daily:2,v4_status:"SIMULATION_ONLY",demand_basis:"REGULAR_AFTER_VOID",demand_as_of_date:"2025-01-09",demand_source_days:90};
const arrival=(date:string|null,source:ArrivalEstimate["source"]="product"):ArrivalEstimate=>({date,source,note:"fixture"});
test("only FINAL mapped positive balanced quantities, exact identity, partial receipt, baseline & priority",()=>{
 const rows=[po("1"),po("2",{remaining_qty:10,received_qty:8}),po("draft",{po_status:"DRAFT"}),po("closed",{po_status:"CLOSED"}),po("cancelled",{po_status:"CANCELLED"}),po("unmapped",{variant_id:null}),po("received",{remaining_qty:0,received_qty:18}),po("other",{variant_id:"v2"})];
 const m=indexOpenPo(rows,{"1":cx("1"),"2":cx("2"),other:cx("other")},true,today);
 assert.equal(m.byVariant.get("v1")?.length,2);assert.equal(m.byVariant.get("v1")?.reduce((n,r)=>n+r.remaining,0),25);assert.equal(m.byVariant.get("v2")?.length,1);
 assert.equal(m.byVariant.get("v1")?.[0].eta.baseline,"2025-01-07");assert.equal(m.byVariant.get("v1")?.[0].priority?.key,"P1");
});
test("duplicate IDs or inconsistent receipt do not silently inflate open PO detail",()=>{
 const m=indexOpenPo([po("1"),po("1"),po("bad",{variant_id:"v2",remaining_qty:99}),po("2",{variant_id:"v3"})],{},false,today);
 assert.equal(m.byVariant.has("v1"),false);assert.equal(m.byVariant.has("v2"),false);assert.equal(m.byVariant.get("v3")?.[0].priority?.key,"P5");assert.equal(m.invalidVariants.has("v1"),true);assert.equal(m.complete,false);
});
test("stock risk compares current stock coverage with defensible ETA without adding any PO supply",()=>{
 assert.equal(assessStockRisk(forecast,arrival("2025-01-16"),today,true).code,"risk");
 assert.equal(assessStockRisk(forecast,arrival("2025-01-15"),today,true).code,"risk");
 const safe=assessStockRisk(forecast,arrival("2025-01-14"),today,true);assert.equal(safe.code,"safe");assert.equal(safe.cover,5);assert.equal(safe.days,4);
 assert.equal(assessStockRisk({...forecast,v4_stock_normal_units:0},undefined,today,true).code,"zero");
});
test("unknown for stale/partial/zero forecast, past ETA, median/unknown ETA, invalid SKU/status, nonfinal",()=>{
 for(const r of [{...forecast,demand_as_of_date:"2025-01-07"},{...forecast,demand_source_days:89},{...forecast,forecast_daily:0},{...forecast,forecast_daily:null},{...forecast,v4_stock_normal_units:null},{...forecast,v4_status:"RECEIPT_REVIEW"},{...forecast,demand_as_of_date:"2025-01-11"}])assert.equal(assessStockRisk(r,arrival("2025-01-14"),today,true).code,"unknown");
 for(const a of [undefined,arrival(null,"unknown"),arrival("2025-01-09"),arrival("2025-01-14","vendor")])assert.equal(assessStockRisk(forecast,a,today,true).code,"unknown");
 assert.equal(assessStockRisk(forecast,arrival("2025-01-14"),today,false).code,"unknown");
 assert.equal(assessStockRisk(forecast,arrival("2025-01-14","system"),today,true).code,"unknown");
 assert.equal(assessStockRisk(forecast,arrival("2025-01-14","system"),today,true,true).code,"safe");
});
test("date boundary is Asia Jakarta",()=>assert.equal(jakartaToday(new Date("2025-01-09T18:00:01Z")),"2025-01-10"));
