import {skuSearchKey,rowSkuMatches} from "@/utils/sku-search";
import type {RefillRow} from "../pos-promos/EventRefillBoard";
export type DraftLine={variant_id:string;from_location_id:string;qty:number;available:number;expected_display:number;sku:string;barcode?:string|null;aliases?:string[];qc:string;code:string;product:string;confirmed:boolean};
export type ScanChoice={row:RefillRow;rack:RefillRow["racks"][number]|null;remaining:number;reason:string};
export const lineKey=(v:Pick<DraftLine,"variant_id"|"from_location_id">)=>v.variant_id+"|"+v.from_location_id;
// Only ignore whitespace and letter case; preserve all digits and punctuation.
const normalize=skuSearchKey;
export function scanChoices(code:string,rows:RefillRow[],draft:DraftLine[]):ScanChoice[]{
 const value=normalize(code);if(!value)return [];
 const matched=rows.filter(r=>rowSkuMatches(r,code));
 const unique=new Map<string,ScanChoice>();
 for(const row of matched){
  const racks=row.racks.length?row.racks:[null];
  for(const rack of racks){
   const used=draft.find(d=>d.variant_id===row.variant&&d.from_location_id===rack?.id)?.qty??0;
   const remaining=Math.max(0,(rack?.qty??0)-used);
   const reason=row.shipping||row.receiving||row.blocked?"Masih ada kiriman dalam proses":!rack?"Tidak ada stok di Gudang Utama":!remaining?"Saldo rak sudah habis":"";
   unique.set(row.variant+"|"+row.qc+"|"+(rack?.id??"-"),{row,rack,remaining,reason});
  }
 }
 return [...unique.values()];
}
export function appendScan(draft:DraftLine[],choice:ScanChoice):DraftLine[]|null{
 if(choice.reason||!choice.rack||choice.remaining<1)return null;
 const {row,rack}=choice;
 const i=draft.findIndex(d=>d.variant_id===row.variant&&d.from_location_id===rack.id);
 if(i>=0){const old=draft[i];if(old.qc!==row.qc||old.expected_display!==row.display||old.qty>=rack.qty||!old.confirmed)return null;
  return draft.map((d,j)=>j===i?{...d,qty:d.qty+1,available:rack.qty}:d);
 }
 if(draft.length>=200)return null;
 return [{variant_id:row.variant,from_location_id:rack.id,qty:1,available:rack.qty,expected_display:row.display,sku:row.sku,barcode:row.barcode,aliases:row.aliases,qc:row.qc,code:rack.code,product:row.product,confirmed:true},...draft];
}
export function scanLineIssue(d:DraftLine,rows:RefillRow[]):string{
 const row=rows.find(r=>r.variant===d.variant_id&&r.qc===d.qc);
 if(!row)return "SKU/kondisi tidak lagi tersedia untuk Event";
 if(row.shipping||row.receiving||row.blocked)return "Ada kiriman SKU ini yang belum selesai";
 if(row.display>d.expected_display)return "Display bertambah, periksa ulang barang";
 const rack=row.racks.find(r=>r.id===d.from_location_id);
 if(!rack||rack.qty<d.qty)return "Saldo rak berubah, periksa ulang";
 if(!d.confirmed||!Number.isInteger(d.qty)||d.qty<1)return "Jumlah fisik belum sesuai";
 return "";
}
