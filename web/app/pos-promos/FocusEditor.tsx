"use client";
import {useEffect,useMemo,useState} from "react";
import {Sparkles,Plus,Save,Search,Trash2,ChevronUp,ChevronDown,Image as PhotoIcon,RefreshCw,CalendarDays,CheckCircle2,Package,GripVertical} from "lucide-react";
import {createClient} from "@/utils/supabase/client";
import {photoPath} from "../pos/ProductPhoto";
import {WmsSearchField} from "@/components/wms/SearchControls";

type Product={id:string;code:string;name:string;image?:string|null;active?:boolean};
type Group={title:string;active:boolean;start:string;end:string;products:string[]};
type Readiness={id:string;active:boolean;store_ready:number;store_normal:number;main_normal:number|null};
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
 const [status,setStatus]=useState<Record<string,Readiness>>({});
 const [statusState,setStatusState]=useState<"checking"|"done"|"error">("checking");
 const [pick,setPick]=useState<number|null>(null),[query,setQuery]=useState(""),[results,setResults]=useState<Product[]>([]),[searching,setSearching]=useState(false);
 const call=async(op:string,extra:object={})=>{const {data,error}=await db.rpc("wms_pos_focus_v1",{op,p:{store,...extra}});if(error)throw Error(error.message);return data;};
 async function load(){setBusy(true);setNotice("");setRevision(null);try{
  const data=await call("list");if(!Array.isArray(data?.groups)||!Number.isSafeInteger(data.revision))throw Error("Data tidak valid");
  setGroups(data.groups);setRevision(data.revision);setCatalog(Object.fromEntries((data.catalog??[]).map((p:Product)=>[p.id,p])));setDirty(false);setPick(data.groups.length?0:null);setQuery("");setResults([]);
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
 const resetPick=(next:number|null)=>{setPick(next);setQuery("");setResults([]);};
 function reorder(i:number,j:number){setGroups(prev=>move(prev,i,j));setDirty(true);resetPick(j);}
 function remove(i:number){if(!window.confirm("Hapus grup beserta daftar produk dari pengaturan? Perubahan berlaku setelah Simpan."))return;setGroups(prev=>prev.filter((_,j)=>i!==j));setDirty(true);resetPick(groups.length>1?Math.min(i,groups.length-2):null);}
 async function save(){
  if(revision===null||busy)return;setNotice("");
  if(groups.some(g=>!g.title.trim()||g.title.trim().length>60||g.active&&!g.products.length||g.start&&g.end&&g.start>g.end)||new Set(groups.map(g=>g.title.trim().toLowerCase())).size!==groups.length){setNotice("Isi judul unik, produk pada grup aktif, dan periode yang benar.");return;}
  setBusy(true);try{
   const data=await call("save",{revision,groups});
   if(!Number.isSafeInteger(data?.revision)||!Array.isArray(data.groups))throw Error("Respons simpan tidak valid");
   setRevision(data.revision);setGroups(data.groups);setDirty(false);resetPick(data.groups.length?Math.min(pick??0,data.groups.length-1):null);setNotice("Tersimpan. Produk Fokus mengikuti stok siap jual STORE dan periode tampil.");
  }catch(e){setNotice(e instanceof Error&&e.message.includes("Pengaturan berubah")?e.message:"Tidak dapat menyimpan pengaturan. Muat ulang sebelum mencoba lagi.");}finally{setBusy(false);}
 }
 const g=pick===null?undefined:groups[pick];
 const current=pick??0;
 const chosenKey=(g?.products??[]).join(",");
 useEffect(()=>{
  let live=true,token=0;
  setStatus({});setStatusState("checking");
  if(!chosenKey)return;
  async function fetchStatus(){
   const t=++token;
   try{
    const {data,error}=await db.rpc("wms_pos_focus_readiness_v1",{p:{store,products:chosenKey.split(",")}});
    if(!live||t!==token)return;
    if(error||!Array.isArray(data)){setStatus({});setStatusState("error");return;}
    setStatus(Object.fromEntries(data.filter((r:Readiness)=>r&&typeof r.id==="string"&&Number.isSafeInteger(r.store_ready)&&Number.isSafeInteger(r.store_normal)).map((r:Readiness)=>[r.id,r])));setStatusState("done");
   }catch{if(live&&t===token){setStatus({});setStatusState("error");}}
  }
  const timer=setTimeout(()=>void fetchStatus(),200);
  const refresh=setInterval(()=>void fetchStatus(),30000);
  return()=>{live=false;token++;clearTimeout(timer);clearInterval(refresh)};
 },[db,store,chosenKey]);
 const checked=g?.products.filter(id=>!!status[id]).length??0,readyCount=g?.products.filter(id=>status[id]?.store_ready>0).length??0;
 function readiness(id:string){
  const r=status[id];if(!r)return <small className="text-slate-500">Stok belum dicek</small>;
  if(r.store_ready>0)return <span className="inline-block rounded bg-teal-50 px-1.5 py-0.5 text-xs text-teal-800 font-semibold">Siap jual · {r.store_ready} pcs STORE</span>;
  const note=!r.active?"Produk nonaktif":r.store_normal>0?"Cek kelayakan jual":"Habis di STORE";
  return <span className="inline-block rounded bg-amber-50 px-1.5 py-0.5 text-xs text-amber-800 font-semibold">{note}{r.main_normal!==null?" · "+r.main_normal+" pcs Utama":""}</span>;
 }

 function addGroup(){setGroups(prev=>[...prev,newGroup()]);setDirty(true);resetPick(groups.length);}
 const period=(row:Group)=>!row.start&&!row.end?"Tanpa batas waktu":(row.start?row.start.split("-").reverse().join("/"):"Sekarang")+" – "+(row.end?row.end.split("-").reverse().join("/"):"Tanpa batas");
 return <div className="space-y-3">
  <div className="rounded-xl border border-slate-200 bg-white p-4">
   <div className="flex flex-wrap items-center justify-between gap-3">
    <div><h2 className="flex items-center gap-2 text-xl font-bold text-teal-900"><Sparkles size={21}/> Produk Fokus POS</h2><p className="mt-1 text-sm text-slate-600">Atur rekomendasi produk untuk kasir. Harga dan stok tidak berubah.</p></div>
    <div className="flex flex-wrap items-center gap-2"><span className={dirty?"rounded-full bg-amber-50 px-3 py-1.5 text-xs font-semibold text-amber-900":"rounded-full bg-teal-50 px-3 py-1.5 text-xs font-semibold text-teal-900"}>{dirty?"Belum disimpan":"Tersimpan"}</span>
     <button type="button" className={button} disabled={busy} onClick={()=>{if(!dirty||window.confirm("Abaikan perubahan yang belum disimpan?"))void load();}}><RefreshCw size={16}/> Muat ulang</button>
     <button type="button" className="inline-flex items-center gap-2 rounded-lg bg-teal-800 px-4 py-2 text-white font-bold disabled:opacity-50" disabled={busy||revision===null||!dirty} onClick={()=>void save()}><Save size={17}/> Simpan pengaturan</button>
    </div>
   </div>
   <div className="mt-3 flex flex-wrap gap-2 text-sm"><span className="rounded-lg bg-slate-50 px-3 py-2"><b>{groups.length}/6</b> grup</span><span className="rounded-lg bg-slate-50 px-3 py-2"><b>{total}/24</b> produk</span><span className="rounded-lg bg-teal-50 px-3 py-2 text-teal-900"><b>{groups.filter(x=>x.active).length}</b> grup diaktifkan</span></div>
  </div>
  {notice&&<p role="status" className="rounded-lg border border-slate-200 bg-white p-3 text-sm font-semibold">{notice}</p>}
  <div className="grid gap-3 lg:grid-cols-[minmax(210px,27%)_minmax(0,1fr)] items-start">
   <div className="rounded-xl border border-slate-200 bg-white p-3 space-y-2">
    <div className="flex items-center justify-between gap-2"><h3 className="font-bold">Daftar grup</h3><button type="button" className={button} disabled={busy||revision===null||groups.length>=6} onClick={addGroup}><Plus size={16}/> Grup</button></div>
    {groups.length===0&&revision!==null&&<p className="text-sm text-slate-600 p-2">Belum ada grup. Klik + Grup.</p>}
    {groups.map((row,i)=><button key={i} type="button" disabled={busy} aria-pressed={pick===i} onClick={()=>resetPick(i)} className={"w-full text-left rounded-lg border px-3 py-2.5 "+(pick===i?"border-teal-700 bg-teal-50 text-teal-900":"border-slate-200 bg-white text-slate-700")}>
     <div className="flex justify-between items-start gap-2"><b className="min-w-0 break-words">{row.title||"Grup baru"}</b><span className={row.active?"text-xs rounded-full bg-teal-100 text-teal-900 px-2 py-0.5":"text-xs rounded-full bg-slate-100 text-slate-600 px-2 py-0.5"}>{row.active?"Aktif*":"Draf"}</span></div>
     <div className="mt-1 text-xs text-slate-600">{row.products.length} produk · {period(row)}</div>
    </button>)}
    <small className="block text-slate-500">*Mengikuti periode dan stok siap jual.</small>
   </div>
   {g?<div className="min-w-0 rounded-xl border border-slate-200 bg-white p-4">
    <fieldset disabled={busy||revision===null} className="space-y-3">
     <div className="flex flex-wrap items-center justify-between gap-2"><h3 className="flex items-center gap-2 font-bold"><GripVertical size={17}/> Edit grup {current+1}</h3><div className="flex gap-1">
      <button type="button" className={button} disabled={current===0} aria-label="Naikkan urutan grup" onClick={()=>reorder(current,current-1)}><ChevronUp size={16}/></button>
      <button type="button" className={button} disabled={current===groups.length-1} aria-label="Turunkan urutan grup" onClick={()=>reorder(current,current+1)}><ChevronDown size={16}/></button>
      <button type="button" className={button} onClick={()=>remove(current)}><Trash2 size={15}/> Hapus grup</button></div></div>
     <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_auto] items-end">
      <label className="text-sm font-semibold">Judul grup<input value={g.title} maxLength={60} placeholder="Contoh: New Product" className={field} onChange={e=>change(current,{title:e.target.value})}/></label>
      <label className="flex min-h-10 items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm font-medium"><input type="checkbox" checked={g.active} onChange={e=>change(current,{active:e.target.checked})}/> Aktifkan grup di POS</label>
     </div>
     <details className="rounded-lg border border-slate-200 p-2.5" key={current}><summary className="cursor-pointer text-sm font-semibold text-slate-700"><CalendarDays size={16} className="inline mr-2"/> Periode tampil · {period(g)}</summary>
      <div className="mt-2 grid gap-2 sm:grid-cols-2"><label className="text-sm">Mulai (opsional)<input type="date" className={field} value={g.start} onChange={e=>change(current,{start:e.target.value})}/></label><label className="text-sm">Sampai (opsional)<input type="date" className={field} value={g.end} onChange={e=>change(current,{end:e.target.value})}/></label></div><p className="text-xs text-slate-600">Kosongkan tanggal jika tanpa batas waktu. Waktu WIB, tanggal akhir termasuk hari terakhir.</p>
     </details>
     <div className="grid gap-3 xl:grid-cols-2 items-start">
      <div className="rounded-lg border border-teal-200 bg-teal-50/50 p-3 min-w-0"><h4 className="font-bold flex gap-2 items-center"><Search size={16}/> Cari dan pilih produk</h4><p className="text-xs text-slate-600 mt-1 mb-2">Centang beberapa produk yang ingin ditampilkan.</p>
       <WmsSearchField className={field} placeholder="Kode, SKU atau nama produk" aria-label="Cari master produk" value={query} onChange={e=>setQuery(e.target.value)} onClear={()=>setQuery("")}/>
       {searching&&<p className="text-sm">Mencari…</p>}
       {!searching&&query.trim().length>=2&&!results.length&&<p className="text-sm">Tidak ada hasil.</p>}
       {query.trim().length<2&&<p className="text-sm text-slate-500 p-3">Ketik minimal 2 karakter.</p>}
       <div className="max-h-96 overflow-y-auto mt-2 space-y-1">{results.map(p=>{const checked=g.products.includes(p.id);return <label key={p.id} className={"flex cursor-pointer items-center gap-2 rounded-lg border px-2 py-2 "+(checked?"border-teal-300 bg-teal-50":"border-slate-200 bg-white")}><input type="checkbox" checked={checked} disabled={!checked&&(g.products.length>=8||total>=24)} aria-label={"Pilih "+p.name} onChange={()=>{setCatalog(prev=>({...prev,[p.id]:p}));change(current,{products:checked?g.products.filter(x=>x!==p.id):[...g.products,p.id]});}}/><Thumb product={p}/><div className="flex-1 min-w-0"><b className="break-words text-sm">{p.name}</b><p className="text-xs">{p.code}</p></div>{checked&&<CheckCircle2 size={18} className="text-teal-700"/>}</label>;})}</div>
      </div>
      <div className="rounded-lg border border-slate-200 p-3 min-w-0"><div className="flex items-center justify-between gap-2"><h4 className="font-bold flex items-center gap-2"><Package size={17}/> Produk terpilih</h4><span className="rounded-full bg-teal-50 px-2 py-1 text-xs text-teal-800 font-semibold">{g.products.length}/8</span></div><p className="mt-1 text-xs text-slate-600">Gunakan panah untuk mengatur urutan tampil.</p>{g.products.length>0&&<div className="mt-2 rounded-lg bg-teal-50 px-2.5 py-2 text-xs font-semibold text-teal-900">{checked===g.products.length?readyCount+" dari "+g.products.length+" produk stok siap jual":statusState==="checking"?"Memeriksa kesiapan stok…":"Sebagian stok belum terverifikasi; coba Muat ulang."}</div>}
       {!g.products.length&&<p className="mt-3 rounded-lg bg-slate-50 p-3 text-sm text-slate-500">Belum ada produk. Centang dari hasil pencarian.</p>}
       <div className="mt-2 space-y-1">{g.products.map((id,j)=>{const p=catalog[id];return <div className="flex flex-wrap items-center gap-2 rounded-lg border border-slate-200 px-2 py-2" key={id}><span className="text-xs text-slate-500">{j+1}</span><Thumb product={p}/><div className="flex-1 min-w-0"><b className="break-words text-sm">{p?.name??"Produk tidak tersedia"}</b><p className="text-xs">{p?.code??id}{p?.active===false?" · Nonaktif":""}</p><div className="mt-1">{readiness(id)}</div></div><div className="flex gap-1"><button type="button" className="rounded-md border px-2 py-1 disabled:opacity-40" disabled={j===0} aria-label="Naikkan produk" onClick={()=>change(current,{products:move(g.products,j,j-1)})}><ChevronUp size={15}/></button><button type="button" className="rounded-md border px-2 py-1 disabled:opacity-40" disabled={j===g.products.length-1} aria-label="Turunkan produk" onClick={()=>change(current,{products:move(g.products,j,j+1)})}><ChevronDown size={15}/></button><button type="button" className="rounded-md border px-2 py-1 text-red-700" aria-label="Hapus produk dari grup" onClick={()=>change(current,{products:g.products.filter(x=>x!==id)})}><Trash2 size={15}/></button></div></div>;})}</div>
      </div>
     </div>
    </fieldset>
   </div>:<div className="rounded-xl border border-dashed bg-white p-8 text-center text-slate-500"><Sparkles className="mx-auto mb-2" size={28}/><b>Pilih atau buat grup</b><p className="text-sm">Produk fokus akan tampil di POS Reguler jika stok siap jual.</p></div>}
  </div>
  {dirty&&<div className="sticky bottom-3 z-20 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-teal-200 bg-white p-3 shadow-lg" role="region" aria-label="Simpan perubahan Produk Fokus"><span className="text-sm font-semibold text-slate-700">Perubahan belum disimpan</span><button type="button" className="inline-flex items-center gap-2 rounded-lg bg-teal-800 px-4 py-2 text-white font-bold disabled:opacity-50" disabled={busy||revision===null} onClick={()=>void save()} aria-label="Simpan perubahan Produk Fokus"><Save size={17}/> Simpan pengaturan</button></div>}
 </div>;
}
