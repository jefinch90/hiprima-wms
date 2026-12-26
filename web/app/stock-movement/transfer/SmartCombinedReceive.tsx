"use client";
import {useEffect,useRef,useState} from "react";
import {ScanBarcode,Camera,Check,Undo2,AlertTriangle,ArrowLeft,RefreshCw,Users,Search,FileStack} from "lucide-react";
import EventReceiveAllocation,{type AllocationConfirm} from "./EventReceiveAllocation";
import CameraScanner from "../../pos/CameraScanner";
import {eventRackLabel} from "@/utils/eventRackLabel";
import {skuCodeContains,validSkuInput} from "@/utils/sku-search";

type Ship={id:string;transfer_no:string;status:string;notes?:string|null;source_warehouse_id:string;destination_warehouse_id:string;source_name:string;destination_name:string;can_receive:boolean;lines:{qty:number;received_qty?:number;remaining_qty?:number;qc:string}[];inspections?:{outcome:string}[]};
type Doc={id:string;no:string;status:string;eligible:boolean;event:string|null;sent:number;received:number;remaining:number;ready:number};
type Line={id:string;doc:string;no:string;sku:string;qc:string;sent:number;received:number;remaining:number;checked:number;rack:string;ready:boolean;eligible:boolean};
type Allocation={line_id:string;doc:string;no:string;qty:number;checked:number;remaining:number;rack:string};
type Result={status:string;request_id?:string;sku?:string;qc?:string;qty?:number;allocated_qty?:number;options?:unknown;allocations?:Allocation[];receipts?:{transfer_no:string;received_now:number;remaining:number}[]};
type Snapshot={docs:Doc[];lines:Line[];operators:{actor:string;name:string;at:string}[];last_scan:{request_id:string;result:Result}|null};
type Op="scan"|"undo"|"post"|"reset_line";
type Pending={p_request:string;p_docs:string[];p_op:Op;p:Record<string,unknown>};
type Api={rpc(name:string,args:Record<string,unknown>):PromiseLike<{data:unknown;error:{message:string;code?:string}|null}>};
const btn="inline-flex items-center justify-center gap-1.5 rounded-lg border border-teal-200 bg-white px-3 py-2 text-sm font-semibold text-teal-800 disabled:opacity-50";
const primary=btn+" !bg-wms-teal !text-white !border-wms-teal";
const panel="rounded-xl border border-teal-100 bg-white p-3 sm:p-4";
const field="min-w-0 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm";
const fmt=(n:number)=>n.toLocaleString("id-ID");
const compatible=(s:Ship)=>s.source_warehouse_id+"|"+(s.notes?.startsWith("Clearance refill ")?s.notes:"REGULER");
function rackLabel(code:string){return eventRackLabel(code)??code;}
export default function SmartCombinedReceive({db,account,warehouseId,shipments,enabled,supervisor,approver,onClose,onPosted}:{db:Api;account:string;warehouseId:string;shipments:Ship[];enabled:boolean;supervisor:boolean;approver:boolean;onClose:()=>void;onPosted:(result:Result)=>void}){
 const key="hiprima:combined-receive:v1:"+account+":"+warehouseId, pendingKey=key+":pending";
 const [selected,setSelected]=useState<string[]>([]),[active,setActive]=useState(false),[snap,setSnap]=useState<Snapshot>(),[pending,setPending]=useState<Pending>(),[busy,setBusy]=useState(false),[error,setError]=useState(""),[message,setMessage]=useState(""),[sync,setSync]=useState(false),[mode,setMode]=useState<"pcs"|"group">("pcs"),[code,setCode]=useState(""),[group,setGroup]=useState<string>(),[groupQty,setGroupQty]=useState(""),[choice,setChoice]=useState<{payload:Record<string,unknown>;result:Result}>(),[camera,setCamera]=useState(false),[filter,setFilter]=useState<"ready"|"waiting"|"received"|"all">("ready"),[search,setSearch]=useState(""),[details,setDetails]=useState(true);
 const [allocationVersion,setAllocationVersion]=useState(0);
 const input=useRef<HTMLInputElement>(null),writing=useRef(false),version=useRef(0),selectedRef=useRef<string[]>([]);
 const eligible=shipments.filter(s=>s.destination_warehouse_id===warehouseId&&s.status==="IN_TRANSIT"&&s.can_receive&&!s.inspections?.some(i=>i.outcome==="ISSUE"));
 const selectable=shipments.filter(s=>eligible.some(x=>x.id===s.id)||s.destination_warehouse_id===warehouseId&&s.status==="RECEIVED"&&selected.includes(s.id));
 const anchor=selectable.find(s=>selected.includes(s.id)),available=anchor?eligible.filter(s=>compatible(s)===compatible(anchor)):eligible;
 const focus=()=>requestAnimationFrame(()=>input.current?.focus({preventScroll:true}));
 function setDocs(ids:string[]){selectedRef.current=[...ids].sort();setSelected(selectedRef.current);}
 useEffect(()=>{try{
  const p=localStorage.getItem(pendingKey);if(p){const v=JSON.parse(p) as Pending;if(!v.p_request||!Array.isArray(v.p_docs)||!v.p_op||!v.p)throw Error("Request tersimpan tidak sah. Hubungi admin.");setPending(v);setDocs(v.p_docs);setActive(true);return;}
  const saved=JSON.parse(localStorage.getItem(key)??"[]");if(Array.isArray(saved)&&saved.length&&saved.every(x=>typeof x==="string"))setDocs(saved);
 }catch(e){setError(e instanceof Error?e.message:"Draf tidak dapat dibuka");}},[key,pendingKey]);
 async function load(force=false){
  if(!selectedRef.current.length||writing.current&&!force)return;
  const ver=++version.current;
  try{const r=await db.rpc("wms_combined_receive_state_v1",{p_docs:selectedRef.current});if(ver!==version.current)return;if(r.error)throw Error(r.error.message);const d=r.data as Snapshot;if(!d||!Array.isArray(d.docs)||!Array.isArray(d.lines))throw Error("Rincian kiriman tidak valid");setSnap(d);setSync(true);}
  catch(e){if(ver===version.current){setSync(false);setError(e instanceof Error?e.message:"Sinkronisasi gagal");}}
 }
 useEffect(()=>{if(!active)return;void load();focus();const i=window.setInterval(()=>{if(!document.hidden&&!writing.current)void load();},2500);return()=>{clearInterval(i);version.current++;};},[active,selected.join("|")]); // eslint-disable-line react-hooks/exhaustive-deps
 function toggle(s:Ship){if(selected.includes(s.id)){setDocs(selected.filter(x=>x!==s.id));return;}if(anchor&&compatible(s)!==compatible(anchor)){setError("Pilih kiriman dengan gudang asal, tujuan dan Event yang sama.");return;}if(selected.length>=10){setError("Maksimal 10 surat jalan dalam satu layar.");return;}setError("");setDocs([...selected,s.id]);}
 function selectAll(){const first=anchor??eligible[0];if(first)setDocs(eligible.filter(s=>compatible(s)===compatible(first)).slice(0,10).map(s=>s.id));}
 function start(){
  if(!enabled||!selected.length||selected.some(id=>!selectable.some(s=>s.id===id)))return;
  try{const old=selected.some(id=>{const x=localStorage.getItem("hiprima:smart-receive:v1:"+account+":"+id);const p=localStorage.getItem("hiprima:smart-receive:v1:"+account+":"+id+":pending");if(p)throw Error("Ada request penerimaan lama yang belum pasti. Selesaikan request lama dahulu.");return x&&Object.values((JSON.parse(x).rows??{}) as Record<string,{qty:number}>).some(r=>r.qty>0);});
   if(old&&!window.confirm("Ada qty yang belum diposting di Smart Scan satu dokumen. Jumlah tersebut tidak otomatis dibawa ke gabungan. Cek ulang fisik yang belum diterima, dan jangan lanjutkan draf lama saat scan gabungan. Lanjut?"))return;
   localStorage.setItem(key,JSON.stringify(selectedRef.current));setError("");setActive(true);
  }catch(e){setError(e instanceof Error?e.message:"Tidak dapat menyimpan pilihan");}
 }
 const blocked=!enabled||!sync||!!pending||busy||!active||!snap;
 const docs=snap?.docs??[],lines=snap?.lines??[],ready=lines.filter(l=>l.ready),total=ready.reduce((n,l)=>n+l.checked,0),sent=docs.reduce((n,d)=>n+d.sent,0),received=docs.reduce((n,d)=>n+d.received,0),remaining=docs.reduce((n,d)=>n+d.remaining,0);
 const completed=docs.length>0&&remaining===0;
 async function act(op:Op,payload:Record<string,unknown>,replay?:Pending){
  if(writing.current||!enabled||!replay&&blocked)return;
  if(!navigator.locks){setError("Browser tidak mendukung pengaman transaksi");return;}
  writing.current=true;version.current++;setBusy(true);setError("");
  try{await navigator.locks.request(pendingKey,async()=>{
   const saved=localStorage.getItem(pendingKey);if(saved!==(replay?JSON.stringify(replay):null))throw Error("Ada request perangkat/tab lain. Buka kembali layar ini.");
   const args=replay??{p_request:crypto.randomUUID(),p_docs:selectedRef.current,p_op:op,p:payload};
   localStorage.setItem(pendingKey,JSON.stringify(args));setPending(args);
   const allocation=args.p.allocation as {existing:{line_id:string;qty:number}[];slow:boolean}|undefined;
   const r=allocation?await db.rpc("wms_event_receive_allocate_v1",{p_request:args.p_request,p_docs:args.p_docs,p_mode:"combined",p_receive:{confirmed:true,lines:args.p.lines},p_existing:allocation.existing,p_confirmed:true,p_slow:allocation.slow}):await db.rpc("wms_combined_receive_action_v1",args);
   if(r.error){
    if(["P0001","22P02","22003","23514","42501","23503","23505","P0002","55P03","40P01"].includes(r.error.code??"")){localStorage.removeItem(pendingKey);setPending(undefined);}
    throw Error(r.error.message);
   }
   const v=r.data as Result;
   if(v?.status==="CHOOSE_QC"||v?.status==="CHOOSE_RACK"){localStorage.removeItem(pendingKey);setPending(undefined);setChoice({payload:args.p,result:v});return;}
   if(!v||v.request_id!==args.p_request||!["SCANNED","UNDONE","POSTED","RESET"].includes(v.status))throw Error("Status belum pasti. Cek request yang sama.");
   if(allocation&&v.allocated_qty!==(args.p.lines as {qty:number}[]).reduce((n,x)=>n+x.qty,0)+allocation.existing.reduce((n,x)=>n+x.qty,0))throw Error("Status alokasi belum pasti. Cek request yang sama.");
   localStorage.removeItem(pendingKey);setPending(undefined);setChoice(undefined);setGroup(undefined);
   if(v.status==="SCANNED")setMessage(v.sku+" · "+v.qc+" · +"+v.qty+" pcs");
   else if(v.status==="POSTED"){setMessage(v.allocated_qty?fmt(v.allocated_qty)+" pcs telah masuk Cadangan Lt.3, siap Smart Refill.":fmt(v.qty??0)+" pcs berhasil diterima di "+(v.receipts?.length??0)+" surat jalan");if((v.qty??0)>0)onPosted(v);setAllocationVersion(i=>i+1);}
   else setMessage(v.status==="UNDONE"?"Scan terakhir dibatalkan":"Draf baris dibatalkan. Cek ulang fisik.");
   await load(true);
  });}catch(e){setError(e instanceof Error?e.message:"Status belum pasti. Jangan ulangi scan.");await load(true);}
  finally{writing.current=false;setBusy(false);focus();}
 }
 function scan(raw:string){if(blocked||choice||group||completed)return;setCode("");if(!validSkuInput(raw)){setError("Barcode tidak valid.");focus();return;}if(mode==="group"){setGroup(raw);setGroupQty("");return;}void act("scan",{code:raw,qty:1,confirmed:true});}
 const last=snap?.last_scan?.result,alloc=last?.allocations??[],lastUndo=!!snap?.last_scan&&alloc.length>0&&alloc.every(a=>lines.some(l=>l.id===a.line_id&&l.checked>=a.qty&&l.remaining>0));
 const visible=lines.filter(l=>(filter==="all"||filter==="ready"&&l.ready||filter==="waiting"&&l.remaining>0&&!l.ready||filter==="received"&&l.received>0)&&(!search||skuCodeContains(l.sku,search)||skuCodeContains(l.no,search)));
 const resetLine=(l:Line)=>{const reason=window.prompt("Alasan batalkan draf scan "+l.sku+" ("+l.checked+" pcs). Stok tidak berubah; barang wajib dicek ulang.");if(reason&&reason.trim().length>=5&&window.confirm("Batalkan draf baris ini untuk semua petugas?"))void act("reset_line",{line_id:l.id,expected_qty:l.checked,reason:reason.trim(),confirmed:true});};
 return <section className="space-y-3 pb-4">
 <div className="flex flex-wrap items-center justify-between gap-2"><button type="button" className={btn} disabled={busy||!!pending} onClick={()=>{if(active){setActive(false);setSnap(undefined);setSync(false);setChoice(undefined);setGroup(undefined);}else onClose();}}><ArrowLeft size={16}/> {active?"Pilih dokumen":"Dokumen masuk"}</button>{active&&<button type="button" className={btn} disabled={busy||!!pending} onClick={()=>void load()}><RefreshCw size={15}/> Muat ulang</button>}</div>
 {error&&<p role="alert" className="rounded-lg border border-rose-200 bg-rose-50 p-2 text-sm text-rose-800">{error}</p>}
 {message&&<p role="status" className="rounded bg-teal-50 p-2 text-sm text-teal-800">{message}</p>}
 {pending&&<div className="rounded-lg bg-amber-50 p-3 text-amber-900"><b>Request belum pasti.</b><p>Jangan scan atau posting baru. Periksa request yang sama.</p><button type="button" className={btn} disabled={busy||!enabled} onClick={()=>void act(pending.p_op,pending.p,pending)}>Cek request yang sama</button></div>}
 {!active?<div className={panel}><h2 className="text-xl font-bold">Pilih surat jalan</h2><p className="text-sm text-slate-600">Pilih dokumen dengan asal, tujuan dan Event yang sama. Draf scan tersinkron otomatis antarpetugas.</p><div className="my-3 flex flex-wrap items-center justify-between gap-2"><button type="button" className={primary} onClick={selectAll} disabled={!eligible.length}><Check size={16}/> Pilih semua ({Math.min(10,available.length)})</button><b>{selected.length} terpilih</b></div>
 {selectable.map(s=><label key={s.id} className="flex items-center justify-between gap-2 border-b py-3 text-sm"><span className="flex min-w-0 items-center gap-2"><input type="checkbox" className="h-5 w-5 accent-teal-700" checked={selected.includes(s.id)} onChange={()=>toggle(s)}/><span className="min-w-0"><b className="break-all">{s.transfer_no}</b><small className="block text-slate-500">{s.source_name} · {[...new Set(s.lines.map(l=>l.qc))].join(" / ")}</small></span></span><b>{s.status==="RECEIVED"?"Diterima":fmt(s.lines.reduce((n,l)=>n+(l.remaining_qty??l.qty),0))+" pcs sisa"}</b></label>)}
 {!eligible.length&&<p className="py-3 text-sm text-slate-600">Tidak ada kiriman yang tersedia untuk scan gabungan.</p>}<div className="mt-3 flex justify-end"><button className={primary} disabled={!selected.length||!enabled||selected.some(id=>!selectable.some(s=>s.id===id))} onClick={start}><ScanBarcode size={19}/> Mulai scan</button></div></div>:<>
 <div><h2 className="text-2xl font-bold text-teal-950">Smart Scan Gabungan</h2><p className="text-sm text-slate-600">{docs.length||selected.length} surat jalan terpilih · Histori tetap terpisah</p></div>
 {!snap?<p className={panel}>Memuat kiriman…</p>:<>
 <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">{[["Total kiriman",sent],["Sudah diterima",received],["Siap terima",total],["Belum siap terima",remaining-total]].map(([t,n],i)=><div key={t} className={panel+(i===2?" !bg-wms-teal !text-white":"")}><p className="text-xs">{t}</p><b className="block text-2xl">{fmt(Number(n))} pcs</b></div>)}</div>
 <div className="grid gap-3 lg:grid-cols-[1.12fr_1fr]">
  <div className={panel}><div className="flex items-center justify-between gap-2"><h3 className="flex items-center gap-2 font-bold"><ScanBarcode size={18}/> Scan QC bersama</h3><span className={"text-xs font-semibold "+(sync?"text-teal-700":"text-amber-700")}>{sync?"● Tersinkron":"Muat ulang"}</span></div><p className="text-sm text-slate-600">Scan barang lolos QC, tidak perlu tahu surat jalannya.</p>
   {completed?<p className="mt-3 rounded-lg bg-teal-50 p-3 font-semibold text-teal-800">Semua dokumen terpilih sudah selesai.</p>:<><div className="my-3 grid grid-cols-2 gap-2">{(["pcs","group"] as const).map(m=><button key={m} type="button" className={btn+" flex-col items-start "+(mode===m?"!bg-teal-50 !border-teal-700":"")} disabled={blocked||!!choice||!!group} onClick={()=>{setMode(m);focus();}}><b>{m==="pcs"?"Scan per pcs":"Scan kelompok"}</b><small>{m==="pcs"?"+1 otomatis":"SKU & QC sama"}</small></button>)}</div>
   <form className="flex gap-2" onSubmit={e=>{e.preventDefault();scan(code);}}><input ref={input} className={field+" flex-1"} placeholder="Scan / ketik barcode" aria-label="Scan barcode gabungan" value={code} maxLength={120} disabled={blocked||!!choice||!!group} onChange={e=>setCode(e.target.value)}/><button type="submit" className={btn} disabled={blocked||!code||!!choice||!!group}><Search size={16}/><span className="sr-only">Cari barcode</span></button><button type="button" className={primary} disabled={blocked||!!choice||!!group} onClick={()=>setCamera(true)}><Camera size={18}/><span className="hidden sm:inline">Kamera</span></button></form>
   <p className="mt-2 text-xs">Kondisi kiriman: <b>{[...new Set(lines.filter(l=>l.remaining>0).map(l=>l.qc))].join(" / ")}</b> · cek fisik.</p></>}
   {group&&<div className="mt-3 rounded-lg bg-teal-50 p-3"><b>Barcode: {group}</b><p className="text-xs">Isi qty tambahan yang sudah lolos QC.</p><div className="mt-2 flex flex-wrap gap-2"><input className={field+" w-24"} inputMode="numeric" value={groupQty} onChange={e=>setGroupQty(e.target.value.replace(/\D/g,""))} aria-label="Qty kelompok gabungan"/><button className={primary} disabled={blocked||!/^\d+$/.test(groupQty)||Number(groupQty)<=0} onClick={()=>{const g=group;setGroup(undefined);void act("scan",{code:g,qty:Number(groupQty),confirmed:true});}}>Tambah qty</button><button className={btn} onClick={()=>{setGroup(undefined);focus();}}>Batal</button></div></div>}
   {choice&&<div className="mt-3 rounded-lg border border-amber-200 bg-amber-50 p-3"><b>{choice.result.status==="CHOOSE_QC"?"Pilih kondisi fisik":"Pilih rak tujuan"} · {choice.result.sku}</b><div className="mt-2 flex flex-wrap gap-2">{choice.result.status==="CHOOSE_QC"?(choice.result.options as string[]).map(q=><button className={btn} key={q} disabled={blocked} onClick={()=>{const p={...choice.payload,qc:q};setChoice(undefined);void act("scan",p);}}>{q}</button>):(choice.result.options as {id:string;code:string}[]).map(r=><button className={btn} key={r.id} disabled={blocked} onClick={()=>{const p={...choice.payload,qc:choice.result.qc,location:r.id};setChoice(undefined);void act("scan",p);}}>{rackLabel(r.code)}</button>)}</div><button className={btn+" mt-2"} onClick={()=>{setChoice(undefined);focus();}}>Batal</button></div>}
   {last&&alloc.length>0&&<div className="mt-3 rounded-lg border border-teal-200 bg-teal-50 p-3"><small>Scan terakhir Anda</small><div className="flex justify-between gap-2"><div><b>{last.sku}</b><p className="text-sm">{last.qc} · +{last.qty} pcs</p></div><b className="text-xl text-teal-700">{alloc.length===1?alloc[0].checked+"/"+alloc[0].remaining:alloc.length+" baris"}</b></div>
   {alloc.map(a=><div key={a.line_id} className="mt-2 border-t pt-2 text-xs"><b className="break-all">{a.no}</b> · {a.qty} pcs<br/>{rackLabel(a.rack)}</div>)}<div className="mt-2 flex justify-between gap-2"><span className="text-sm text-teal-800">{alloc.every(a=>a.checked===a.remaining)?"✓ Lengkap":"Lanjut QC"}</span><button className={btn} disabled={blocked||!lastUndo||!!choice||!!group} onClick={()=>void act("undo",{scan_id:snap.last_scan!.request_id})}><Undo2 size={16}/> Undo terakhir</button></div></div>}
   <div className="mt-3 flex flex-wrap items-center gap-2 text-xs text-teal-800"><Users size={16}/>{snap.operators.length?snap.operators.map(o=><span key={o.actor} className="rounded bg-teal-50 px-2 py-1">{o.actor===account?"Anda":o.name}</span>):<span>1 atau beberapa perangkat</span>}</div><p className="text-xs text-slate-500">Pisahkan barang fisik yang sudah discan agar tidak dipindai ulang.</p>
  </div>
  <div className={panel}><div className="flex flex-wrap items-center justify-between gap-2"><h3 className="flex items-center gap-2 font-bold"><FileStack size={18}/> Surat jalan terpilih ({docs.length})</h3><button className={btn} onClick={()=>setDetails(!details)}>{details?"Tutup detail":"Lihat dokumen"}</button></div><p className="text-sm text-slate-600">Histori tetap terpisah.</p>
  {details&&docs.map(d=><div key={d.id} className="border-b py-3"><div className="flex justify-between gap-2"><b className="break-all text-sm">{d.no}</b><b>{fmt(d.sent)} pcs</b></div><div className="my-2 h-2 overflow-hidden rounded bg-slate-100"><div className="h-full bg-teal-600" style={{width:(d.sent?(d.received+d.ready)/d.sent*100:0)+"%"}}/></div><div className="flex justify-between gap-2 text-xs"><span>Diterima {fmt(d.received)}</span><b className="text-teal-700">Siap {fmt(d.ready)}</b><span>Sisa QC {fmt(d.remaining-d.ready)}</span></div>{!d.eligible&&d.status==="IN_TRANSIT"&&<p className="text-xs text-amber-800">Ditahan koreksi. Hubungi pengawas.</p>}</div>)}
  <p className="mt-3 rounded-lg bg-teal-50 p-3 text-sm text-teal-800">Barang lengkap diterima ke dokumen asli. Belum lengkap tetap menunggu QC.</p><p className="mt-2 flex gap-2 text-xs text-amber-800"><AlertTriangle size={16}/> Salah SKU/QC? Pisahkan barang, jangan scan; {docs.some(d=>d.event)?<a className="font-bold underline" href="/event-refill/?koreksi=1">Koreksi Kiriman Event</a>:"lapor pengawas."}</p></div>
 </div>
 <div className={panel}><div className="flex flex-wrap justify-between gap-2"><h3 className="font-bold">Daftar barang kiriman</h3><input className={field} value={search} onChange={e=>setSearch(e.target.value)} placeholder="Cari SKU / dokumen"/></div><div className="my-3 flex flex-wrap gap-2">{([["ready","Siap terima"],["waiting","Menunggu QC"],["received","Diterima"],["all","Semua"]] as const).map(([f,t])=><button type="button" className={btn+(filter===f?" !bg-teal-50 !border-teal-700":"")} key={f} onClick={()=>setFilter(f)}>{t}</button>)}</div>
 <div className="max-h-[45vh] divide-y overflow-auto">{visible.map(l=><div key={l.id} className="grid grid-cols-2 items-center gap-2 py-2 sm:grid-cols-[1fr_1fr_110px_130px]"><div><b>{l.sku}</b><p className="text-xs">{l.qc}</p></div><small className="break-all">{l.no}</small><span className="text-sm">{l.remaining?l.checked+"/"+l.remaining+" pcs":l.received+" diterima"}</span><span className="text-xs"><b className={l.ready?"text-teal-700":"text-slate-600"}>{l.ready?"✓ Siap":!l.remaining?"Diterima":!l.eligible?"Ditahan":"Menunggu QC"}</b>{supervisor&&l.checked>0&&<button type="button" className="block text-rose-700 underline" disabled={blocked} onClick={()=>resetLine(l)}>Batal draf</button>}</span></div>)}</div>{!visible.length&&<p className="py-3 text-center text-sm text-slate-500">Tidak ada barang sesuai filter.</p>}</div>
 {docs.length>0&&docs.every(d=>!!d.event)&&<EventReceiveAllocation key={allocationVersion} db={db} docs={docs.map(d=>d.id)} newLines={ready.map(l=>({line_id:l.id,sku:l.sku,qc:l.qc,qty:l.checked,no:l.no}))} received={received} remaining={remaining} approver={approver} disabled={blocked||!!choice||!!group} onConfirm={(p:AllocationConfirm)=>void act("post",{confirmed:true,lines:ready.filter(l=>p.newIds.includes(l.id)).map(l=>({line_id:l.id,qty:l.checked})),allocation:{existing:p.existing,slow:p.slow}})}/>}
 <div className="sticky bottom-0 z-20 flex items-center justify-between gap-2 rounded-xl border border-teal-200 bg-white p-3 shadow-lg"><div><b className="text-teal-800">{fmt(total)} pcs siap diterima</b><p className="text-xs">{docs.filter(d=>d.ready>0).length} dokumen · sisanya lanjut QC</p></div><button className={docs.every(d=>!!d.event)&&approver?btn:primary} disabled={blocked||!total||!!choice||!!group} onClick={()=>{if(window.confirm("Terima "+fmt(total)+" pcs dari baris lengkap QC di surat jalan asli? Pastikan fisik sudah dipindahkan ke rak terima."))void act("post",{confirmed:true,lines:ready.map(l=>({line_id:l.id,qty:l.checked}))});}}><Check size={18}/> {docs.every(d=>!!d.event)?approver?"Terima dahulu ke rak penerimaan":"Terima & ajukan alokasi":"Terima"} {fmt(total)} pcs</button></div>
 </>}
 </>}
 {camera&&<CameraScanner onClose={()=>{setCamera(false);focus();}} onScan={raw=>{setCamera(false);scan(raw);}}/>}
 </section>;
}
