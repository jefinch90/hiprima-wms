import {displayWholeRupiah,wholeRupiahInput} from "@/utils/rupiah";
export type Product={id:string;model:string;sku:string;name:string;master:number;regular:boolean};
export type Line={id:string;sku:string;qc:string;master:number;price:number;eligible:boolean};
export const money=(n:number)=>'Rp'+n.toLocaleString('id-ID');
export const key=(s:string)=>s.trim().toUpperCase();
export const format=displayWholeRupiah;
export function parsePrice(s:string){
 const value=wholeRupiahInput(s);
 return value===null||value===""?0:Number(value);
}
export function validate(input:string[][],catalog:Product[]){
 const map=new Map<string,Product|null>(),seen=new Set<string>(),rows:Line[]=[],errors:string[]=[];
 for(const p of catalog){const k=key(p.sku);map.set(k,map.has(k)?null:p)}
 input.forEach(([s='',q='',raw='',ok='',...rest],i)=>{
  if(![s,q,raw,ok,...rest].some(x=>x.trim()))return;
  const sku=key(s),qc=key(q),p=map.get(sku),cut=parsePrice(raw),price=(p?.master??0)-cut,k=sku+'|'+qc;
  const reason=rest.some(x=>x.trim())?'Kolom berlebih':!p?'SKU tidak dikenal atau ambigu':!['NORMAL','DEFECT'].includes(qc)?'QC tidak valid':seen.has(k)?'SKU dan QC ganda':!Number.isSafeInteger(p.master)||p.master<1?'Harga master harus rupiah bulat':!Number.isSafeInteger(cut)||cut<1||price<1?'Potongan wajib positif dan di bawah master':qc!=='NORMAL'&&key(ok)!=='YA'?'Konfirmasi layak jual dengan YA':'';
  if(reason||!p)errors.push('Baris '+(i+1)+' · '+sku+' · '+reason);
  else {seen.add(k);rows.push({id:p.id,sku:p.sku,qc,price,master:p.master,eligible:true})}
 });
 const prices=new Map<string,number>();for(const r of rows){if(prices.has(r.id)&&prices.get(r.id)!==r.price)errors.push(r.sku+" · Potongan berbeda antar QC");prices.set(r.id,r.price)}
 if(!rows.length&&!errors.length)errors.push('Belum ada harga');
 if(rows.length>20000)errors.push('Maksimal 20.000 baris');
 return {rows,errors};
}
