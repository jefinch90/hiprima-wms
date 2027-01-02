import {createClient} from "@/utils/supabase/client";
import {indexOpenPo,jakartaToday,type ForecastRow,type OpenPoRow,type OpenPoIndex} from "./productionLinkModel";
import type {EtaContext} from "./orders/etaModel";
type Client=ReturnType<typeof createClient>;
const columns="id,po_id,po_number,order_date,po_status,vendor_name,variant_id,ordered_qty,cancelled_qty,received_qty,remaining_qty,progress,eta_date,shipped_date";
export async function readActivePo(client:Client):Promise<OpenPoIndex>{
 const all:OpenPoRow[]=[];let expected:number|null=null,finished=false;
 for(let offset=0;offset<10000;offset+=200){
 const {data,error,count}=await client.from("wms_po_line_overview").select(columns,{count:"exact"}).eq("po_status","FINAL").not("variant_id","is",null).gt("remaining_qty",0).order("id").range(offset,offset+199);
 if(error||!Array.isArray(data)||count===null||expected!==null&&count!==expected)throw Error("Daftar PO belum lengkap.");
 expected=count;all.push(...data as OpenPoRow[]);if(all.length===count){finished=true;break;}if(!data.length||all.length>count)break;
 }
 if(!finished||new Set(all.map(r=>r.id)).size!==all.length)throw Error("Cakupan PO belum lengkap atau duplikat.");
 const context:Record<string,EtaContext>={};let complete=true;
 for(let i=0;i<all.length;i+=200){
 const ids=all.slice(i,i+200).map(r=>r.id),allowed=new Set(ids);
 try{const {data,error}=await client.rpc("wms_po_eta_context_v1",{p_line_ids:ids});if(error||!Array.isArray(data)){complete=false;continue;}for(const r of data as EtaContext[]){if(allowed.has(r.line_id)){if(context[r.line_id])complete=false;context[r.line_id]=r;}}if(ids.some(id=>!context[id]))complete=false;}catch{complete=false;}
 }
 return indexOpenPo(all,context,complete,jakartaToday());
}
/** Reuses the existing V4 selector and its unchanged default production parameters. */
export async function readRiskForecast(client:Client):Promise<Map<string,ForecastRow>>{
 const all=new Map<string,ForecastRow>();let source:string|null=null;
 for(let offset=0;offset<10000;offset+=100){
 const {data,error}=await client.rpc("get_fashion_production_preview_v4",{p_lead_time_days:30,p_review_days:7,p_limit:100,p_offset:offset});
 if(error||!Array.isArray(data))throw Error("Forecast Prioritas belum tersedia.");
 for(const r of data as ForecastRow[]){
 const next=[r.demand_basis,r.demand_as_of_date,r.demand_source_days].join("|");
 if(!r.variant_id||all.has(r.variant_id)||source!==null&&next!==source)throw Error("Cakupan forecast berubah atau duplikat.");
 source=next;all.set(r.variant_id,r);
 }if(data.length<100)return all;
 }
 throw Error("Cakupan forecast melebihi batas pembacaan.");
}
