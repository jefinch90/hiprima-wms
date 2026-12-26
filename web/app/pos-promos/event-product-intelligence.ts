import {displayKey,everDisplayed,neverDisplay} from "./event-display-history";
import type {ProductMetrics,Receipt} from "./event-sales-analysis";
export type Driver="hero"|"gmv"|"volume"|"slow"|"basket"|"new"|"insufficient";
export const drivers=[{key:"hero",label:"Hero Product",action:"Jaga stok display",tone:"bg-emerald-50 text-emerald-900"},{key:"gmv",label:"GMV Driver",action:"Jaga exposure",tone:"bg-teal-50 text-teal-900"},{key:"volume",label:"Volume Driver",action:"Tarik minat pembeli",tone:"bg-sky-50 text-sky-900"},{key:"basket",label:"Basket Driver",action:"Tawarkan pasangan",tone:"bg-green-50 text-green-900"},{key:"slow",label:"Slow Mover",action:"Evaluasi posisi display",tone:"bg-amber-50 text-amber-900"}] as const;
export type DriverRow=ProductMetrics&{notes:number;penetration:number;bucket:Driver;pair:string|null;pairCount:number;ever:boolean|undefined;firstSeen:string|null};
const median=(n:number[])=>{const v=n.slice().sort((a,b)=>a-b);return v.length?(v[Math.floor((v.length-1)/2)]+v[Math.floor(v.length/2)])/2:0;};
export function productIntelligence(rows:ProductMetrics[],receipts:Receipt[],history:Map<string,string|null>|undefined,asOf:string){
 const scope=new Set(rows.map(displayKey)),byKey=new Map(rows.map(r=>[displayKey(r),r])),notes=new Map<string,number>(),pairs=new Map<string,Map<string,number>>();
 const valid=receipts.filter(r=>r.status!=="voided");
 for(const receipt of valid){
  const ks=[...new Set(receipt.items.map(displayKey).filter(k=>scope.has(k)))];
  for(const k of ks){notes.set(k,(notes.get(k)??0)+1);const p=pairs.get(k)??new Map<string,number>();for(const x of ks)if(x!==k&&byKey.get(x)?.variant!==byKey.get(k)?.variant)p.set(x,(p.get(x)??0)+1);pairs.set(k,p)}
 }
 const positive=rows.filter(r=>(notes.get(displayKey(r))??0)>0&&r.revenue>0);
 // At least two distinct positive products and multiple receipts; ties remain high.
 const usable=positive.length>=2&&valid.length>=2,cutNotes=Math.max(2,median(positive.map(r=>notes.get(displayKey(r))??0))),cutNet=median(positive.map(r=>r.revenue));
 const analyzed:DriverRow[]=rows.map(r=>{
  const k=displayKey(r),n=notes.get(k)??0,ever=everDisplayed(r,history),firstSeen=history?.get(k)??null;
  const mature=firstSeen!==null&&Date.parse(asOf)-Date.parse(firstSeen)>=86400000;
  const highNotes=n>=cutNotes,highNet=r.revenue>=cutNet&&r.revenue>0;
  const pair=[...(pairs.get(k)??new Map<string,number>())].filter(([,c])=>c>=2).sort((a,b)=>b[1]-a[1]||a[0].localeCompare(b[0]))[0];
  let bucket:Driver="insufficient";
  if(neverDisplay(r,history))bucket="new";
  else if(usable&&ever&&r.blocked===0){if(highNet&&highNotes)bucket="hero";else if(highNet)bucket="gmv";else if(highNotes)bucket="volume";else if(mature&&r.display>0)bucket="slow";}
  return {...r,notes:n,penetration:valid.length?n/valid.length*100:0,bucket,pair:pair?byKey.get(pair[0])?.sku+" · "+byKey.get(pair[0])?.qc:null,pairCount:pair?.[1]??0,ever,firstSeen};
 });
 const counts=Object.fromEntries(drivers.map(d=>[d.key,analyzed.filter(r=>d.key==="basket"?r.pairCount>=2:r.bucket===d.key).length])) as Record<Driver,number>;
 const catalogue=analyzed.filter(r=>r.ever||r.reserve+r.display>0||r.eventSold>0);
 const everCount=history?catalogue.filter(r=>r.ever).length:undefined,displayCount=catalogue.filter(r=>r.display>0).length;
 const never=history?analyzed.filter(r=>r.bucket==="new").length:undefined;
 const stock=rows.reduce((n,r)=>n+r.display+r.reserve,0),sold=rows.reduce((n,r)=>n+r.eventSold,0);
 const sellThrough=stock+sold?Math.round(1000*sold/(stock+sold))/10:null;
 return {rows:analyzed,counts,cutNotes,cutNet,usable,never,everCount,displayCount,coverageTotal:catalogue.length,sellThrough};
}
