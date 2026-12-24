import {skuSearchKey,validSkuInput} from "@/utils/sku-search";
import type {RefillRow} from "../pos-promos/EventRefillBoard";
import type {DraftLine} from "./scan-transfer";
export type QC="NORMAL"|"DEFECT";
export type ImportRow={id:number;sku:string;qty:number;qc:QC|"";rack:string};
export type Imported={rows:ImportRow[];blank:number;zero:number};
export type ImportJob={op:"dispatch";p:{id:string;request:string;target:number;lines:{variant_id:string;from_location_id:string;qty:number;confirmed:boolean;expected_display:number}[]}};
export type ImportSession=Imported&{id:string;event:string;name:string;defaultQC:QC|"";allocations:Record<number,Record<string,number>>;posted:Record<number,string>;revision:number;inFlight?:{job:ImportJob;ids:number[]}};
export type ImportGroup={input:ImportRow;row?:RefillRow;lines:DraftLine[];issue:string;needsAllocation?:boolean;qc:QC|"";posted?:string};
const header=(v:unknown)=>String(v??"").trim().toUpperCase().replace(/[\s_-]+/g," ");
const qtyAliases=new Set(["QTY","JUMLAH","QUANTITY","JUMLAH PCS","QTY PCS","PROGRESS YANG SUDAH DISIAPKAN"]);
const codeAliases=new Set(["SKU","BARCODE","SKU / BARCODE","SKU/BARCODE"]);
const qcAliases=new Set(["QC","KONDISI"]);
const rackAliases=new Set(["RAK","RAK ASAL","KODE RAK"]);
export function parseImportSheets(sheets:{data:unknown[][]}[]):Imported{
 const found:{table:unknown[][];i:number;sku:number;qty:number;qc:number;rack:number}[]=[];
 for(const sheet of sheets)for(let i=0;i<Math.min(30,sheet.data.length);i++){
  const h=sheet.data[i].map(header),pick=(a:Set<string>)=>h.findIndex(x=>a.has(x));
  const sku=pick(codeAliases),qty=pick(qtyAliases);
  if(sku>=0&&qty>=0){for(const a of [codeAliases,qtyAliases,qcAliases,rackAliases])if(h.filter(x=>a.has(x)).length>1)throw Error("Judul kolom ganda. Pastikan satu kolom untuk tiap data.");found.push({table:sheet.data,i,sku,qty,qc:pick(qcAliases),rack:pick(rackAliases)});break;}
 }
 if(found.length!==1)throw Error(found.length?"Lebih dari satu tab memiliki kolom SKU dan Qty. Sisakan satu tab data.":"Kolom wajib SKU dan Qty / PROGRESS YANG SUDAH DISIAPKAN tidak ditemukan.");
 const f=found[0];if(f.table.length-f.i>10001)throw Error("Maksimal 10.000 baris per file.");
 const rows:ImportRow[]=[];let blank=0,zero=0;const errors:string[]=[];
 for(let i=f.i+1;i<f.table.length;i++){
  const cells=f.table[i],raw=cells[f.sku],sku=String(raw??"").trim(),v=cells[f.qty];
  if(cells.every(x=>x===null||x===undefined||String(x).trim()===""))continue;
  if(v===null||v===undefined||String(v).trim()===""){blank++;continue;}
  const q=typeof v==="number"?v:typeof v==="string"&&/^\d+(?:\.0+)?$/.test(v.trim())?Number(v):NaN;
  if(!Number.isSafeInteger(q)||q<0||q>2147483647){errors.push("Baris "+(i+1)+": qty harus bilangan bulat ≥ 0");continue;}
  if(!q){zero++;continue;}
  if(typeof raw!=="string"||!validSkuInput(sku)){errors.push("Baris "+(i+1)+": SKU harus berupa teks valid (agar angka nol di depan tidak hilang)");continue;}
  const qc=String(f.qc>=0?cells[f.qc]??"":"").trim().toUpperCase();
  if(qc&&qc!=="NORMAL"&&qc!=="DEFECT"){errors.push("Baris "+(i+1)+": QC harus NORMAL atau DEFECT");continue;}
  const rack=String(f.rack>=0?cells[f.rack]??"":"").trim();
  rows.push({id:i+1,sku,qty:q,qc:qc as QC|"",rack});
 }
 if(errors.length)throw Error(errors.slice(0,6).join(" · ")+(errors.length>6?" · "+(errors.length-6)+" kesalahan lain":""));
 if(!rows.length)throw Error("Tidak ada SKU dengan qty positif.");
 if(rows.length>5000)throw Error("Maksimal 5.000 baris positif; pisahkan file menjadi beberapa tahap.");
 return {rows,blank,zero};
}
const makeLine=(r:RefillRow,rack:RefillRow["racks"][number],qty:number):DraftLine=>({variant_id:r.variant,from_location_id:rack.id,qty,available:rack.qty,expected_display:r.display,sku:r.sku,barcode:r.barcode,qc:r.qc,product:r.product,code:rack.code,confirmed:false});
export function importPlan(stage:ImportSession,rows:RefillRow[]):ImportGroup[]{
 const index=new Map<string,RefillRow[]>();for(const row of rows)for(const code of new Set([skuSearchKey(row.sku),skuSearchKey(row.barcode)])){if(!code)continue;index.set(code,[...(index.get(code)??[]),row]);}
 const groups=stage.rows.map((input):ImportGroup=>{
  const qc=input.qc||stage.defaultQC;
  if(stage.posted[input.id])return {input,qc,posted:stage.posted[input.id],lines:[],issue:""};
  const hits=index.get(skuSearchKey(input.sku))??[],base={input,qc,lines:[] as DraftLine[]};
  if(!qc)return {...base,issue:"Pilih QC untuk baris tanpa QC"};
  if(!hits.length)return {...base,issue:"SKU tidak ada dalam daftar Event"};
  if(new Set(hits.map(r=>r.variant)).size!==1)return {...base,issue:"Kode cocok dengan beberapa SKU; perbaiki kode di Excel"};
  const candidates=hits.filter(r=>r.qc===qc);
  if(candidates.length!==1)return {...base,issue:"SKU / QC tidak terdaftar di Event"};
  const row=candidates[0];
  if(row.shipping||row.receiving||row.blocked)return {...base,row,issue:"Ada kiriman SKU ini yang belum selesai"};
  const racks=row.racks.filter(r=>r.qty>0);
  if(row.main<input.qty||racks.reduce((n,r)=>n+r.qty,0)<input.qty)return {...base,row,issue:"Stok Gudang Utama kurang"};
  if(input.rack){const chosen=racks.filter(r=>skuSearchKey(r.code)===skuSearchKey(input.rack));if(chosen.length!==1||chosen[0].qty<input.qty)return {...base,row,issue:"Rak asal di Excel tidak cocok / saldo kurang"};return {...base,row,lines:[makeLine(row,chosen[0],input.qty)],issue:""};}
  if(racks.length===1)return {...base,row,lines:[makeLine(row,racks[0],input.qty)],issue:""};
  const allocation=stage.allocations[input.id];
  if(!allocation||Object.values(allocation).some(q=>!Number.isSafeInteger(q)||q<0)||Object.values(allocation).reduce((n,q)=>n+q,0)!==input.qty||Object.entries(allocation).some(([id,q])=>q>0&&!racks.some(r=>r.id===id&&r.qty>=q)))return {...base,row,issue:"Pilih / bagi qty sesuai rak asal fisik",needsAllocation:true};
  const lines=racks.filter(r=>(allocation[r.id]??0)>0).map(r=>makeLine(row,r,allocation[r.id]));
  return {...base,row,lines,issue:lines.length>200?"SKU memiliki >200 rak; siapkan tahap terpisah":""};
 });
 const counts=new Map<string,number>();for(const g of groups){const qc=g.qc;if(!qc)continue;const hit=index.get(skuSearchKey(g.input.sku))??[];const ids=new Set(hit.map(r=>r.variant));const k=ids.size===1?[...ids][0]+"|"+qc:"code:"+skuSearchKey(g.input.sku)+"|"+qc;counts.set(k,(counts.get(k)??0)+1);}
 return groups.map(g=>{if(g.posted||!g.qc)return g;const ids=new Set((index.get(skuSearchKey(g.input.sku))??[]).map(r=>r.variant));const k=ids.size===1?[...ids][0]+"|"+g.qc:"code:"+skuSearchKey(g.input.sku)+"|"+g.qc;return (counts.get(k)??0)>1?{...g,lines:[],issue:"SKU dan QC ganda dalam file; gabungkan qty terlebih dahulu",needsAllocation:false}:g;});
}
export function importBatch(groups:ImportGroup[]){const ids:number[]=[],lines:DraftLine[]=[];for(const g of groups){if(g.posted||g.issue||!g.lines.length)continue;if(lines.length+g.lines.length>200)break;ids.push(g.input.id);lines.push(...g.lines);}return {ids,lines:lines.sort((a,b)=>a.code.localeCompare(b.code,undefined,{numeric:true})||a.sku.localeCompare(b.sku)||a.qc.localeCompare(b.qc))};}
const storeKey=(storage:string)=>storage+":imports";
export function loadImports(storage:string):ImportSession[]{if(!storage)return [];const raw=localStorage.getItem(storeKey(storage));if(!raw)return [];const x=JSON.parse(raw);if(!Array.isArray(x)||x.some(s=>!s||typeof s.id!=="string"||typeof s.event!=="string"||!Array.isArray(s.rows)||!s.posted||!s.allocations||!Number.isInteger(s.revision)))throw Error("Riwayat impor lokal tidak valid. Jangan ulangi kiriman sebelum cek Smart Transfer.");return x;}
function writeImports(storage:string,stages:ImportSession[]){if(!storage)throw Error("Sesi pengguna belum siap");localStorage.setItem(storeKey(storage),JSON.stringify(stages));}
export function createImport(storage:string,stage:ImportSession){const all=loadImports(storage);if(all.some(s=>s.event===stage.event&&s.id===stage.id))throw Error("File dengan daftar barang dan jumlah yang sama sudah ada. Buka tahap sebelumnya agar tidak mengirim ganda.");if(all.length>=25)throw Error("Riwayat impor lokal sudah penuh. Hubungi admin; jangan hapus riwayat sebelum cek dokumen.");writeImports(storage,[...all,stage]);}
export function updateImport(storage:string,stage:ImportSession){const all=loadImports(storage),old=all.find(s=>s.event===stage.event&&s.id===stage.id);if(!old||old.inFlight||old.revision!==stage.revision)throw Error("Tahap berubah di tab lain. Muat ulang daftar impor.");const next={...stage,posted:old.posted,revision:old.revision+1};writeImports(storage,all.map(s=>s===old?next:s));return next;}
export function beginImport(storage:string,job:ImportJob,meta:{id:string;ids:number[];revision:number}){const all=loadImports(storage),stage=all.find(s=>s.event===job.p.id&&s.id===meta.id);if(all.some(s=>s.inFlight)||!stage||stage.revision!==meta.revision||!meta.ids.length||new Set(meta.ids).size!==meta.ids.length||meta.ids.some(id=>stage.posted[id]||!stage.rows.some(r=>r.id===id)))throw Error("Tahap impor berubah / ada kiriman tertunda. Buka ulang daftar.");writeImports(storage,all.map(s=>s===stage?{...s,revision:s.revision+1,inFlight:{job,ids:meta.ids}}:s));}
export function recoverImportJob(storage:string):ImportJob|null{const stages=loadImports(storage).filter(s=>s.inFlight);if(stages.length>1)throw Error("Ada lebih dari satu kiriman impor tertunda. Cek Smart Transfer.");return stages[0]?.inFlight?.job??null;}
export function settleImport(storage:string,request:unknown,transfer?:string){if(typeof request!=="string")return;const all=loadImports(storage),stage=all.find(s=>s.inFlight?.job.p.request===request);if(!stage?.inFlight)return;const posted={...stage.posted};if(transfer)for(const id of stage.inFlight.ids)posted[id]=transfer;writeImports(storage,all.map(s=>s===stage?{...s,posted,revision:s.revision+1,inFlight:undefined}:s));}
export async function importDigest(rows:ImportRow[]){const canonical=rows.map(r=>[skuSearchKey(r.sku),r.qty,r.qc,skuSearchKey(r.rack)]).map(x=>JSON.stringify(x)).sort().join("\n");return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(canonical)))).map(x=>x.toString(16).padStart(2,"0")).join("");}
