"use client";
import {useEffect,useRef,useState} from "react";
import {ScanLine,Camera,Search,MapPin,RefreshCw,ArrowLeft,Undo2,CheckCircle2,Trash2} from "lucide-react";
import CameraScanner from "../pos/CameraScanner";
import {skuSearchKey,rowSkuMatches} from "@/utils/sku-search";
import type {RefillRow} from "../pos-promos/EventRefillBoard";
import {findManual,type DisplayLocation,type DisplayPosition} from "./EventDisplayScan";
import styles from "./scan-transfer.module.css";
type Line={variant:string;qc:RefillRow["qc"];sku:string;qty:number;position:string;expected_position:string|null;expected_display:number};
export type AutoGroup={position:string;lines:{variant:string;qc:string;qty:number;expected_display:number;expected_position:string|null;confirmed:true}[]};
export const autoDraftKey=(actor:string,event:string)=>"hiprima:event-refill:auto:v1:"+actor+":"+event;
const key=(r:{variant:string;qc:string})=>r.variant+"|"+r.qc;
export function readAutoDraft(storage:string):Line[]{
 if(!storage||typeof window==="undefined")return [];
 try{const s=JSON.parse(sessionStorage.getItem(storage)||"[]");if(!Array.isArray(s)||s.length>200||s.some(d=>!d||typeof d.variant!=="string"||typeof d.sku!=="string"||!["NORMAL","DEFECT"].includes(d.qc)||typeof d.position!=="string"||!(d.expected_position===null||typeof d.expected_position==="string")||!Number.isSafeInteger(d.qty)||d.qty<1||!Number.isSafeInteger(d.expected_display)||d.expected_display<0)||new Set(s.map(key)).size!==s.length)return [];return s;}catch{return []}
}
export function clearAutoDraft(storage:string){try{sessionStorage.removeItem(storage)}catch{/* unavailable */}}
const btn="inline-flex items-center justify-center gap-1.5 rounded-lg border px-3 py-2 text-sm font-semibold disabled:opacity-40";
const primary=btn+" bg-teal-800 text-white border-teal-800";
const fmt=(n:number)=>n.toLocaleString("id-ID");
function Qty({v,disabled,onChange,sku}:{v:number;disabled:boolean;onChange:(n:number)=>boolean;sku:string}){
 const [raw,setRaw]=useState(String(v));useEffect(()=>{setRaw(String(v))},[v]);
 function commit(){const n=/^\d+$/.test(raw)?Number(raw):NaN;if(n===v||!onChange(n))setRaw(String(v))}
 return <input aria-label={"Qty refill "+sku} inputMode="numeric" pattern="[0-9]*" className="w-12 text-center font-bold px-1 py-2" value={raw} disabled={disabled} onChange={e=>setRaw(e.target.value)} onBlur={commit} onKeyDown={e=>{if(e.key==="Enter"){e.preventDefault();e.currentTarget.blur()}}}/>;
}
export default function EventAutoRefill({storage,rows,locations,positions,working,canWork,onBack,onRefresh,onPost,onEditing}:{storage:string;rows:RefillRow[];locations:DisplayLocation[];positions:DisplayPosition[];working:boolean;canWork:boolean;onBack:()=>void;onRefresh:()=>void;onPost:(g:AutoGroup[])=>void;onEditing:(v:boolean)=>void}){
 const [draft,setDraft]=useState(()=>readAutoDraft(storage)),cur=useRef(draft);cur.current=draft;
 const [query,setQuery]=useState(""),[manual,setManual]=useState(false),[choose,setChoose]=useState<RefillRow[]>([]),[camera,setCamera]=useState(false),[message,setMessage]=useState("Scan barcode barang dari Lt. 3."),[bad,setBad]=useState(false),[confirm,setConfirm]=useState(false),[last,setLast]=useState(""),[saveFailed,setSaveFailed]=useState(false);
 const input=useRef<HTMLInputElement>(null);const enabled=canWork&&!working;
 const live=new Map(rows.map(r=>[key(r),r])),pos=new Map(positions.map(p=>[key(p),p])),loc=new Map(locations.map(l=>[l.id,l]));
 const focus=()=>requestAnimationFrame(()=>input.current?.focus());
 function say(s:string,error=false){setMessage(s);setBad(error)}
 function persist(next:Line[]){try{if(next.length)sessionStorage.setItem(storage,JSON.stringify(next));else sessionStorage.removeItem(storage);setSaveFailed(false)}catch{setSaveFailed(true)}}
 function changed(next:Line[]){cur.current=next;setDraft(next);persist(next);setConfirm(false)}
 useEffect(()=>{onEditing(!!draft.length||camera||!!choose.length);return()=>onEditing(false)},[draft.length,camera,choose.length,onEditing]);
 useEffect(()=>{if(!draft.length)return;const warn=(e:BeforeUnloadEvent)=>{e.preventDefault();e.returnValue=""};window.addEventListener("beforeunload",warn);return()=>window.removeEventListener("beforeunload",warn)},[draft.length]);
 function issue(d:Line,allowMissing=false){
  const r=live.get(key(d)),p=pos.get(key(d));
  if(!r)return "SKU/kondisi tidak tersedia di Event";
  if((p?.location??null)!==d.expected_position)return "Posisi berubah"+(p?" ke "+p.code:"")+". Hapus baris ini lalu scan ulang setelah cek fisik.";
  if(p&&p.location!==d.position)return "Tujuan berbeda dari posisi "+p.code;
  if(!p&&r.display>0)return "Sudah dipajang tetapi posisi belum tercatat. Gunakan Catat / ubah posisi.";
  if(r.blocked)return "Ada stok tertahan/koreksi. Periksa status terlebih dahulu";
  if((r.reserve??0)<d.qty)return "Cadangan tersisa "+fmt(r.reserve??0)+" pcs";
  if(r.display>d.expected_display)return "Saldo display bertambah. Periksa ulang";
  if(!d.position)return allowMissing?"":"Pilih lokasi untuk display pertama";
  if(!loc.has(d.position))return "Tiang tidak aktif";
  return "";
 }
 function select(r:RefillRow){
  if(!enabled)return;
  const old=cur.current.find(d=>key(d)===key(r)),p=pos.get(key(r));
  const d:Line=old?{...old,qty:old.qty+1}:{variant:r.variant,qc:r.qc,sku:r.sku,qty:1,position:p?.location??"",expected_position:p?.location??null,expected_display:r.display};
  const error=issue(d,true);if(error){say(r.sku+" · "+error,true);setChoose([]);setManual(false);setQuery("");focus();return}
  if(!old&&cur.current.length>=200){say("Maksimal 200 SKU × kondisi per draf.",true);return}
  changed(old?cur.current.map(x=>key(x)===key(r)?d:x):[d,...cur.current]);setLast(key(d));setChoose([]);setManual(false);setQuery("");
  say(r.sku+" · +1 pcs · "+(loc.get(d.position)?.code??"Pilih lokasi pertama")+(r.shipping||r.receiving?" · Hanya saldo Lt.3; kiriman belum dihitung":""));focus()
 }
 function scan(raw:string){
  if(!enabled||choose.length)return;const found=rows.filter(r=>rowSkuMatches(r,raw));
  const variants=new Set(found.map(r=>r.variant));
  if(!raw.trim())return;setQuery("");
  if(variants.size!==1){say(variants.size?"Barcode memiliki beberapa varian. Cari SKU yang tepat.":"Barcode tidak ditemukan. Gunakan Cari manual.",true);setManual(true);setQuery(raw);return}
  if(found.length>1){setChoose(found);say("Pilih kondisi fisik barang sebelum menambah qty.");return}
  select(found[0])
 }
 function adjust(d:Line,n:number){
  if(!enabled)return false;const old=cur.current.find(x=>key(x)===key(d));if(!old)return false;
  if(!Number.isSafeInteger(n)||n<1){say("Masukkan jumlah pcs yang valid.",true);return false}
  if(n>old.qty){const err=issue({...old,qty:n},true);if(err){say(err,true);return false}}
  changed(cur.current.map(x=>key(x)===key(old)?{...x,qty:n}:x));setLast("");return true
 }
 function destination(d:Line,id:string){if(!enabled||pos.has(key(d))||!loc.has(id))return;changed(cur.current.map(x=>key(x)===key(d)?{...x,position:id}:x));setLast("");focus()}
 function remove(d:Line){if(!enabled)return;changed(cur.current.filter(x=>key(x)!==key(d)));setLast("")}
 function undo(){if(!enabled||!last)return;changed(cur.current.flatMap(d=>key(d)!==last?[d]:d.qty>1?[{...d,qty:d.qty-1}]:[]));setLast("");say("Scan terakhir dibatalkan.");focus()}
 const total=draft.reduce((n,d)=>n+d.qty,0),missing=draft.filter(d=>!d.position).length,issues=draft.filter(d=>issue(d,true)),invalid=!!draft.some(d=>issue(d));
 useEffect(()=>{if(invalid)setConfirm(false)},[invalid]);
 const groups=new Map<string,Line[]>();for(const d of draft){if(!d.position)continue;groups.set(d.position,[...(groups.get(d.position)??[]),d])}
 const sorted=[...groups].sort(([a],[b])=>(loc.get(a)?.code??"").localeCompare(loc.get(b)?.code??"",undefined,{numeric:true}));
 const matches=manual&&query.trim()?[...findManual(rows,query,"NORMAL"),...findManual(rows,query,"DEFECT")].slice(0,40):[];
 function post(){
  if(!enabled||!confirm||!draft.length||invalid||saveFailed||choose.length)return;
  const g:AutoGroup[]=sorted.map(([position,ds])=>({position,lines:ds.map(d=>({variant:d.variant,qc:d.qc,qty:d.qty,expected_display:d.expected_display,expected_position:d.expected_position,confirmed:true}))}));
  onPost(g)
 }
 return <section className="space-y-3 text-slate-800"><div className="flex flex-wrap justify-between items-center gap-2"><div><h2 className="text-xl font-bold text-teal-900">Smart Refill</h2><p className="text-sm text-slate-600">Scan produk, ikuti tujuan, isi display.</p></div><div className="flex gap-2"><button className={btn} disabled={working} onClick={()=>{setConfirm(false);onRefresh()}}><RefreshCw size={16}/> Muat ulang saldo</button><button className={btn} disabled={working} onClick={()=>{if(!draft.length||window.confirm(saveFailed?"Draf belum tersimpan. Yakin kembali?":"Kembali? Draf tetap tersimpan di tab ini."))onBack()}}><ArrowLeft size={16}/> Kembali</button></div></div>
 <div className="grid gap-3 xl:grid-cols-[minmax(0,2fr)_minmax(280px,1fr)] items-start"><section className="bg-white rounded-xl border p-3 md:p-4 space-y-3"><h3 className="font-bold text-lg">Scan barang dari Lt. 3</h3><p className="text-sm text-slate-600">Barcode asli atau cari SKU. Qty +1 setiap scan yang berhasil.</p><form className="flex flex-wrap items-center rounded-xl border-2 border-teal-700 p-2 gap-2" onSubmit={e=>{e.preventDefault();scan(query)}}><ScanLine size={23} className="text-teal-800 shrink-0"/><input ref={input} aria-label="Scan atau ketik SKU" autoComplete="off" placeholder="Scan / ketik SKU" className="flex-1 min-w-[90px] p-2 outline-none" value={query} disabled={!enabled||!!choose.length} onChange={e=>setQuery(e.target.value)}/><button className={btn} type="button" disabled={!enabled||!!choose.length} onClick={()=>{setManual(!manual);focus()}}><Search size={15}/> Cari</button><button className={primary} type="button" disabled={!enabled||!!choose.length} onClick={()=>setCamera(true)}><Camera size={16}/> Kamera</button></form>
 {camera&&<div className={styles.camera}><CameraScanner onClose={()=>{setCamera(false);focus()}} onScan={raw=>{setCamera(false);scan(raw)}}/></div>}
 {manual&&<div className="rounded-lg border bg-slate-50 p-3 space-y-2"><b>Cari SKU / nama produk</b><p className="text-xs text-slate-600">Ketik sebagian kode. Pilih SKU dan kondisi yang benar.</p>{matches.map(r=><button key={key(r)} className="w-full rounded border bg-white p-2 text-left flex flex-wrap justify-between gap-2" type="button" disabled={!enabled} onClick={()=>select(r)}><span><b>{r.sku}</b><small className="block">{r.product} · {r.qc}</small></span><span className="text-teal-800 font-semibold">Lt. 3: {r.reserve??0} pcs · +1</span></button>)}{query.trim()&&!matches.length&&<p className="text-sm">Tidak ditemukan.</p>}</div>}
 {!!choose.length&&<div className="border border-amber-300 bg-amber-50 rounded-xl p-3 space-y-2"><b>Pilih kondisi fisik · {choose[0].sku}</b>{choose.map(r=><button className={btn+" bg-white mr-2"} key={key(r)} type="button" disabled={!enabled} onClick={()=>select(r)}>{r.qc==="NORMAL"?"Normal":"Defect"} · Lt. 3 {r.reserve??0} pcs</button>)}<button className={btn} onClick={()=>{setChoose([]);focus()}}>Batal</button></div>}
 <div role="status" className={"rounded-lg p-3 text-sm "+(bad?"bg-amber-50 text-amber-900":"bg-teal-50 text-teal-900")}>{message}</div>
 <div className="flex flex-wrap justify-between items-center gap-2"><h3 className="font-bold">Draf refill</h3><span className={"rounded-full px-2 py-1 text-xs font-semibold "+(saveFailed?"bg-amber-100 text-amber-900":"bg-teal-50 text-teal-800")}>{saveFailed?"Draf belum tersimpan":"Tersimpan otomatis"}</span></div>
 {!draft.length?<p className="p-5 rounded-lg bg-slate-50 text-sm text-center">Belum ada barang discan.</p>:<div className="rounded-lg border divide-y">{draft.map(d=>{const r=live.get(key(d)),p=pos.get(key(d)),e=issue(d,true);return <div key={key(d)} className={"grid grid-cols-[minmax(0,1fr)_minmax(75px,.9fr)_auto] sm:grid-cols-[minmax(0,1.15fr)_minmax(88px,.9fr)_auto_auto] items-center gap-2 p-2 md:p-3 "+(e||!d.position?"bg-amber-50":"")}><div className="min-w-0"><b className="break-words">{d.sku}</b><div><span className={"text-[10px] font-bold rounded px-1.5 py-0.5 "+(d.qc==="DEFECT"?"bg-amber-100 text-amber-900":"bg-teal-100 text-teal-900")}>{d.qc}</span></div><small className="text-slate-500">Lt. 3: {fmt(r?.reserve??0)} pcs</small></div><div className="min-w-0">{p?<><b className="text-teal-800 break-words">{p.code}</b><small className="block text-xs text-teal-700">✓ Otomatis</small></>:<><select aria-label={"Lokasi tujuan "+d.sku+" "+d.qc} className="w-full border rounded-lg bg-white p-2 text-xs font-semibold" value={d.position} disabled={!enabled||!!e} onChange={ev=>destination(d,ev.target.value)}><option value="">Pilih lokasi</option>{locations.map(l=><option key={l.id} value={l.id}>{l.code}</option>)}</select><small className="block text-xs text-amber-800">Display pertama</small></>}</div><div className="flex items-center rounded-lg border bg-white overflow-hidden row-start-2 col-span-2 w-fit sm:row-start-auto sm:col-span-1"><button type="button" className="px-2 py-2 text-teal-800" aria-label={"Kurangi "+d.sku+" "+d.qc} disabled={!enabled} onClick={()=>d.qty===1?remove(d):adjust(d,d.qty-1)}>−</button><Qty v={d.qty} sku={d.sku+" "+d.qc} disabled={!enabled} onChange={n=>adjust(d,n)}/><button type="button" className="px-2 py-2 text-teal-800 disabled:opacity-40" aria-label={"Tambah "+d.sku+" "+d.qc} disabled={!enabled||!!e||d.qty>=(r?.reserve??0)} onClick={()=>adjust(d,d.qty+1)}>+</button></div><button className="text-slate-500 p-1 col-start-3 row-start-1 sm:col-start-auto sm:row-start-auto" aria-label={"Hapus "+d.sku+" "+d.qc} disabled={!enabled} onClick={()=>remove(d)}><Trash2 size={15}/></button>{e&&<small className="col-span-full text-amber-900 font-semibold">{e}</small>}</div>})}</div>}
 <div className="flex flex-wrap gap-2"><button className={btn} disabled={!enabled||!last} onClick={undo}><Undo2 size={15}/> Batalkan scan terakhir</button><span className="text-xs self-center text-slate-500">Qty bisa langsung diketik.</span>{!!draft.length&&<button className="text-xs text-slate-600 underline ml-auto" disabled={!enabled} onClick={()=>{if(window.confirm("Kosongkan draf refill yang belum diposting?")){changed([]);setLast("");say("Draf dikosongkan.");focus()}}}>Kosongkan draf</button>}</div>
 </section><aside className="space-y-3"><div className="rounded-xl bg-teal-900 p-4 text-white"><p className="text-sm text-teal-100">JUMLAH REFILL</p><b className="text-4xl">{fmt(total)} <span className="text-lg">pcs</span></b><p className="text-teal-100 text-sm">{groups.size} tiang tujuan</p><div className="flex gap-3 mt-3"><div className="flex-1 rounded-lg bg-white/10 p-3"><b className="block text-xl">{draft.length}</b><small>SKU × kondisi</small></div><div className="flex-1 rounded-lg bg-white/10 p-3"><b className="block text-xl">{missing}</b><small>Perlu pilih tiang</small></div></div></div><div className="rounded-xl border bg-white p-4 space-y-3"><h3 className="font-bold">Susun barang per tiang</h3>{sorted.map(([id,ds])=><div key={id} className="flex justify-between border-b pb-2"><b>{loc.get(id)?.code??"Tiang tidak aktif"}</b><b>{fmt(ds.reduce((n,d)=>n+d.qty,0))} pcs</b></div>)}{!!missing&&<p className="text-sm bg-amber-50 text-amber-900 rounded-lg p-3">Pilih lokasi fisik untuk {missing} SKU yang belum punya tiang.</p>}{!!issues.length&&<p className="text-sm bg-amber-50 text-amber-900 rounded-lg p-3">{issues.length} baris perlu diperiksa. Draf tetap tersimpan.</p>}{saveFailed&&<p className="text-sm text-amber-900">Draf tidak dapat disimpan. Jangan muat ulang; periksa penyimpanan browser.</p>}<label className="flex gap-2 text-sm"><input type="checkbox" checked={confirm} disabled={!enabled||invalid||!draft.length||saveFailed||!!choose.length} onChange={e=>setConfirm(e.target.checked)}/> Semua barang telah tertata sesuai tiang, kondisi dan jumlah.</label><button className={primary+" w-full"} disabled={!enabled||invalid||!draft.length||!confirm||saveFailed||!!choose.length} onClick={post}><CheckCircle2 size={17}/> Posting refill · {fmt(total)} pcs</button>{(invalid||!confirm)&&<p className="text-xs text-slate-600 text-center">Lengkapi tiang dan konfirmasi untuk posting.</p>}</div></aside></div></section>
}
