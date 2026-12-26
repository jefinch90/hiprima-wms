"use client";
import {useEffect,useMemo,useRef,useState} from "react";
import {ArrowLeft,ShieldCheck,Search,RefreshCw,ArrowDownLeft,CheckCircle2,X,AlertTriangle} from "lucide-react";
import {createClient} from "@/utils/supabase/client";
import {rowSkuCodes,skuSearchKey} from "@/utils/sku-search";
type Item={variant:string;sku:string;barcode?:string|null;aliases?:string[];product:string;qc:string;position:string;code:string;display:number;reserve:number;held:number};
type Case={id:string;sku:string;qc:string;position:string;expected:number;physical:number;qty:number;reason:string;requester:string;requester_name:string;requested_at:string;status:"pending"|"posted"|"rejected";approver?:string;decision_note?:string;current_display:number;current_reserve:number};
type Snap={event:string|null;phase:string;boss:boolean;owner:boolean;canWork:boolean;actor:string;items:Item[];cases:Case[]};
const card="rounded-xl border bg-white p-4 space-y-3",btn="rounded-lg border inline-flex gap-2 items-center justify-center px-3 py-2 text-sm font-semibold disabled:opacity-40",primary=btn+" bg-teal-800 text-white",field="w-full rounded-lg border bg-white p-3 text-sm";
const n=(x:string)=>/^\d{1,9}$/.test(x)?Number(x):NaN,key=(r:Item)=>r.variant+"|"+r.qc;
const labels={pending:"Menunggu persetujuan",posted:"Selesai",rejected:"Ditolak"};
export default function EventDisplayCorrection({onBack,initialPosition}:{onBack:()=>void;initialPosition?:string}){
 const db=useMemo(()=>createClient(),[]),lock=useRef(false),request=useRef<string|null>(null);
 const [data,setData]=useState<Snap>(),[busy,setBusy]=useState(false),[message,setMessage]=useState(""),[error,setError]=useState(""),
 [tab,setTab]=useState<"submit"|"cases">(initialPosition?"submit":"cases"),[position,setPosition]=useState(initialPosition??""),[query,setQuery]=useState(""),[picked,setPicked]=useState(""),
 [physical,setPhysical]=useState(""),[reason,setReason]=useState(""),[confirmed,setConfirmed]=useState(false),[review,setReview]=useState(""),[choice,setChoice]=useState<"approve"|"reject">("approve"),[reviewQty,setReviewQty]=useState(""),[decision,setDecision]=useState(""),[checked,setChecked]=useState(false);
 const selected=data?.items.find(r=>key(r)===picked&&r.position===position),actual=n(physical),delta=selected&&Number.isSafeInteger(actual)?selected.display-actual:0;
 const pending=data?.cases.filter(x=>x.status==="pending")??[],locations=[...new Map((data?.items??[]).map(r=>[r.position,r.code])).entries()].sort((a,b)=>a[1].localeCompare(b[1]));
 const results=(data?.items??[]).filter(r=>r.position===position&&(!query.trim()||[...rowSkuCodes(r),r.product].some(v=>skuSearchKey(v).includes(skuSearchKey(query)))));
 const activeReview=data?.cases.find(x=>x.id===review&&x.status==="pending");
 const canSubmit=!!data?.event&&data.canWork&&data.phase!=="closing"&&!!selected&&selected.held===0&&delta>0&&reason.trim().length>=5&&confirmed&&!busy;
 async function load(){
  const x=await db.rpc("wms_event_display_correction_v1",{op:"list",p:{}});if(x.error)throw Error(x.error.message);
  const s=x.data as Snap;if(!s||!Array.isArray(s.items)||!Array.isArray(s.cases))throw Error("Data koreksi tidak lengkap");setData(s);
  if(!s.canWork||s.phase==="closing")setTab("cases");
 }
 async function reload(){if(lock.current)return;lock.current=true;setBusy(true);setError("");try{await load()}catch(e){setError(e instanceof Error?e.message:"Data tidak dapat dibuka")}finally{lock.current=false;setBusy(false)}}
 useEffect(()=>{void reload()},[]);
 function resetSelection(){setPicked("");setPhysical("");setReason("");setConfirmed(false);request.current=null}
 async function act(op:"submit"|"approve"|"reject",p:Record<string,unknown>){
  if(lock.current||!data?.event)return;lock.current=true;setBusy(true);setError("");setMessage("");
  try{const x=await db.rpc("wms_event_display_correction_v1",{op,p:{event:data.event,...p}});if(x.error)throw Error(x.error.message);
   const status=x.data?.status;if(!["pending","posted","rejected"].includes(status))throw Error("Status belum pasti; muat ulang riwayat.");
   setMessage(status==="pending"?"Pengajuan tersimpan. Qty selisih langsung ditahan dari penjualan.":status==="posted"?"Koreksi selesai. Selisih dipindahkan ke Cadangan Lt. 3.":"Pengajuan ditolak; penahanan stok dilepas.");
   resetSelection();setReview("");setTab("cases");await load();
  }catch(e){setError(e instanceof Error?e.message:"Status belum pasti; muat ulang, jangan buat pengajuan ulang.");try{await load()}catch{}}
  finally{lock.current=false;setBusy(false)}
 }
 function submit(){if(!canSubmit||!selected)return;request.current??=crypto.randomUUID();void act("submit",{id:request.current,variant:selected.variant,qc:selected.qc,position:selected.position,expected:selected.display,physical:actual,reason:reason.trim(),found_in_reserve:true})}
 function reviewCase(c:Case){setReview(c.id);setChoice("approve");setReviewQty("");setDecision("");setChecked(false)}
 const reviewValid=!!activeReview&&checked&&decision.trim().length>=5&&n(reviewQty)===(choice==="approve"?activeReview.current_display-activeReview.qty:activeReview.current_display)&&n(reviewQty)>=0;
 return <section className="space-y-4 text-slate-800">
 <header className="flex flex-wrap justify-between gap-3 items-start"><div><p className="text-xs uppercase font-bold text-teal-700">Clearance · Display Lt. 1 ↔ Cadangan Lt. 3</p><h1 className="text-2xl font-bold">Koreksi Display Event</h1><p className="text-sm text-slate-600">Koreksi qty yang salah tercatat. Tidak mengubah total stok.</p></div><div className="flex gap-2"><button className={btn} disabled={busy} onClick={reload}><RefreshCw size={16}/> Muat ulang</button><button className={btn} disabled={busy} onClick={onBack}><ArrowLeft size={16}/> Kembali</button></div></header>
 {error&&<p role="alert" className="rounded-lg bg-amber-50 border border-amber-200 text-sm p-3 text-amber-900">{error}</p>}{message&&<p role="status" className="rounded-lg bg-teal-50 border border-teal-200 p-3 text-sm text-teal-900">{message}</p>}
 {!data?.event?<div className={card}>{busy?"Memuat Event…":"Tidak ada Event yang dapat dikoreksi."}</div>:<>
 <div className="grid grid-cols-2 gap-2"><button className={tab==="submit"?primary:btn} disabled={!data.canWork||data.phase==="closing"||busy} onClick={()=>setTab("submit")}><ArrowDownLeft size={16}/> Ajukan koreksi</button><button className={tab==="cases"?primary:btn} disabled={busy} onClick={()=>setTab("cases")}><ShieldCheck size={16}/> Persetujuan & riwayat {pending.length>0&&<span className="bg-amber-100 text-amber-900 rounded-full px-2">{pending.length}</span>}</button></div>
 {tab==="submit"?<div className="grid gap-4 lg:grid-cols-[1.6fr_1fr]">
 <section className={card}><h2 className="font-bold text-teal-900">1. Pilih barang di display</h2><label className="block text-sm font-semibold">Lokasi display<select className={field+" mt-1"} value={position} onChange={e=>{setPosition(e.target.value);setQuery("");resetSelection()}}><option value="">Pilih lokasi</option>{locations.map(([id,code])=><option key={id} value={id}>{code}</option>)}</select></label>
 <div className="flex gap-2"><input className={field} aria-label="Cari SKU koreksi" placeholder="Cari SKU, scan barcode, atau nama" value={query} onChange={e=>setQuery(e.target.value)} disabled={!position}/><button className={btn} disabled={!query} aria-label="Reset pencarian" onClick={()=>setQuery("")}><X size={16}/></button></div>
 <div className="max-h-64 overflow-y-auto space-y-2">{position&&results.map(r=><button key={key(r)} className={"w-full rounded-xl border p-3 text-left flex gap-2 justify-between items-center "+(picked===key(r)?"border-teal-700 bg-teal-50":"bg-white")} disabled={busy||r.held>0} onClick={()=>{resetSelection();setPicked(key(r))}}><span><b>{r.sku}</b><small className="block text-slate-600">{r.product} · {r.qc}</small>{r.held>0&&<small className="text-amber-800">Ada koreksi tertunda</small>}</span><span className="text-right text-xs">Display<b className="text-lg block">{r.display} pcs</b></span></button>)}</div>
 {position&&!results.length&&<p className="text-sm text-slate-500">Belum ada barang sesuai pencarian di tiang ini.</p>}
 {selected&&<div className="rounded-xl border border-teal-200 p-3 space-y-3"><h2 className="font-bold">2. Hitung jumlah aktual</h2><div className="grid grid-cols-2 gap-3"><div className="rounded bg-slate-50 p-3 text-sm">Display sistem<b className="block text-xl">{selected.display} pcs</b></div><label className="text-sm font-semibold">Display fisik<input type="number" inputMode="numeric" min={0} max={selected.display} className={field+" mt-1"} aria-label="Jumlah display fisik" value={physical} onChange={e=>{setPhysical(e.target.value);setConfirmed(false)}}/></label></div>
 <label className="block text-sm font-semibold">Alasan<textarea rows={2} className={field+" mt-1"} placeholder="Contoh: salah input qty saat scan" value={reason} maxLength={500} onChange={e=>setReason(e.target.value)}/></label>
 <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1 accent-teal-800" disabled={delta<=0} checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/> Saya sudah menghitung barang di tiang dan memastikan {Math.max(delta,0)} pcs selisih ada secara fisik di Cadangan Lt. 3 dengan SKU/QC yang sama.</label>
 <button className={primary+" w-full sm:w-auto"} disabled={!canSubmit} onClick={submit}><ShieldCheck size={17}/> Ajukan koreksi {Math.max(delta,0)} pcs</button></div>}</section>
 <aside className="space-y-3"><div className="rounded-xl bg-teal-900 p-4 text-white"><p className="text-teal-100 text-sm">Selisih ke Cadangan Lt. 3</p><b className="block text-4xl">{Math.max(delta,0)} <span className="text-lg">pcs</span></b><p className="text-sm mt-2">Total persediaan tetap sama.</p></div><div className={card}><b className="flex gap-2 items-center"><AlertTriangle size={17}/> Hanya untuk qty berlebih</b><p className="text-sm">Qty yang kurang tercatat: tambah melalui Scan Display. Jika barang hilang atau tidak ditemukan di cadangan, jangan gunakan menu ini; laporkan selisih stok.</p></div><div className={card}><b>Alur aman</b><p className="text-sm">Ajukan → qty ditahan dari penjualan → Owner/Admin cek fisik dan setujui → mutasi resmi ke Lt. 3.</p></div></aside>
 </div>:<section className={card}><h2 className="font-bold text-lg">Persetujuan & riwayat</h2>{!data.cases.length&&<p className="text-sm text-slate-500">Belum ada pengajuan koreksi display.</p>}{data.cases.map(c=><article key={c.id} className="rounded-xl border p-4 space-y-3"><div className="flex flex-wrap gap-2 justify-between"><div><b>{c.sku} · {c.qc}</b><p className="text-sm text-slate-600">{c.position} · {c.requester_name} · {new Date(c.requested_at).toLocaleString("id-ID",{timeZone:"Asia/Jakarta"})}</p></div><span className={"h-fit rounded px-2 py-1 text-xs font-bold "+(c.status==="pending"?"bg-amber-100 text-amber-900":c.status==="posted"?"bg-teal-100 text-teal-900":"bg-slate-100")}>{labels[c.status]}</span></div>
 <div className="grid grid-cols-3 gap-2 text-sm"><span>Display awal<b className="block">{c.expected} pcs</b></span><span>Fisik saat ajukan<b className="block">{c.physical} pcs</b></span><span>Selisih<b className="block text-teal-800">{c.qty} pcs</b></span></div><p className="text-sm">{c.reason}</p>{c.approver&&<p className="text-xs text-slate-600">Keputusan: {c.approver} · {c.decision_note}</p>}
 {c.status==="pending"&&data.boss&&(data.owner||c.requester!==data.actor)&&<button className={btn} disabled={busy} onClick={()=>reviewCase(c)}>Tinjau pengajuan</button>}
 {c.status==="pending"&&data.boss&&!data.owner&&c.requester===data.actor&&<p className="text-xs text-amber-800">Persetujuan harus oleh Owner/Admin lain.</p>}
 {activeReview?.id===c.id&&<div className="rounded-lg border bg-teal-50/40 p-3 space-y-3"><p className="text-sm">Saldo saat ini: Display {c.current_display} pcs · Cadangan {c.current_reserve} pcs. Periksa ulang fisik sebelum keputusan.</p><div className="flex gap-2"><button className={choice==="approve"?primary:btn} onClick={()=>{setChoice("approve");setReviewQty("");setChecked(false)}}>Setujui</button><button className={choice==="reject"?primary:btn} onClick={()=>{setChoice("reject");setReviewQty("");setChecked(false)}}>Tolak</button></div>
 <label className="block text-sm font-semibold">Jumlah fisik di tiang saat ini<input aria-label="Qty fisik saat keputusan" type="number" inputMode="numeric" min={0} className={field+" mt-1"} value={reviewQty} onChange={e=>{setReviewQty(e.target.value);setChecked(false)}}/></label>
 <label className="block text-sm font-semibold">Catatan keputusan<textarea className={field+" mt-1"} value={decision} onChange={e=>setDecision(e.target.value)} maxLength={500}/></label>
 <label className="flex gap-2 text-sm"><input type="checkbox" checked={checked} onChange={e=>setChecked(e.target.checked)}/>{choice==="approve"?"SKU/QC dan "+c.qty+" pcs selisih benar-benar ada di Cadangan Lt. 3.":"Semua barang dipastikan berada kembali di display sesuai saldo sistem."}</label>
 <button className={primary} disabled={busy||!reviewValid} onClick={()=>void act(choice,{id:c.id,physical:n(reviewQty),note:decision.trim(),confirmed:true,found_in_reserve:choice==="approve",physically_restored:choice==="reject"})}><CheckCircle2 size={16}/> {choice==="approve"?"Setujui & posting koreksi":"Tolak pengajuan"}</button></div>}
 </article>)}</section>}
 </>}
 </section>
}
