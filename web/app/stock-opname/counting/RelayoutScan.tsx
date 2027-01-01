"use client";
import {useEffect,useRef,useState,type FormEvent} from "react";
import {AlertTriangle,Box,Camera,CheckCircle2,Layers,ScanLine,Search,Undo2,X} from "lucide-react";
import CameraScanner from "../../pos/CameraScanner";
import {validSkuInput,skuSearchKey} from "@/utils/sku-search";
import {FxNum} from "../../stock-movement/StockFx";
import {useCountUp} from "@/components/hiprima/lib/motion";
import type {CycleLine,Props} from "./SmartCycleScan";
import {cycleCAS} from "./SmartCycleScan";

type ScanRequest={id:string;code:string;qty:number;mixed:boolean;variant:string|null;attempted?:boolean};
type ResolveLine=Omit<CycleLine,"line_id">&{line_id:string|null};
type ScanResult={status:string;line?:ResolveLine;request_id?:string;prior_qty?:number|null;added_line?:boolean;requires_mixed?:boolean};
type Last={line:CycleLine;prior:number|null;added:number};
const fmt=(n:number)=>n.toLocaleString("id-ID");
const validReq=(x:unknown):x is ScanRequest=>!!x&&typeof x==="object"&&typeof (x as ScanRequest).id==="string"&&/^[0-9a-f-]{36}$/i.test((x as ScanRequest).id)&&typeof (x as ScanRequest).code==="string"&&validSkuInput((x as ScanRequest).code)&&Number.isSafeInteger((x as ScanRequest).qty)&&(x as ScanRequest).qty>0&&(x as ScanRequest).qty<=2147483647&&typeof (x as ScanRequest).mixed==="boolean"&&((x as ScanRequest).variant===null||typeof (x as ScanRequest).variant==="string");
const messages:Record<string,string>={unknown:"Barcode/SKU tidak ditemukan secara tepat.",ambiguous:"Barcode ambigu. Cek master produk; tidak dihitung.",event_label:"Label Event tidak boleh dihitung sebagai Normal. Pisahkan dan cek kondisi.",inactive:"Produk nonaktif/non-sale. Periksa sebelum hitung.",snapshot_changed:"Saldo sistem/snapshot berubah. Tahan dan periksa.",reviewed:"SKU sudah dihitung ulang; koreksi melalui kolom Fisik."};
export function CycleProgress({rackCode,area,total,counted,physical,allowEmptyComplete=false}:{rackCode:string;area:string;total:number;counted:number;physical:number|null;allowEmptyComplete?:boolean}){
 const root=useRef<HTMLDivElement>(null);const pct=total?Math.max(0,Math.min(100,Math.round(counted/total*100))):allowEmptyComplete?100:0;const shown=useCountUp(pct,root,550);
 return <div ref={root} className="cycleHero rounded-2xl p-4 text-white"><div className="flex items-center justify-between gap-3"><div className="min-w-0"><div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wide text-teal-100"><Box size={15}/> Rak aktif</div><h3 className="mt-1 break-words text-xl font-bold">{rackCode}</h3><div className="text-xs text-teal-100">{area}</div></div><div className="shrink-0 text-right"><b className="text-3xl tabular-nums">{Math.round(shown??0)}%</b><div className="text-xs text-teal-100"><FxNum value={counted} format={fmt} duration={550}/>/{fmt(total)} SKU dihitung</div></div></div><div className="mt-3 h-2 overflow-hidden rounded-full bg-teal-950/50"><div className="h-full rounded-full bg-emerald-300" style={{width:Math.max(0,Math.min(100,shown??0))+"%"}}/></div>{physical!==null&&<p className="mt-2 text-sm text-teal-50"><FxNum value={physical} format={fmt} duration={550}/> pcs fisik tercatat</p>}{total===0&&<p className="mt-2 text-xs text-teal-100">Belum ada SKU pada snapshot. Scan barang fisik jika ditemukan.</p>}</div>;
}
export function useCycleReveal(ref:React.RefObject<HTMLElement|null>){
 useEffect(()=>{const root=ref.current;if(!root)return;const cards=root.querySelectorAll<HTMLElement>(".cycleHero,.cycleCard");if(!("IntersectionObserver" in window)){cards.forEach(c=>{c.dataset.seen="1"});return;}const o=new IntersectionObserver(es=>{for(const e of es)if(e.isIntersecting){(e.target as HTMLElement).dataset.seen="1";o.unobserve(e.target);}},{threshold:.15});cards.forEach(c=>o.observe(c));return()=>o.disconnect();},[ref]);
}
export default function RelayoutScan(p:Props&{account:string;onExit:()=>void}){
 const [mode,setMode]=useState<"piece"|"bulk">("piece"),[code,setCode]=useState(""),[camera,setCamera]=useState(false),[busy,setBusy]=useState(false),[msg,setMsg]=useState(""),[bad,setBad]=useState(false),[last,setLast]=useState<Last|null>(null);
 const [bulk,setBulk]=useState<{line:ResolveLine;code:string;requiresMixed:boolean}|null>(null),[qty,setQty]=useState(""),[mixed,setMixed]=useState<{req:ScanRequest;line:ResolveLine}|null>(null);
 const [held,setHeld]=useState(false),[issues,setIssues]=useState<string[]>([]),[unreadable,setUnreadable]=useState(false),[queued,setQueued]=useState(0),[physicalConfirmed,setPhysicalConfirmed]=useState(false);
 const queue=useRef<ScanRequest[]>([]),issuesRef=useRef<string[]>([]),lock=useRef(false),input=useRef<HTMLInputElement>(null),dialog=useRef<HTMLDialogElement>(null),root=useRef<HTMLElement>(null),confirmed=useRef(new Map<string,string>());
 const prefix="hiprima:relayout-count:v1:"+p.account+":"+p.sessionId+":"+p.rackId+":";const issueKey=prefix+"issues";
 useCycleReveal(root);
 useEffect(()=>{setPhysicalConfirmed(false);},[p.total,p.counted,p.physical,p.visitReady,p.visitState]);
 const focus=()=>window.setTimeout(()=>input.current?.focus(),0);
 function tell(x:string,error=false){setMsg(x);setBad(error);}
 function sync(){setQueued(queue.current.length);p.onPendingChange?.(queue.current.length>0||issuesRef.current.length>0||unreadable);}
 function recordIssue(x:string){const next=[...issuesRef.current,x];try{localStorage.setItem(issueKey,JSON.stringify(next));}catch(e){setUnreadable(true);p.onPendingChange?.(true);throw e;}issuesRef.current=next;setIssues(next);sync();}
 function acknowledgeIssues(){if(busy||queued||mixed||unreadable||!window.confirm("Saya sudah memeriksa semua barcode gagal dan memastikan tidak ada barang fisik yang belum dihitung atau belum dipisahkan. Lanjut?"))return;try{localStorage.removeItem(issueKey);issuesRef.current=[];setIssues([]);sync();tell("Scan gagal sudah diperiksa.");}catch{setUnreadable(true);p.onPendingChange?.(true);tell("Penyimpanan gagal; jangan lanjut.",true);}}
 useEffect(()=>{try{const saved:ScanRequest[]=[];for(let i=0;i<localStorage.length;i++){const k=localStorage.key(i);if(k===issueKey)continue;if(k?.startsWith(prefix)){const raw=JSON.parse(localStorage.getItem(k)??"null");if(!validReq(raw)||k!==prefix+raw.id)throw Error("Data scan tertunda tidak valid.");saved.push(raw);}}const prior=JSON.parse(localStorage.getItem(issueKey)??"[]");if(!Array.isArray(prior)||!prior.every(x=>typeof x==="string"))throw Error("Daftar scan gagal tidak valid.");issuesRef.current=prior;setIssues(prior);queue.current=saved.sort((a,b)=>a.id.localeCompare(b.id));setQueued(saved.length);setHeld(saved.length>0);p.onPendingChange?.(saved.length>0||prior.length>0);if(saved.length)tell("Ada scan belum terverifikasi. Lanjutkan permintaan yang sama, jangan scan ulang.",true);}catch{setUnreadable(true);p.onPendingChange?.(true);tell("Penyimpanan scan tidak dapat dibaca. Jangan mulai hitung baru; hubungi admin.",true);} // exact key changes only on component remount
 // eslint-disable-next-line react-hooks/exhaustive-deps
 },[prefix]);
 useEffect(()=>{if(bulk&&!dialog.current?.open)dialog.current?.showModal();},[bulk]);
 function persist(req:ScanRequest){localStorage.setItem(prefix+req.id,JSON.stringify(req));}
 function drop(req:ScanRequest){localStorage.removeItem(prefix+req.id);queue.current=queue.current.filter(x=>x.id!==req.id);sync();}
 function enqueue(raw:string,n:number,variant:string|null=null){
   const q=raw.trim(),cached=confirmed.current.get(skuSearchKey(q));const req:ScanRequest={id:crypto.randomUUID(),code:q,qty:n,mixed:!!cached,variant:variant??cached??null,attempted:false};
   try{persist(req);queue.current.push(req);sync();setCode("");return true;}catch{setUnreadable(true);p.onPendingChange?.(true);tell("Scan tidak dapat disimpan di browser. Hentikan penghitungan dan cek penyimpanan.",true);return false;}
 }
 async function exclusive(work:()=>Promise<void>){if(lock.current||p.disabled)return;lock.current=true;setBusy(true);try{await p.runExclusive(work);}catch(e){tell(e instanceof Error?e.message:"Scan belum terverifikasi.",true);setHeld(queue.current.length>0);}finally{lock.current=false;setBusy(false);focus();}}
 async function process(confirmedMixed=false){
  if(unreadable||mixed&&!confirmedMixed||p.disabled||lock.current)return;setHeld(false);
  await exclusive(async()=>{
   do{
    while(queue.current.length){
     let req=queue.current[0];const cached=confirmed.current.get(skuSearchKey(req.code));if(req.attempted===false&&!req.mixed&&cached){req={...req,mixed:true,variant:cached};}req={...req,attempted:true};persist(req);queue.current[0]=req;const r=await p.db.rpc("wms_cycle_relayout_scan_add_v1",{p_request_id:req.id,p_session_id:p.sessionId,p_location_id:p.rackId,p_code:req.code,p_qty:req.qty,p_confirm_normal:true,p_confirm_mixed:req.mixed,p_expected_variant:req.variant});
     if(r.error)throw Error("Scan "+req.code+" belum terverifikasi. Coba permintaan yang sama. "+r.error.message);
     const d=r.data as ScanResult;
     if(d?.status==="confirm_mixed"&&d.line&&typeof d.line.variant_id==="string"){
      setMixed({req,line:d.line});setHeld(true);tell("Varian ini juga memiliki stok Defect/Reject. Konfirmasi fisik sebelum menambahkan.",true);return;
     }
     if(d?.status==="saved"&&d.request_id===req.id&&d.line?.line_id&&d.line.variant_id&&Number.isSafeInteger(d.line.counted_qty)&&d.line.counted_qty===(d.prior_qty??0)+req.qty){
      setLast({line:d.line as CycleLine,prior:d.prior_qty??null,added:req.qty});
      tell(d.line.sku+" · +"+fmt(req.qty)+" pcs tersimpan"+(d.added_line?" · SKU fisik baru di rak":""));
      drop(req);continue;
     }
     if(d&&messages[d.status]){recordIssue(req.code+" · "+messages[d.status]);tell(req.code+" · "+messages[d.status],true);drop(req);continue;}
     throw Error("Hasil scan belum terverifikasi. Jangan scan ulang; gunakan coba ulang.");
    }
    await p.refresh();
   }while(queue.current.length);
  });
 }
 async function scan(raw:string){
  if(bulk||mixed||held||unreadable||p.disabled&&!lock.current)return;
  if(!validSkuInput(raw)){tell("Barcode tidak valid.",true);if(raw.trim())try{recordIssue(raw.slice(0,80)+" · barcode tidak valid; belum dihitung");}catch{setUnreadable(true);p.onPendingChange?.(true);}return;}
  if(mode==="piece"){
   if(queue.current.length>=100){tell("Antrian penuh; barcode terakhir BELUM dihitung.",true);try{recordIssue(raw+" · belum masuk antrian");}catch{setUnreadable(true);p.onPendingChange?.(true);}return;}
   if(enqueue(raw,1)&&!lock.current)await process();
  }else if(!lock.current){
   setCode("");await exclusive(async()=>{
    const r=await p.db.rpc("wms_cycle_relayout_scan_preview_v1",{p_session_id:p.sessionId,p_location_id:p.rackId,p_code:raw.trim()});if(r.error)throw Error(r.error.message);
    const d=r.data as ScanResult;if((d?.status!=="match"&&d?.status!=="outside_rack")||!d.line){recordIssue(raw+" · "+(messages[d?.status]??"SKU tidak tersedia."));throw Error(messages[d?.status]??"SKU tidak tersedia.");}
    setBulk({line:d.line,code:raw.trim(),requiresMixed:!!d.requires_mixed});setQty("");
   });
  }
 }
 async function confirmMixed(yes:boolean){
  if(!mixed||busy)return;const {req,line}=mixed;
  if(yes){const next={...req,mixed:true,variant:line.variant_id};try{persist(next);queue.current=queue.current.map(x=>x.id===req.id?next:x);confirmed.current.set(skuSearchKey(req.code),line.variant_id);}catch{tell("Gagal menyimpan konfirmasi; jangan scan ulang.",true);return;}}
  else{try{recordIssue(req.code+" · dibatalkan; belum dihitung");drop(req);}catch{tell("Gagal memperbarui penyimpanan; hubungi admin.",true);return;}}
  setMixed(null);setHeld(queue.current.length>0);tell(yes?"Normal dikonfirmasi. Melanjutkan antrian yang sama.":"Scan dibatalkan.");focus();if(queue.current.length)void process(true);
 }
 async function markRack(){if(!physicalConfirmed||!p.visitReady||queued||blocked||issues.length)return;await exclusive(async()=>{const r=await p.db.rpc("wms_cycle_relayout_mark_rack_v1",{p_session_id:p.sessionId,p_location_id:p.rackId,p_confirm_physical:true});if(r.error)throw Error(r.error.message);if(r.data?.status!=="complete"||r.data?.location_id!==p.rackId)throw Error("Konfirmasi rak belum terverifikasi.");setPhysicalConfirmed(false);tell("Rak "+p.rackCode+" dikonfirmasi fisik. Inilah tanda selesai, bukan perubahan inventory.");await p.refresh();});}
 async function undo(){if(!last||queued)return;await exclusive(async()=>{await cycleCAS(p.db,p.sessionId,p.rackId,last.line,last.prior,true);setLast(null);tell("Scan terakhir dibatalkan.");await p.refresh();});}
 const blocked=busy||p.disabled||!!bulk||!!mixed||held||unreadable;
 return <section ref={root} className="cycleScan mb-4 space-y-3" aria-label="Smart Scan Penataan Display">
  <CycleProgress rackCode={p.rackCode} area={p.area} total={p.total} counted={p.counted} physical={p.physical}/>
  <div className="cycleCard rounded-2xl border border-teal-200 bg-white p-3 sm:p-4">
   <div className="flex flex-wrap items-center justify-between gap-2"><h3 className="flex items-center gap-2 font-bold text-teal-900"><ScanLine size={21}/> Penataan Display</h3><span className="rounded-full bg-teal-100 px-3 py-1 text-xs font-bold text-teal-900">Normal dikonfirmasi</span></div>
   <p className="mt-1 text-xs text-slate-600">Scan setiap barang fisik. SKU yang belum tercatat di rak ini otomatis masuk draf hitung, bukan stok baru.</p>
   <div className="mt-3 grid grid-cols-2 gap-2">{(["piece","bulk"] as const).map(m=><button type="button" key={m} disabled={blocked||queued>0} aria-pressed={mode===m} className="cycleMode flex min-h-11 items-center justify-center gap-2 rounded-xl border px-2 py-2 text-sm font-semibold" onClick={()=>{setMode(m);focus()}}>{m==="piece"?<ScanLine size={17}/>:<Layers size={17}/>} {m==="piece"?"Per pcs":"Qty sekaligus"}</button>)}</div>
   <button type="button" className="cyclePrimary mt-3 flex min-h-12 w-full items-center justify-center gap-2 rounded-xl px-4 py-3 font-semibold" disabled={blocked} onClick={()=>setCamera(true)}><Camera size={21}/> Scan kamera</button>
   <form className="mt-2 flex gap-2" onSubmit={(e:FormEvent)=>{e.preventDefault();void scan(code)}}>
    <input ref={input} aria-label="Barcode Penataan Display" className="min-h-12 min-w-0 flex-1 rounded-xl border border-slate-300 px-3 text-sm" value={code} onChange={e=>setCode(e.target.value)} disabled={!!bulk||!!mixed||held||unreadable||p.disabled&&!busy||mode==="bulk"&&busy} placeholder="Scan SKU/barcode lengkap" autoComplete="off" maxLength={80} enterKeyHint="go"/>
    <button className="min-h-12 min-w-11 rounded-xl border border-teal-200 px-3 text-teal-800" aria-label="Proses scan Penataan" disabled={!code||!!bulk||!!mixed||held||unreadable||p.disabled&&!busy||mode==="bulk"&&busy}><Search size={18}/></button>
   </form>
   {busy&&<p role="status" className="mt-2 text-sm text-teal-900">Memproses… {queued>0&&queued+" scan dalam antrian"}</p>}
   {msg&&<p role={bad?"alert":"status"} className={"mt-2 rounded-lg p-2 text-sm "+(bad?"bg-amber-50 text-amber-900":"bg-emerald-50 text-emerald-900")}>{msg}</p>}
   {mixed&&<div className="mt-3 space-y-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950"><b>{mixed.line.sku} · {mixed.line.product_name}</b><p>Pastikan barang fisik ini benar-benar Normal (bukan Defect/Reject atau Event).</p><button type="button" className="cyclePrimary min-h-11 w-full rounded-lg px-3 font-bold" onClick={()=>void confirmMixed(true)}>Ya, Normal · konfirmasi SKU ini</button><button type="button" className="min-h-11 w-full rounded-lg border border-amber-300 bg-white px-3" onClick={()=>void confirmMixed(false)}>Batalkan scan</button></div>}
   {held&&!mixed&&queued>0&&<div className="mt-3 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm"><p>{queued} scan belum terverifikasi. Coba ulang antrian yang sama; jangan scan ulang.</p><button type="button" className="cyclePrimary mt-2 min-h-11 rounded-lg px-3 font-bold" disabled={busy||p.disabled||unreadable} onClick={()=>void process()}>Lanjutkan antrian</button></div>}
   {issues.length>0&&<div role="alert" className="mt-2 max-h-36 overflow-y-auto rounded-lg bg-amber-50 p-2 text-xs text-amber-900">{issues.map((i,n)=><p key={n}>{i}</p>)}<button type="button" className="mt-2 min-h-11 w-full rounded-lg border border-amber-300 bg-white px-2 font-semibold" disabled={busy||queued>0||!!mixed||unreadable} onClick={acknowledgeIssues}>Sudah saya periksa semua scan gagal</button></div>}
  </div>
  {last&&<div className="cycleLast flex items-center gap-3 rounded-xl p-3"><CheckCircle2 size={30} className="shrink-0 text-emerald-700"/><div className="min-w-0 flex-1"><div className="text-xs font-bold text-emerald-800">Scan terakhir tersimpan</div><b className="break-words">{last.line.sku}</b><div className="text-xs text-slate-600">{last.line.product_name}</div></div><div className="text-right"><b className="text-2xl text-teal-900"><FxNum value={last.line.counted_qty} format={fmt} duration={350}/></b><div className="text-xs">pcs fisik</div><button type="button" disabled={blocked||queued>0} onClick={()=>void undo()} className="mt-1 flex min-h-11 items-center gap-1 rounded-lg border border-teal-300 px-2 text-xs font-semibold text-teal-900"><Undo2 size={14}/> Undo</button></div></div>}
  <div className="flex flex-wrap items-center justify-between gap-2"><div className="flex flex-wrap gap-1">{([["all","Semua"],["pending","Belum dihitung"],["counted","Dihitung"]] as const).map(([v,label])=><button type="button" key={v} aria-pressed={p.filter===v} disabled={busy||queued>0} className={"min-h-11 rounded-lg border px-3 text-xs font-semibold "+(p.filter===v?"border-teal-700 bg-teal-50 text-teal-900":"border-slate-200 text-slate-600")} onClick={()=>p.setFilter(v)}>{label}</button>)}</div><button type="button" disabled={blocked||queued>0||issues.length>0} onClick={p.onRemaining} className="min-h-11 rounded-lg border border-teal-300 px-3 text-xs font-semibold text-teal-900">Cek sisa rak</button><button type="button" disabled={busy||queued>0||unreadable||issues.length>0} onClick={p.onExit} className="min-h-11 rounded-lg border px-3 text-xs font-semibold">Keluar mode Penataan</button></div>
  <div className="cycleCard rounded-xl border border-teal-200 bg-white p-3"><h4 className="text-sm font-bold text-teal-900">Konfirmasi fisik rak</h4>{p.visitState==="complete"?<p role="status" className="mt-2 rounded-lg bg-emerald-50 p-2 text-sm font-bold text-emerald-900">✓ Rak selesai diperiksa{p.visitMine===false?" · petugas lain":""}</p>:<><p className="mt-1 text-xs text-slate-600">{p.visitState==="stale"?"Data hitung berubah. Perlu konfirmasi ulang setelah koreksi.":"Periksa semua barang pada rak ini, termasuk jika rak kosong. Pastikan kondisi dan jumlah fisik benar."}</p><label className="mt-3 flex min-h-11 items-center gap-2 text-sm"><input className="h-5 w-5 min-h-0" type="checkbox" disabled={blocked||queued>0||!p.visitReady||issues.length>0} checked={physicalConfirmed} onChange={e=>setPhysicalConfirmed(e.target.checked)}/> Saya sudah menyisir seluruh rak {p.rackCode} secara fisik</label><button type="button" disabled={blocked||queued>0||!physicalConfirmed||!p.visitReady||issues.length>0} onClick={()=>void markRack()} className="cyclePrimary min-h-11 w-full rounded-lg px-3 font-bold">Selesai rak · konfirmasi fisik</button>{!p.visitReady&&<p className="mt-2 text-xs text-amber-800">Selesaikan count/recount dan alasan selisih rak ini terlebih dahulu.</p>}</>}</div>
  {camera&&<CameraScanner onClose={()=>{setCamera(false);focus()}} onScan={v=>{setCamera(false);void scan(v)}}/>}
  {bulk&&<dialog ref={dialog} className="cycleDialog" onCancel={e=>{e.preventDefault();setBulk(null);focus()}}><div className="flex justify-between gap-2"><h3 className="flex items-center gap-2 text-lg font-bold"><Layers/> Qty sekaligus</h3><button type="button" className="min-h-11 min-w-11" aria-label="Tutup" onClick={()=>{setBulk(null);focus()}}><X/></button></div><p className="mt-3 break-words font-bold">{bulk.line.sku} · {bulk.line.product_name}</p><p className="text-xs text-slate-600">{p.rackCode} · Normal</p><p className="mt-3 rounded-lg bg-teal-50 p-3 text-sm">Sudah dihitung: <b>{fmt(bulk.line.counted_qty??0)} pcs</b></p><form onSubmit={e=>{e.preventDefault();const n=Number(qty);if(!/^[0-9]+$/.test(qty)||!Number.isSafeInteger(n)||n<1||n+(bulk.line.counted_qty??0)>2147483647)return;const x=bulk;setBulk(null);if(enqueue(x.code,n,x.line.variant_id))window.setTimeout(()=>void process(),0);}}><label className="mt-4 block text-sm font-semibold">Jumlah fisik tambahan<input autoFocus inputMode="numeric" value={qty} onChange={e=>setQty(e.target.value.replace(/[^0-9]/g,""))} className="mt-2 h-14 w-full rounded-xl border border-teal-300 px-4 text-2xl font-bold" placeholder="0"/></label><button disabled={!/^[0-9]+$/.test(qty)||Number(qty)<1||Number(qty)+(bulk.line.counted_qty??0)>2147483647} className="cyclePrimary mt-3 min-h-12 w-full rounded-xl p-3 font-semibold">Simpan jumlah fisik</button></form><p className="mt-2 flex gap-1 text-xs text-slate-600"><AlertTriangle size={14}/> Hanya varian dan kondisi Normal yang sama.</p></dialog>}
 </section>;
}

