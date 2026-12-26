"use client";
import {useEffect,useRef,useState} from "react";
import {ArrowLeft,ScanLine,Camera,MapPin,Layers,RefreshCw,CheckCircle2,Undo2,Trash2,AlertTriangle,Search,X,Plus} from "lucide-react";
import CameraScanner from "../pos/CameraScanner";
import {skuSearchKey,rowSkuCodes,rowSkuMatches} from "@/utils/sku-search";
import type {RefillRow} from "../pos-promos/EventRefillBoard";
import styles from "./scan-transfer.module.css";
import EventQuickCorrection,{type QuickTarget} from "./EventQuickCorrection";
export type DisplayLocation={id:string;code:string};
export type DisplayPosition={variant:string;qc:string;location:string;code:string};
type Line={row:RefillRow;qty:number;expected_display:number};
type SavedDraft={location:string;qc:string;lines:Line[]};
export const displayDraftKey=(actor:string,event:string)=>"hiprima:event-display:draft:v1:"+actor+":"+event;
export function readDisplayDraft(storage:string):SavedDraft|null{
 if(!storage||typeof window==="undefined")return null;
 try{const raw=sessionStorage.getItem(storage);if(!raw)return null;const x=JSON.parse(raw) as SavedDraft;
 if(typeof x.location!=="string"||!["NORMAL","DEFECT"].includes(x.qc)||!Array.isArray(x.lines)||!x.lines.length||x.lines.length>200)return null;
 if(x.lines.some(d=>!d.row||typeof d.row.variant!=="string"||typeof d.row.sku!=="string"||!["NORMAL","DEFECT"].includes(d.row.qc)||!Number.isSafeInteger(d.qty)||d.qty<1||!Number.isSafeInteger(d.expected_display)||d.expected_display<0)||new Set(x.lines.map(d=>d.row.variant+"|"+d.row.qc)).size!==x.lines.length)return null;
 return x;}catch{return null}
}
export function clearDisplayDraft(storage:string){try{sessionStorage.removeItem(storage)}catch{/* storage unavailable */}}
export type DisplayAction={op:"display_move"|"display_position";position:string;lines:{variant:string;qc:string;qty?:number;expected_display:number;confirmed:true;previous_position?:string|null}[]};
const btn="inline-flex items-center justify-center gap-2 rounded-lg border px-3 py-2 text-sm font-semibold disabled:opacity-40";
const primary="inline-flex items-center justify-center gap-2 rounded-lg bg-teal-800 text-white px-4 py-2.5 text-sm font-semibold disabled:opacity-40";
const key=(r:{variant:string;qc:string})=>r.variant+"|"+r.qc;
export function findBarcode(rows:RefillRow[],raw:string,qc:string){const k=skuSearchKey(raw);if(!k)return [];const found=rows.filter(r=>rowSkuMatches(r,raw));return new Set(found.map(r=>r.variant)).size>1?[]:found.filter(r=>r.qc===qc)}
export function findManual(rows:RefillRow[],raw:string,qc:string){
 const words=raw.trim().split(/\s+/u).filter(Boolean).map(skuSearchKey);if(!words.length||!qc)return [];
 const exact=skuSearchKey(raw);
 return rows.filter(r=>r.qc===qc&&([...rowSkuCodes(r),r.product].some(v=>skuSearchKey(v).includes(exact))||words.every(w=>[...rowSkuCodes(r),r.product].some(v=>skuSearchKey(v).includes(w))))).sort((a,b)=>Number([b.sku,b.barcode].some(v=>skuSearchKey(v)===exact))-Number([a.sku,a.barcode].some(v=>skuSearchKey(v)===exact))||a.sku.localeCompare(b.sku));
}
function QtyInput({qty,onSave,disabled,sku}:{qty:number;onSave:(qty:number)=>boolean;disabled:boolean;sku:string}){
 const [value,setValue]=useState(String(qty));useEffect(()=>setValue(String(qty)),[qty]);
 function commit(){const n=/^\d+$/.test(value)?Number(value):NaN;if(n===qty||!onSave(n))setValue(String(qty));}
 return <input type="text" inputMode="numeric" pattern="[0-9]*" aria-label={"Jumlah fisik "+sku} className="w-16 rounded-lg border p-2 text-center font-semibold text-teal-900" value={value} disabled={disabled} onChange={e=>setValue(e.target.value)} onBlur={commit} onKeyDown={e=>{if(e.key==="Enter"){e.preventDefault();e.currentTarget.blur()}}}/>;
}
export default function EventDisplayScan({rows,locations,positions,working,canWork,onBack,onRefresh,onPost,onCorrection,onEditing,storage,initialMode="scan"}:{initialMode?:"scan"|"position";storage:string;rows:RefillRow[];locations:DisplayLocation[];positions:DisplayPosition[];working:boolean;canWork:boolean;onBack:()=>void;onRefresh:()=>void;onPost:(a:DisplayAction)=>void;onCorrection:(position:string)=>void;onEditing?:(editing:boolean)=>void}){
 const [saved]=useState(()=>readDisplayDraft(storage));
 const [location,setLocation]=useState(saved?.location??""),[qc,setQC]=useState(saved?.qc??""),[query,setQuery]=useState(""),[draft,setDraft]=useState<Line[]>(saved?.lines??[]),[camera,setCamera]=useState(false),[review,setReview]=useState(false),[confirm,setConfirm]=useState(false),[message,setMessage]=useState(saved?"Lanjutkan pemeriksaan draf yang tersimpan.":"Pilih satu tiang dan kondisi barang sebelum mulai scan."),[bad,setBad]=useState(false),[last,setLast]=useState(""),[mode,setMode]=useState<"scan"|"position">(saved?"scan":initialMode),[positionRow,setPositionRow]=useState<RefillRow|null>(null),[positionBefore,setPositionBefore]=useState<string|null>(null);
 const [quickCorrection,setQuickCorrection]=useState<QuickTarget|null>(null),[shortage,setShortage]=useState<RefillRow|null>(null);
 const [quickMove,setQuickMove]=useState<{row:RefillRow;from:string;to:string}|null>(null),[quickConfirm,setQuickConfirm]=useState(false);
 useEffect(()=>{onEditing?.(!!draft.length||!!positionRow||!!quickMove||!!quickCorrection||camera);return()=>onEditing?.(false)},[draft.length,positionRow,quickMove,quickCorrection,camera,onEditing]);
 const [saveFailed,setSaveFailed]=useState(false);
 const [manual,setManual]=useState(false),[manualQuery,setManualQuery]=useState("");
 const manualInput=useRef<HTMLInputElement>(null);
 const input=useRef<HTMLInputElement>(null),current=useRef(draft);current.current=draft;
 const map=new Map(positions.map(p=>[p.variant+"|"+p.qc,p]));
 const total=draft.reduce((n,d)=>n+d.qty,0);
 const selected=locations.find(l=>l.id===location);
 const canScan=canWork&&!working&&!quickMove&&!quickCorrection&&!!qc&&!!selected;
 const manualMatches=manual?findManual(rows,manualQuery,qc):[];
 function say(s:string,e=false){setMessage(s);setBad(e);if(!e)setShortage(null)}
 function focus(){requestAnimationFrame(()=>input.current?.focus())}
 function persist(next:Line[],loc=location,condition=qc){
  try{if(next.length)sessionStorage.setItem(storage,JSON.stringify({location:loc,qc:condition,lines:next}));else sessionStorage.removeItem(storage);setSaveFailed(false)}catch{setSaveFailed(true)}
 }
 function changed(next:Line[]){current.current=next;setDraft(next);persist(next);setReview(false);setConfirm(false)}
 useEffect(()=>{if(draft.length)persist(draft)},[location,qc]);
 useEffect(()=>{if(!draft.length)return;const warn=(e:BeforeUnloadEvent)=>{e.preventDefault();e.returnValue=""};window.addEventListener("beforeunload",warn);return()=>window.removeEventListener("beforeunload",warn)},[draft.length]);
 function scan(raw:string){
  if(!canScan)return;const matches=findBarcode(rows,raw,qc);setQuery("");
  if(matches.length!==1){say("Barcode tidak cocok atau memiliki beberapa varian. Coba Cari manual dan cocokkan tag fisik.",true);focus();return}
  selectRow(matches[0])
 }
 function selectRow(r:RefillRow){
  if(!canScan||r.qc!==qc)return;
  const p=map.get(key(r)),old=current.current.find(d=>key(d.row)===key(r));
  if(mode==="position"){
   if(r.display===0&&!p){say("SKU belum ada di display; gunakan mode Scan Display.",true);return}
   setManual(false);setManualQuery("");setPositionRow(r);setPositionBefore(p?.location??null);setConfirm(false);say("Periksa seluruh "+r.display+" pcs display aktual di "+selected!.code+".");return
  }
  if(p&&p.location!==location){say(r.sku+" sudah berada di "+p.code+". Refill ke posisi yang sama atau ubah posisi dulu.",true);focus();return}
  if(!p&&r.display>0){say("SKU sudah terpajang. Catat posisi barang yang sudah ada terlebih dahulu.",true);focus();return}
  if(r.blocked){say("SKU memiliki stok tertahan/koreksi. Periksa status dahulu.",true);focus();return}
  if((r.reserve??0)<(old?.qty??0)+1){setShortage(r);say("Saldo Cadangan Lt. 3 tidak cukup. Jika fisik berbeda, gunakan Koreksi Qty.",true);focus();return}
  if(!old&&current.current.length>=200){say("Maksimal 200 SKU × QC per sesi. Review lalu posting dulu.",true);return}
  if(old&&r.display>old.expected_display){say("Saldo display bertambah. Periksa ulang draf.",true);return}
  changed(old?current.current.map(d=>key(d.row)===key(r)?{...d,qty:d.qty+1}:d):[{row:r,qty:1,expected_display:r.display},...current.current]);setLast(key(r));setQuery("");setManual(false);setManualQuery("");say(r.sku+" · "+r.qc+" · +1 pcs · "+selected!.code+(r.shipping||r.receiving?" · Hanya saldo Lt.3; kiriman belum dihitung":""));focus()
 }
 function adjustQty(d:Line,n:number){
  if(working||!canWork)return false;const live=rows.find(r=>key(r)===key(d.row));
  const old=current.current.find(x=>key(x.row)===key(d.row));if(!old||!live)return false;
  if(!Number.isSafeInteger(n)||n<1||n>(live.reserve??0)){if(Number.isSafeInteger(n)&&n>(live.reserve??0))setShortage(live);say("Jumlah melebihi saldo cadangan. Qty draf tidak diubah; gunakan Koreksi Qty jika jumlah fisik berbeda.",true);return false;}
  if(n>old.qty&&issue(old)){say("Saldo atau posisi berubah. Muat ulang dan periksa barang.",true);return false;}
  changed(current.current.map(x=>key(x.row)===key(d.row)?{...x,qty:n}:x));setLast("");say(d.row.sku+" · "+n+" pcs pada draf "+selected?.code);return true;
 }
 function undo(){if(!last)return;changed(current.current.flatMap(d=>key(d.row)!==last?[d]:d.qty>1?[{...d,qty:d.qty-1}]:[]));setLast("");say("Scan terakhir dibatalkan.");focus()}
 function issue(d:Line){const r=rows.find(x=>key(x)===key(d.row)),p=map.get(key(d.row));
  if(!selected)return "Tiang tujuan tidak tersedia";
  if(!r)return "SKU / QC tidak tersedia di Event";
  if(p&&p.location!==location)return "Sudah tercatat di "+p.code+" · tujuan "+selected.code;
  if(!p&&r.display>0)return "Sudah ada di display, posisi belum tercatat";
  if(r.blocked)return "Ada stok tertahan/koreksi. Periksa status terlebih dahulu";
  if((r.reserve??0)<d.qty)return "Cadangan tersisa "+(r.reserve??0)+" pcs, draf "+d.qty+" pcs";
  if(r.display>d.expected_display)return "Saldo display bertambah · cek fisik sebelum lanjut";
  return "";
 }
 const issues=draft.filter(d=>issue(d));
 const invalid=issues.length>0;
 useEffect(()=>{if(invalid){setReview(false);setConfirm(false)}},[invalid]);
 const freshPosition=positionRow?rows.find(x=>key(x)===key(positionRow)):null;
 const positionValid=!!freshPosition&&freshPosition.display===positionRow?.display&&(map.get(key(freshPosition))?.location??null)===positionBefore&&!freshPosition.blocked;
 const placed=rows.filter(r=>map.get(key(r))?.location===location).sort((a,b)=>a.sku.localeCompare(b.sku)||a.qc.localeCompare(b.qc));
 const placedTotal=placed.reduce((n,r)=>n+r.display,0),emptyCount=placed.filter(r=>r.display===0).length;
 const quickLive=quickMove?rows.find(r=>key(r)===key(quickMove.row)):undefined;
 const quickValid=!!quickMove&&!!quickLive&&quickLive.display===quickMove.row.display&&!quickLive.blocked&&map.get(key(quickLive))?.location===quickMove.from&&!!quickMove.to&&quickMove.to!==quickMove.from&&locations.some(l=>l.id===quickMove.to);
 function closeQuick(){setQuickMove(null);setQuickConfirm(false);setShortage(null);}
 function openCorrection(r:RefillRow){if(!canWork||working||positionRow||quickMove||!selected||quickCorrection)return;setQuickCorrection({variant:r.variant,qc:r.qc,position:selected.id});setCamera(false);setManual(false);setQuery("");setShortage(null);}
 function finishCorrection(t:QuickTarget,status:string){changed(current.current.filter(d=>key(d.row)!==key(t)));setLast("");setQuickCorrection(null);say(status==="posted"?"Koreksi selesai. Draf SKU ini disesuaikan; barang lain tetap tersimpan.":"Pengajuan koreksi tersimpan. Draf SKU ini tidak akan diposting ganda.");onRefresh();}
 function openQuick(r:RefillRow){if(!canWork||working||draft.length||positionRow||!selected)return;setQuickMove({row:r,from:selected.id,to:""});setQuickConfirm(false);setManual(false);setQuery("");}
 if(quickCorrection)return <div className="space-y-3"><div className="rounded-lg border border-teal-200 bg-teal-50 p-3 text-sm text-teal-900">Draf scan lain tetap tersimpan. Masukkan jumlah fisik total di tiang, bukan qty tambahan.</div><div className="grid gap-4 xl:grid-cols-[minmax(260px,0.85fr)_minmax(0,1.15fr)] items-start"><section className="hidden xl:block rounded-xl border border-slate-200 bg-white p-4 space-y-3"><div className="flex justify-between items-center"><div><h2 className="text-lg font-bold text-teal-900">Scan Display Lt. 1</h2><p className="text-sm text-slate-600">Sesi tetap tersimpan.</p></div><span className="rounded-full bg-teal-100 text-teal-900 px-3 py-1 text-xs font-bold">{selected?.code}</span></div><div className="rounded-lg border border-slate-200 p-3"><p className="text-xs font-semibold text-slate-500">Koreksi SKU</p><b>{rows.find(r=>key(r)===key(quickCorrection))?.sku}</b><p className="text-sm">{quickCorrection.qc} · {selected?.code}</p></div><h3 className="font-semibold">Draf scan saat ini</h3>{draft.length>0?draft.slice(0,8).map(d=><div key={key(d.row)} className="flex justify-between rounded-lg border border-slate-200 p-2 text-sm"><span>{d.row.sku} · {d.row.qc}</span><b>{d.qty} pcs</b></div>):<p className="text-sm text-slate-600">Belum ada barang dalam draf.</p>}<p className="rounded-lg bg-slate-50 p-3 text-xs text-slate-600">Setelah pengajuan/posting, hanya draf SKU yang dikoreksi dilepas agar tidak dicatat dua kali.</p></section><EventQuickCorrection key={quickCorrection.variant+"|"+quickCorrection.qc} target={quickCorrection} inline onBack={()=>setQuickCorrection(null)} onFinished={finishCorrection}/></div></div>
 return <section className="space-y-4 text-slate-800">
 <div className="flex flex-wrap justify-between gap-2 items-center"><div><p className="text-xs uppercase tracking-wide font-bold text-teal-700">CLEARANCE · CADANGAN LT. 3 → DISPLAY LT. 1</p><h1 className="text-2xl font-bold mt-1">Scan Display Lt. 1</h1><p className="text-sm text-slate-600">Atur posisi tiang dan scan hanya barang yang benar-benar dipajang.</p></div><button className={btn} disabled={working} onClick={()=>{if(!draft.length&&!positionRow&&!quickMove&&!camera||window.confirm(saveFailed?"Draf tidak dapat disimpan otomatis. Yakin kembali?":"Kembali? Draf scan tersimpan di tab ini."))onBack()}}><ArrowLeft size={16}/> Kembali</button></div>
 <div className="grid gap-2 grid-cols-3">{["Cadangan Lt. 3","Scan per tiang","Review & posting"].map((s,i)=><div key={s} className={"rounded-xl border p-3 text-sm font-semibold "+((review?i===2:i===1)?"bg-teal-50 border-teal-700 text-teal-900":"bg-white")}><span className="block text-xs text-slate-500">{i+1}</span>{s}</div>)}</div>
 <div className="flex flex-wrap gap-2"><button className={mode==="scan"?primary:btn} disabled={working||!!draft.length} onClick={()=>{closeQuick();setMode("scan");setPositionRow(null);setConfirm(false);setQuery("")}}><ScanLine size={16}/> Scan Display</button><button className={mode==="position"?primary:btn} disabled={working||!!draft.length} onClick={()=>{closeQuick();setMode("position");setPositionRow(null);setConfirm(false);setQuery("")}}><MapPin size={16}/> Catat / ubah posisi</button><button className={btn} disabled={working||!!draft.length||!!positionRow||!!quickMove} onClick={()=>onCorrection(location)}><AlertTriangle size={16}/> Koreksi qty display</button><button className={btn} disabled={working} onClick={onRefresh}><RefreshCw size={16}/> Muat ulang saldo</button></div>
 <div className="grid gap-4 xl:grid-cols-[1.7fr_1fr]">
 <div className="rounded-xl border bg-white p-4 space-y-4"><div className="flex items-center gap-2 font-bold text-teal-900"><MapPin size={20}/> Lokasi display</div><label className="block text-sm font-semibold">Lokasi tujuan<select aria-label="Tiang display" className="block w-full rounded-lg border p-3 mt-1" value={location} disabled={working||draft.length>0} onChange={e=>{closeQuick();setLocation(e.target.value);setPositionRow(null);setConfirm(false);focus()}}><option value="">Pilih lokasi display Lt. 1</option>{locations.map(l=><option key={l.id} value={l.id}>{l.code}</option>)}</select></label>
 <div><p className="text-sm font-semibold mb-2">Kondisi fisik barang</p><div className="flex gap-2">{["NORMAL","DEFECT"].map(q=><button key={q} className={btn+" "+(qc===q?(q==="DEFECT"?"bg-amber-50 border-amber-500 text-amber-900":"bg-teal-50 border-teal-700 text-teal-900"):"")} disabled={working} onClick={()=>{setQC(q);setPositionRow(null);setConfirm(false);setShortage(null);focus()}}>{q==="NORMAL"?"Normal":"Defect"} {qc===q?"✓":""}</button>)}</div><p className="text-xs text-slate-500 mt-2">Barcode asli sama; pilih QC sesuai tag fisik.</p></div>
 <form className="flex flex-wrap gap-2" onSubmit={e=>{e.preventDefault();scan(query)}}><input ref={input} aria-label="Scan barcode produk display" autoComplete="off" className="border rounded-lg p-3 min-w-[160px] flex-1" placeholder="Scan atau ketik barcode SKU" disabled={!canScan} value={query} onChange={e=>setQuery(e.target.value)}/><button type="submit" className={btn} disabled={!canScan}><ScanLine size={16}/> Scan</button><button type="button" className={primary} disabled={!canScan} onClick={()=>setCamera(true)}><Camera size={17}/> Kamera</button></form>
 <div className="flex flex-wrap items-center justify-between gap-2"><button type="button" className={btn+" "+(manual?"bg-teal-50 border-teal-700 text-teal-900":"")} disabled={!canScan} aria-expanded={manual} onClick={()=>{setManual(!manual);setManualQuery(manual?"":query.trim());if(!manual)requestAnimationFrame(()=>manualInput.current?.focus());else focus()}}><Search size={16}/> Cari manual</button><span className="text-xs text-slate-500">Jika barcode sulit terbaca atau berbeda dari SKU.</span></div>
 {shortage&&selected&&<div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm flex flex-wrap items-center justify-between gap-2"><span>{shortage.sku} · {shortage.qc} · cek jumlah fisik total.</span><button type="button" className={primary} disabled={working||!canWork||!!positionRow||!!quickMove} onClick={()=>openCorrection(shortage)}>± Koreksi Qty</button></div>}
 {manual&&<section className="rounded-xl border border-teal-200 bg-teal-50/40 p-3 space-y-2" aria-label="Pencarian manual produk">
 <div className="flex items-center gap-2"><Search size={17} className="text-teal-800"/><b>Cari SKU / nama produk</b><span className="ml-auto rounded bg-white border px-2 py-1 text-xs font-semibold">{qc}</span></div>
 <div className="flex gap-2"><input ref={manualInput} className="flex-1 min-w-0 rounded-lg border bg-white p-3" aria-label="Cari SKU atau nama produk" autoComplete="off" placeholder="Contoh: BZ16 Ash atau Eve Long Blazer" value={manualQuery} onChange={e=>setManualQuery(e.target.value)} /><button type="button" className={btn} aria-label="Reset pencarian manual" disabled={!manualQuery} onClick={()=>{setManualQuery("");manualInput.current?.focus()}}><X size={16}/></button></div>
 <p className="text-xs text-slate-600">Pilih varian sesuai warna, ukuran, dan QC pada barang. Tidak ada penambahan otomatis.</p>
 {manualQuery.trim()?<><p className="text-xs font-semibold text-teal-900">{manualMatches.length} hasil {manualMatches.length>30?"· persempit pencarian untuk hasil lain":""}</p>
 <div className="max-h-72 overflow-y-auto space-y-2">{manualMatches.slice(0,30).map(r=><button key={key(r)} type="button" className="w-full text-left rounded-lg border bg-white p-3 hover:border-teal-700 focus-visible:ring-2 focus-visible:ring-teal-600 flex flex-wrap items-center gap-2" disabled={!canScan} onClick={()=>selectRow(r)}><span className="flex-1 min-w-[130px]"><b className="block break-words">{r.sku}</b><small className="block text-slate-600">{r.product} · {r.qc}</small></span><span className="text-right text-xs text-slate-600">Cadangan <b className="text-teal-900 block">{r.reserve??0} pcs</b></span><span className="font-semibold text-sm text-teal-800">{mode==="position"?"Pilih":"+1 pcs"}</span></button>)}</div>
 {!manualMatches.length&&<div className="rounded-lg bg-white p-3 text-sm text-slate-600">Belum ditemukan untuk QC {qc}. Coba kode model, warna, atau nama yang lebih pendek.</div>}</>:<p className="text-sm text-slate-500">Ketik sebagian kode atau nama produk.</p>}</section>}
 {camera&&<div className={styles.camera}><CameraScanner onClose={()=>{setCamera(false);focus()}} onScan={raw=>{setCamera(false);scan(raw)}}/></div>}
 <div role="status" className={"rounded-lg p-3 text-sm "+(bad?"bg-amber-50 text-amber-900":"bg-teal-50 text-teal-900")}>{message}</div>
 {mode==="scan"?<>{draft.length>0&&<div role="status" className={"rounded-lg border p-3 text-sm "+(saveFailed?"bg-amber-50 border-amber-300":"bg-teal-50 border-teal-200 text-teal-900")}>{saveFailed?"Draf belum dapat disimpan otomatis. Jangan tutup atau muat ulang browser.":saved?"Draf dipulihkan · tersimpan otomatis di tab ini.":"Draf tersimpan otomatis di tab ini."}</div>}
 {issues.length>0&&<div role="alert" className="rounded-xl border border-amber-300 bg-amber-50 p-3 space-y-2"><b className="flex items-center gap-2 text-amber-900"><AlertTriangle size={17}/>{issues.length} SKU × QC perlu diperiksa</b><p className="text-sm">Draf lainnya tetap tersimpan. Periksa atau keluarkan hanya baris bermasalah.</p><div className="space-y-2 max-h-64 overflow-auto">{issues.map(d=><div key={key(d.row)} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-white p-2"><div><b>{d.row.sku}</b> · {d.row.qc}<small className="block text-amber-900">{issue(d)}</small></div><button type="button" className={btn} disabled={working} aria-label={"Keluarkan konflik "+d.row.sku} onClick={()=>{changed(current.current.filter(x=>key(x.row)!==key(d.row)));setLast("");say("Baris dikeluarkan. Draf lainnya tetap tersimpan.");}}>Keluarkan dari draf</button></div>)}</div></div>}<div className="flex flex-wrap justify-between items-center gap-2"><h2 className="font-bold">Barang yang dipajang · {selected?.code??"Pilih tiang"}</h2><button className={btn} disabled={!last||working} onClick={undo}><Undo2 size={16}/> Batalkan scan terakhir</button></div>{draft.length?<div className="divide-y border rounded-lg">{draft.map(d=><div key={key(d.row)} className={"p-3 flex flex-wrap gap-2 items-center "+(issue(d)?"bg-amber-50":"")}><div className="flex-1 min-w-[140px]"><b>{d.row.sku}</b><small className="block text-slate-500">{d.row.product} · {d.row.qc}</small>{issue(d)&&<small className="block font-semibold text-amber-900">{issue(d)}</small>}</div><span className="text-xs text-slate-500">Cadangan {rows.find(r=>key(r)===key(d.row))?.reserve??0}</span><div className="flex items-center gap-1"><button type="button" className={btn} disabled={working} aria-label={"Kurangi "+d.row.sku} onClick={()=>{changed(current.current.flatMap(x=>key(x.row)!==key(d.row)?[x]:x.qty>1?[{...x,qty:x.qty-1}]:[]));setLast("")}}>−1</button><QtyInput sku={d.row.sku} qty={d.qty} disabled={working} onSave={n=>adjustQty(d,n)}/><span className="text-xs text-slate-500">pcs</span><button type="button" className={btn} disabled={working||d.qty>=(rows.find(r=>key(r)===key(d.row))?.reserve??0)||!!issue(d)} aria-label={"Tambah "+d.row.sku} onClick={()=>adjustQty(d,d.qty+1)}><Plus size={16}/></button></div><button className={btn} disabled={working} aria-label={"Hapus "+d.row.sku} onClick={()=>{changed(current.current.filter(x=>key(x.row)!==key(d.row)));setLast("")}}><Trash2 size={15}/></button></div>)}</div>:<div className="text-center p-7 bg-slate-50 rounded-lg text-sm text-slate-500">Belum ada barang discan.</div>}
 <div className="sticky bottom-0 rounded-xl border bg-white p-3 space-y-2"><div className="flex justify-between flex-wrap gap-2 items-center"><b>{draft.length} SKU × QC · {total} pcs</b><button className={primary} disabled={!canWork||working||!draft.length||invalid} onClick={()=>setReview(true)}><CheckCircle2 size={16}/> Periksa draf</button></div>{draft.length>0&&<button className="text-xs text-slate-600 underline" type="button" disabled={working} onClick={()=>{if(window.confirm("Kosongkan seluruh draf yang belum diposting?")){changed([]);setLast("");say("Draf dikosongkan.");}}}>Kosongkan draf</button>}{review&&<><label className="flex gap-2 text-sm"><input type="checkbox" className="accent-teal-700" checked={confirm} onChange={e=>setConfirm(e.target.checked)}/> Seluruh barang sudah tertata di {selected?.code}; QC dan qty fisik sesuai.</label><button className={primary} disabled={!confirm||!canWork||working||invalid||!draft.length} onClick={()=>onPost({op:"display_move",position:location,lines:draft.map(d=>({variant:d.row.variant,qc:d.row.qc,qty:d.qty,expected_display:d.expected_display,confirmed:true}))})}>Posting refill {total} pcs</button></>}</div></>:positionRow&&<div className="rounded-lg border p-4 space-y-3"><h2 className="font-bold">{positionRow.sku} · {positionRow.qc}</h2><p className="text-sm">Posisi saat ini: {positions.find(p=>p.location===positionBefore&&p.variant===positionRow.variant&&p.qc===positionRow.qc)?.code??"Belum tercatat"} → {selected?.code}</p><p className="text-sm">Display WMS: {positionRow.display} pcs. Ini perubahan petunjuk posisi, bukan mutasi stok.</p><label className="flex gap-2 text-sm"><input type="checkbox" checked={confirm} onChange={e=>setConfirm(e.target.checked)}/> Semua barang display SKU/QC ini sudah diperiksa dan berada di tiang tujuan.</label><button className={primary} disabled={!canWork||working||!confirm||!positionValid} onClick={()=>onPost({op:"display_position",position:location,lines:[{variant:positionRow.variant,qc:positionRow.qc,expected_display:positionRow.display,previous_position:positionBefore,confirmed:true}]})}>Simpan posisi tiang</button>{!positionValid&&<p className="text-amber-800 text-xs">Saldo / posisi berubah. Scan ulang.</p>}</div>}</div>
 <aside className="space-y-3"><div className="bg-teal-900 text-white rounded-xl p-4"><p className="text-teal-100 text-sm">Sesi {selected?.code??"tiang belum dipilih"}</p><b className="block text-4xl mt-2">{total} <span className="text-lg">pcs</span></b><p className="text-teal-100 text-sm">{draft.length} SKU × QC · qty fleksibel</p></div><div className="rounded-xl bg-white border p-4 space-y-3">
 <h2 className="font-bold flex gap-2 items-center"><Layers size={18}/> Daftar SKU · {selected?.code??"Pilih tiang"}</h2>
 <p className="text-xs text-slate-500">Posisi saat ini. SKU dengan qty 0 tetap menjadi acuan refill. Pindah tiang mengubah posisi, bukan qty stok.</p>
 {selected&&<div className="grid grid-cols-3 gap-2 text-center">
 <div className="rounded-lg bg-teal-50 p-2"><b className="block text-lg text-teal-900">{placed.length}</b><span className="text-xs">SKU × QC</span></div>
 <div className="rounded-lg bg-teal-50 p-2"><b className="block text-lg text-teal-900">{placedTotal}</b><span className="text-xs">Pcs display</span></div>
 <div className="rounded-lg bg-amber-50 p-2"><b className="block text-lg text-amber-800">{emptyCount}</b><span className="text-xs">Kosong</span></div></div>}
 {quickMove&&<section aria-label="Pindah tiang SKU" className="rounded-xl border-2 border-teal-500 bg-teal-50/40 p-3 space-y-3">
 <div className="flex justify-between items-center gap-2"><h3 className="font-bold text-teal-900">Pindah tiang</h3><button type="button" className={btn} aria-label="Tutup pindah tiang" disabled={working} onClick={closeQuick}><X size={16}/></button></div>
 <div><b>{quickMove.row.sku}</b><p className="text-xs text-slate-600">{quickMove.row.qc} · {quickMove.row.display} pcs display · {quickMove.row.reserve??0} pcs cadangan</p></div>
 <p className="text-sm">Dari <b>{locations.find(l=>l.id===quickMove.from)?.code}</b></p>
 <label className="block text-sm font-semibold">Lokasi tujuan baru<select aria-label="Lokasi tujuan baru" className="w-full rounded-lg border bg-white p-2 mt-1" value={quickMove.to} disabled={working} onChange={e=>{setQuickMove({...quickMove,to:e.target.value});setQuickConfirm(false)}}><option value="">Pilih lokasi tujuan</option>{locations.filter(l=>l.id!==quickMove.from).map(l=><option key={l.id} value={l.id}>{l.code}</option>)}</select></label>
 <p className="text-xs text-slate-600">{quickMove.row.display===0?"Tidak ada stok display saat ini. Acuan refill akan dipindahkan; stok cadangan tetap utuh.":"Pindahkan seluruh stok display SKU/QC ini secara fisik ke tiang tujuan dahulu."}</p>
 <label className="flex gap-2 text-sm"><input type="checkbox" checked={quickConfirm} onChange={e=>setQuickConfirm(e.target.checked)} disabled={!quickMove.to||working}/>{quickMove.row.display===0?"Saya pastikan tiang tujuan benar untuk refill selanjutnya.":"Semua barang sudah berada di tiang tujuan yang benar."}</label>
 <button className={primary+" w-full"} disabled={!canWork||working||!quickConfirm||!quickValid} onClick={()=>onPost({op:"display_position",position:quickMove.to,lines:[{variant:quickMove.row.variant,qc:quickMove.row.qc,expected_display:quickMove.row.display,previous_position:quickMove.from,confirmed:true}]})}>Simpan pindah tiang</button>
 <p className="text-xs text-slate-500">SKU akan hilang dari daftar tiang lama. Riwayat perpindahan tetap tersimpan.</p>
 {quickMove.to&&!quickValid&&<p className="text-xs text-amber-800">Saldo atau posisi berubah. Muat ulang dan pilih kembali.</p>}
 </section>}
 {placed.length?<div className="max-h-96 overflow-auto divide-y">{placed.map(r=><div key={key(r)} className="py-2 space-y-1"><div className="flex justify-between text-sm gap-2"><div><b>{r.sku}</b><small className="block text-slate-500">{r.qc} · Display {r.display}</small>{r.display===0&&<span className="inline-block rounded bg-amber-50 text-amber-800 text-xs font-semibold px-2 py-0.5 mt-1">Kosong · acuan refill</span>}</div><span className="text-right text-slate-600">Lt. 3 <b className="block text-slate-800">{r.reserve??0} pcs</b></span></div><button className="text-xs font-semibold text-teal-800 inline-flex gap-1 items-center disabled:opacity-40" type="button" disabled={working||!canWork||!!draft.length||!!positionRow||!!quickMove} aria-label={"Pindah tiang "+r.sku+" "+r.qc} onClick={()=>openQuick(r)}><MapPin size={14}/> Pindah tiang</button> <button type="button" className="text-xs font-semibold text-teal-800 inline-flex gap-1 items-center disabled:opacity-40" disabled={working||!canWork||!!positionRow||!!quickMove} aria-label={"Koreksi Qty "+r.sku+" "+r.qc} onClick={()=>openCorrection(r)}><Plus size={14}/> Koreksi Qty</button></div>)}</div>:<p className="text-sm text-slate-500">Belum ada SKU terdaftar pada tiang ini.</p>}
 <div className="bg-amber-50 rounded-lg p-3 text-xs text-amber-900 flex gap-2"><AlertTriangle size={18} className="shrink-0"/> Jika hanya salah posisi, gunakan Pindah tiang. Koreksi qty digunakan jika jumlah fisik tidak sesuai.</div></div></aside></div>
 </section>
}
