import {deriveEta,derivePoPriority,isPriorityEligible,validIso,type EtaContext,type EtaResult,type ArrivalEstimate,type PoPriority} from "./orders/etaModel";

export type OpenPoRow={id:string;po_id:string;po_number:string;order_date:string;po_status:string;vendor_name:string;variant_id:string|null;ordered_qty:unknown;cancelled_qty:unknown;received_qty:unknown;remaining_qty:unknown;progress:string;eta_date:string|null;shipped_date:string|null};
export type OpenPoItem={id:string;poId:string;number:string;vendor:string;remaining:number;eta:EtaResult;priority:PoPriority|null};
export type OpenPoIndex={byVariant:Map<string,OpenPoItem[]>;invalidVariants:Set<string>;complete:boolean};
export type ForecastRow={variant_id?:string;v4_stock_normal_units?:unknown;v4_status?:string;forecast_daily?:unknown;demand_basis?:string;demand_as_of_date?:string;demand_source_days?:unknown;forecast_quality?:unknown};
export type StockRisk={code:"zero"|"risk"|"safe"|"unknown";label:string;stock:number|null;cover:number|null;days:number|null;note:string};
export const stockRiskLabels={zero:"Stok tercatat kosong",risk:"Berisiko sebelum PO ini",safe:"Cukup hingga ETA ini",unknown:"Belum dapat dinilai"};
export function qty(v:unknown):number|null{if(typeof v!=="number"&&typeof v!=="string"||typeof v==="string"&&!v.trim())return null;const n=Number(v);return Number.isSafeInteger(n)&&n>=0?n:null;}
function nonnegative(v:unknown):number|null{if(typeof v!=="number"&&typeof v!=="string"||typeof v==="string"&&!v.trim())return null;const n=Number(v);return Number.isFinite(n)&&n>=0?n:null;}
export function jakartaToday(now=new Date()):string{const p=new Intl.DateTimeFormat("en-GB",{timeZone:"Asia/Jakarta",year:"numeric",month:"2-digit",day:"2-digit"}).formatToParts(now);return ["year","month","day"].map(k=>p.find(x=>x.type===k)?.value??"").join("-");}
function dateDiff(a:unknown,b:unknown):number|null{const x=validIso(a),y=validIso(b);return x&&y?(Date.parse(x+"T00:00:00Z")-Date.parse(y+"T00:00:00Z"))/86400000:null;}
export function indexOpenPo(rows:readonly OpenPoRow[],context:Record<string,EtaContext>,complete:boolean,today:string):OpenPoIndex{
 const counts=new Map<string,number>();for(const row of rows)counts.set(row.id,(counts.get(row.id)??0)+1);
 const byVariant=new Map<string,OpenPoItem[]>(),invalidVariants=new Set<string>();
 for(const r of rows){if(r.po_status!=="FINAL"||!r.variant_id)continue;
 const rem=qty(r.remaining_qty);if(rem===0)continue;
 const eligible=!!r.id&&!!r.po_id&&!!r.po_number&&isPriorityEligible({ordered:r.ordered_qty,cancelled:r.cancelled_qty,received:r.received_qty,remaining:r.remaining_qty,status:r.po_status,headerStatus:r.po_status,duplicate:counts.get(r.id)!==1});
 if(!eligible||rem===null){invalidVariants.add(r.variant_id);continue;}
 const eta=deriveEta({orderDate:r.order_date,etaDate:r.eta_date,shippedDate:r.shipped_date,variantId:r.variant_id,stage:r.progress,context:context[r.id],today});
 const priority=derivePoPriority({eta,today,eligible,status:r.po_status,stage:r.progress});
 const item={id:r.id,poId:r.po_id,number:r.po_number,vendor:r.vendor_name,remaining:rem,eta,priority};const list=byVariant.get(r.variant_id)??[];list.push(item);byVariant.set(r.variant_id,list);
 }
 for(const list of byVariant.values())list.sort((a,b)=>(a.priority?.rank??9)-(b.priority?.rank??9)||a.number.localeCompare(b.number,"id")||a.id.localeCompare(b.id));
 return {byVariant,invalidVariants,complete};
}
export function assessStockRisk(row:ForecastRow|undefined,arrival:ArrivalEstimate|undefined,today:string,activeFinal:boolean,verifiedSystemLead=false):StockRisk{
 const stock=nonnegative(row?.v4_stock_normal_units),forecast=nonnegative(row?.forecast_daily);
 const result=(code:StockRisk["code"],note:string,cover:number|null=null,days:number|null=null):StockRisk=>({code,label:stockRiskLabels[code],stock,cover,days,note});
 if(!activeFinal)return result("unknown","Hanya PO Final yang belum diterima dapat dinilai.");
 if(!row||stock===null||row.v4_status!=="SIMULATION_ONLY")return result("unknown","Saldo/variant belum lolos validasi Prioritas Produksi.");
 if(stock===0)return result("zero","Saldo normal tercatat 0 pcs; periksa stok dan percepat PO.");
 const age=dateDiff(today,row.demand_as_of_date),coverage=qty(row.demand_source_days);
 if(row.demand_basis!=="REGULAR_AFTER_VOID"||age===null||age<0||age>2||coverage!==90||forecast===null||forecast<=0)return result("unknown","Forecast belum segar/lengkap atau laju penjualan belum dapat dinilai.");
 const cover=stock/forecast,days=dateDiff(arrival?.date,today);
 if(days===null||days<0||!arrival||!["team","product","system"].includes(arrival.source)||arrival.source==="system"&&!verifiedSystemLead)return result("unknown","ETA tiba belum cukup pasti; jadwal kirim bukan ETA tiba.",cover);
 // Same-day exhaustion is flagged conservatively: delivery time within the day is not known.
 if(cover<=days)return result("risk","Stok saat ini diproyeksikan habis sebelum/tepat ETA ini; tidak memasukkan PO lain.",cover,days);
 return result("safe","Estimasi dari stok saat ini tanpa incoming lain; bukan jaminan stok fisik atau tanggal tiba.",cover,days);
}
