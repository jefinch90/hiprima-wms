"use client";
import {useEffect,useMemo,useState} from "react";
import {Sparkles,Plus,Save,Search,Trash2,ChevronUp,ChevronDown,Image as PhotoIcon,RefreshCw} from "lucide-react";
import {createClient} from "@/utils/supabase/client";
import {photoPath} from "../pos/ProductPhoto";
import {WmsSearchField} from "@/components/wms/SearchControls";

type Product={id:string;code:string;name:string;image?:string|null;active?:boolean};
type Group={title:string;active:boolean;start:string;end:string;products:string[]};
const newGroup=():Group=>({title:"",active:false,start:"",end:"",products:[]});
const button="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-3 py-2 font-semibold text-slate-700 disabled:opacity-50";
const field="w-full rounded-lg border border-slate-300 bg-white px-3 py-2";
const move=<T,>(a:T[],i:number,j:number)=>{if(j<0||j>=a.length)return a; const b=a.slice();[b[i],b[j]]=[b[j],b[i]];return b;};
function Thumb({product}:{product?:Product}){
 const db=useMemo(()=>createClient(),[]); const [failed,setFailed]=useState(false);
 const path=photoPath(product?.image),url=path?db.storage.from("product-images").getPublicUrl(path).data.publicUrl:"";
 return <div className="h-12 w-12 shrink-0 rounded-lg bg-slate-100 flex items-center justify-center overflow-hidden text-teal-700">{url&&!failed?<img src={url} alt="" loading="lazy" className="h-full w-full object-contain" onError={()=>setFailed(true)}/>:<PhotoIcon size={20}/>}</div>;
}
export default function FocusEditor({store}:{store:string}){
 const db=useMemo(()=>createClient(),[]);const [groups,setGroups]=useState<Group[]>([]);const [catalog,setCatalog]=useState<Record<string,Product>>({});
 const [revision,setRevision]=useState<number|null>(null),[busy,setBusy]=useState(false),[notice,setNotice]=useState(""),[dirty,setDirty]=useState(false);
 const [pick,setPick]=useState<number|null>(null),[query,setQuery]=useState(""),[results,setResults]=useState<Product[]>([]),[searching,setSearching]=useState(false);
 const call=async(op:string,extra:object={})=>{const {data,error}=await db.rpc("wms_pos_focus_v1",{op,p:{store,...extra}});if(error)throw Error(error.message);return data;};
 async function load(){setBusy(true);setNotice("");setRevision(null);try{
  const data=await call("list");if(!Array.isArray(data?.groups)||!Number.isSafeInteger(data.revision))throw Error("Data tidak valid");
  setGroups(data.groups);setRevision(data.revision);setCatalog(Object.fromEntries((data.catalog??[]).map((p:Product)=>[p.id,p])));setDirty(false);setPick(null);setQuery("");setResults([]);
 }catch{setNotice("Pengaturan Produk Fokus belum bisa dibuka. Periksa akses atau muat ulang.");}finally{setBusy(false);}}
 useEffect(()=>{void load();},[store]); // Each authorized store mounts its own editor.
 useEffect(()=>{
   let current=true;setResults([]);setSearching(false);
   const q=query.trim();if(pick===null||q.length<2)return;
   const timer=setTimeout(async()=>{setSearching(true);try{const data=await call("search",{q});if(current&&Array.isArray(data))setResults(data);}catch{if(current)setNotice("Pencarian produk gagal. Coba lagi.");}finally{if(current)setSearching(false);}},250);
   return()=>{current=false;clearTimeout(timer)};
 },[query,pick,store]);
 const total=groups.reduce((n,g)=>n+g.products.length,0);
 const change=(i:number,v:Partial<Group>)=>{setGroups(prev=>prev.map((g,j)=>i===j?{...g,...v}:g));setDirty(true);};
 const resetPick=()=>{setPick(null);setQuery("");setResults([]);};
 function reorder(i:number,j:number){setGroups(prev=>move(prev,i,j));setDirty(true);resetPick();}
 function remove(i:number){if(!window.confirm("Hapus grup beserta daftar produk dari pengaturan? Perubahan berlaku setelah Simpan."))return;setGroups(prev=>prev.filter((_,j)=>i!==j));setDirty(true);resetPick();}
 async function save(){
  if(revision===null||busy)return;setNotice("");
  if(groups.some(g=>!g.title.trim()||g.title.trim().length>60||g.active&&!g.products.length||g.start&&g.end&&g.start>g.end)||new Set(groups.map(g=>g.title.trim().toLowerCase())).size!==groups.length){setNotice("Isi judul unik, produk pada grup aktif, dan periode yang benar.");return;}
  setBusy(true);try{
   const data=await call("save",{revision,groups});
   if(!Number.isSafeInteger(data?.revision)||!Array.isArray(data.groups))throw Error("Respons simpan tidak valid");
   setRevision(data.revision);setGroups(data.groups);setDirty(false);resetPick();setNotice("Tersimpan. Produk Fokus mengikuti stok siap jual STORE dan periode tampil.");
  }catch(e){setNotice(e instanceof Error&&e.message.includes("Pengaturan berubah")?e.message:"Tidak dapat menyimpan pengaturan. Muat ulang sebelum mencoba lagi.");}finally{setBusy(false);}
 }
 return <div className="space-y-4">
  <div className="rounded-xl border border-teal-200 bg-teal-50 p-4">
   <h2 className="flex items-center gap-2 text-xl font-bold text-teal-900"><Sparkles size={22}/> Produk Fokus POS</h2>
   <p className="mt-1 text-sm text-teal-900">Atur judul grup dan daftar produk yang ingin ditawarkan kasir. Tidak mengubah harga, promo, stok atau transaksi. Hanya produk dengan stok siap jual yang muncul di POS Reguler.</p>
   <div className="mt-3 flex flex-wrap gap-2 items-center">
    <button type="button" className={button} disabled={busy||revision===null||groups.length>=6} onClick={()=>{setGroups(g=>[...g,newGroup()]);setDirty(true);resetPick();}}><Plus size={17}/> Tambah grup</button>
    <button type="button" className={button} disabled={busy} onClick={()=>{if(!dirty||window.confirm("Abaikan perubahan yang belum disimpan?"))void load();}}><RefreshCw size={16}/> Muat ulang</button>
    <button type="button" className="inline-flex items-center gap-2 rounded-lg bg-teal-800 px-4 py-2 text-white font-bold disabled:opacity-50" disabled={busy||revision===null||!dirty} onClick={()=>void save()}><Save size={17}/> Simpan pengaturan</button>
    <small>{groups.length}/6 grup · {total}/24 produk {dirty?"· Belum disimpan":""}</small>
   </div>
  </div>
  {notice&&<p role="status" className="rounded-lg border border-slate-200 bg-white p-3 text-sm font-semibold">{notice}</p>}
  {!groups.length&&revision!==null&&<p className="rounded-xl border border-dashed p-5 text-center text-slate-600">Belum ada grup. Klik Tambah grup untuk mulai.</p>}
  {groups.map((g,i)=><div key={i} className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
   <fieldset disabled={busy||revision===null} className="space-y-3">
    <div className="flex flex-wrap justify-between items-center gap-2"><h3 className="font-bold">Grup {i+1}{g.title.trim()?" · "+g.title:""}</h3><div className="flex gap-1">
     <button type="button" className={button} disabled={i===0} aria-label="Naikkan urutan grup" onClick={()=>reorder(i,i-1)}><ChevronUp size={16}/></button>
     <button type="button" className={button} disabled={i===groups.length-1} aria-label="Turunkan urutan grup" onClick={()=>reorder(i,i+1)}><ChevronDown size={16}/></button>
     <button type="button" className={button} onClick={()=>remove(i)}><Trash2 size={15}/> Hapus grup</button></div></div>
    <div className="grid gap-3 sm:grid-cols-2">
     <label className="text-sm font-medium">Judul grup<input value={g.title} maxLength={60} placeholder="Contoh: New Product" className={field} onChange={e=>change(i,{title:e.target.value})}/></label>
     <label className="text-sm font-medium flex items-center gap-2"><input type="checkbox" checked={g.active} onChange={e=>change(i,{active:e.target.checked})}/> Aktifkan grup di POS</label>
     <label className="text-sm">Mulai tampil (opsional)<input type="date" className={field} value={g.start} onChange={e=>change(i,{start:e.target.value})}/></label>
     <label className="text-sm">Tampil sampai (opsional)<input type="date" className={field} value={g.end} onChange={e=>change(i,{end:e.target.value})}/></label>
    </div>
    <p className="text-xs text-slate-600">Kosongkan periode jika tidak ada batas waktu. Tanggal mengikuti WIB; tanggal akhir termasuk hari terakhir.</p>
    <div className="flex justify-between items-center"><h4 className="font-semibold">Produk dipilih ({g.products.length}/8)</h4><button className={button} type="button" disabled={g.products.length>=8||total>=24} onClick={()=>{if(pick===i)resetPick();else{setPick(i);setQuery("");setResults([]);}}}><Search size={16}/> {pick===i?"Tutup pencarian":"Pilih produk"}</button></div>
    {pick===i&&<div className="rounded-lg border border-teal-200 p-3 bg-teal-50">
     <WmsSearchField className={field} placeholder="Ketik kode, SKU atau nama produk" aria-label="Cari master produk" value={query} onChange={e=>setQuery(e.target.value)} onClear={()=>setQuery("")}/>
     {searching&&<p className="text-sm">Mencari…</p>}
     {!searching&&query.trim().length>=2&&!results.length&&<p className="text-sm">Tidak ada hasil.</p>}
     <div className="max-h-80 overflow-y-auto">{results.map(p=><div key={p.id} className="flex items-center justify-between gap-2 border-b border-teal-100 py-2"><Thumb product={p}/><div className="flex-1 min-w-0"><b className="break-words">{p.name}</b><p className="text-xs">{p.code}</p></div><button type="button" className={button} disabled={g.products.includes(p.id)||g.products.length>=8||total>=24} onClick={()=>{setCatalog(prev=>({...prev,[p.id]:p}));change(i,{products:[...g.products,p.id]});}}><Plus size={15}/>{g.products.includes(p.id)?"Terpilih":"Tambah"}</button></div>)}</div>
    </div>}
    <div>{g.products.map((id,j)=>{const p=catalog[id];return <div className="flex items-center gap-2 border-b border-slate-100 py-2" key={id}><Thumb product={p}/><div className="flex-1 min-w-0"><b className="break-words">{p?.name??"Produk tidak tersedia"}</b><p className="text-xs">{p?.code??id}{p?.active===false?" · Nonaktif":""}</p></div><button type="button" className={button} disabled={j===0} aria-label="Naikkan produk" onClick={()=>change(i,{products:move(g.products,j,j-1)})}><ChevronUp size={15}/></button><button type="button" className={button} disabled={j===g.products.length-1} aria-label="Turunkan produk" onClick={()=>change(i,{products:move(g.products,j,j+1)})}><ChevronDown size={15}/></button><button type="button" className={button} aria-label="Hapus produk dari grup" onClick={()=>change(i,{products:g.products.filter(x=>x!==id)})}><Trash2 size={15}/></button></div>;})}</div>
   </fieldset>
  </div>)}
 </div>;
}
