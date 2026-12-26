"use client";
import {useEffect,useState} from "react";
import {Check,RefreshCw,PackageCheck} from "lucide-react";
export type AllocationLine={line_id:string;sku:string;qc:string;qty:number;no?:string};
export type AllocationConfirm={newIds:string[];existing:{line_id:string;qty:number}[];slow:boolean};
type Api={rpc(name:string,args:Record<string,unknown>):PromiseLike<{data:unknown;error:{message:string;code?:string}|null}>};
type Snapshot={available:boolean;existing:AllocationLine[]};
export default function EventReceiveAllocation({db,docs,newLines,received,remaining,disabled,approver,onConfirm}:{db:Api;docs:string[];newLines:AllocationLine[];received:number;remaining:number;disabled:boolean;approver:boolean;onConfirm:(p:AllocationConfirm)=>void}){
 const [snap,setSnap]=useState<Snapshot>(),[error,setError]=useState(""),[refresh,setRefresh]=useState(0),[loading,setLoading]=useState(false),[selected,setSelected]=useState<string[]>([]),[confirmed,setConfirmed]=useState(false),[slow,setSlow]=useState(false);
 const key=[...docs].sort().join("|");
 useEffect(()=>{
  if(!approver||!key)return;let current=true;
  setLoading(true);setSnap(undefined);setError("");
  void (async()=>{try{
   const r=await db.rpc("wms_event_receive_allocate_state_v1",{p_docs:key.split("|")});if(r.error)throw Error(r.error.message);
   const v=r.data as Snapshot;if(!v||!Array.isArray(v.existing))throw Error("Rincian alokasi tidak valid");
   if(current)setSnap(v);
  }catch(e){if(current)setError(e instanceof Error?e.message:"Gagal memuat alokasi");}finally{if(current)setLoading(false);}})();
  return()=>{current=false;};
 },[db,key,received,refresh,approver]);
 const existing=snap?.existing??[];
 const all=[...newLines.map(x=>({...x,kind:"new" as const})),...existing.map(x=>({...x,kind:"existing" as const}))];
 const signature=all.map(x=>x.line_id+":"+x.qty+":"+x.kind).join("|");
 useEffect(()=>{setSelected(signature.split("|").filter(Boolean).slice(0,50).map(x=>x.split(":")[0]));setConfirmed(false);setSlow(false);},[signature]);
 if(!approver)return <div className="rounded-xl border border-teal-200 bg-teal-50 p-3 text-sm text-teal-900"><b>Event · Penerimaan bertahap</b><p>Terima barang yang lengkap QC dahulu; Owner/Admin mengonfirmasi alokasi Cadangan Lt.3. Barang yang belum lengkap tetap terbuka.</p></div>;
 const picked=all.filter(x=>selected.includes(x.line_id)),total=picked.reduce((n,x)=>n+x.qty,0),newQty=picked.filter(x=>x.kind==="new").reduce((n,x)=>n+x.qty,0),normal=picked.some(x=>x.qc.toUpperCase()==="NORMAL");
 const reset=()=>{setConfirmed(false);setSlow(false);};
 return <section className="rounded-xl border border-teal-200 bg-white p-3 sm:p-4 space-y-3">
 <div className="flex flex-wrap justify-between items-center gap-2"><div><h3 className="font-bold text-teal-950 flex gap-2 items-center"><PackageCheck size={20}/> Terima & Alokasikan</h3><p className="text-xs text-slate-600">Event · Cadangan Lt.3 · siap Smart Refill setelah posting</p></div><button type="button" disabled={disabled||loading} onClick={()=>{setRefresh(x=>x+1);reset();}} className="inline-flex items-center gap-1 rounded-lg border px-3 py-2 text-sm"><RefreshCw size={15}/> Muat ulang</button></div>
 {loading?<p role="status" className="text-sm">Memuat antrean alokasi…</p>:error?<p role="alert" className="rounded bg-amber-50 p-2 text-sm text-amber-900">Alokasi cepat belum dapat dibuka. Muat ulang atau gunakan Terima & Alokasi di Refill Event. {error}</p>:!snap?.available?<p className="text-sm text-slate-600">Alokasi cepat belum tersedia untuk dokumen ini.</p>:<>
 <div className="grid grid-cols-3 gap-2 text-sm"><div className="rounded-lg bg-slate-50 p-2"><small>QC lengkap</small><b className="block text-lg">{newLines.reduce((n,x)=>n+x.qty,0)} pcs</b></div><div className="rounded-lg bg-teal-50 p-2"><small>Belum alokasi</small><b className="block text-lg">{existing.reduce((n,x)=>n+x.qty,0)} pcs</b></div><div className="rounded-lg bg-amber-50 p-2"><small>Sisa setelah posting</small><b className="block text-lg">{Math.max(0,remaining-newQty)} pcs</b></div></div>
 {all.length?<><div className="flex justify-between gap-2 text-xs"><b>{picked.length} baris dipilih (maks. 50)</b><button type="button" disabled={disabled} className="text-teal-700 underline" onClick={()=>{setSelected(all.slice(0,50).map(x=>x.line_id));reset();}}>Pilih 50 pertama</button></div>
 <div className="max-h-64 overflow-auto divide-y rounded-lg border">{all.map(x=><label key={x.line_id} className="flex items-center gap-2 p-3 text-sm"><input type="checkbox" className="h-5 w-5 accent-teal-700" checked={selected.includes(x.line_id)} disabled={disabled||(!selected.includes(x.line_id)&&selected.length>=50)} onChange={()=>{setSelected(old=>old.includes(x.line_id)?old.filter(y=>y!==x.line_id):[...old,x.line_id]);reset();}}/><span className="min-w-0 flex-1"><b className="break-all">{x.sku}</b><small className="block text-slate-600">{x.qc} · {x.kind==="new"?"QC lengkap":"Sudah diterima, belum alokasi"}{x.no?" · "+x.no:""}</small></span><b className="shrink-0">{x.qty} pcs</b></label>)}</div>
 <p className="rounded-lg bg-amber-50 p-2 text-xs text-amber-900">Sisa barang tetap terbuka di dokumen asli. Tidak ada penerimaan ulang untuk qty yang sudah diterima.</p>
 <label className="flex items-start gap-2 rounded-lg border p-3 text-sm"><input type="checkbox" className="mt-0.5 h-5 w-5 shrink-0 accent-teal-700" checked={confirmed} disabled={disabled||!picked.length} onChange={e=>setConfirmed(e.target.checked)}/><span>Fisik, QC dan qty sudah sesuai; barang terpilih benar berada di Cadangan Lt.3.</span></label>
 {normal&&<label className="flex items-center gap-2 text-sm"><input type="checkbox" className="h-5 w-5 accent-teal-700" checked={slow} disabled={disabled} onChange={e=>setSlow(e.target.checked)}/> Normal terpilih adalah stok slow moving untuk Event.</label>}
 <button type="button" disabled={disabled||!total||!confirmed||(normal&&!slow)} onClick={()=>onConfirm({newIds:picked.filter(x=>x.kind==="new").map(x=>x.line_id),existing:picked.filter(x=>x.kind==="existing").map(({line_id,qty})=>({line_id,qty})),slow})} className="w-full rounded-lg bg-teal-700 px-3 py-3 text-sm font-bold text-white disabled:opacity-50 inline-flex items-center justify-center gap-2"><Check size={18}/>{newQty?"Terima & Alokasikan":"Alokasikan yang sudah diterima"} {total} pcs</button></>:<p className="text-sm text-slate-600">Belum ada baris lengkap atau menunggu alokasi. Lanjutkan QC.</p>}
 </>}
 </section>;
}
