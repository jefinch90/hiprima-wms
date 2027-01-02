import type {CombinedReport} from "../dashboard/CombinedDashboard";
export const MONTHS=["Jan","Feb","Mar","Apr","Mei","Jun","Jul","Agu","Sep","Okt","Nov","Des"] as const;
export const CHANNELS=[["shopee_hi","Shopee HI.PRIMA"],["tiktok","TikTok Shop"],["bazar","Bazar"],["store","Offline Reguler"],["event","Event / Clearance"],["whatsapp","WhatsApp"],["website","Website"],["shopee_pho","Shopee PHO"]] as const;
export type ChannelKey=typeof CHANNELS[number][0];
export type History={net2025:(number|null)[];net2026:(number|null)[];net2026Raw:(number|null)[];decBridge:{oldStore:number;regular:number;event:number};festive:{weights:number[];dayWeights:number[][];windows:{label:string;date26:string;date27:string;amount:number}[]};channelWeights:number[];products:{name:string;net:number;sold:number|null;returned:number|null;h2Growth:number|null}[];units:{sold:number;returned:number;net:number;h1:number;h2:number;h1Net:number;h2Net:number;gross:number;refunds:number;discount:number;promo:number};ads:{spend:number;gmv:number;directRoas:number|null;period:string};margin:{month:string;value:number;coverage:number}[];unmapped:number;source:string;productCoverageDays:number;h1Channel:{label:string;h1:number;h2:number}[]};
export type GrowthReport={baseline:CombinedReport;current:CombinedReport|null;previous_same_period?:CombinedReport|null;current_error:string|null;history:History|null;history_captured_at:string|null;can_edit:boolean;as_of:string};
export type Plan={year:2027;basis:"SELLER_BEFORE_FEE";method:"FESTIVE_H_MINUS_11";months:number[];channels:{key:ChannelKey;amount:number}[];matrix:number[][];daily:number[]};
export type Version={id:string;state:"DRAFT"|"APPROVED";payload:Plan;created_at:string;approved_at:string|null};
export type PlanState={can_edit:boolean;latest:Version|null;approved:Version|null};
export const sum=(a:number[])=>a.reduce((s,x)=>s+x,0);
export const sumKnown=(a:(number|null|undefined)[])=>a.every(v=>typeof v==="number"&&Number.isFinite(v))?sum(a as number[]):null;
export const yoy=(a:number|null|undefined,b:number|null|undefined)=>typeof a==="number"&&typeof b==="number"&&b>0?(a/b-1)*100:null;
export const daysInMonth=(i:number)=>new Date(Date.UTC(2027,i+1,0)).getUTCDate();
export function monthAmounts(report:CombinedReport|null):(number|null)[]{
 if(!report)return Array(12).fill(null);
 const chart=report.chart??[];
 return MONTHS.map((_,i)=>{const month=String(i+1).padStart(2,"0");const points=chart.filter(p=>p.period.slice(5,7)===month);if(!points.length)return null;const amounts=points.flatMap(p=>[p.marketplace,p.pos,p.direct,p.bazar,p.store_history]).filter(v=>typeof v==="number") as number[];return amounts.length?sum(amounts):null});
}
export function channelAmounts(report:CombinedReport|null):(number|null)[]{
 if(!report)return CHANNELS.map(()=>null);
 const a=report.channels??[];const find=(f:(x:CombinedReport["channels"][number])=>boolean)=>{const v=a.filter(f).map(x=>x.amount);return v.length?sumKnown(v):null};
 return [find(x=>x.kind==="marketplace"&&/^shopee\s*-\s*hi\.prima$/i.test(x.label.trim())),find(x=>x.kind==="marketplace"&&/^tiktok/i.test(x.label)),find(x=>x.kind==="bazar"),find(x=>x.kind==="regular"||(x.kind==="store_history"&&report.from<"2026-12-20")),find(x=>x.kind==="event"),find(x=>x.kind==="whatsapp"),find(x=>x.kind==="website"),find(x=>x.kind==="marketplace"&&/^shopee\s*-\s*(pho|prima hijab outfit)$/i.test(x.label.trim()))];
}
// Largest remainder integer allocation. Every rupiah assigned exactly once.
export function allocate(total:number,weights:number[]):number[]{
 if(!Number.isSafeInteger(total)||total<0||weights.some(x=>!Number.isFinite(x)||x<0))throw Error("Target atau bobot tidak sah");
 const w=sum(weights);if(!weights.length||w<=0)throw Error("Bobot belum tersedia");
 const raw=weights.map(v=>v/w*total),out=raw.map(Math.floor);let left=total-sum(out);
 const idx=raw.map((v,i)=>[v-out[i],i] as const).sort((a,b)=>b[0]-a[0]||a[1]-b[1]);
 for(let i=0;left>0;i++,left--)out[idx[i%idx.length][1]]++;
 return out;
}
export function buildPlan(months:number[],channels:number[],h:History):Plan{
 if(months.length!==12||channels.length!==8||[...months,...channels].some(n=>!Number.isSafeInteger(n)||n<0)||sum(months)!==sum(channels)||sum(months)<=0||sum(months)>1e14)throw Error("Total bulan dan kanal harus sama dan positif.");
 const remaining=[...channels];const matrix=months.map((v,i)=>{const row=i===11?[...remaining]:v===0?remaining.map(()=>0):allocate(v,remaining);
 row.forEach((n,j)=>remaining[j]-=n);return row});
 const daily=months.flatMap((v,i)=>{const weights=i<3?h.festive.dayWeights[i]:Array(daysInMonth(i)).fill(1);
 if(weights.length!==daysInMonth(i))throw Error("Bobot kalender tidak lengkap");
 return allocate(v,weights)});
 return {year:2027,basis:"SELLER_BEFORE_FEE",method:"FESTIVE_H_MINUS_11",months,channels:CHANNELS.map(([key],i)=>({key,amount:channels[i]})),matrix,daily};
}
export function propose(baseline:CombinedReport,h:History,percent:number):Plan{
 const a=monthAmounts(baseline);if(a.some(v=>v===null||v<0)||baseline.total===null||baseline.total<=0)throw Error("Baseline tahunan belum lengkap.");
 if(h.festive.weights.length!==3||h.channelWeights.length!==8)throw Error("Bobot festive/kanal belum tersedia.");
 const total=Math.round(baseline.total*(1+percent/100)/10_000_000)*10_000_000;
 const raw=a as number[];
 // Q1 retains its relative annual amount; within Q1 align daily revenue to Eid -11 days.
 const q1=Math.round(total*sum(raw.slice(0,3))/sum(raw)/10_000_000)*10_000_000;
 const q=allocate(q1/10_000_000,h.festive.weights).map(x=>x*10_000_000);
 const rest=allocate((total-q1)/1_000_000,raw.slice(3)).map(x=>x*1_000_000);
 const channels=allocate(total/10_000_000,h.channelWeights).map(x=>x*10_000_000);
 return buildPlan([...q,...rest],channels,h);
}
export function covered(report:CombinedReport|null){
 if(!report)return false;
 const days=1+Math.round((Date.parse(report.to)-Date.parse(report.from))/86400000);
 return report.total!==null&&report.product_covered?.length===days&&report.marketplace?.covered?.length===days&&report.marketplace?.legacy_covered?.length===days&&!report.product_error;
}
export function targetAsOf(p:Plan,to:string){const n=Math.min(365,Math.max(0,1+Math.floor((Date.parse(to)-Date.parse("2027-01-01"))/86400000)));return sum(p.daily.slice(0,n))}
