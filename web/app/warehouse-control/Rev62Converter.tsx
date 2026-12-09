"use client";
import { useState } from "react";
import type { Worksheet, Cell } from "exceljs";
import { readSafeXlsx } from "@/utils/xlsxSafety";

type Rack={warehouse:string;area:string;rack:string;name:string};
type Stock={sku:string;warehouse:string;rack:string;qty:number};
const key=(...s:string[])=>JSON.stringify(s);
const normal=(s:string)=>s.trim().toUpperCase();
export const rackCodeOK=(s:string)=>/^[A-Z0-9][A-Z0-9_.-]{0,39}$/.test(s)&&!/^\d+(?:\.\d+)?[A-Z]+-\d+(?:\.\d+)?[A-Z]+$/.test(s);
function txt(c:Cell,where:string){if(c.value==null)return "";if(c.formula||!(["string","number"].includes(typeof c.value)))throw Error(where+": gunakan nilai asli, bukan formula");return String(c.value).trim();}
function id(c:Cell,where:string){const v=txt(c,where);if(v&&typeof c.value!=="string")throw Error(where+": kode wajib berupa Text");return v;}
function qty(c:Cell,where:string,blankZero=false){const t=txt(c,where);if(!t&&blankZero)return 0;if(!/^\d+$/.test(t)||!Number.isSafeInteger(Number(t))||Number(t)>999999999)throw Error(where+": Qty wajib bilangan bulat nonnegatif");return Number(t);}
export function splitNormal(detail:string,members:string,expected:number){
 const lines=detail.split(/\r?\n/).map(x=>x.trim()).filter(Boolean);
 const list=members.split(/\r?\n/).map(normal).filter(Boolean);
 if(!lines.length||!list.length)throw Error("Rincian dan daftar rak fisik wajib lengkap");
 const out=lines.map(x=>{const m=x.match(/^([^=]+)=(\d+)$/);if(!m||!Number.isSafeInteger(Number(m[2]))||Number(m[2])>999999999)throw Error("Format Kode=Qty salah: "+x);return {rack:normal(m[1]),qty:Number(m[2])};});
 const codes=out.map(x=>x.rack);if(new Set(codes).size!==codes.length||new Set(list).size!==list.length||codes.length!==list.length||codes.some(x=>!list.includes(x)))throw Error("Daftar rak tidak cocok atau duplikat");
 if(out.reduce((a,x)=>a+x.qty,0)!==expected)throw Error("Total rincian tidak sama dengan Qty Normal");return out;
}
function rows(ws:Worksheet,headers:string[]){for(let i=0;i<headers.length;i++)if(txt(ws.getRow(1).getCell(i+1),ws.name)!==headers[i])throw Error("Header template salah: "+ws.name+" / "+headers[i]);const result:number[]=[];ws.eachRow((r,n)=>{if(n>1&&headers.some((_,i)=>r.getCell(i+1).value!=null&&r.getCell(i+1).text.trim()!==""))result.push(n);});return result;}
function addStock(map:Map<string,Stock>,s:Stock){if(!s.qty)return;const k=key(s.sku,s.warehouse,s.rack);if(map.has(k))throw Error("Duplikasi SKU/gudang/rak: "+k);map.set(k,s);}
export default function Rev62Converter(){
 const [source,setSource]=useState<File|null>(null),[template,setTemplate]=useState<File|null>(null),[busy,setBusy]=useState(false),[msg,setMsg]=useState(""),[result,setResult]=useState<{bytes:Uint8Array;normal:number;utama:number;store:number;defect:number;reject:number;rows:number;defaults:number;ambiguous:number}|null>(null);
 async function convert(){if(!source||!template||busy)return;setBusy(true);setMsg("");setResult(null);try{
  if([source,template].some(f=>!f.name.toLowerCase().endsWith(".xlsx")||f.size>10*1024*1024))throw Error("Gunakan XLSX maksimal 10 MB per file");
  const {Workbook}=await import("exceljs");const src=new Workbook(),wb=new Workbook();await src.xlsx.load(await readSafeXlsx(source));await wb.xlsx.load(await readSafeXlsx(template));
  const master=wb.getWorksheet("Master SKU & Pricing"),rackSheet=wb.getWorksheet("Master Rak"),stockSheet=wb.getWorksheet("Opening Stock");
  if(!master||!rackSheet||!stockSheet||!wb.getWorksheet("Master Product"))throw Error("Template integrated import 4 sheet wajib lengkap");
  const skus=new Set<string>();for(const n of rows(master,["SKU","Product Code","Warna","Size","Barcode","HPP","Harga Jual","Alasan Harga"])){const v=id(master.getRow(n).getCell(1),"Master SKU "+n);if(!v||skus.has(v))throw Error("SKU master kosong/duplikat: "+v);skus.add(v);}
  const racks:Rack[]=[];for(const n of rows(rackSheet,["Gudang","Area","Kode Rak","Nama Rak"])){const r=rackSheet.getRow(n);const a={warehouse:normal(txt(r.getCell(1),"Master Rak")),area:normal(txt(r.getCell(2),"Master Rak")),rack:normal(id(r.getCell(3),"Master Rak")),name:txt(r.getCell(4),"Master Rak")};if(!["UTAMA","STORE"].includes(a.warehouse)||!["NORMAL","DEFECT","REJECT"].includes(a.area)||!rackCodeOK(a.rack)||racks.some(x=>x.warehouse===a.warehouse&&x.rack===a.rack))throw Error("Master Rak tidak valid: "+a.rack);racks.push(a);}
  const findRack=(w:string,c:string,area:string)=>{const a=racks.filter(r=>r.warehouse===w&&r.area===area&&(r.rack===normal(c)||(r.name&&normal(r.name)===normal(c))));if(a.length!==1)throw Error("Rak tidak terdaftar atau ambigu: "+w+"/"+c+"/"+area);return a[0].rack;};
  const out=new Map<string,Stock>(),qcActual=new Map<string,number>(),qcExpected=new Map<string,number>();
  // Preserve the explicitly prepared QC rows in the target template. Never infer STORE QC from Rev6.2.
  for(const n of rows(stockSheet,["SKU","Gudang","Kode Rak","Qty"])){const r=stockSheet.getRow(n),sku=id(r.getCell(1),"Opening Stock"),warehouse=normal(txt(r.getCell(2),"Opening Stock")),rack=normal(id(r.getCell(3),"Opening Stock")),q=qty(r.getCell(4),"Opening Stock");const m=racks.find(x=>x.warehouse===warehouse&&x.rack===rack);if(!m||!skus.has(sku))throw Error("Opening Stock tidak sesuai master: "+sku+"/"+rack);if(m.area!=="NORMAL"){addStock(out,{sku,warehouse,rack,qty:q});if(warehouse==="UTAMA"){const k=key(sku,m.area);qcActual.set(k,(qcActual.get(k)??0)+q);}}}
  const candidates=new Map<string,Set<string>>();let normalTotal=0;const expectedWarehouse:Record<string,number>={UTAMA:0,STORE:0};const errors:string[]=[];
  for(const [sheet,w,qhead,rhead] of [["Data Warehouse Utama","UTAMA","Stok Tersedia","Lokasi"],["Data Warehouse Offline Store","STORE","Qty Normal","Nomor Rak"]]){
   const ws=src.getWorksheet(sheet);if(!ws)throw Error("Sheet Rev6.2 tidak ditemukan: "+sheet);
   const cols=new Map<string,number>();ws.getRow(1).eachCell((c,i)=>cols.set(c.text.trim().split("\n")[0].trim(),i));
   for(const h of ["Kode Barang",qhead,rhead,"Daftar Rak Fisik","Rincian Rak Normal",...(w==="UTAMA"?["Stok Defect","Stok Reject"]:[])])if(!cols.has(h))throw Error(sheet+": header tidak ditemukan: "+h);
   ws.eachRow((r,n)=>{if(n===1)return;const get=(h:string)=>r.getCell(cols.get(h)!);const label=sheet+" baris "+n;try{
    const sku=id(get("Kode Barang"),label);if(!sku){if(txt(get(qhead),label)||txt(get(rhead),label))throw Error("SKU kosong");return;}
    if(!skus.has(sku))throw Error("SKU tidak persis sama dengan master: "+sku);
    const q=qty(get(qhead),label),loc=txt(get(rhead),label),detail=txt(get("Rincian Rak Normal"),label),members=txt(get("Daftar Rak Fisik"),label);
    if(!detail&&!members&&(/&/.test(loc)||/\d+[A-Z]\s*-\s*\d/i.test(loc)))throw Error("Rak gabungan wajib dirinci, tidak boleh diimpor sebagai rak tunggal");
    const parts=detail||members?splitNormal(detail,members,q):[{rack:loc,qty:q}];
    const ck=key(sku,w),set=candidates.get(ck)??new Set<string>();
    for(const p of parts){if(!p.rack)throw Error("Lokasi NORMAL wajib diisi termasuk stok nol");const rack=findRack(w,p.rack,"NORMAL");if(set.has(rack)&&p.qty>0&&out.has(key(sku,w,rack)))throw Error("SKU/rak berulang");set.add(rack);addStock(out,{sku,warehouse:w,rack,qty:p.qty});}
    candidates.set(ck,set);normalTotal+=q;expectedWarehouse[w]+=q;
    if(w==="UTAMA")for(const [h,a] of [["Stok Defect","DEFECT"],["Stok Reject","REJECT"]]){const k=key(sku,a);qcExpected.set(k,(qcExpected.get(k)??0)+qty(get(h),label,true));}
   }catch(e){errors.push(label+": "+(e instanceof Error?e.message:String(e)));}});
  }
  for(const k of new Set([...qcExpected.keys(),...qcActual.keys()]))if((qcExpected.get(k)??0)!==(qcActual.get(k)??0))errors.push("QC UTAMA belum cocok di template: "+k+" / asal "+(qcExpected.get(k)??0)+" / template "+(qcActual.get(k)??0));
  if(errors.length)throw Error(errors.length+" masalah. Perbaiki sebelum konversi:\n"+errors.slice(0,40).join("\n"));
  if([...out.values()].filter(x=>racks.some(r=>r.warehouse===x.warehouse&&r.rack===x.rack&&r.area==="NORMAL")).reduce((a,x)=>a+x.qty,0)!==normalTotal)throw Error("Rekonsiliasi total NORMAL gagal");
  stockSheet.spliceRows(2,Math.max(0,stockSheet.rowCount-1));for(const v of out.values())stockSheet.addRow([v.sku,v.warehouse,v.rack,v.qty]);
  for(const name of ["Default Location","Default Candidates"]){const old=wb.getWorksheet(name);if(old)wb.removeWorksheet(old.id);}
  const d=wb.addWorksheet("Default Location"),c=wb.addWorksheet("Default Candidates");d.addRow(["SKU","Gudang","Kode Rak"]);c.addRow(["SKU","Gudang","Pilihan Rak Fisik"]);let ambiguous=0;
  for(const [k,set] of candidates){const [sku,w]=JSON.parse(k) as string[];const list=[...set].sort();d.addRow([sku,w,list.length===1?list[0]:""]);c.addRow([sku,w,list.join(", ")]);if(list.length!==1)ambiguous++;}
  for(const sh of [d,c]){sh.columns.forEach(col=>{col.width=32;col.numFmt="@";});sh.getRow(1).font={bold:true};sh.views=[{state:"frozen",ySplit:1}];}
  const stockRows=[...out.values()];const sum=(w:string|null,area:string)=>stockRows.filter(s=>(!w||s.warehouse===w)&&racks.some(r=>r.warehouse===s.warehouse&&r.rack===s.rack&&r.area===area)).reduce((total,s)=>total+s.qty,0);
  const utama=sum("UTAMA","NORMAL"),store=sum("STORE","NORMAL");if(utama!==expectedWarehouse.UTAMA||store!==expectedWarehouse.STORE)throw Error("Rekonsiliasi NORMAL per gudang gagal");
  const bytes=new Uint8Array(await wb.xlsx.writeBuffer() as ArrayBuffer);
  setResult({bytes,normal:normalTotal,utama,store,defect:sum(null,"DEFECT"),reject:sum(null,"REJECT"),rows:stockRows.length,defaults:candidates.size-ambiguous,ambiguous});
  setMsg("Konversi lokal berhasil. Periksa ringkasan dan unduh hasil. Tidak ada database diubah.");
 }catch(e){setMsg(e instanceof Error?e.message:String(e));}finally{setBusy(false);}}
 function download(){if(!result||busy)return;const bytes=new Uint8Array(result.bytes.length);bytes.set(result.bytes);const url=URL.createObjectURL(new Blob([bytes.buffer],{type:"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"}));const a=document.createElement("a");a.href=url;a.download="HiPRIMA_V471_Opening_Stock_Prepared.xlsx";a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}
 const change=(kind:"source"|"template",file:File|null)=>{if(kind==="source")setSource(file);else setTemplate(file);setResult(null);setMsg("");};
 const fmt=(n:number)=>n.toLocaleString("id-ID");
 return <section className="min-w-0 rounded-2xl border border-slate-200 bg-white p-5 space-y-4"><div><p className="text-xs font-semibold text-violet-700">LANGKAH 2 · KONVERSI LOKAL</p><h2 className="mt-1 text-lg font-bold">Siapkan saldo per rak fisik</h2><p className="mt-2 text-sm text-slate-600">Gunakan file cleansing final Rev6.2 dan template master/QC yang sudah dilengkapi. Hanya saldo NORMAL diganti; QC template dipertahankan dan QC UTAMA direkonsiliasi. QC STORE wajib diperiksa terpisah.</p></div><div className="grid gap-3 md:grid-cols-2">{([{key:"source",title:"Data cleansing final",file:source,desc:"Rev6.2 · kedua gudang"},{key:"template",title:"Template master & QC",file:template,desc:"4 sheet wajib · master baru & QC aktual"}] as const).map(x=><label key={x.key} className="min-w-0 rounded-xl border border-dashed border-violet-300 bg-violet-50/30 p-4"><span className="block text-sm font-semibold">{x.title}</span><span className="mb-3 block text-xs text-slate-500">{x.desc}</span><input className="block w-full min-w-0 text-xs file:mr-2 file:rounded-lg file:border-0 file:bg-violet-100 file:px-3 file:py-2 file:text-violet-900" type="file" accept=".xlsx" disabled={busy} onChange={e=>change(x.key,e.target.files?.[0]??null)}/><span className="mt-2 block break-all text-xs text-slate-600">{x.file?x.file.name:"Belum dipilih"}</span></label>)}</div><button type="button" className="rounded-xl bg-slate-900 px-4 py-2 text-sm text-white disabled:opacity-40" disabled={!source||!template||busy} onClick={()=>void convert()}>{busy?"Memeriksa...":"Konversi & Validasi Lokal"}</button>{msg&&<pre className={`max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-xl p-3 text-xs ${result?"bg-emerald-50 text-emerald-900":"bg-amber-50 text-amber-900"}`} role="status">{msg}</pre>}{result&&<div className="space-y-3 rounded-xl border border-emerald-200 p-4"><h3 className="font-semibold">Ringkasan hasil konversi</h3><div className="grid grid-cols-2 gap-2 lg:grid-cols-4">{[{t:"Normal Utama",v:result.utama},{t:"Normal Store",v:result.store},{t:"Total NORMAL",v:result.normal},{t:"Selisih NORMAL",v:0},{t:"Defect template",v:result.defect},{t:"Reject template",v:result.reject},{t:"Baris saldo",v:result.rows},{t:"Default perlu dipilih",v:result.ambiguous}].map(x=><div key={x.t} className="min-w-0 rounded-lg bg-slate-50 p-3"><p className="text-xs text-slate-600">{x.t}</p><p className="mt-1 text-lg font-bold tabular-nums">{fmt(x.v)}</p></div>)}</div><p className="text-xs text-slate-600">{fmt(result.defaults)} default rak tunggal diusulkan. Lengkapi sheet Default Location untuk SKU multi-rak dan periksa QC STORE. Hasil lokal bukan persetujuan import atau validasi master backend.</p><button type="button" onClick={download} className="rounded-xl bg-emerald-700 px-4 py-2 text-sm font-semibold text-white">Download hasil konversi</button></div>}</section>;
}
