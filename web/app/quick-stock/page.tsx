"use client";
import {useEffect,useMemo,useRef,useState} from "react";
import {useRouter} from "next/navigation";
import {Camera,Search,RotateCcw,PackageSearch} from "lucide-react";
import Sidebar from "@/components/Sidebar";
import {createClient} from "@/utils/supabase/client";
import CameraScanner,{validCameraCode} from "../pos/CameraScanner";
import "../pos/pos.css";

type Warehouse={warehouse_id:string;warehouse_key:string;warehouse_name:string;is_active:boolean;quick_only?:boolean};
type Row={variant_id:string;sku:string;product_name:string;product_code:string;color:string|null;size:string|null;barcode:string|null;normal_qty:number|string;defect_qty:number|string;reject_qty:number|string;normal_locations:string|null;defect_locations:string|null;reject_locations:string|null;total_count:number|string};
type Variant={id:string;sku:string;barcode:string|null};
type Meta={id:string;selling_price:number|string|null;is_non_sale:boolean;is_active:boolean};
type ProductPhoto={image_path?:string|null;color_image_paths?:unknown};
type PhotoRow={id:string;color:string|null;products:ProductPhoto|ProductPhoto[]|null};
type Photo={src:string;reference:boolean};
type Card={row:Row;stocks:{warehouse:Warehouse;row:Row}[];meta?:Meta;photo?:Photo};
const money=(n:number)=>"Rp"+n.toLocaleString("id-ID");
const normalize=(s:string)=>s.trim().toUpperCase().replace(/[ -]+/g,"");
const colorKey=(s:unknown)=>typeof s==="string"&&/^[a-z0-9 _-]+$/i.test(s.trim())?s.trim().toLowerCase().replace(/[ _-]+/g,""):"";
const pathOf=(s:unknown)=>typeof s==="string"&&s.length<300&&!s.startsWith("/")&&!s.includes(":")&&!s.includes("\\")&&!s.split("/").some(x=>!x||x==="."||x==="..")?s:"";
const fields=["normal","defect","reject"] as const;
const labels={normal:"Normal",defect:"Defect",reject:"Reject"};
function rackLabel(value:string,w:Warehouse){
 const code=value.startsWith(w.warehouse_name+" / ")?value.slice(w.warehouse_name.length+3):value;
 if(w.warehouse_key!=="STORE")return code;
 if(/^D1-/i.test(code))return "Display Lt. 1 · "+code;
 if(/^(?:S2-R\d{2}-[A-Z]|\d{1,2}[A-Z])\s*-/i.test(code))return "Gudang Lt. 2 · "+code;
 return code;
}
function StockPhoto({photo}:{photo?:Photo}){
 const [failed,setFailed]=useState(false);
 return <div className="shrink-0 w-[76px] sm:w-[96px]">
 <div className="aspect-[4/5] overflow-hidden rounded-lg bg-slate-100 grid place-items-center">{photo&&!failed?<img src={photo.src} alt="" loading="lazy" className="w-full h-full object-contain" onError={()=>setFailed(true)}/>:<PackageSearch size={30} className="text-slate-400"/>}</div>
 {photo?.reference&&!failed&&<p className="mt-1 text-[10px] leading-tight text-slate-500">Foto referensi, bukan warna varian</p>}
 </div>;
}
export default function QuickStock(){
 const db=useMemo(()=>createClient(),[]),router=useRouter();
 const [warehouses,setWarehouses]=useState<Warehouse[]>([]),[scope,setScope]=useState(""),[ready,setReady]=useState(false);
 const [query,setQuery]=useState(""),[cards,setCards]=useState<Card[]>([]),[loading,setLoading]=useState(false),[searched,setSearched]=useState(false),[error,setError]=useState(""),[limited,setLimited]=useState(false),[updated,setUpdated]=useState(""),[camera,setCamera]=useState(false);
 const serial=useRef(0),input=useRef<HTMLInputElement>(null);
 // Regular warehouse scope remains unchanged; only this page can request the dedicated read-only UTAMA projection.
 const loadScopes=useMemo(()=>async()=>{
  const [gate,extra]=await Promise.all([db.rpc("wms_list_warehouses"),db.rpc("wms_quick_stock_utama_v1",{p_search:null,p_limit:1})]);
  if(gate.error||!Array.isArray(gate.data))throw Error("Akses gudang tidak tersedia.");
  const rows=(gate.data as Warehouse[]).filter(w=>w.is_active);
  if(extra.error)throw Error("Akses Cek Stok Cepat belum dapat diperiksa.");
  const w=extra.data as Warehouse|null;
  if(w!==null&&w!==undefined){
   if(w.warehouse_key!=="UTAMA"||w.quick_only!==true||w.is_active!==true||typeof w.warehouse_id!=="string"||!w.warehouse_id||typeof w.warehouse_name!=="string")throw Error("Respons akses stok tidak valid.");
   if(!rows.some(r=>r.warehouse_id===w.warehouse_id))rows.push(w);
  }
  return rows;
 },[db]);
 const reset=()=>{serial.current++;setCards([]);setSearched(false);setLoading(false);setError("");setLimited(false);setUpdated("");};
 useEffect(()=>{
  let alive=true;
  void (async()=>{try{
   const user=await db.auth.getUser();if(!alive)return;
   if(!user.data.user){router.replace("/login/");return;}
   const rows=await loadScopes();if(!alive)return;
   setWarehouses(rows);if(!rows.length)throw Error("Akun ini belum memiliki akses gudang.");
   setReady(true);
  }catch(e){if(alive)setError(e instanceof Error?e.message:"Gagal memeriksa akses.");}})();
  return()=>{alive=false;serial.current++;};
 },[db,router,loadScopes]);
 const search=async(raw:string,scanned=false,selected=scope)=>{
  const q=raw.trim();const n=++serial.current;
  setCards([]);setError("");setLimited(false);setUpdated("");setSearched(false);
  if(!ready||!q||q.length>80||(scanned&&!validCameraCode(q))){setLoading(false);if(q)setError("Kode pencarian tidak valid.");return;}
  setLoading(true);
  try{
   const allowed=await loadScopes();
   const targets=allowed.filter(w=>!selected||w.warehouse_id===selected);
   if(!targets.length)throw Error("Gudang tidak tersedia untuk akun ini.");
   if(n!==serial.current)return;
   setWarehouses(allowed);
   const master=()=>db.from("wms_v675_variant_read").select("id,sku,barcode");
   const ranked=await db.rpc("wms_product_search_v1",{p_search:q}).select("variant_id,sku,barcode").eq("relevance",0).not("variant_id","is",null).limit(3);
   if(ranked.error||!Array.isArray(ranked.data))throw Error("Gagal memeriksa kode produk.");
   let exact=ranked.data.map((x:{variant_id:string;sku:string;barcode:string|null})=>({id:x.variant_id,sku:x.sku,barcode:x.barcode}));
   if(!exact.length&&/^[A-Z]+\d+/i.test(q)&&/[ -]/.test(q)){
    const prefix=q.match(/^[A-Z]+\d+/i)![0];
    const candidates=await Promise.all([master().ilike("sku",prefix+"%").limit(151),master().ilike("barcode",prefix+"%").limit(151)]);
    if(candidates.some(c=>c.error))throw Error("Gagal memeriksa barcode lama.");
    if(candidates.some(c=>(c.data??[]).length>=151))throw Error("Kode terlalu luas. Cari dengan SKU lengkap.");
    exact=[...new Map(candidates.flatMap(c=>c.data??[]).map(x=>[x.id,x as Variant])).values()].filter(x=>[x.sku,x.barcode??""].some(v=>normalize(v)===normalize(q)));
   }
   if(exact.length>1)throw Error("Kode cocok dengan beberapa SKU. Cari SKU lengkap.");
   if(scanned&&!exact.length)throw Error("Barcode belum cocok. Coba cari nama atau SKU manual.");
   const term=exact[0]?.sku??q;
   const responses=await Promise.all(targets.map(async w=>{
    const r=w.quick_only
     ?await db.rpc("wms_quick_stock_utama_v1",{p_search:term,p_limit:exact.length?150:41})
     :await db.rpc("wms_inventory_by_warehouse",{p_warehouse_id:w.warehouse_id,p_search:term,p_limit:exact.length?150:41,p_offset:0});
    if(r.error||!Array.isArray(r.data))throw Error("Gagal membaca stok "+w.warehouse_name+". Coba kembali.");
    const rows=(r.data??[]) as Row[];
    const limited=Number(rows[0]?.total_count??0)>40;
    const chosen=exact.length?rows.filter(x=>x.variant_id===exact[0].id):rows.slice(0,40);
    if(exact.length&&!chosen.length)throw Error("Saldo SKU belum dapat diverifikasi di "+w.warehouse_name+".");
    return {w,rows:chosen,limited:!exact.length&&limited};
   }));
   if(n!==serial.current)return;
   const grouped=new Map<string,Card>();
   for(const {w,rows} of responses)for(const row of rows){
    const card=grouped.get(row.variant_id)??{row,stocks:[]};
    card.stocks.push({warehouse:w,row});grouped.set(row.variant_id,card);
   }
   const ids=[...grouped.keys()];
   if(ids.length){
    const [metas,photos]=await Promise.all([
     db.from("wms_v675_variant_read").select("id,selling_price,is_non_sale,is_active").in("id",ids),
     db.from("product_variants").select("id,color,products(image_path,color_image_paths)").in("id",ids)
    ]);
    if(metas.error)throw Error("Gagal memeriksa status produk.");
    for(const m of (metas.data??[]) as Meta[]){const card=grouped.get(m.id);if(card)card.meta=m;}
    if([...grouped.values()].some(c=>!c.meta))throw Error("Status produk belum dapat diverifikasi.");
    if(!photos.error)for(const p of (photos.data??[]) as PhotoRow[]){
     const card=grouped.get(p.id),prod=Array.isArray(p.products)?p.products[0]:p.products;
     if(!card||!prod)continue;
     const key=colorKey(card.row.color),dict=prod.color_image_paths;
     const variant=key&&colorKey(p.color)===key&&dict&&typeof dict==="object"&&!Array.isArray(dict)&&Object.prototype.hasOwnProperty.call(dict,key)?pathOf((dict as Record<string,unknown>)[key]):"";
     const cover=pathOf(prod.image_path),path=variant||cover;
     if(path)card.photo={src:db.storage.from("product-images").getPublicUrl(path).data.publicUrl,reference:!variant||variant===cover};
    }
   }
   if(n!==serial.current)return;
   setCards([...grouped.values()]);
   setLimited(responses.some(x=>x.limited));setSearched(true);
   setUpdated(new Date().toLocaleTimeString("id-ID",{timeZone:"Asia/Jakarta",hour:"2-digit",minute:"2-digit"}));
  }catch(e){if(n===serial.current)setError(e instanceof Error?e.message:"Stok belum bisa dimuat.");}
  finally{if(n===serial.current)setLoading(false);}
 };
 const closeCamera=()=>{setCamera(false);requestAnimationFrame(()=>input.current?.focus());};
 return <div className="flex min-h-screen bg-slate-50"><Sidebar/><main className="flex-1 min-w-0 w-full max-w-5xl mx-auto p-3 sm:p-6 space-y-4">
 <header><p className="text-xs font-semibold uppercase tracking-widest text-teal-700">Persediaan · Baca saja</p><h1 className="text-2xl font-bold text-slate-900">Cek Stok Cepat</h1><p className="text-sm text-slate-600">Scan atau cari barang untuk melihat saldo dan posisi rak. Tidak memengaruhi keranjang maupun stok.</p></header>
 <section className="rounded-xl border border-slate-200 bg-white p-3 sm:p-4 space-y-3" aria-label="Pencarian stok">
 <form className="flex flex-wrap gap-2" onSubmit={e=>{e.preventDefault();void search(query);}}>
 <input autoFocus ref={input} aria-label="SKU, barcode, atau nama produk" className="min-w-0 flex-1 basis-44 rounded-lg border border-slate-300 p-3 text-base text-slate-900" placeholder="Scan barcode / ketik SKU atau nama" maxLength={80} enterKeyHint="search" value={query} onChange={e=>{reset();setQuery(e.target.value);}}/>
 <button type="submit" disabled={!ready||!query.trim()} className="min-h-11 rounded-lg bg-teal-700 px-4 font-semibold text-white disabled:opacity-50 inline-flex items-center gap-1"><Search size={17}/>Cari</button>
 <button type="button" disabled={!ready} className="min-h-11 rounded-lg border border-slate-300 px-3 font-semibold disabled:opacity-50 inline-flex items-center gap-1" onClick={()=>{reset();setCamera(true);}}><Camera size={18}/>Scan kamera</button>
 <button type="button" aria-label="Reset pencarian" className="min-h-11 rounded-lg border border-slate-300 px-3 inline-flex items-center gap-1" onClick={()=>{reset();setQuery("");input.current?.focus();}}><RotateCcw size={18}/>Reset</button>
 </form>
 <div className="flex flex-wrap gap-2" aria-label="Filter gudang">{[{warehouse_id:"",warehouse_name:"Semua gudang yang diizinkan"},...warehouses].map(w=><button key={w.warehouse_id} disabled={!ready} type="button" aria-pressed={scope===w.warehouse_id} className={"min-h-10 rounded-lg border px-3 text-sm font-medium "+(scope===w.warehouse_id?"bg-teal-50 border-teal-600 text-teal-900":"border-slate-200 text-slate-700")} onClick={()=>{reset();setScope(w.warehouse_id);if(query.trim())void search(query,false,w.warehouse_id);}}>{w.warehouse_name}</button>)}</div>
 </section>
 {camera&&<CameraScanner onClose={closeCamera} onScan={value=>{closeCamera();setQuery(value);void search(value,true);}}/>}
 {error&&<p role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-red-800">{error}</p>}
 {loading&&<p role="status" className="p-3 text-slate-600">Memuat stok terbaru…</p>}
 {!ready&&!error&&<p role="status">Memeriksa akses gudang…</p>}
 {searched&&<><div className="flex flex-wrap items-center justify-between gap-2 text-sm text-slate-600"><p>{cards.length} SKU · Dicek {updated} WIB</p><button type="button" className="rounded-lg border px-3 py-2 font-semibold text-teal-800" onClick={()=>void search(query)}>Muat ulang stok</button></div>
 {limited&&<p className="text-sm text-amber-800">Hasil dibatasi 40 SKU per gudang. Ketik kode lebih spesifik.</p>}
 {!cards.length&&<p role="status" className="rounded-lg border bg-white p-4">Produk tidak ditemukan. Periksa kode atau nama produk.</p>}</>}
 {cards.map(c=><article key={c.row.variant_id} className="rounded-xl border border-slate-200 bg-white p-3 sm:p-4 space-y-3">
 <div className="flex items-start gap-3"><StockPhoto key={c.photo?.src??"empty"} photo={c.photo}/><div className="min-w-0 flex-1"><h2 className="break-words font-bold text-lg text-slate-900">{c.row.product_name}</h2><p className="font-semibold break-words text-teal-800">{c.row.sku}</p><p className="text-sm text-slate-600">{[c.row.color,c.row.size].filter(Boolean).join(" · ")}</p>
 <p className="mt-1 font-semibold">{c.meta?.selling_price!=null&&Number(c.meta.selling_price)>0?money(Number(c.meta.selling_price)):"Harga tidak tersedia untuk akun ini"}</p>
 {(!c.meta?.is_active||c.meta?.is_non_sale)&&<span className="text-xs rounded bg-amber-100 text-amber-900 px-2 py-1">Tidak untuk penjualan</span>}
 <p className="mt-2 text-sm">Total Normal: <b className="text-xl tabular-nums text-teal-900">{c.stocks.reduce((s,x)=>s+Number(x.row.normal_qty),0)} pcs</b></p></div></div>
 <div className="grid gap-3 md:grid-cols-2">{c.stocks.map(({warehouse:w,row:r})=><section key={w.warehouse_id} className="rounded-lg border border-slate-200 bg-slate-50 p-3 min-w-0">
 <h3 className="font-bold text-slate-900">{w.warehouse_name}</h3>{w.quick_only&&<p className="mt-1 text-xs font-medium text-amber-800">Lihat stok saja · bukan stok jual STORE</p>}
 {fields.map(f=><div key={f} className="mt-2 border-t border-slate-200 pt-2"><div className={"flex justify-between font-semibold text-sm "+(f==="normal"?"text-teal-800":f==="defect"?"text-amber-800":"text-red-800")}><span>{labels[f]}</span><span>{Number(r[f+"_qty" as `${typeof f}_qty`])} pcs</span></div>
 {r[f+"_locations" as `${typeof f}_locations`]?.split(", ").map((loc,i)=><p key={i} className="break-words text-xs leading-relaxed text-slate-700">{rackLabel(loc,w)}</p>)}
 </div>)}</section>)}</div></article>)}
 </main></div>;
}
