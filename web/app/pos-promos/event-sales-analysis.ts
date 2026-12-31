export type Qc="NORMAL"|"DEFECT";
export type Receipt={id:string;no:string;time:string;actor:string;cashier:string;shift:string;total:number;status:"completed"|"void_pending"|"voided";items:{variant:string;sku:string;qc:Qc;qty:number;price:number}[];payments:{kind:string;net:number}[]};
export type Product={variant:string;sku:string;qc:Qc;product:string;brand:string;display:number;reserve:number;blocked:number;tiang:string|null};
export type EventChoice={id:string;name:string;starts:string;ends:string;phase:string};
export type Snapshot=EventChoice&{updated:string;target:number;net:number;methods:Record<string,number>;receipts:Receipt[];products:Product[];pending_payments:number;pending_void:number;clearance_target_daily?:unknown};
export type ProductMetrics=Product&{sold:number;revenue:number;eventSold:number;status:"empty"|"low"|"unsold"|"blocked"|"ok"};
export type Filter={from:string;to:string;brand:string;qc:string};
export const key=(r:{variant:string;qc:string})=>r.variant+"|"+r.qc;
export const wibDate=(s:string|Date)=>new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Jakarta",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date(s));
export const wibHour=(s:string)=>new Intl.DateTimeFormat("id-ID",{timeZone:"Asia/Jakarta",hour:"2-digit",hourCycle:"h23"}).format(new Date(s));
export const timestamp=(s:string)=>new Date(s).toLocaleString("id-ID",{timeZone:"Asia/Jakarta",dateStyle:"medium",timeStyle:"short"});
export const fmt=(n:number)=>n.toLocaleString("id-ID");
export const rupiah=(n:number)=>"Rp"+fmt(Math.round(n));
export function dates(start:string,end:string){const out:string[]=[];let d=Date.parse(start+"T00:00:00Z"),last=Date.parse(end+"T00:00:00Z");while(Number.isFinite(d)&&d<=last&&out.length<366){out.push(new Date(d).toISOString().slice(0,10));d+=86400000}return out}
export const eventDays=(p:EventChoice)=>dates(wibDate(p.starts),wibDate(new Date(Date.parse(p.ends)-1)));
export const isDate=(s:string)=>typeof s==="string"&&Number.isFinite(Date.parse(s));
const nonneg=(n:unknown)=>typeof n==="number"&&Number.isSafeInteger(n)&&n>=0;
const int=(n:unknown)=>typeof n==="number"&&Number.isSafeInteger(n);
const qc=(v:unknown)=>v==="NORMAL"||v==="DEFECT";
const txt=(v:unknown)=>typeof v==="string"&&v.length>0;
export function validSnapshot(p:unknown,id:string):p is Snapshot{
 if(!p||typeof p!=="object")return false;const x=p as Snapshot;
 if(x.id!==id||!txt(x.name)||!txt(x.phase)||![x.starts,x.ends,x.updated].every(isDate)||!nonneg(x.target)||x.target<=0||!int(x.net)||!nonneg(x.pending_payments)||!nonneg(x.pending_void)||!x.methods||Object.values(x.methods).some(v=>!int(v))||!Array.isArray(x.receipts)||!Array.isArray(x.products))return false;
 if(new Set(x.receipts.map(r=>r.id)).size!==x.receipts.length||new Set(x.products.map(key)).size!==x.products.length)return false;
 return x.products.every(r=>txt(r.variant)&&txt(r.sku)&&txt(r.product)&&txt(r.brand)&&qc(r.qc)&&[r.display,r.reserve,r.blocked].every(nonneg)&&(r.tiang===null||txt(r.tiang)))&&
 x.receipts.every(r=>txt(r.id)&&txt(r.no)&&isDate(r.time)&&txt(r.actor)&&txt(r.cashier)&&nonneg(r.total)&&["completed","void_pending","voided"].includes(r.status)&&Array.isArray(r.items)&&r.items.length>0&&r.items.every(i=>txt(i.variant)&&txt(i.sku)&&qc(i.qc)&&nonneg(i.qty)&&i.qty>0&&nonneg(i.price)&&Number.isSafeInteger(i.qty*i.price))&&Array.isArray(r.payments)&&r.payments.every(i=>txt(i.kind)&&int(i.net)));
}
export function analyze(p:Snapshot,f:Filter){
 const productMap=new Map(p.products.map(x=>[key(x),x]));
 const pass=(m:{brand:string;qc:string})=>(!f.brand||m.brand===f.brand)&&(!f.qc||m.qc===f.qc);
 const matches=(i:Receipt["items"][number])=>pass({brand:productMap.get(key(i))?.brand??"Tanpa brand",qc:i.qc});
 const inDate=(r:Receipt)=>{const d=wibDate(r.time);return (!f.from||d>=f.from)&&(!f.to||d<=f.to)};
 const nonvoid=p.receipts.filter(r=>r.status!=="voided");
 const dateReceipts=nonvoid.filter(inDate),filtered=p.receipts.filter(inDate).filter(r=>r.items.some(matches));
 const filteredSales=filtered.filter(r=>r.status!=="voided");
 const sales=new Map<string,{qty:number;net:number;all:number}>();const totals=new Map<string,number>();
 const byDay=new Map<string,number>(),byHour=new Map<string,number>(),cashiers=new Map<string,{name:string;receipts:number;qty:number;net:number}>(),payments=new Map<string,number>();let qty=0,net=0,dateNet=0;
 let receiptNet=0,itemNet=0,salePaymentNet=0;
 for(const r of nonvoid){receiptNet+=r.total;itemNet+=r.items.reduce((s,i)=>s+i.qty*i.price,0);salePaymentNet+=r.payments.reduce((s,i)=>s+i.net,0);for(const i of r.items)totals.set(key(i),(totals.get(key(i))??0)+i.qty)}
 for(const r of filteredSales){let sum=0;for(const i of r.items.filter(matches)){const k=key(i),old=sales.get(k)??{qty:0,net:0,all:0};old.qty+=i.qty;old.net+=i.qty*i.price;sales.set(k,old);qty+=i.qty;sum+=i.qty*i.price}
 net+=sum;const day=wibDate(r.time),hour=wibHour(r.time);byDay.set(day,(byDay.get(day)??0)+sum);byHour.set(hour,(byHour.get(hour)??0)+sum)}
 for(const r of dateReceipts){dateNet+=r.total;const c=cashiers.get(r.actor)??{name:r.cashier,receipts:0,qty:0,net:0};c.receipts++;c.qty+=r.items.reduce((s,i)=>s+i.qty,0);c.net+=r.total;cashiers.set(r.actor,c);for(const i of r.payments)payments.set(i.kind,(payments.get(i.kind)??0)+i.net)}
 const rows:ProductMetrics[]=p.products.filter(pass).map(m=>{const s=sales.get(key(m)),eventSold=totals.get(key(m))??0;
 const status=m.blocked>0?"blocked":m.display===0&&m.reserve>0?"empty":m.display>0&&m.display<=2&&m.reserve>0&&eventSold>0?"low":m.display>0&&eventSold===0?"unsold":"ok";
 return {...m,sold:s?.qty??0,revenue:s?.net??0,eventSold,status}});
 // A missing master row must not silently disappear from filtered sales totals.
 const orphanCount=filteredSales.reduce((s,r)=>s+r.items.filter(i=>matches(i)&&!productMap.has(key(i))).length,0);
 const brandTotals=new Map<string,{brand:string;qty:number;net:number;display:number;reserve:number}>(),qcTotals=new Map<string,{qty:number;net:number}>();
 for(const r of rows){const b=brandTotals.get(r.brand)??{brand:r.brand,qty:0,net:0,display:0,reserve:0};b.qty+=r.sold;b.net+=r.revenue;b.display+=r.display;b.reserve+=r.reserve;brandTotals.set(r.brand,b);const q=qcTotals.get(r.qc)??{qty:0,net:0};q.qty+=r.sold;q.net+=r.revenue;qcTotals.set(r.qc,q)}
 const today=wibDate(p.updated),days=eventDays(p),daily=p.target/Math.max(days.length,1),todayNet=nonvoid.filter(r=>wibDate(r.time)===today).reduce((s,r)=>s+r.total,0);
 const fullDay=new Map<string,number>();for(const r of nonvoid)fullDay.set(wibDate(r.time),(fullDay.get(wibDate(r.time))??0)+r.total);
 return {rows,net,qty,receipts:filteredSales.length,filtered,dateReceipts,dateNet,byDay,byHour,cashiers,payments,brandTotals,qcTotals,today,days,daily,todayNet,fullDay,receiptNet,itemNet,salePaymentNet,
 discrepancy:p.net-receiptNet,itemsDiscrepancy:receiptNet-itemNet,paymentDiscrepancy:receiptNet-salePaymentNet,orphanCount,
 empty:rows.filter(r=>r.status==="empty").length,low:rows.filter(r=>r.status==="low").length,unsold:rows.filter(r=>r.status==="unsold").length,blocked:rows.filter(r=>r.status==="blocked").length};
}

