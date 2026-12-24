"use client";
import {useEffect,useMemo,useRef,useState} from "react";
import {Barcode,Plus,RefreshCw} from "lucide-react";
import {createClient} from "@/utils/supabase/client";
type Alias={code:string;active:boolean;reason:string};
export default function BarcodeAliasEditor({variant,sku}:{variant:string;sku:string}){
 const db=useMemo(()=>createClient(),[]),[rows,setRows]=useState<Alias[]>([]),[code,setCode]=useState(""),[reason,setReason]=useState(""),[busy,setBusy]=useState(false),[msg,setMsg]=useState(""),[ready,setReady]=useState(false);
 const lock=useRef(false);
 async function act(op:string,c?:string,r?:string){
  if(lock.current)return;lock.current=true;setBusy(true);setMsg("");
  try{const x=await db.rpc("wms_barcode_alias_manage_v1",{p_op:op,p_variant:variant,p_code:c??null,p_reason:r??null});if(x.error||!Array.isArray(x.data))throw Error(x.error?.message??"Data barcode tidak valid.");
   setRows(x.data);setReady(true);if(op!=="list"){setCode("");setReason("");setMsg("Barcode alternatif tersimpan. Muat ulang saldo/menu scan bila sudah terbuka.");}
  }catch(e){setMsg(e instanceof Error?e.message:"Gagal membuka barcode alternatif.");}finally{lock.current=false;setBusy(false);}
 }
 useEffect(()=>{void act("list")},[variant]);
 function add(){if(!code.trim()||reason.trim().length<3||!window.confirm("Sudah memeriksa label fisik dan yakin barcode "+code.trim()+" menunjuk ke "+sku+"?"))return;void act("add",code.trim(),reason.trim());}
 return <section className="rounded-xl border border-teal-200 bg-teal-50/50 p-4 space-y-3" aria-label="Barcode Alternatif">
 <div className="flex items-center gap-2 text-teal-900"><Barcode size={20}/><b>Barcode Alternatif</b><button type="button" className="ml-auto rounded border bg-white p-2" aria-label="Muat ulang barcode alternatif" disabled={busy} onClick={()=>void act("list")}><RefreshCw size={16}/></button></div>
 <p className="text-sm text-slate-600">Label lama tetap bisa discan. SKU dan barcode utama tidak diubah. Cocokkan warna dan ukuran fisik sebelum menambah kode.</p>
 {rows.map(a=><div key={a.code} className="flex items-center gap-2 rounded-lg border bg-white p-3"><span className="flex-1"><b>{a.code}</b><small className="block text-slate-500">{a.active?"Aktif":"Nonaktif"} · {a.reason}</small></span><button type="button" className="rounded border px-2 py-1 text-sm font-semibold" disabled={busy} onClick={()=>{const why=window.prompt("Alasan "+(a.active?"menonaktifkan":"mengaktifkan")+" barcode alternatif:");if(why&&why.trim().length>=3)void act(a.active?"disable":"enable",a.code,why.trim())}}>{a.active?"Nonaktifkan":"Aktifkan"}</button></div>)}
 {!rows.length&&ready&&<p className="text-xs text-slate-500">Belum ada barcode alternatif.</p>}
 <div className="grid gap-2 sm:grid-cols-2"><input aria-label="Kode barcode alternatif" className="rounded-lg border p-3 min-w-0" placeholder="Scan atau ketik kode label lama" value={code} maxLength={80} onChange={e=>setCode(e.target.value)} onKeyDown={e=>{if(e.key==="Enter")e.preventDefault()}}/><input aria-label="Alasan barcode alternatif" className="rounded-lg border p-3 min-w-0" placeholder="Alasan, misal: label lama" value={reason} maxLength={250} onChange={e=>setReason(e.target.value)} onKeyDown={e=>{if(e.key==="Enter")e.preventDefault()}}/></div>
 <button type="button" className="inline-flex gap-2 items-center rounded-lg bg-teal-800 px-4 py-2 font-semibold text-white disabled:opacity-50" disabled={busy||!ready||!code.trim()||reason.trim().length<3} onClick={add}><Plus size={16}/> Tambah barcode alternatif</button>
 {msg&&<p role="status" className="text-sm text-slate-700">{msg}</p>}</section>;
}
