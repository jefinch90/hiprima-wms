export type PortfolioVariant = {
 sku:string;sku_key:string;product:string;active:boolean|null;mapped:boolean;
 seller:number|null;paid:number|null;hpp:number|null;units:number|null;pending:number|null;
 normal_physical:number;settled_rows:number;matched_rows:number;suspicious_fee:number;
};
export type PortfolioGroup = {
 account:string;model_key:string;code:string|null;product:string; seller:number|null;paid:number|null;hpp:number|null;pending:number|null;units:number|null;
 settled_rows:number;matched_rows:number;suspicious_fee:number;all_active:boolean;sold_skus:number;in_stock_skus:number;
 last14:number;prev14:number;selling_days:number;net90:number;sold90:number;returned90:number;margin:number|null;variants:PortfolioVariant[];
};
export type PortfolioSummary={seller:number|null;paid:number|null;hpp:number|null;profit:number|null;matched_units:number|null;settled_units:number|null;settled_seller:number|null;pending_seller:number|null;matched_rows:number;settled_rows:number};
export type PortfolioResult={from:string;to:string;account:string;summary:PortfolioSummary;history_days:number;payout_days:number;groups:PortfolioGroup[]};
export type Status='pilot'|'watch'|'hold'|'missing';
export type Proposal={v:PortfolioVariant;current:number|null;suggested:number|null;change:number;deltaSeller:number;deltaProfit:number;reason:string};
export type Ranked={g:PortfolioGroup;status:Status;reason:string;trend:number|null;share:number|null;returnRate:number|null;cap:number;rows:Proposal[];deltaSeller:number;deltaProfit:number;projected:number|null};
const n=(v:number|null|undefined)=>v??0;
export const rate=(a:number|null|undefined,b:number|null|undefined)=>a!=null&&b!=null&&b>0?a/b*100:null;
const valid=(v:PortfolioVariant)=>v.mapped&&v.active===true&&v.settled_rows>0&&v.settled_rows===v.matched_rows&&v.suspicious_fee===0&&n(v.units)>0&&n(v.seller)>0&&n(v.hpp)>0&&v.paid!=null&&v.paid>=0&&v.paid<=n(v.seller);
const basePrice=(v:PortfolioVariant)=>v.seller!=null&&n(v.units)>0&&v.seller>0?v.seller/n(v.units):null;
function row(v:PortfolioVariant,cap:number,scale:number):Proposal{
 const current=basePrice(v), eligible=cap>0&&valid(v)&&v.normal_physical>0&&current!=null;
 const proposed=eligible?Math.floor(current*(1+cap*scale/100)/1000)*1000:null;
 const suggested=proposed!=null&&current!=null&&proposed>current?proposed:null;
 const change=suggested!=null&&current!=null?(suggested/current-1)*100:0;
 return {v,current,suggested,change,deltaSeller:n(v.seller)*change/100,deltaProfit:n(v.paid)*change/100,reason:suggested?'Cek harga aktif, voucher dan stok siap jual':!valid(v)?'Data belum valid':v.normal_physical<=0?'Stok fisik kosong':'Pertahankan'};
}
export function planPortfolio(data:PortfolioResult,target:number):{ranked:Ranked[];scenario:{volume:number;seller:number;profit:number;margin:number|null;deltaSeller:number;deltaProfit:number;gap:number}[];actual:number|null;chosen:number;skuCount:number;variants:number;verifiedGroups:number}{
 const s=data.summary, actual=rate(s.profit,s.seller), canPilot=actual!=null&&actual<target&&data.history_days===28&&data.payout_days===Math.round((Date.parse(data.to)-Date.parse(data.from))/86400000)+1;
 const prelim=data.groups.map(g=>{
   const trend=g.prev14>0?(g.last14/g.prev14-1)*100:null;
   const share=rate(g.seller,s.seller),returnRate=rate(g.returned90,g.sold90);
   const verified=g.margin!=null&&g.settled_rows===g.matched_rows&&g.settled_rows>0&&g.suspicious_fee===0;
   let status:Status='watch',reason='Tunggu sinyal penjualan lebih kuat',cap=0;
   if(!verified){status='missing';reason='HPP atau setoran belum lengkap / tidak valid'}
   else if(!g.all_active){status='hold';reason='SKU tidak aktif atau belum terpetakan'}
   else if(g.margin!>=target){status='hold';reason='Margin produk memadai terhadap acuan; pertahankan'}
   else if(!canPilot){status='watch';reason=actual!=null&&actual>=target?'Target portofolio sudah tercapai':'Cakupan data belum cukup untuk uji harga'}
   else if(trend==null||g.last14<25||g.prev14<20||g.selling_days<14){status='watch';reason='Basis demand masih terlalu kecil untuk uji harga'}
   else if(trend < -5){status='hold';reason='Demand turun; lindungi omzet terlebih dahulu'}
   else if(g.sold_skus===0||g.in_stock_skus/g.sold_skus<.8){status='hold';reason='Stok fisik varian tidak memadai'}
   else if(returnRate==null||returnRate>20){status='watch';reason='Risiko retur tinggi atau belum terukur'}
   else if(!g.variants.some(v=>valid(v)&&v.normal_physical>0)){status='watch';reason='Tidak ada varian valid dengan stok'}
   else {status='pilot';cap=(n(share)>=5||returnRate>12)?3:5;reason='Demand stabil/bertumbuh, stok fisik dan margin historis terverifikasi; cek promo aktif sebelum uji'}
   return {g,status,reason,trend,share,returnRate,cap};
 });
 const ordered=prelim.filter(x=>x.status==='pilot').sort((a,b)=>n(b.g.seller)-n(a.g.seller)||a.g.model_key.localeCompare(b.g.model_key)).slice(0,4);
 const chosenKeys=new Set(ordered.map(x=>x.g.account+'|'+x.g.model_key));
 const selected=prelim.map(x=>x.status==='pilot'&&!chosenKeys.has(x.g.account+'|'+x.g.model_key)?{...x,status:'watch' as Status,reason:'Kandidat berikutnya; batas empat kelompok pada tahap pertama',cap:0}:x);
 function withScale(scale:number){return selected.map(x=>{const rows=x.g.variants.map(v=>row(v,x.cap,scale));const deltaSeller=rows.reduce((a,v)=>a+v.deltaSeller,0),deltaProfit=rows.reduce((a,v)=>a+v.deltaProfit,0), projected=x.g.margin!=null?rate(n(x.g.paid)-n(x.g.hpp)+deltaProfit,n(x.g.seller)+deltaSeller):null;return {...x,rows,deltaSeller,deltaProfit,projected};});}
 function projectedMargin(items:Ranked[]){return rate(n(s.profit)+items.reduce((a,g)=>a+g.deltaProfit,0),n(s.seller)+items.reduce((a,g)=>a+g.deltaSeller,0));}
 let ranked=withScale(1);
 // If the conservative cap already reaches the overall target, find a smaller common scaling. Never raise every product to an individual 37%.
 if(actual!=null&&actual<target&&n(projectedMargin(ranked))>=target){let lo=0,hi=1;for(let i=0;i<18;i++){const mid=(lo+hi)/2;if(n(projectedMargin(withScale(mid)))>=target)hi=mid;else lo=mid;}ranked=withScale(hi);}
 ranked=ranked.map(x=>x.status==='pilot'&&!x.rows.some(v=>v.suggested!=null)?{...x,status:'watch',reason:'Tidak ada kenaikan harga yang memenuhi pembulatan / batas uji'}:x);
 const chosenRows=ranked.flatMap(x=>x.rows).filter(v=>v.suggested!=null);
 const scenario=[0,-5,-10].map(volume=>{const f=1+volume/100;const deltaSeller=chosenRows.reduce((a,r)=>a+(n(r.v.seller)+r.deltaSeller)*f-n(r.v.seller),0);const deltaProfit=chosenRows.reduce((a,r)=>a+(n(r.v.paid)+r.deltaProfit-n(r.v.hpp))*f-(n(r.v.paid)-n(r.v.hpp)),0);const seller=n(s.seller)+deltaSeller,profit=n(s.profit)+deltaProfit;return {volume,seller,profit,margin:rate(profit,seller),deltaSeller,deltaProfit,gap:Math.max(0,seller*target/100-profit)}});
 const priority={pilot:0,watch:1,hold:2,missing:3};
 ranked.sort((a,b)=>priority[a.status]-priority[b.status]||n(b.g.seller)-n(a.g.seller));
 return {actual,ranked,scenario,chosen:ranked.filter(x=>x.status==='pilot').length,skuCount:ranked.reduce((a,x)=>a+x.rows.length,0),variants:chosenRows.length,verifiedGroups:ranked.filter(x=>x.g.margin!=null).length};
}
