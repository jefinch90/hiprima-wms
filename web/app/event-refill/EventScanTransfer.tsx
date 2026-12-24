"use client";
import {useEffect,useRef,useState} from "react";
import {ArrowLeft,ScanLine,Camera,CheckCircle2,AlertCircle,Undo2,Trash2,Package,Truck,RefreshCw} from "lucide-react";
import CameraScanner from "../pos/CameraScanner";
import type {RefillRow} from "../pos-promos/EventRefillBoard";
import {appendScan,lineKey,scanChoices,scanLineIssue,type DraftLine,type ScanChoice} from "./scan-transfer";
import styles from "./scan-transfer.module.css";
const btn="inline-flex items-center justify-center gap-2 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-semibold disabled:opacity-40";
const main="inline-flex items-center justify-center gap-2 rounded-lg bg-teal-800 text-white px-4 py-2.5 text-sm font-semibold disabled:opacity-40";
export default function EventScanTransfer({rows,draft,onChange,onBack,onDispatch,onRefresh,working,canDraft}:{rows:RefillRow[];draft:DraftLine[];onChange:(d:DraftLine[])=>void;onBack:()=>void;onDispatch:()=>void;onRefresh:()=>void;working:boolean;canDraft:boolean}){
 const [query,setQuery]=useState(""),[choiceCode,setChoiceCode]=useState(""),[camera,setCamera]=useState(false),[message,setMessage]=useState("Siap scan barcode produk asli. Pastikan tag QC sesuai barang fisik."),[bad,setBad]=useState(false),[last,setLast]=useState(""),[review,setReview]=useState(false);
 const field=useRef<HTMLInputElement>(null),current=useRef(draft);current.current=draft;
 const choices=choiceCode?scanChoices(choiceCode,rows,draft):[];
 const issues=draft.map(d=>scanLineIssue(d,rows));
 const total=draft.reduce((n,d)=>n+d.qty,0);
 function focus(){requestAnimationFrame(()=>field.current?.focus())}
 useEffect(()=>{focus()},[]);
 useEffect(()=>{if(!draft.length)return;const warn=(e:BeforeUnloadEvent)=>{e.preventDefault();e.returnValue=""};window.addEventListener("beforeunload",warn);return()=>window.removeEventListener("beforeunload",warn)},[draft.length]);
 function say(text:string,error=false){setMessage(text);setBad(error)}
 function commit(next:DraftLine[]){current.current=next;onChange(next);setReview(false)}
 function add(c:ScanChoice){
  const next=appendScan(current.current,c);
  if(!next){say(c.reason||"Draf penuh (200 baris) atau stok berubah. Periksa draf sebelum melanjutkan.",true);return}
  commit(next);setLast(lineKey({variant_id:c.row.variant,from_location_id:c.rack!.id}));setChoiceCode("");say(c.row.sku+" · "+c.row.qc+" · "+c.rack!.code+" · +1 pcs");focus();
 }
 function scan(raw:string){
  if(!canDraft||working||choiceCode)return;
  const code=raw.trim();if(!code)return;setQuery("");
  const match=scanChoices(code,rows,current.current);
  if(!match.length){say("Barcode "+code+" tidak ditemukan di daftar harga Event yang disetujui.",true);focus();return}
  if(match.length===1){if(match[0].reason){say(match[0].reason+" · "+match[0].row.sku+" "+match[0].row.qc,true);focus();return}add(match[0]);return;}
  setChoiceCode(code);say(new Set(match.map(c=>c.row.variant)).size>1?"Kode cocok dengan beberapa SKU. Pilih SKU asli, kondisi dan rak fisik.":"Cocokkan kondisi barang dan rak asal fisik. Barcode tidak membedakan QC.");setReview(false);
 }
 function undo(){
  if(!last)return;const d=current.current.find(x=>lineKey(x)===last);if(!d)return;
  commit(current.current.flatMap(x=>lineKey(x)!==last?[x]:x.qty>1?[{...x,qty:x.qty-1}]:[]));setLast("");say("Scan terakhir dibatalkan.");focus()
 }
 function adjust(d:DraftLine){
  const row=rows.find(r=>r.variant===d.variant_id&&r.qc===d.qc),rack=row?.racks.find(r=>r.id===d.from_location_id);if(!rack)return;
  const raw=window.prompt("Jumlah TOTAL fisik untuk "+d.sku+" · "+d.qc+" · "+d.code+" (termasuk yang sudah discan). Masukkan hanya barang identik, maksimum "+rack.qty+" pcs.",String(d.qty));if(raw===null)return;
  const n=Number(raw.trim());if(!/^\d+$/.test(raw.trim())||!Number.isSafeInteger(n)||n<1||n>rack.qty){say("Jumlah harus 1–"+rack.qty+" pcs.",true);return}
  if(!confirm("Sudah menghitung "+n+" pcs "+d.sku+" "+d.qc+" secara fisik dari rak "+d.code+"?"))return;
  commit(current.current.map(x=>lineKey(x)===lineKey(d)?{...x,qty:n,available:rack.qty,confirmed:true}:x));setLast("");say("Jumlah fisik diperbarui menjadi "+n+" pcs.");focus()
 }
 return <section className="space-y-4 text-slate-800">
 <header className="flex flex-wrap gap-3 items-center justify-between"><div><p className="text-xs uppercase tracking-wide font-bold text-teal-700">Clearance · Gudang Utama</p><h1 className="text-2xl font-bold">Scan Cepat Transfer</h1><p className="text-sm text-slate-600 mt-1">Gudang Utama → Store Event · pilih rak hanya jika diperlukan.</p></div><button type="button" className={btn} disabled={working} onClick={onBack}><ArrowLeft size={16}/> Kembali ke refill</button></header>
 <div className="grid grid-cols-2 gap-3"><div className="rounded-xl bg-teal-900 text-white p-4"><small className="text-teal-100">Total barang discan</small><b className="block text-3xl">{total} <span className="text-sm">pcs</span></b></div><div className="rounded-xl border bg-white p-4"><small className="text-slate-500">Baris transfer</small><b className="block text-3xl text-teal-900">{draft.length}<span className="text-sm text-slate-500"> / 200</span></b></div></div>
 <div className="rounded-xl bg-white border border-teal-200 p-4 space-y-3"><div className="flex items-center gap-2 text-teal-900 font-bold"><ScanLine size={22}/> Scan barcode asli</div><form className="flex flex-wrap gap-2" onSubmit={e=>{e.preventDefault();scan(query)}}><input ref={field} aria-label="Scan barcode produk asli" autoComplete="off" autoCorrect="off" autoCapitalize="off" spellCheck={false} value={query} onChange={e=>setQuery(e.target.value)} disabled={working||!canDraft||!!choiceCode} className="min-w-[160px] flex-1 rounded-lg border-2 border-teal-600 px-3 py-3 text-base" placeholder="Scan atau ketik SKU"/><button className={main} type="submit" disabled={!query.trim()||working||!canDraft||!!choiceCode}><ScanLine size={17}/> Tambah</button><button type="button" className={btn} disabled={working||!canDraft||!!choiceCode} onClick={()=>setCamera(true)}><Camera size={17}/> Kamera</button></form><p className="text-xs text-slate-500">Scanner eksternal: gunakan mode keyboard + Enter. Setiap scan menambah 1 pcs. Spasi tambahan diabaikan; huruf, angka dan tanda baca harus cocok. Cocokkan tag QC dan rak asal.</p><div role="status" className={"flex gap-2 items-center rounded-lg p-3 text-sm font-semibold "+(bad?"bg-amber-50 text-amber-900":"bg-teal-50 text-teal-900")}>{bad?<AlertCircle size={18}/>:<CheckCircle2 size={18}/>}<span>{message}</span></div></div>
 {camera&&<div className={styles.camera}><CameraScanner onClose={()=>{setCamera(false);focus()}} onScan={value=>{setCamera(false);scan(value)}}/></div>}
 {choiceCode&&<section className="rounded-xl bg-amber-50 border border-amber-300 p-4 space-y-3"><div className="flex flex-wrap items-start justify-between gap-2"><div><h2 className="font-bold">{new Set(choices.map(c=>c.row.variant)).size>1?"Pilih SKU, kondisi & rak asal":"Pilih kondisi & rak asal"}</h2><p className="text-sm">Barcode: {choiceCode}. Cocokkan tag dan rak fisik.</p></div><button className={btn} type="button" onClick={()=>{setChoiceCode("");say("Scan dibatalkan.");focus()}}>Batal</button></div><div className="grid sm:grid-cols-2 gap-2">{choices.map(c=><button type="button" key={c.row.variant+"|"+c.row.qc+"|"+c.rack?.id} disabled={!!c.reason||working||!canDraft} onClick={()=>add(c)} className="rounded-xl bg-white border p-3 text-left disabled:opacity-50 hover:border-teal-700"><span className={"inline-block rounded px-2 py-1 text-xs font-bold "+(c.row.qc==="DEFECT"?"bg-amber-100 text-amber-900":"bg-teal-100 text-teal-900")}>{c.row.qc}</span><b className="block mt-1">{c.row.sku}</b><small className="block">{c.rack?.code??"Rak tidak tersedia"} · {c.remaining} pcs tersisa</small>{c.reason&&<small className="block text-amber-900">{c.reason}</small>}</button>)}</div></section>}
 <section className="rounded-xl border bg-white"><div className="flex flex-wrap gap-2 justify-between items-center p-4"><div><h2 className="font-bold">Draf barang keluar</h2><p className="text-xs text-slate-500">Belum mengurangi stok. Scan berulang atau hitung jumlah barang identik.</p></div><div className="flex gap-2"><button type="button" className={btn} disabled={!last||working||!!choiceCode} onClick={undo}><Undo2 size={16}/> Undo scan</button><button type="button" className={btn} disabled={working||!!choiceCode} onClick={onRefresh}><RefreshCw size={16}/> Cek stok</button></div></div>
 {!draft.length?<div className="p-8 text-center text-slate-500"><Package size={32} className="mx-auto mb-2"/>Belum ada barang. Mulai scan.</div>:<div className="divide-y border-t">{draft.map((d,i)=><div key={lineKey(d)} className="p-3 flex flex-wrap items-center gap-3"><div className="flex-1 min-w-[145px]"><span className={"text-xs font-bold rounded px-2 py-0.5 "+(d.qc==="DEFECT"?"bg-amber-100 text-amber-900":"bg-teal-100 text-teal-900")}>{d.qc}</span><b className="block mt-1">{d.sku}</b><small className="text-slate-500 block">{d.product} · {d.code}</small>{issues[i]&&<small className="block text-rose-800 font-semibold">{issues[i]}</small>}</div><div className="text-right"><b className="text-lg">{d.qty} pcs</b><small className="block text-slate-500">Stok awal {d.available}</small></div><button type="button" className={btn} disabled={working||!!choiceCode||!!issues[i]} onClick={()=>adjust(d)}>Ubah qty</button><button type="button" aria-label={"Hapus "+d.sku+" "+d.qc+" "+d.code} className={btn} disabled={working||!!choiceCode} onClick={()=>{if(confirm("Hapus baris "+d.sku+" dari draf?")){commit(current.current.filter(x=>lineKey(x)!==lineKey(d)));setLast("");focus()}}}><Trash2 size={16}/></button></div>)}</div>}</section>
 <div className="sticky bottom-0 bg-white rounded-xl border shadow-sm p-4 flex flex-wrap items-center justify-between gap-3"><div><b>{draft.length} baris · {total} pcs</b><small className="block text-slate-500">{issues.some(Boolean)?"Periksa baris bermasalah sebelum kirim.":review?"Pastikan jumlah, QC dan rak sudah sesuai fisik.":"Stok baru berkurang setelah transfer diposting."}</small></div>{review?<div className="flex gap-2"><button type="button" className={btn} onClick={()=>{setReview(false);focus()}}>Lanjut scan</button><button type="button" className={main} disabled={!draft.length||working||!canDraft||!!choiceCode||issues.some(Boolean)} onClick={onDispatch}><Truck size={18}/> Posting transfer Event</button></div>:<button type="button" className={main} disabled={!draft.length||working||!canDraft||!!choiceCode||issues.some(Boolean)} onClick={()=>setReview(true)}><CheckCircle2 size={18}/> Periksa & kirim</button>}</div>
 </section>
}
