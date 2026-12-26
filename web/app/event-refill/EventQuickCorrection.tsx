"use client";
import {useEffect,useMemo,useRef,useState} from "react";
import {ArrowLeft,ArrowRight,CheckCircle2,ClipboardCheck,RefreshCw,Search,ShieldCheck,X,Plus,Minus,MapPin} from "lucide-react";
import Link from "next/link";
import {createClient} from "@/utils/supabase/client";
import {skuSearchKey,rowSkuCodes,rowSkuMatches} from "@/utils/sku-search";
import type {RefillRow} from "../pos-promos/EventRefillBoard";
import type {DisplayLocation,DisplayPosition} from "./EventDisplayScan";
export type QuickTarget={variant:string;qc:string;position:string;physicalHint?:number};
type Board={event:string|null;rows:RefillRow[];displayLocations:DisplayLocation[];displayPositions:DisplayPosition[]};
type FoundRow={location:string;warehouse:string;qc:string;rack:string;qty:number;safe:boolean};
type FoundCheck={eligible:boolean;rows:FoundRow[];fingerprint:string};
const countMatch=(rows:FoundRow[],counts:Record<string,string>)=>rows.every(r=>r.safe===true&&num(counts[r.location]??"")===r.qty);
const countPayload=(rows:FoundRow[],counts:Record<string,string>)=>Object.fromEntries(rows.map(r=>[r.location,num(counts[r.location]??"")]));
type Case={id:string;variant:string;sku:string;qc:string;position:string;expected:number;physical:number;sourceKind:"main"|"reserve"|"found";source:string;sourceExpected:number;sourcePhysical:number;qty:number;reason:string;requester:string;requesterName:string;status:"pending"|"posted"|"rejected";requestedAt:string;approver?:string;decisionNote?:string;foundSnapshot?:FoundRow[];result?:{transferNo?:string;adjustmentRef?:string}};
type Status={event:string|null;phase:string;owner:boolean;boss:boolean;canWork:boolean;actor:string;cases:Case[];foundEligible?:string[]};
const btn="inline-flex items-center justify-center gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-semibold disabled:opacity-40";
const primary="inline-flex items-center justify-center gap-2 rounded-lg bg-teal-800 text-white px-4 py-2.5 text-sm font-semibold disabled:opacity-40";
const field="w-full rounded-lg border border-slate-200 bg-white p-3 text-sm";
const card="rounded-xl border border-slate-200 bg-white p-4 space-y-3";
const num=(s:string)=>/^\d{1,9}$/.test(s)?Number(s):NaN;
const key=(r:{variant:string;qc:string})=>r.variant+"|"+r.qc;
const badge=(q:string)=>q==="DEFECT"?"bg-amber-100 text-amber-900":"bg-teal-100 text-teal-900";
export default function EventQuickCorrection({target,initialPosition,initialCases=false,onBack,onOld,onFinished,inline=false}:{target?:QuickTarget;initialPosition?:string;initialCases?:boolean;onBack:()=>void;onOld?:()=>void;onFinished?:(target:QuickTarget,status:string)=>void;inline?:boolean}){
 const db=useMemo(()=>createClient(),[]),lock=useRef(false),request=useRef<{signature:string;id:string}|null>(null);
 const [board,setBoard]=useState<Board>(),[access,setAccess]=useState<Status>(),[busy,setBusy]=useState(false),[error,setError]=useState(""),[message,setMessage]=useState("");
 const [tab,setTab]=useState<"form"|"cases">(initialCases?"cases":"form"),[position,setPosition]=useState(target?.position??initialPosition??""),[query,setQuery]=useState(""),[qc,setQc]=useState(target?.qc??""),[picked,setPicked]=useState(target?key(target):""),[actualText,setActualText]=useState(target?.physicalHint!==undefined?String(target.physicalHint):""),[sourceKey,setSourceKey]=useState(""),[sourcePhysicalText,setSourcePhysicalText]=useState(""),[reason,setReason]=useState(""),[checked,setChecked]=useState(false);
 const [review,setReview]=useState(""),[decision,setDecision]=useState<"approve"|"reject">("approve"),[note,setNote]=useState(""),[reviewActual,setReviewActual]=useState(""),[reviewSource,setReviewSource]=useState(""),[reviewChecked,setReviewChecked]=useState(false);
 const [uncertain,setUncertain]=useState(false);
 const [foundCheck,setFoundCheck]=useState<FoundCheck>(),[foundCounts,setFoundCounts]=useState<Record<string,string>>({}),[reviewCounts,setReviewCounts]=useState<Record<string,string>>({}),[foundLoading,setFoundLoading]=useState(false);
 const [foundError,setFoundError]=useState("");
 async function load(){
  const [b,s]=await Promise.all([db.rpc("wms_event_display_v1",{op:"list",p:{}}),db.rpc("wms_event_quick_correction_v1",{op:"list",p:{}})]);
  if(b.error||s.error)throw Error(b.error?.message||s.error?.message||"Saldo koreksi belum tersedia.");
  const b1=b.data as Board,s1=s.data as Status;
  if(!b1||!s1||!Array.isArray(b1.rows)||!Array.isArray(b1.displayLocations)||!Array.isArray(b1.displayPositions)||!Array.isArray(s1.cases))throw Error("Data koreksi tidak lengkap.");
  setBoard(b1);setAccess(s1);if(!s1.canWork||s1.phase==="closing")setTab("cases");return s1;
 }
 async function reload(){
  if(lock.current)return;lock.current=true;setBusy(true);setError("");
  try{const s=await load();const old=request.current;if(old&&s.cases.some(c=>c.id===old.id)){setMessage("Permintaan sebelumnya ditemukan di riwayat. Jangan ajukan dua kali.");setTab("cases");setUncertain(false);request.current=null;}}
  catch(e){setError(e instanceof Error?e.message:"Saldo belum dapat dibuka.")}finally{lock.current=false;setBusy(false)}
 }
 useEffect(()=>{void reload()},[]);
 const rows=board?.rows??[],places=board?.displayLocations??[],positions=board?.displayPositions??[];
 const selected=rows.find(r=>key(r)===picked),actual=num(actualText),delta=selected&&Number.isSafeInteger(actual)?actual-selected.display:NaN;
 const previous=selected?positions.find(x=>key(x)===key(selected)):null,code=places.find(l=>l.id===position)?.code;
 const locationOK=!!selected&&!!code&&(!previous?selected.display===0:previous.location===position);
 const sources=selected&&delta>0?[...((selected.reserve??0)>=delta?[{kind:"reserve" as const,id:"reserve",code:"Cadangan Lt. 3",qty:selected.reserve??0}]:[]),...selected.racks.filter(r=>r.qty>=delta).map(r=>({kind:"main" as const,id:r.id,code:"Gudang Utama · "+r.code,qty:r.qty}))]:[];
 const source=sources.find(s=>s.id===sourceKey)??(sources.length===1?sources[0]:undefined);
 const sourcePhysical=num(sourcePhysicalText);
 const foundCandidate=!!selected&&delta>0&&!sources.length&&selected.main===0&&(selected.reserve??0)===0&&selected.shipping===0&&selected.receiving===0;
 const checkKey=foundCandidate&&access?.event&&selected?access.event+"|"+selected.variant+"|"+selected.qc:"";
 useEffect(()=>{
  setFoundCheck(undefined);setFoundCounts({});setChecked(false);setFoundError("");setFoundLoading(false);
  if(!checkKey)return;
  const [event,variant,qc]=checkKey.split("|");let abandoned=false;
  setFoundLoading(true);
  void (async()=>{try{const x=await db.rpc("wms_event_quick_correction_v1",{op:"found_check",p:{event,variant,qc}});
   if(x.error)throw Error(x.error.message);
   const info=x.data as FoundCheck;
   if(!info||!Array.isArray(info.rows)||typeof info.eligible!=="boolean"||typeof info.fingerprint!=="string")throw Error("Data pengecekan belum lengkap.");
   if(!abandoned)setFoundCheck(info);
  }catch(e){if(!abandoned)setFoundError(e instanceof Error?e.message:"Cek stok belum tersedia.");}finally{if(!abandoned)setFoundLoading(false);}})();
  return ()=>{abandoned=true;};
 },[checkKey,access]);
 const found=foundCandidate&&foundCheck?.eligible===true;
 const countsOK=!!foundCheck&&countMatch(foundCheck.rows,foundCounts);
 const pending=access?.cases.filter(c=>c.status==="pending")??[],activeCase=access?.cases.find(c=>c.id===review&&c.status==="pending");
 const pendingFor=!!selected&&pending.some(c=>key(c)===key(selected));
 const inProcess=!!selected&&(selected.blocked>0||selected.shipping>0||selected.receiving>0||pendingFor);
 const canSubmit=!!access?.event&&board?.event===access.event&&access.canWork&&["prepared","active"].includes(access.phase)&&!!selected&&locationOK&&!inProcess&&Number.isSafeInteger(actual)&&delta!==0&&reason.trim().length>=5&&checked&&!busy&&(!uncertain||!!request.current)&&(delta<0||(found&&countsOK)||!!source&&sourcePhysical===source.qty-delta);
 const results=query.trim()?rows.filter(r=>(!qc||r.qc===qc)&&([r.product,...rowSkuCodes(r)].some(s=>skuSearchKey(s).includes(skuSearchKey(query))))).slice(0,50):[];
 function changed(){setChecked(false);setSourcePhysicalText("");setSourceKey("");request.current=null;setUncertain(false)}
 function pick(r:RefillRow){if(uncertain)return;setError("");setPicked(key(r));setQc(r.qc);setQuery("");setActualText("");setReason("");changed();const pos=positions.find(p=>key(p)===key(r));if(pos)setPosition(pos.location)}
 function searchExact(){const matches=rows.filter(r=>rowSkuMatches(r,query)&&(!qc||r.qc===qc));if(matches.length===1)pick(matches[0]);else if(matches.length>1)setError("Pilih kondisi QC sesuai tag fisik.");else setError("Barcode tidak cocok. Cari manual dan periksa SKU/QC.");}
 function back(){if(busy)return;if(uncertain){setError("Status belum pasti. Muat ulang riwayat terlebih dahulu.");return}if((actualText||reason)&&!message&&!window.confirm("Tutup koreksi tanpa menyimpan pengajuan?"))return;onBack()}
 async function act(op:"submit"|"decrease"|"approve"|"reject",payload:Record<string,unknown>,finished?:QuickTarget){
  if(lock.current||!access?.event)return;lock.current=true;setBusy(true);setError("");setMessage("");
  let definite=false;
  try{const x=await db.rpc("wms_event_quick_correction_v1",{op,p:{event:access.event,...payload}});if(x.error){definite=/^(P0001|42501|22[0-9A-Z]{3}|23[0-9A-Z]{3}|40[0-9A-Z]{3}|55[0-9A-Z]{3}|57014)$/.test(x.error.code??"");throw Error(x.error.message);}
   const st=x.data?.status;if(!["pending","posted","rejected"].includes(st))throw Error("Status belum pasti.");
   setUncertain(false);request.current=null;setMessage(st==="posted"?"Koreksi selesai. Saldo fisik dan sistem sudah disesuaikan dengan mutasi resmi.":st==="pending"?"Pengajuan tersimpan. Owner/Admin akan meninjau. Jangan posting ulang SKU ini.":"Pengajuan ditolak. Saldo tidak berubah.");setReview("");setChecked(false);setReason("");setActualText("");setTab("cases");
   if(finished&&onFinished)onFinished(finished,st);else await load();
  }catch(e){setError((e instanceof Error?e.message:"Koreksi belum dapat diproses.")+" · Muat ulang saldo/riwayat terlebih dahulu. Jangan buat permintaan baru jika status belum pasti.");setUncertain(!definite&&(op==="submit"||op==="decrease"));try{const next=await load();const found=request.current&&next.cases.find(c=>c.id===request.current?.id);if(found){setTab("cases");setUncertain(false);request.current=null;if(finished&&onFinished&&found.status!=="rejected")onFinished(finished,found.status)}else if(definite)request.current=null}catch{}}
  finally{lock.current=false;setBusy(false)}
 }
 function submit(){
  if(!canSubmit||!selected||!access)return;
  const base:Record<string,unknown>={variant:selected.variant,qc:selected.qc,position,expected:selected.display,physical:actual,reason:reason.trim(),confirmed:true,direct:access.owner};
  if(delta<0)base.found_in_reserve=true;
  else if(found){base.sourceKind="found";base.sourceExpected=0;base.sourcePhysical=0;base.allChecked=true;base.otherCounts=countPayload(foundCheck!.rows,foundCounts);base.otherFingerprint=foundCheck!.fingerprint;}
  else if(source){base.sourceKind=source.kind;if(source.kind==="main")base.source=source.id;base.sourceExpected=source.qty;base.sourcePhysical=sourcePhysical;}
  const signature=JSON.stringify(base);if(request.current&&request.current.signature!==signature)return;
  request.current??={signature,id:crypto.randomUUID()};void act(delta<0?"decrease":"submit",{...base,id:request.current.id},{variant:selected.variant,qc:selected.qc,position});
 }
 function startReview(c:Case){setReview(c.id);setDecision("approve");setNote("");setReviewActual("");setReviewSource("");setReviewChecked(false);setReviewCounts({})}
 const reviewOK=!!activeCase&&reviewChecked&&note.trim().length>=5&&(decision==="reject"||num(reviewActual)===activeCase.physical&&(activeCase.sourceKind==="found"?countMatch(activeCase.foundSnapshot??[],reviewCounts):num(reviewSource)===activeCase.sourcePhysical));
 return <section className={inline?"rounded-xl border border-teal-300 bg-white p-4 space-y-3 min-w-0":"space-y-4 text-slate-800 min-w-0"} aria-label="Koreksi Cepat Stok Event">
 <header className="flex flex-wrap justify-between gap-2 items-start"><div><p className="text-xs uppercase font-bold text-teal-700">Clearance · Display Lt. 1</p><h1 className={inline?"text-lg font-bold":"text-2xl font-bold"}>Koreksi Cepat Stok</h1><p className="text-sm text-slate-600">Isi jumlah aktual, sistem sarankan koreksi.</p></div><div className="flex gap-1"><button className={btn} disabled={busy} onClick={reload} aria-label="Muat ulang saldo koreksi"><RefreshCw size={15}/></button><button className={btn} disabled={busy||uncertain} onClick={back}><ArrowLeft size={15}/> Kembali</button></div></header>
 {error&&<p role="alert" className="bg-amber-50 text-amber-900 border border-amber-200 rounded-lg p-3 text-sm">{error}</p>}
 {message&&<p role="status" className="bg-teal-50 text-teal-900 border border-teal-200 rounded-lg p-3 text-sm">{message}</p>}
 {!access?.event?<div className={card}>{busy?"Memuat saldo…":"Tidak ada Event untuk dikoreksi."}</div>:<>
 <div className="grid grid-cols-2 gap-2"><button className={tab==="form"?primary:btn} disabled={busy||!access.canWork||uncertain||access.phase==="closing"} onClick={()=>setTab("form")}>Koreksi qty</button><button className={tab==="cases"?primary:btn} disabled={busy||uncertain} onClick={()=>setTab("cases")}><ShieldCheck size={15}/> Pengajuan {pending.length>0?"("+pending.length+")":""}</button></div>
 {tab==="form"?<div className="space-y-3">
 {!target&&<section className={card}><label className="text-sm font-semibold block">Lokasi display<select className={field+" mt-1"} value={position} disabled={busy||uncertain} onChange={e=>{setPosition(e.target.value);changed()}}><option value="">Pilih lokasi</option>{places.map(l=><option key={l.id} value={l.id}>{l.code}</option>)}</select></label>
 <div className="flex gap-2">{["NORMAL","DEFECT"].map(q=><button type="button" key={q} className={btn+" "+(q===qc?badge(q):"")} disabled={busy||uncertain} onClick={()=>{setQc(q);setPicked("");setActualText("");changed()}}>{q}</button>)}</div><form className="flex gap-2" onSubmit={e=>{e.preventDefault();if(!busy&&!uncertain)searchExact()}}><input className={field+" min-w-0"} aria-label="Cari SKU koreksi cepat" placeholder="Scan atau cari SKU / nama" disabled={busy||uncertain} value={query} onChange={e=>setQuery(e.target.value)}/><button className={btn} disabled={busy||!query.trim()||uncertain}><Search size={16}/></button><button type="button" className={btn} aria-label="Reset cari" disabled={busy||uncertain} onClick={()=>setQuery("")}><X size={16}/></button></form><div className="max-h-56 overflow-auto space-y-2">{results.map(r=><button className={btn+" w-full justify-between text-left"} key={key(r)} onClick={()=>pick(r)} disabled={busy||uncertain}><span>{r.sku}<small className="block text-slate-600">{r.product} · {r.qc}</small></span><span>{r.display} pcs</span></button>)}</div></section>}
 {selected&&<><div className="rounded-xl border border-slate-200 bg-slate-50 p-3 flex justify-between items-center gap-2"><div><b>{selected.sku}</b> <span className={"rounded px-2 py-1 text-xs font-bold "+badge(selected.qc)}>{selected.qc}</span><p className="text-sm text-slate-600">{selected.product} · {code||"Pilih tiang"}</p></div><span className="rounded-full bg-teal-100 text-teal-800 px-2 py-1 text-xs font-semibold">{access.owner?"Owner":"Tim Store"}</span></div>
 <div className="grid grid-cols-3 gap-2 text-sm"><div className="rounded-xl border border-slate-200 bg-slate-50 p-2 sm:p-3">Saldo display<b className="block text-2xl">{selected.display}</b>pcs</div><label className="rounded-xl border border-teal-200 bg-teal-50 p-2 sm:p-3">Fisik aktual<div className="flex items-center gap-1"><button type="button" className="rounded border bg-white p-1" aria-label="Kurangi fisik" disabled={busy||uncertain||!Number.isSafeInteger(actual)||actual<1} onClick={()=>{setActualText(String(actual-1));changed()}}><Minus size={13}/></button><input className="w-full min-w-0 rounded border bg-white text-center text-lg font-bold p-1" inputMode="numeric" aria-label="Fisik aktual" value={actualText} disabled={busy||uncertain} onChange={e=>{setActualText(e.target.value);changed()}}/><button type="button" className="rounded border bg-white p-1" aria-label="Tambah fisik" disabled={busy||uncertain} onClick={()=>{setActualText(String((Number.isSafeInteger(actual)?actual:selected.display)+1));changed()}}><Plus size={13}/></button></div></label><div className="rounded-xl border border-amber-200 bg-amber-50 text-amber-900 p-2 sm:p-3">Selisih<b className="block text-2xl">{Number.isFinite(delta)?(delta>0?"+":"")+delta:"—"}</b>pcs</div></div>
 {!locationOK&&<p className="rounded-lg bg-amber-50 text-amber-900 p-3 text-sm"><MapPin size={16} className="inline"/> SKU sudah punya tiang berbeda atau posisi belum tercatat. Gunakan Catat / Pindah Tiang dahulu.</p>}
 {inProcess&&<p className="rounded-lg bg-amber-50 text-amber-900 p-3 text-sm">Ada kiriman, koreksi atau pengajuan tertunda. Selesaikan terlebih dahulu.</p>}
 {delta===0&&<div className="rounded-lg bg-teal-50 p-3 text-sm">Tidak ada selisih. Tidak perlu koreksi.</div>}
 {delta>0&&<section className="rounded-xl border border-teal-200 bg-teal-50/50 p-3 space-y-3"><b className="text-teal-900">{sources.length?"Rekomendasi sistem · Catat mutasi "+delta+" pcs":found?"Stok ditemukan · Tambah "+delta+" pcs":foundLoading?"Memeriksa stok QC lain…":"Tidak ada sumber stok yang mencukupi"}</b>
 <p className="text-xs text-slate-600">Cadangan Lt. 3: {selected.reserve??0} pcs · Gudang Utama: {selected.main} pcs · Dalam proses: {selected.shipping+selected.receiving} pcs</p>
 {sources.length>0?<><p className="text-sm">Pilih sumber barang yang benar-benar sudah berpindah secara fisik.</p>{sources.map(s=><button className={btn+" w-full justify-between text-left "+(source?.id===s.id?"border-teal-700 bg-teal-50":"")} key={s.id} disabled={busy||uncertain} onClick={()=>{setSourceKey(s.id);setSourcePhysicalText("");setChecked(false);request.current=null}}><span>{s.code}</span><b>{s.qty} → {s.qty-delta}</b></button>)}
 {source&&<><div className="grid grid-cols-[1fr_auto_1fr] gap-2 items-center"><div className="rounded-lg bg-white border p-2 text-sm">{source.code}<b className="block text-xl">{source.qty} → {source.qty-delta}</b></div><ArrowRight size={18} className="text-teal-700"/><div className="rounded-lg bg-white border p-2 text-sm">Display {code}<b className="block text-xl">{selected.display} → {actual}</b></div></div><label className="block text-sm font-semibold">Fisik tersisa di {source.code}<input className={field+" mt-1"} aria-label="Fisik tersisa di sumber" inputMode="numeric" value={sourcePhysicalText} disabled={busy||uncertain} onChange={e=>{setSourcePhysicalText(e.target.value);setChecked(false);request.current=null}} placeholder={"Harus "+(source.qty-delta)+" pcs"}/></label><p className="text-xs text-teal-900">Total stok tidak bertambah. Sistem mencatat seluruh mutasi secara resmi.</p></>}</>:found?<div className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm space-y-2"><b className="text-amber-900">Penyesuaian stok resmi (+{delta} pcs)</b><p>WMS tidak menemukan sumber QC yang sama. Pastikan barang benar-benar ditemukan, bukan salah SKU atau kondisi.</p><div className="rounded-lg bg-white border p-3"><span>Display {code}</span><b className="block text-xl">{selected.display} → {actual} pcs</b></div><p className="text-xs text-amber-900">Total stok bertambah {delta} pcs; tidak ada transfer fiktif. Riwayat adjustment tersimpan.</p>
 {foundCheck!.rows.length>0&&<div className="rounded-lg border bg-white p-3 space-y-2"><b>Pastikan stok QC lain tidak berkurang</b><p className="text-xs text-slate-600">Minta PIC setiap rak menghitung fisiknya. Jika berbeda, hentikan dan koreksi QC/lokasi, bukan tambah stok.</p>{foundCheck!.rows.map(r=><label key={r.location} className="grid grid-cols-[1fr_100px] gap-2 items-center text-sm"><span>{r.warehouse} · {r.rack}<small className="block text-slate-600">{r.qc} · Sistem {r.qty} pcs</small></span><input className={field} inputMode="numeric" aria-label={"Fisik "+r.warehouse+" "+r.rack} placeholder="Fisik" value={foundCounts[r.location]??""} disabled={busy||uncertain} onChange={e=>{setFoundCounts(c=>({...c,[r.location]:e.target.value}));setChecked(false);request.current=null}}/></label>)}
 {!countsOK&&<p className="text-xs text-amber-900">Semua jumlah fisik wajib cocok dengan sistem.</p>}</div>}</div>:<div className="rounded-lg border border-slate-200 bg-white p-3 text-sm"><b>Perlu pengecekan stok.</b>{foundError&&<p className="text-xs text-amber-800">{foundError}</p>}<p className="mt-1">Ada stok lokasi/QC lain, kiriman belum selesai, atau data belum lengkap. Cek semua rak dan QC; jangan menambah stok sembarang.</p><Link href="/stock-opname/" className="text-teal-800 font-semibold block mt-2">Buka Stock Opname</Link></div>}</section>}
 {delta<0&&<div className="rounded-xl border border-teal-200 bg-teal-50 p-3 text-sm"><b>Rekomendasi · Kembalikan {Math.abs(delta)} pcs ke Cadangan Lt. 3</b><p className="mt-1">Gunakan hanya jika selisih sudah ditemukan secara fisik di Cadangan dengan QC sama. Jika hilang, lakukan Stock Opname, bukan mutasi.</p><Link href="/stock-opname/" className="block mt-2 font-semibold text-teal-800">Barang tidak ditemukan? Cek Stock Opname</Link></div>}
 {Number.isFinite(delta)&&delta!==0&&<><label className="text-sm block font-semibold">Alasan koreksi<textarea rows={2} className={field+" mt-1"} placeholder="Contoh: barang ikut terkirim, qty transfer kurang" value={reason} maxLength={500} disabled={busy||uncertain} onChange={e=>{setReason(e.target.value);setChecked(false);request.current=null}}/></label>
 <label className="flex gap-2 p-3 bg-slate-50 border rounded-lg text-sm items-start"><input className="mt-1 accent-teal-800" type="checkbox" checked={checked} disabled={busy||uncertain||(delta>0&&(found?!countsOK:(!source||sourcePhysical!==source.qty-delta)))} onChange={e=>setChecked(e.target.checked)}/><span>{found?"Saya sudah hitung "+actual+" pcs "+selected.qc+" di "+code+" dan cek semua lokasi/QC. Selisih "+delta+" pcs benar-benar belum tercatat.":delta>0?"Saya pastikan "+actual+" pcs "+selected.qc+" sudah di tiang "+code+" dan jumlah fisik sumber telah dihitung.":"Saya pastikan "+actual+" pcs "+selected.qc+" di tiang "+code+" dan "+Math.abs(delta)+" pcs selisih fisik ada di Cadangan Lt. 3."}</span></label>
 <div className="rounded-xl border border-slate-200 p-3 text-sm"><b>{found?"Total stok bertambah "+delta+" pcs":"Total stok tetap sama"}</b><p className="text-slate-600">{access.owner?"Owner dapat langsung posting setelah konfirmasi fisik.":"Pengajuan perlu persetujuan Owner/Admin lain."} Histori lama, harga dan SKU lain tidak berubah.</p></div>
 <div className="flex gap-2 sticky bottom-0 bg-white py-2"><button className={btn} disabled={busy||uncertain} onClick={back}>Batal</button><button className={primary+" flex-1"} disabled={!canSubmit} onClick={submit}><ClipboardCheck size={17}/> {busy?"Memproses…":access.owner?"Konfirmasi & Posting":"Ajukan Koreksi"}</button></div></>}
 </>}
 <p className="text-xs text-slate-500">Sistem menolak jika saldo berubah, sumber belum dipastikan atau SKU sedang dalam pembayaran.</p>
 </div>:<div className="space-y-3">{onOld&&<button className={btn} disabled={busy} onClick={onOld}>Persetujuan koreksi qty berkurang</button>}{!access.cases.length&&<div className={card}>Belum ada pengajuan koreksi cepat.</div>}
 {access.cases.map(c=><article key={c.id} className={card}><div className="flex flex-wrap justify-between gap-2"><div><b>{c.sku} · {c.qc}</b><p className="text-xs text-slate-600">{c.position} · {c.requesterName}</p></div><span className={"text-xs rounded px-2 py-1 h-fit font-bold "+(c.status==="pending"?"bg-amber-100 text-amber-900":c.status==="posted"?"bg-teal-100 text-teal-900":"bg-slate-100")}>{c.status==="pending"?"Menunggu":c.status==="posted"?"Selesai":"Ditolak"}</span></div>
 <div className="grid grid-cols-2 gap-2 text-sm"><div>Display <b className="block">{c.expected} → {c.physical}</b></div><div>{c.sourceKind==="found"?"Barang ditemukan":(c.sourceKind==="main"?"Utama · ":"Cadangan · ")+c.source}<b className="block">{c.sourceKind==="found"?"+"+c.qty+" pcs":c.sourceExpected+" → "+c.sourcePhysical}</b></div></div><p className="text-sm">{c.reason}</p>{c.approver&&<p className="text-xs text-slate-500">{c.approver} · {c.decisionNote} {c.result?.transferNo??c.result?.adjustmentRef??""}</p>}
 {c.status==="pending"&&access.boss&&(access.owner||c.requester!==access.actor)&&<button className={btn} onClick={()=>startReview(c)} disabled={busy}>Tinjau pengajuan</button>}
 {c.status==="pending"&&access.boss&&!access.owner&&c.requester===access.actor&&<p className="text-xs text-amber-800">Perlu Owner/Admin lain.</p>}
 {activeCase?.id===c.id&&<div className="rounded-lg border p-3 space-y-3 bg-teal-50/50"><div className="flex gap-2"><button className={decision==="approve"?primary:btn} disabled={busy} onClick={()=>{setDecision("approve");setReviewChecked(false)}}>Setujui</button><button className={decision==="reject"?primary:btn} disabled={busy} onClick={()=>{setDecision("reject");setReviewChecked(false)}}>Tolak</button></div>
 {decision==="approve"&&<div className="grid grid-cols-2 gap-2"><label className="text-sm font-semibold">Fisik display<input className={field} inputMode="numeric" value={reviewActual} onChange={e=>{setReviewActual(e.target.value);setReviewChecked(false)}} placeholder={String(c.physical)} disabled={busy}/></label>{c.sourceKind!=="found"&&<label className="text-sm font-semibold">Fisik tersisa sumber<input className={field} inputMode="numeric" value={reviewSource} onChange={e=>{setReviewSource(e.target.value);setReviewChecked(false)}} placeholder={String(c.sourcePhysical)} disabled={busy}/></label>}</div>}
  {decision==="approve"&&c.sourceKind==="found"&&(c.foundSnapshot??[]).length>0&&<div className="rounded-lg border bg-white p-3 space-y-2"><b>Hitung ulang stok QC lain</b>{c.foundSnapshot!.map(r=><label key={r.location} className="grid grid-cols-[1fr_100px] gap-2 items-center text-sm"><span>{r.warehouse} · {r.rack}<small className="block">{r.qc} · Sistem {r.qty} pcs</small></span><input className={field} inputMode="numeric" aria-label={"Verifikasi "+r.warehouse+" "+r.rack} placeholder="Fisik" value={reviewCounts[r.location]??""} disabled={busy} onChange={e=>{setReviewCounts(x=>({...x,[r.location]:e.target.value}));setReviewChecked(false)}}/></label>)}</div>}
 <label className="block text-sm font-semibold">Catatan keputusan<textarea className={field} value={note} maxLength={500} onChange={e=>setNote(e.target.value)} disabled={busy}/></label>
 <label className="flex gap-2 text-sm"><input type="checkbox" checked={reviewChecked} disabled={busy} onChange={e=>setReviewChecked(e.target.checked)}/>{decision==="approve"?(c.sourceKind==="found"?"Saya sudah hitung ulang, periksa lokasi/QC lain, dan pastikan stok benar-benar ditemukan.":"Saya sudah memastikan fisik display dan sumber sesuai."):"Saya pastikan pengajuan tidak boleh diposting; saldo tidak diubah."}</label>
 <button className={primary} disabled={!reviewOK||busy} onClick={()=>void act(decision,{id:c.id,note:note.trim(),physical:num(reviewActual),sourcePhysical:c.sourceKind==="found"?0:num(reviewSource),allChecked:c.sourceKind==="found"&&reviewChecked,otherCounts:countPayload(c.foundSnapshot??[],reviewCounts),confirmed:true})}><CheckCircle2 size={16}/>{decision==="approve"?"Setujui & posting":"Tolak pengajuan"}</button></div>}
 </article>)}</div>}
 </>}
 </section>
}