// Target-only classification: never mix regular sales with event SKU/receipt analytics.
export const CLEARANCE_TARGET_ID="19aaeb49-3aeb-422f-9027-30fbda8a45e1";
export const clearanceDays=(p:EventChoice)=>eventDays(p);
type TargetDay={date:string;event:number;regular:number};
export function clearanceTarget(p:Snapshot){
 if(p.id!==CLEARANCE_TARGET_ID)return undefined;
 const today=wibDate(p.updated),days=clearanceDays(p),expected=days.filter(d=>d<=today),raw=p.clearance_target_daily;
 if(!Array.isArray(raw)||raw.length!==expected.length)return null;
 let net=0,event=0,regular=0;const rows:TargetDay[]=[],byDay=new Map<string,number>();
 for(let i=0;i<expected.length;i++){
  const r=raw[i] as TargetDay;
  if(!r||r.date!==expected[i]||!int(r.event)||!int(r.regular)||!int(r.event+r.regular))return null;
  event+=r.event;regular+=r.regular;net+=r.event+r.regular;
  if(![event,regular,net].every(int))return null;
  rows.push(r);byDay.set(r.date,r.event+r.regular);
 }
 return {net,event,regular,rows,byDay,todayNet:byDay.get(today)??(days.includes(today)?null:undefined)};
}

// Date-only clearance summary uses the same validated posting ledger as the cumulative target.
export function clearancePeriod(target:ReturnType<typeof clearanceTarget>,from:string,to:string){
 if(!target)return null;
 const rows=target.rows.filter(r=>(!from||r.date>=from)&&(!to||r.date<=to));
 if(!rows.length)return null;
 const event=rows.reduce((sum,r)=>sum+r.event,0),regular=rows.reduce((sum,r)=>sum+r.regular,0),net=event+regular;
 return [event,regular,net].every(int)?{event,regular,net,from:rows[0].date,to:rows.at(-1)!.date}:null;
}
