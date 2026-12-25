import type {RefillRow} from "./EventRefillBoard";
export type PotentialStatus="recommend"|"limited"|"enough"|"pending"|"no-stock"|"no-data"|"closed";
const positive=(x:unknown)=>typeof x==="number"&&Number.isFinite(x)&&x>=0?x:0;
export function sellingWindow(asOf:string,coverage:number){
 const date=new Date(asOf);
 if(!Number.isFinite(date.getTime()))return {elapsed:0,hours:0,valid:false};
 const parts=new Intl.DateTimeFormat("en-GB",{timeZone:"Asia/Jakarta",hour:"2-digit",minute:"2-digit",hourCycle:"h23"}).formatToParts(date);
 const clock=Number(parts.find(x=>x.type==="hour")?.value)+Number(parts.find(x=>x.type==="minute")?.value)/60;
 return {elapsed:Math.max(0,Math.min(13,clock-8.5)),hours:Math.min(coverage,Math.max(0,21.5-Math.max(8.5,clock))),valid:true};
}
export function potentialRestock(row:RefillRow,window:ReturnType<typeof sellingWindow>,active:boolean){
 const display=positive(row.display),reserve=positive(row.reserve),stock=display+reserve;
 const sold=positive(row.today_sold),prior=positive(row.daily_avg);
 const rate=Math.max(sold/Math.max(2,window.elapsed),prior/13);
 const signal=sold>=2||prior>=2;
 const cover=rate>0?stock/rate:null;
 const available=Math.max(0,Math.floor(Math.min(positive(row.main),row.racks.reduce((n,r)=>n+positive(r.qty),0))));
 const need=Math.max(0,Math.ceil(rate*window.hours)-stock);
 let status:PotentialStatus;let qty=0;
 if(row.blocked||row.shipping||row.receiving)status="pending";
 else if(!active||!window.valid||window.hours<=0)status="closed";
 else if(!signal)status="no-data";
 else if(!need)status="enough";
 else if(!available)status="no-stock";
 else {qty=Math.min(need,available);status=qty<need?"limited":"recommend";}
 return {row,stock,rate,cover,available,need,qty,status};
}
