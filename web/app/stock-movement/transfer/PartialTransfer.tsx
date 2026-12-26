"use client";
import {useEffect,useRef,useState} from "react";
type Rack={location_id:string;location_code:string};
type Line={id:string;variant:string;sku:string;qc:string;sent:number;received:number;remaining:number;closed_short:number;reviewed_qty:number|null};
type Data={status:string;can_act:boolean;started:boolean;open_issues:number;lines:Line[]};
type Payload={p_request_id:string;p_transfer_id:string;p_action:"receive"|"close_short";p_lines:{line_id:string;qty:number;location:string;confirmed:true}[];p_note:string;p_expected_remaining:number};
type Result={request_id:string;status:string;received_now:number;remaining:number;closed_short?:number;transfer_no:string};
type Api={rpc(name:string,args:Record<string,unknown>):PromiseLike<{data:unknown;error:{message:string;code?:string}|null}>};
const button="rounded-lg border border-teal-700 px-3 py-2 font-semibold text-sm disabled:opacity-50 text-teal-900";
export default function PartialTransfer({db,account,id,no,eventShipment=false,getRacks,onPosted}:{db:Api;account:string;id:string;no:string;eventShipment?:boolean;getRacks:(line:Line)=>Promise<Rack[]>;onPosted:(result:Result)=>void}){
 const [state,setState]=useState<Data>(),[racks,setRacks]=useState<Record<string,Rack[]>>({}),[rows,setRows]=useState<Record<string,{qty:string;rack:string}>>({});
 const [memo,note]=useState(""),[confirmed,confirm]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState(""),[retry,setRetry]=useState<Payload>();
 const lock=useRef(false);
 const storage="hiprima:transfer-partial:v1:"+account+":"+id;
 async function load(){
   setError("");setBusy(true);
   try {
     const res=await db.rpc("wms_transfer_partial_state",{p_transfer_id:id});
     if(res.error)throw Error(res.error.message);
     const data=res.data as Data;
     if(!data||!Array.isArray(data.lines))throw Error("Rincian penerimaan tidak valid.");
     const saved=localStorage.getItem(storage);
     if(saved){
       const v=JSON.parse(saved) as Payload;
       if(v.p_transfer_id!==id||!/^[0-9a-f-]{36}$/i.test(v.p_request_id))throw Error("Request tersimpan tidak valid; minta admin memeriksa.");
       setRetry(v);
     }
     setState(data);
     if(data.can_act){
       const choices:Record<string,Rack[]>={},next:Record<string,{qty:string;rack:string}>={};
       for(const l of data.lines.filter(l=>l.remaining>0)){
         const d=await getRacks(l);
         choices[l.id]=d;
         next[l.id]={qty:data.started?"0":String(l.reviewed_qty??0),rack:d.length===1?d[0].location_id:""};
       }
       setRows(next);setRacks(choices);
     }
     confirm(false);
   }catch(e){setError(e instanceof Error?e.message:"Rincian tidak dapat dibaca.");}
   finally{setBusy(false);}
 }
 useEffect(()=>{void load(); /* Each instance is keyed by account and document. */},[id,account]); // eslint-disable-line react-hooks/exhaustive-deps
 const open=state?.lines.filter(l=>l.remaining>0)??[];
 const valid=open.length>0&&open.every(l=>{
   const row=rows[l.id];if(!row||!/^\d+$/.test(row.qty))return false;
   const q=Number(row.qty);
   return Number.isSafeInteger(q)&&q>=0&&q<=l.remaining&&(q===0||(racks[l.id]??[]).some(x=>x.location_id===row.rack));
 });
 const total=open.reduce((n,l)=>n+Number(rows[l.id]?.qty||0),0), remaining=open.reduce((n,l)=>n+l.remaining,0);
 function change(id:string,property:"qty"|"rack",value:string){setRows(old=>({...old,[id]:{...old[id],[property]:value}}));confirm(false);}
 async function post(action:"receive"|"close_short",replay?:Payload){
   if((eventShipment&&action==="close_short"&&!replay)||lock.current||(!replay&&(!state?.can_act||retry||memo.trim().length<5||!confirmed||action==="receive"&&(!valid||total<=0)||action==="close_short"&&(!state.started||total!==0))))return;
   if(!navigator.locks){setError("Browser ini tidak mendukung kunci transaksi.");return;}
   if(!window.confirm(replay?"Periksa atau ulangi request yang sama?":action==="close_short"?
     "Tutup "+remaining+" pcs sebagai selisih tanpa menambah stok?":"Posting "+total+" pcs fisik ke stok gudang tujuan?"))return;
   lock.current=true;setBusy(true);setError("");
   try{
    await navigator.locks.request(storage,async()=>{
     const saved=localStorage.getItem(storage);
     if(saved!== (replay?JSON.stringify(replay):null))throw Error("Ada request dari tab lain. Muat ulang rincian sebelum melanjutkan.");
     const args:Payload=replay??{
       p_request_id:crypto.randomUUID(),p_transfer_id:id,p_action:action,p_expected_remaining:remaining,p_note:memo.trim(),
       p_lines:action==="close_short"?[]:open.filter(l=>Number(rows[l.id].qty)>0).map(l=>({line_id:l.id,qty:Number(rows[l.id].qty),location:rows[l.id].rack,confirmed:true}))
     };
     localStorage.setItem(storage,JSON.stringify(args));setRetry(args);
     const res=await db.rpc("wms_post_transfer_partial",args);
     if(res.error){
       // Only server-confirmed transaction rejection frees the pending request.
       if(["P0001","22P02","22003","23514","42501"].includes(res.error.code??"")){
         localStorage.removeItem(storage);setRetry(undefined);confirm(false);
       }
       throw Error(res.error.message);
     }
     const result=res.data as Result;
     if(result?.request_id!==args.p_request_id||result.transfer_no!==no||!["PARTIAL","RECEIVED","CLOSED_SHORT"].includes(result.status))throw Error("Respons belum terverifikasi. Gunakan request yang sama, jangan posting baru.");
     localStorage.removeItem(storage);setRetry(undefined);note("");confirm(false);
     onPosted(result);
    });
   }catch(e){setError(e instanceof Error?e.message:"Status belum pasti. Jangan membuat request baru.");}
   finally{lock.current=false;setBusy(false);}
 }
 return <section className="my-2 space-y-2 rounded-lg border border-teal-200 bg-teal-50 p-3 text-sm">
 <h3 className="font-bold">{state?.started?"Penerimaan susulan / selisih":"Terima sebagian"} · {no}</h3>
 {error&&<p role="alert" className="text-rose-800">{error}</p>}
 {!state&&!error&&<p role="status">Memuat sisa kiriman…</p>}
 {retry&&<div className="rounded bg-amber-100 p-2"><p>Request belum pasti. Jangan buat transaksi baru.</p><button type="button" className={button} disabled={busy} onClick={()=>void post(retry.p_action,retry)}>Cek / ulangi request yang sama</button></div>}
 {state&&!state.can_act&&!retry&&<p>{state.status!=="IN_TRANSIT"?"Dokumen selesai.":state.open_issues?"Tinjau semua laporan selisih dahulu.":"Butuh catatan selisih yang sudah ditinjau dan akses pengawas gudang tujuan."}</p>}
 {state?.lines.map(l=><div key={l.id} className="grid gap-1 border-t py-2 sm:grid-cols-3">
   <div><b>{l.sku}</b> · {l.qc}<div className="text-xs">Kirim {l.sent} · diterima {l.received} · sisa {l.remaining}{l.closed_short?(" · ditutup selisih "+l.closed_short):""}</div></div>
   {state.can_act&&l.remaining>0&&rows[l.id]&&<>
   <label>Fisik sekarang<input className="block w-full rounded border bg-white px-2 py-1" type="number" inputMode="numeric" min={0} max={l.remaining} step={1} required disabled={!state.started||busy||!!retry} value={rows[l.id].qty} onChange={e=>change(l.id,"qty",e.target.value)}/></label>
   <label>Rak tujuan<select className="block w-full rounded border bg-white px-2 py-1" disabled={!Number(rows[l.id].qty)||busy||!!retry} value={rows[l.id].rack} onChange={e=>change(l.id,"rack",e.target.value)}>
     <option value="">Pilih rak sesuai fisik</option>{(racks[l.id]??[]).map(r=><option key={r.location_id} value={r.location_id}>{r.location_code}</option>)}
   </select></label></>}
 </div>)}
 {state?.can_act&&!retry&&rows&&<div className="space-y-2">
 <label className="block">Catatan pengawas<input className="block w-full rounded border bg-white px-2 py-1" maxLength={500} value={memo} disabled={busy} onChange={e=>{note(e.target.value);confirm(false);}} placeholder="Hasil hitung ulang / alasan selisih"/></label>
 <label className="flex items-center gap-2"><input type="checkbox" checked={confirmed} disabled={busy} onChange={e=>confirm(e.target.checked)}/> {total>0?"Saya sudah cek ulang jumlah, SKU, QC dan rak tujuan.":"Saya sudah verifikasi sisa tidak akan tiba dan menyetujui penutupan sebagai selisih."}</label>
 <div className="flex flex-wrap gap-2">
 <button type="button" className={button} disabled={busy||!valid||!confirmed||memo.trim().length<5||total<=0} onClick={()=>void post("receive")}>Posting fisik ({total} pcs)</button>
 {eventShipment?<button type="button" className={button} disabled={busy||total!==0||!!retry} onClick={()=>{window.location.href="/event-refill/?koreksi=1&tutupSelisih=1&doc="+encodeURIComponent(id)}}>Tutup sisa sebagai selisih Event ↗</button>:state.started&&<button type="button" className={button} disabled={busy||!valid||!confirmed||memo.trim().length<5||total!==0} onClick={()=>void post("close_short")}>Tutup sisa sebagai selisih</button>}
 </div></div>}
 <button type="button" className={button} disabled={busy} onClick={()=>void load()}>Muat ulang rincian</button>
 </section>;
}
