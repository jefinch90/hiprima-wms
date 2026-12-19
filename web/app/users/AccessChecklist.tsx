"use client";
import {useState,useRef} from "react";
type Flags={pos_view:boolean;pos_checkout:boolean;crm_read:boolean;stock_view:boolean;stock_post:boolean};
type State=Flags&{revision:number;changed_at?:string};
type Db={rpc(name:string,args:Record<string,unknown>):PromiseLike<{data:unknown;error:{message:string;code?:string}|null}>};
const keys=["pos_view","pos_checkout","crm_read","stock_view","stock_post"] as const;
const controls=[
 ["pos_view","Kasir Store","Tampilkan dan buka layar kasir STORE."],
 ["pos_checkout","Checkout POS","Pakai shift sendiri, pembayaran, promo yang berlaku, dan stok rak STORE."],
 ["crm_read","CRM Pelanggan","Baca riwayat belanja STORE; nomor HP disamarkan dan tanpa ekspor kontak."],
 ["stock_view","Pergerakan Stok","Baca dokumen dan histori yang diizinkan untuk STORE."],
 ["stock_post","Posting stok","Jalankan pergerakan STORE sesuai aturan tiap jenis dokumen. Bukan izin approval."]
] as const;
export default function AccessChecklist({db,id,role}:{db:Db;id:string;role:string}){
 const [open,setOpen]=useState(false),[state,setState]=useState<State>(),[edit,setEdit]=useState<Flags>();
 const [error,setError]=useState(""),[notice,setNotice]=useState(""),[busy,setBusy]=useState(false);
 const lock=useRef(false);
 async function load(save?:Flags){
   if(lock.current)return;
   lock.current=true;setBusy(true);setError("");setNotice("");
   try {
     const result=await db.rpc("wms_store_access_manage",{p_target:id,...(save?{p_flags:save,p_revision:state?.revision}: {})});
     if(result.error)throw Error(result.error.message);
     const v=result.data as State;
     if(!v||!Number.isSafeInteger(v.revision)||keys.some(k=>typeof v[k]!=="boolean")) throw Error("Respons akses belum terverifikasi.");
     setState(v);setEdit(Object.fromEntries(keys.map(k=>[k,v[k]])) as Flags);
     if(save)setNotice("Akses tambahan STORE tersimpan.");
   }catch(e){setError(e instanceof Error?e.message:"Gagal memeriksa akses.");}
   finally{lock.current=false;setBusy(false);}
 }
 function change(k:keyof Flags,checked:boolean){
   setNotice("");
   setEdit(old=>{
     if(!old)return old;
     const v={...old,[k]:checked};
     if(!v.pos_view)v.pos_checkout=false;
     if(!v.stock_view)v.stock_post=false;
     return v;
   });
 }
 const changed=!!edit&&!!state&&keys.some(k=>edit[k]!==state[k]);
 return <section className="mt-3 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2">
   <button type="button" aria-expanded={open} className="text-sm font-semibold text-teal-800" onClick={()=>{setOpen(!open);if(!open)void load();}}>Akses Fitur · {open?"tutup":"atur"}</button>
   {open&&<div className="mt-2 space-y-2">
     <p className="text-xs text-slate-600"><strong>Gudang Offline Store saja.</strong> Checklist ini hanya untuk izin tambahan pada akun {role==="sales_coordinator"?"Sales Coordinator":"Operational Manager"}.</p>
     <p className="text-xs text-slate-600">Hak bawaan tetap berlaku, termasuk Warehouse Intelligence, Sales Intelligence, dan Promo Store sesuai izin yang sudah ada. Persetujuan koreksi POS merupakan izin terpisah dan tidak berubah di sini.</p>
     {error&&<p role="alert" className="rounded bg-rose-50 p-2 text-xs text-rose-900">{error}</p>}
     {notice&&<p role="status" className="rounded bg-teal-50 p-2 text-xs text-teal-900">{notice}</p>}
     {edit&&state&&<div className="grid gap-2 sm:grid-cols-2">
      {controls.map(([key,label,detail])=><label key={key} className="flex gap-2 rounded border bg-white px-2 py-2 text-sm">
        <input type="checkbox" className="mt-1" checked={edit[key]} disabled={busy||(key==="pos_checkout"&&!edit.pos_view)||(key==="stock_post"&&!edit.stock_view)}
          onChange={e=>change(key,e.target.checked)}/>
        <span><b>{label}</b><small className="block text-slate-600">{detail}</small></span>
      </label>)}
     </div>}
     <div className="flex flex-wrap gap-2">
      <button type="button" className="rounded bg-teal-800 px-3 py-2 text-sm font-semibold text-white disabled:opacity-50" disabled={!changed||busy}
       onClick={()=>{if(!edit)return;const desc=controls.filter(([k])=>state?.[k]!==edit[k]).map(([k,label])=>(edit[k]?"Buka: ":"Cabut: ")+label).join("\n");if(window.confirm(desc+"\nGudang Offline Store. Simpan perubahan untuk akun ini?"))void load(edit);}}>Simpan akses tambahan</button>
      <button type="button" className="rounded border px-3 py-2 text-sm" disabled={busy} onClick={()=>void load()}>Muat ulang akses</button>
     </div>
   </div>}
 </section>;
}
