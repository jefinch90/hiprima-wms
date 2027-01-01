"use client";
import {validSkuInput} from "@/utils/sku-search";

import {useEffect,useRef,useState,type FormEvent} from "react";
import {Camera,ScanLine,Layers,Undo2,CheckCircle2,Package,Box,AlertTriangle,X,Search} from "lucide-react";
import CameraScanner,{validCameraCode} from "../../pos/CameraScanner";
import {photoColorKey,photoPath,type PhotoRow} from "../../pos/ProductPhoto";
import type {createClient} from "@/utils/supabase/client";
import "./cycle-scanner.css";
import RelayoutScan,{CycleProgress,useCycleReveal} from "./RelayoutScan";
import {FxNum} from "../../stock-movement/StockFx";

export type CycleLine={line_id:string;variant_id:string;sku:string;product_name:string;color:string|null;size:string|null;counted_qty:number|null;counted_at:string|null;recount_qty:number|null;recounted_at:string|null;variance_reason_category?:string|null;investigation_notes?:string|null};
type DB=ReturnType<typeof createClient>;
type Saved={status:string;counted_qty:number|null;counted_at:string|null};
export async function cycleCAS(db:DB,sessionId:string,rackId:string,line:CycleLine,qty:number|null,undo=false):Promise<Saved>{
 const {data,error}=await db.rpc("wms_cycle_count_cas_v1",{p_session_id:sessionId,p_location_id:rackId,p_variant_id:line.variant_id,p_expected_qty:line.counted_qty,p_expected_at:line.counted_at,p_expected_recount:line.recount_qty,p_expected_recount_at:line.recounted_at,p_expected_reason:line.variance_reason_category??null,p_expected_notes:line.investigation_notes??null,p_new_qty:qty,p_undo:undo});
 if(error)throw Error(error.message);
 if(data?.status!=="saved")throw Error("Jumlah sudah berubah di perangkat lain. Cek ulang sebelum menghitung.");
 return data as Saved;
}
export type Props={relayoutMarked?:boolean;visitState?:"missing"|"complete"|"stale";visitMine?:boolean|null;visitReady?:boolean;onPendingChange?:(pending:boolean)=>void;db:DB;sessionId:string;rackId:string;rackCode:string;area:string;total:number;counted:number;physical:number|null;disabled:boolean;runExclusive:(work:()=>Promise<void>)=>Promise<void>;refresh:()=>Promise<void>;onMissing:(sku:string)=>void;onRemaining:()=>void;filter:"all"|"pending"|"counted";setFilter:(f:"all"|"pending"|"counted")=>void};
type Last={line:CycleLine;prior:number|null;added:number};
function ProductImage({db,line}:{db:DB;line:CycleLine}){
 const [src,setSrc]=useState("");
 useEffect(()=>{let live=true;setSrc("");void(async()=>{const r=await db.from("product_variants").select("id,color,products(image_path,color_image_paths)").eq("id",line.variant_id).maybeSingle();if(!live||r.error||!r.data)return;const row=r.data as unknown as PhotoRow;const p=Array.isArray(row.products)?row.products[0]:row.products;const key=photoColorKey(line.color);if(!p||!key||photoColorKey(row.color)!==key||!p.color_image_paths||typeof p.color_image_paths!=="object")return;const path=photoPath((p.color_image_paths as Record<string,unknown>)[key]);if(path)setSrc(db.storage.from("product-images").getPublicUrl(path).data.publicUrl);})().catch(()=>{});return()=>{live=false};},[db,line.variant_id,line.color]);
 return src?<img src={src} alt={line.sku} onError={()=>setSrc("")} className="h-16 w-16 shrink-0 rounded-xl object-cover"/>:<div className="grid h-16 w-16 shrink-0 place-items-center rounded-xl bg-white text-teal-700" title="Foto varian tidak tersedia"><Package size={25}/></div>;
}
export default function SmartCycleScan(p:Props){
 const [mode,setMode]=useState<"piece"|"bulk">("piece"),[code,setCode]=useState(""),[camera,setCamera]=useState(false),[busy,setBusy]=useState(false),[message,setMessage]=useState(""),[bad,setBad]=useState(false),[last,setLast]=useState<Last|null>(null),[bulk,setBulk]=useState<CycleLine|null>(null),[qty,setQty]=useState(""),[missing,setMissing]=useState("");
 const [special,setSpecial]=useState(false),[scopeReady,setScopeReady]=useState(false),[scopeError,setScopeError]=useState(""),[account,setAccount]=useState(""),[recovered,setRecovered]=useState(false);const stageRoot=useRef<HTMLElement>(null);useCycleReveal(stageRoot);
 useEffect(()=>{let active=true;if(!p.relayoutMarked)return;void(async()=>{try{const user=await p.db.auth.getUser();if(user.error||!user.data.user)throw Error("Login kembali untuk memeriksa scope.");const uid=user.data.user.id;const prefix="hiprima:relayout-count:v1:"+uid+":"+p.sessionId+":"+p.rackId+":";let pending=false;for(let i=0;i<localStorage.length;i++)if(localStorage.key(i)?.startsWith(prefix))pending=true;if(active){setAccount(uid);setRecovered(pending);if(pending)p.onPendingChange?.(true);}const r=await p.db.rpc("wms_cycle_relayout_scan_scope_v1",{p_session_id:p.sessionId,p_location_id:p.rackId});if(r.error)throw Error(r.error.message);if(active){setScopeReady(r.data===true);if(r.data!==true)setScopeError("Scope belum lengkap; mode Penataan Display tidak tersedia.");}}catch(e){if(active)setScopeError(e instanceof Error?e.message:"Scope belum terverifikasi.");}})();return()=>{active=false}; // per rack
 // eslint-disable-next-line react-hooks/exhaustive-deps
 },[p.relayoutMarked,p.sessionId,p.rackId,p.db]);
 const [queueCount,setQueueCount]=useState(0),[scanIssues,setScanIssues]=useState<string[]>([]);
 const pending=useRef<string[]>([]),lock=useRef(false),input=useRef<HTMLInputElement>(null),dialog=useRef<HTMLDialogElement>(null);
 const focus=()=>window.setTimeout(()=>input.current?.focus(),0);
 useEffect(()=>{if(bulk&&!dialog.current?.open)dialog.current?.showModal();},[bulk]);
 function tell(msg:string,error=false){setMessage(msg);setBad(error);}
 async function exclusive(work:()=>Promise<void>){if(lock.current||p.disabled)return;lock.current=true;setBusy(true);setMissing("");try{await p.runExclusive(work);}catch(e){setLast(null);const held=pending.current.splice(0);setQueueCount(0);if(held.length)setScanIssues(prev=>[...prev,...held.map(q=>q+" · belum diproses")]);tell(e instanceof Error?e.message:"Tidak berhasil. Cek ulang jumlah sebelum mencoba lagi.",true);try{await p.refresh();}catch{}}finally{lock.current=false;setBusy(false);focus();}}
 async function apply(line:CycleLine,add:number){
   if(line.recount_qty!==null||line.variance_reason_category||line.investigation_notes)throw Error("SKU sudah diperiksa ulang. Gunakan kolom Fisik untuk koreksi.");
   const next=(line.counted_qty??0)+add;if(!Number.isSafeInteger(next)||next>2147483647||add<1)throw Error("Jumlah tambahan tidak valid.");
   const saved=await cycleCAS(p.db,p.sessionId,p.rackId,line,next);
   setLast({line:{...line,counted_qty:saved.counted_qty,counted_at:saved.counted_at,recount_qty:null,recounted_at:null,variance_reason_category:null,investigation_notes:null},prior:line.counted_qty,added:add});
   tell(line.sku+" · +"+add+" pcs tersimpan");
 }
 async function resolve(q:string){
   const r=await p.db.rpc("wms_cycle_scan_resolve_v1",{p_session_id:p.sessionId,p_location_id:p.rackId,p_code:q});
   if(r.error)throw Error(r.error.message);
   const d=r.data;
   if(d?.status==="outside_rack"){setMissing(String(d.sku));throw Error("SKU tidak ada di daftar rak ini. Cek rak dan kondisi fisik sebelum menambah.");}
   if(d?.status!=="match")throw Error(d?.status==="ambiguous"?"Barcode ambigu. Cek master produk.":"Barcode tidak ditemukan.");
   return d.line as CycleLine;
 }
 async function scan(raw:string){
   if(bulk||(p.disabled&&!lock.current))return;
   const q=raw.trim();if(!validSkuInput(q)){tell("Barcode tidak valid. Scan atau ketik SKU lengkap.",true);return;}
   if(lock.current){
     if(mode!=="piece"||pending.current.length>=100){tell("Tunggu sampai proses sebelumnya selesai. Barcode ini belum dihitung.",true);return;}
     pending.current.push(q);setQueueCount(pending.current.length);setCode("");return;
   }
   setCode("");setCamera(false);setScanIssues([]);
   if(mode==="bulk"){
     await exclusive(async()=>{const line=await resolve(q);setBulk(line);setQty("");tell("");});
     return;
   }
   pending.current.push(q);setQueueCount(pending.current.length);
   await exclusive(async()=>{
     const issues:string[]=[];
     while(pending.current.length){
       const next=pending.current.shift()!;setQueueCount(pending.current.length);
       try{await apply(await resolve(next),1);}catch(e){issues.push(next+" · "+(e instanceof Error?e.message:"Belum dihitung"));setScanIssues([...issues]);}
     }
     await p.refresh();
     // New keyboard scans arriving while refresh is in flight are not dropped.
     while(pending.current.length){
       const next=pending.current.shift()!;setQueueCount(pending.current.length);
       try{await apply(await resolve(next),1);}catch(e){issues.push(next+" · "+(e instanceof Error?e.message:"Belum dihitung"));setScanIssues([...issues]);}
       if(!pending.current.length)await p.refresh();
     }
     if(issues.length)tell(issues.length+" scan perlu diperiksa. Jangan scan ulang sebelum mengecek jumlah fisik.",true);
   });
 }
 async function undo(){if(!last)return;const old=last;await exclusive(async()=>{await cycleCAS(p.db,p.sessionId,p.rackId,old.line,old.prior,true);setLast(null);tell("Scan terakhir dibatalkan.");await p.refresh();});}

 const stopped=p.disabled||busy||!!bulk;
 if(special&&scopeReady&&account)return <RelayoutScan {...p} account={account} onExit={()=>{setSpecial(false);setRecovered(false);focus();}}/>;
 if(recovered)return <section className="cycleScan cycleCard mb-4 rounded-xl border border-amber-300 bg-amber-50 p-4" aria-label="Pemulihan scan Penataan"><h3 className="font-bold">Ada antrian Penataan Display belum terverifikasi</h3><p className="mt-1 text-sm">Jangan ulangi scan atau berpindah rak. Pastikan rak {p.rackCode} dan kondisi Normal.</p><button type="button" className="cyclePrimary mt-3 min-h-11 rounded-xl px-4 font-bold" disabled={!scopeReady||p.disabled} onClick={()=>setSpecial(true)}>Konfirmasi rak Normal · pulihkan antrian</button>{scopeError&&<p role="alert" className="mt-2 text-sm text-amber-900">{scopeError}</p>}</section>;
 return <section ref={stageRoot} className="cycleScan mb-4 space-y-3" aria-label="Smart Scan Count">
  <CycleProgress rackCode={p.rackCode} area={p.area} total={p.total} counted={p.counted} physical={p.physical} allowEmptyComplete/>
  {p.relayoutMarked&&<div className="cycleCard rounded-xl border border-teal-200 bg-teal-50 p-3"><b className="text-sm text-teal-900">Penataan Display · scan cepat</b><p className="mt-1 text-xs text-teal-950">Pastikan rak {p.rackCode} dan setiap barang dalam kondisi Normal. Mode ini otomatis menambahkan SKU fisik yang belum tercatat.</p><button type="button" className="cyclePrimary mt-2 min-h-11 rounded-lg px-3 text-sm font-bold" disabled={!scopeReady||stopped} onClick={()=>setSpecial(true)}>Konfirmasi Normal · mulai scan</button>{scopeError&&<p className="mt-1 text-xs text-amber-800">{scopeError}</p>}</div>}
  <div className="cycleCard rounded-2xl border border-teal-100 bg-white p-3 sm:p-4">
   <h3 className="flex items-center gap-2 text-base font-bold text-slate-900"><ScanLine className="text-teal-700" size={21}/> Hitung dengan barcode</h3>
   <p className="mt-1 text-xs text-slate-600">Pastikan rak dan kondisi barang benar. Qty sistem tidak tampil saat hitung awal.</p>
   <div className="mt-3 grid grid-cols-2 gap-2">{(["piece","bulk"] as const).map(m=><button key={m} type="button" disabled={stopped} aria-pressed={mode===m} onClick={()=>{setMode(m);focus()}} className="cycleMode flex min-h-11 items-center justify-center gap-2 rounded-xl border px-2 py-2 text-sm font-semibold">{m==="piece"?<ScanLine size={17}/>:<Layers size={17}/>} {m==="piece"?"Per pcs":"Qty sekaligus"}</button>)}</div>
   <button type="button" className="cyclePrimary mt-3 flex min-h-12 w-full items-center justify-center gap-2 rounded-xl px-4 py-3 font-semibold" disabled={stopped} onClick={()=>setCamera(true)}><Camera size={21}/> Scan kamera</button>
   <form className="mt-2 flex gap-2" onSubmit={(e:FormEvent)=>{e.preventDefault();void scan(code)}}>
    <div className="relative min-w-0 flex-1"><input ref={input} aria-label="Barcode atau SKU lengkap" value={code} onChange={e=>setCode(e.target.value)} onKeyDown={e=>{if(e.key==="Enter"&&e.repeat)e.preventDefault()}} disabled={!!bulk||(p.disabled&&!busy)||mode==="bulk"&&busy} autoComplete="off" maxLength={80} enterKeyHint="go" placeholder="Barcode / SKU lengkap" className="h-12 w-full rounded-xl border border-slate-300 pl-3 pr-10 text-sm"/>{code&&<button type="button" aria-label="Hapus barcode" onClick={()=>{setCode("");focus()}} className="absolute right-1 top-1 grid h-10 w-10 place-items-center rounded-lg"><X size={18}/></button>}</div>
    <button className="rounded-xl border border-teal-200 px-3 font-semibold text-teal-800" disabled={!!bulk||(p.disabled&&!busy)||mode==="bulk"&&busy||!code.trim()}><Search size={18}/><span className="sr-only">Proses barcode</span></button>
   </form>
   <div className="mt-2 text-xs text-slate-600">{mode==="piece"?"1 scan = +1 pcs. Scan setiap barang.":"Scan sekali, masukkan jumlah tambahan barang fisik yang identik."}</div>
   {busy&&<p role="status" className="mt-2 text-sm text-teal-800">Menyimpan / memeriksa… {queueCount>0&&` · ${queueCount} scan menunggu`}</p>}
   {message&&<p role={bad?"alert":"status"} className={bad?"mt-2 rounded-lg bg-amber-50 p-2 text-sm text-amber-900":"mt-2 text-sm font-medium text-emerald-800"}>{message}</p>}
   {scanIssues.length>0&&<div role="alert" className="mt-2 max-h-28 overflow-y-auto rounded-lg bg-amber-50 p-2 text-xs text-amber-900">{scanIssues.map((issue,i)=><div key={i}>{issue}</div>)}</div>}
   {missing&&<button type="button" className="mt-2 rounded-xl border px-3 py-2 text-sm font-semibold" onClick={()=>{p.onMissing(missing);setMissing("")}}>Cari {missing} di daftar tambah SKU</button>}
  </div>
  {last&&<div className="cycleLast flex items-center gap-3 rounded-xl p-3"><ProductImage db={p.db} line={last.line}/><div className="min-w-0 flex-1"><div className="flex items-center gap-1 text-xs font-bold text-emerald-700"><CheckCircle2 size={14}/> Scan terakhir tersimpan</div><div className="truncate font-bold">{last.line.sku}</div><div className="text-xs text-slate-600">{last.line.product_name} · {[last.line.color,last.line.size].filter(Boolean).join(" / ")}</div></div><div className="text-right"><b className="text-2xl text-teal-900"><FxNum value={last.line.counted_qty} format={n=>n.toLocaleString("id-ID")} duration={350}/></b><div className="text-xs text-slate-600">pcs fisik</div><button type="button" disabled={stopped} onClick={()=>void undo()} className="mt-1 flex items-center gap-1 rounded-lg border border-teal-300 px-2 py-1 text-xs font-semibold text-teal-900"><Undo2 size={14}/> Undo</button></div></div>}
  <div className="flex flex-wrap items-center justify-between gap-2"><div className="flex flex-wrap gap-1">{([["all","Semua"],["pending","Belum dihitung"],["counted","Dihitung"]] as const).map(([v,label])=><button type="button" key={v} aria-pressed={p.filter===v} disabled={busy} className={"rounded-lg border px-3 py-2 text-xs font-semibold "+(p.filter===v?"border-teal-700 bg-teal-50 text-teal-900":"border-slate-200 text-slate-600")} onClick={()=>p.setFilter(v)}>{label}</button>)}</div><button type="button" disabled={stopped} onClick={p.onRemaining} className="rounded-lg border border-teal-300 px-3 py-2 text-xs font-semibold text-teal-900">{p.counted<p.total?"Cek sisa rak":"Selesai hitung rak"}</button></div>
  {camera&&<CameraScanner onClose={()=>{setCamera(false);focus()}} onScan={v=>{setCamera(false);void scan(v)}}/>}
  {bulk&&<dialog ref={dialog} className="cycleDialog" onCancel={e=>{e.preventDefault();setBulk(null);focus()}}><div className="flex justify-between gap-2"><h3 className="flex items-center gap-2 text-lg font-bold"><Layers/> Qty sekaligus</h3><button type="button" aria-label="Tutup" onClick={()=>{setBulk(null);focus()}}><X/></button></div><div className="mt-3 flex gap-3"><ProductImage db={p.db} line={bulk}/><div><b>{bulk.sku}</b><p className="text-sm">{bulk.product_name} · {[bulk.color,bulk.size].filter(Boolean).join(" / ")}</p><p className="text-sm text-slate-600">{p.rackCode} · {p.area}</p></div></div><div className="mt-4 rounded-xl bg-teal-50 p-3 text-sm">Sudah dihitung: <b>{bulk.counted_qty??0} pcs</b></div><form onSubmit={e=>{e.preventDefault();const n=Number(qty);if(!/^[0-9]+$/.test(qty)||!Number.isSafeInteger(n)||n<1||(bulk.counted_qty??0)+n>2147483647)return;const l=bulk;setBulk(null);void exclusive(async()=>{await apply(l,n);await p.refresh();});}}><label className="mt-4 block text-sm font-semibold">Jumlah fisik tambahan<input autoFocus inputMode="numeric" pattern="[0-9]*" value={qty} onChange={e=>setQty(e.target.value.replace(/[^0-9]/g,""))} className="mt-2 h-14 w-full rounded-xl border border-teal-300 px-4 text-2xl font-bold" placeholder="0"/></label><p className="my-3 text-sm">Total setelah simpan: <b>{(bulk.counted_qty??0)+(Number(qty)||0)} pcs</b></p><button disabled={!/^[0-9]+$/.test(qty)||Number(qty)<1||(Number(qty)+(bulk.counted_qty??0))>2147483647} className="cyclePrimary w-full rounded-xl p-3 font-semibold">Simpan jumlah</button></form><p className="mt-2 flex gap-1 text-xs text-slate-600"><AlertTriangle size={14}/> Hanya untuk SKU, varian dan kondisi fisik yang sama.</p></dialog>}
 </section>;
}

