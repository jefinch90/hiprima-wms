"use client";
import {skuSearchKey} from "@/utils/sku-search";

import {useEffect,useMemo,useRef,useState} from "react";
import {useRouter} from "next/navigation";
import {Camera,Search,RotateCcw,PackageSearch,ArrowLeft,RefreshCw,ChevronDown,ZoomIn} from "lucide-react";
import Sidebar from "@/components/Sidebar";
import {createClient} from "@/utils/supabase/client";
import CameraScanner,{validCameraCode} from "../pos/CameraScanner";
import "../pos/pos.css";
import "./quick-stock.css";
import {WmsSearchField,WmsActionIcon} from "@/components/wms/SearchControls";


type Warehouse={warehouse_id:string;warehouse_key:string;warehouse_name:string;is_active:boolean;quick_only?:boolean};
type Row={variant_id:string;sku:string;product_name:string;product_code:string;color:string|null;size:string|null;barcode:string|null;normal_qty:number|string;defect_qty:number|string;reject_qty:number|string;normal_locations:string|null;defect_locations:string|null;reject_locations:string|null;total_count:number|string};
type Variant={id:string;sku:string;barcode:string|null};
type Meta={id:string;selling_price:number|string|null;is_non_sale:boolean;is_active:boolean};
type ProductPhoto={image_path?:string|null;color_image_paths?:unknown};
type PhotoRow={id:string;color:string|null;products:ProductPhoto|ProductPhoto[]|null};
type Photo={src:string;reference:boolean};
type Card={row:Row;stocks:{warehouse:Warehouse;row:Row}[];meta?:Meta;photo?:Photo};
const money=(n:number)=>"Rp"+n.toLocaleString("id-ID");
const normalize=skuSearchKey;
const colorKey=(s:unknown)=>typeof s==="string"&&/^[a-z0-9 _-]+$/i.test(s.trim())?s.trim().toLowerCase().replace(/[ _-]+/g,""):"";
const pathOf=(s:unknown)=>typeof s==="string"&&s.length<300&&!s.startsWith("/")&&!s.includes(":")&&!s.includes("\\")&&!s.split("/").some(x=>!x||x==="."||x==="..")?s:"";
const fields=["normal","defect","reject"] as const;
const labels={normal:"Normal",defect:"Defect",reject:"Reject"};
const displayNames:Record<string,string>={"D1-DINDING":"Dinding","D1-RAK-HITAM":"Rak Hitam","D1-P01":"Patung 1","D1-P02":"Patung 2","D1-P03":"Patung 3","D1-P04":"Patung 4","D1-P05":"Patung 5"};
const splitLocations=(value:string|null)=>value?.split(", ").filter(Boolean)??[];
function rackCode(value:string,w:Warehouse){
 return value.startsWith(w.warehouse_name+" / ")?value.slice(w.warehouse_name.length+3):value;
}
function rackLabel(value:string,w:Warehouse){
 const code=rackCode(value,w);
 if(w.warehouse_key!=="STORE")return code;
 const m=code.match(/^(.*?) - (-?\d+) pcs$/);
 if(!m)return code;
 const rack=m[1],qty=m[2],tiang=rack.match(/^D1-T(0[1-9]|[1-9][0-9]+)$/i);
 if(tiang)return "Tiang "+tiang[1].replace(/^0/, "")+" · "+rack+" - "+qty+" pcs";
 const wagon=rack.match(/^D1-W(0[1-9]|[1-9][0-9]+)$/i);
 if(wagon)return "Wagon "+wagon[1].replace(/^0/, "")+" · "+rack+" - "+qty+" pcs";
 if(displayNames[rack.toUpperCase()])return displayNames[rack.toUpperCase()]+" · "+rack+" - "+qty+" pcs";
 return rack+" - "+qty+" pcs";
}
function stockBreakdown(r:Row,w:Warehouse){
 const groups:{title:string;qty:number;locations:string[]}[]=[{title:"Gudang Lt. 2",qty:0,locations:[]},{title:"Display Lt. 1",qty:0,locations:[]},{title:"Lokasi lain / bukan stok jual Reguler",qty:0,locations:[]}];
 let valid=Number.isSafeInteger(Number(r.normal_qty))&&Number(r.normal_qty)>=0;
 for(const loc of splitLocations(r.normal_locations)){
  const m=rackCode(loc,w).match(/^(.*?) - (-?\d+) pcs$/);
  if(!m||!Number.isSafeInteger(Number(m[2]))||Number(m[2])<0){valid=false;continue;}
  const rack=m[1].trim();
  const group=/^(?:S2-R\d{2}-[A-Z]|\d{1,2}[A-Z])$/i.test(rack)?groups[0]:/^(?:D1-(?:[TW](?:0[1-9]|[1-9][0-9]+)|DINDING|RAK-HITAM|P0[1-5])|LEMARI HIJAB [A-E])$/i.test(rack)?groups[1]:groups[2];
  group.qty+=Number(m[2]);group.locations.push(/^EVENT-/i.test(rack)?"EVENT (terpisah) · "+rackLabel(loc,w):rackLabel(loc,w));
 }
 return valid&&groups.reduce((n,g)=>n+g.qty,0)===Number(r.normal_qty)?groups:null;
}
function StockPhoto({photo,label}:{photo?:Photo;label:string}){
 const [failed,setFailed]=useState(false),dialog=useRef<HTMLDialogElement>(null);
 return <div className="qsPhoto">
 {photo&&!failed?<button type="button" className="qsPhotoFrame qsZoom" aria-label={"Perbesar foto "+label} onClick={()=>dialog.current?.showModal()}><img src={photo.src} alt="" loading="lazy" onError={()=>setFailed(true)}/><ZoomIn size={18} className="qsZoomMark"/></button>:<div className="qsPhotoFrame" aria-label="Foto belum tersedia"><PackageSearch size={32}/></div>}
 {photo?.reference&&!failed&&<p className="qsPhotoNote">Foto referensi, bukan warna varian</p>}
 {photo&&!failed&&<dialog ref={dialog} className="posPhotoPreview" aria-label={"Foto "+label} onClick={e=>{if(e.target===e.currentTarget)dialog.current?.close();}}><div className="posPhotoContent"><div className="row"><b>{label}</b><button type="button" className="qsButton" onClick={()=>dialog.current?.close()}><WmsActionIcon name="close"/>Tutup</button></div><small>{photo.reference?"Foto referensi · bukan warna varian":"Foto varian"}</small><img src={photo.src} alt={label}/></div></dialog>}
 </div>;
}
function StockCard({c,expected}:{c:Card;expected:Warehouse[]}){
 const ordered=[...c.stocks].sort((a,b)=>Number(b.warehouse.warehouse_key==="STORE")-Number(a.warehouse.warehouse_key==="STORE"));
 const known=ordered.length===expected.length&&expected.every(w=>ordered.some(s=>s.warehouse.warehouse_id===w.warehouse_id));
 const normal=ordered.reduce((s,x)=>s+Number(x.row.normal_qty),0);
 const defect=ordered.reduce((s,x)=>s+Number(x.row.defect_qty),0),reject=ordered.reduce((s,x)=>s+Number(x.row.reject_qty),0);
 const sellable=!!c.meta?.is_active&&!c.meta?.is_non_sale&&Number.isSafeInteger(Number(c.meta.selling_price))&&Number(c.meta.selling_price)>0;
 return <article className="qsCard">
 <div className="qsProduct"><StockPhoto key={c.photo?.src??"empty"} photo={c.photo} label={c.row.sku}/><div className="qsInfo"><h2>{c.row.product_name}</h2><p className="qsSku">{c.row.sku}</p><p className="qsColor">{[c.row.color,c.row.size].filter(Boolean).join(" · ")}</p>
 <p className="qsPrice">{c.meta?.selling_price!=null&&Number(c.meta.selling_price)>0?money(Number(c.meta.selling_price)):"Harga tidak tersedia untuk akun ini"}</p>
 {(!c.meta?.is_active||c.meta?.is_non_sale)&&<span className="qsNotice">Tidak untuk penjualan</span>}
 <p className="qsTotal">{known?"Total stok Normal":"Subtotal stok Normal"} <b>{normal} pcs</b></p></div></div>
 {ordered.map(({warehouse:w,row:r})=>{const store=w.warehouse_key==="STORE",groups=store?stockBreakdown(r,w):null;return <section key={w.warehouse_id} className={"qsWarehouse "+(store?"qsStore":"")}>
 <div className="qsWarehouseHead"><div><h3>{w.warehouse_name}</h3><p>{store?(sellable?"Stok normal STORE · prioritas Lt. 2":"Stok normal STORE · cek kelayakan jual"):w.warehouse_key==="UTAMA"?"Lihat stok saja · bukan stok jual STORE":"Stok Normal"}</p></div><b>{Number(r.normal_qty)} pcs</b></div>
 {store&&groups?<div className="qsLocations">{groups.filter((g,i)=>i<2||g.locations.length).map(g=><div className="qsLocation" key={g.title}><div><strong>{g.title}</strong>{g.locations.length?g.locations.map((loc,i)=><p key={i}>{loc}</p>):<p>Tidak ada stok</p>}</div><b>{g.qty} pcs</b></div>)}</div>:<div className="qsLocations">{store&&<p className="qsNotice">Jumlah per lantai belum terverifikasi. Cek rak di bawah.</p>}{splitLocations(r.normal_locations).map((loc,i)=><p key={i} className="qsRack">{rackLabel(loc,w)}</p>)}{!r.normal_locations&&<p className="qsRack">{Number(r.normal_qty)===0?"Tidak ada stok Normal":"Lokasi belum tersedia"}</p>}</div>}
 </section>;})}
 {!known&&<p className="qsNotice">Sebagian gudang belum tampil dalam hasil ini; bukan berarti stok kosong.</p>}
 <details className="qsDetails"><summary><span>Defect / Reject · detail kondisi</span><b>{defect} / {reject} pcs <ChevronDown size={16}/></b></summary>
 {ordered.map(({warehouse:w,row:r})=><div key={w.warehouse_id} className="qsQc"><h4>{w.warehouse_name}</h4>{(["defect","reject"] as const).map(f=><div className="qsLocation" key={f}><div><strong>{labels[f]}</strong>{splitLocations(r[f+"_locations" as `${typeof f}_locations`]).map((loc,i)=><p key={i}>{rackLabel(loc,w)}</p>)}</div><b>{Number(r[f+"_qty" as `${typeof f}_qty`])} pcs</b></div>)}</div>)}
 </details></article>;
}
export default function QuickStockView({onBack,eventContext=false}:{onBack?:()=>void;eventContext?:boolean}){
 const db=useMemo(()=>createClient(),[]),router=useRouter();
 const [warehouses,setWarehouses]=useState<Warehouse[]>([]),[scope,setScope]=useState(""),[ready,setReady]=useState(false);
 const [query,setQuery]=useState(""),[cards,setCards]=useState<Card[]>([]),[loading,setLoading]=useState(false),[searched,setSearched]=useState(false),[error,setError]=useState(""),[limited,setLimited]=useState(false),[updated,setUpdated]=useState(""),[camera,setCamera]=useState(false);
 const serial=useRef(0),input=useRef<HTMLInputElement>(null),timer=useRef<number|undefined>(undefined);
 const cancelTimer=()=>{if(timer.current!==undefined)window.clearTimeout(timer.current);timer.current=undefined;};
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
 const reset=()=>{cancelTimer();serial.current++;setCards([]);setSearched(false);setLoading(false);setError("");setLimited(false);setUpdated("");};
 useEffect(()=>{
  let alive=true;
  void (async()=>{try{
   const user=await db.auth.getUser();if(!alive)return;
   if(!user.data.user){router.replace("/login/");return;}
   const rows=await loadScopes();if(!alive)return;
   setWarehouses(rows);if(!rows.length)throw Error("Akun ini belum memiliki akses gudang.");
   setReady(true);
  }catch(e){if(alive)setError(e instanceof Error?e.message:"Gagal memeriksa akses.");}})();
  return()=>{alive=false;serial.current++;cancelTimer();};
 },[db,router,loadScopes]);
 const search=async(raw:string,scanned=false,selected=scope)=>{
  cancelTimer();const q=raw.trim();const n=++serial.current;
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
     const duplicate=!!variant&&!!dict&&typeof dict==="object"&&!Array.isArray(dict)&&Object.entries(dict).some(([k,v])=>colorKey(k)!==key&&pathOf(v)===variant);
     if(path)card.photo={src:db.storage.from("product-images").getPublicUrl(path).data.publicUrl,reference:!variant||variant===cover||duplicate};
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
 const changeQuery=(value:string)=>{reset();setQuery(value);if(ready&&value.trim().length>=2)timer.current=window.setTimeout(()=>void search(value),450);};
 const scopes=warehouses.filter(w=>!scope||scope===w.warehouse_id);
 const back=onBack?<button type="button" className="qsButton qsPrimary qsBack" onClick={onBack}><ArrowLeft size={18}/>Kembali ke POS</button>:<a href="/pos/" className="qsButton qsPrimary qsBack"><ArrowLeft size={18}/>Kembali ke POS</a>;
 return <div className="flex min-h-screen bg-slate-50">{!onBack&&<Sidebar/>}<main className="qsMain">
 <header className="qsHeader"><div><p className="qsEyebrow">Persediaan</p><h1>Cek Stok Cepat</h1><p className="qsSub">Cek lokasi dan jumlah stok tanpa mengubah keranjang.</p></div>{back}</header>
 {eventContext&&<p role="status" className="qsSub">Mode Event · Informasi seluruh gudang saja. Untuk harga dan stok siap jual Clearance, kembali ke POS Event dan cari SKU/barcode asli. Cadangan Lt. 3 belum siap dijual.</p>}
 <section className="qsSearch" aria-label="Pencarian stok">
 <form className="qsForm" onSubmit={e=>{e.preventDefault();void search(query);}}>
 <WmsSearchField autoFocus ref={input} aria-label="SKU, barcode, atau nama produk" placeholder="Scan barcode / ketik SKU atau nama" maxLength={80} disabled={!ready} enterKeyHint="search" value={query} onChange={e=>changeQuery(e.target.value)} onClear={()=>{changeQuery("");}}/>
 <button type="submit" disabled={!ready||!query.trim()} className="qsButton qsPrimary"><Search size={17}/>Cari</button>
 <button type="button" disabled={!ready} className="qsButton" onClick={()=>{reset();setCamera(true);}}><Camera size={18}/>Scan kamera</button>
 <button type="button" aria-label="Reset pencarian" className="qsButton" onClick={()=>{reset();setQuery("");input.current?.focus();}}><RotateCcw size={18}/>Reset</button>
 </form>
 <div className="qsFilters" aria-label="Filter gudang">{[{warehouse_id:"",warehouse_name:"Semua gudang"},...([...warehouses].sort((a,b)=>Number(b.warehouse_key==="STORE")-Number(a.warehouse_key==="STORE")))].map(w=><button key={w.warehouse_id} disabled={!ready} type="button" aria-pressed={scope===w.warehouse_id} className="qsButton" onClick={()=>{reset();setScope(w.warehouse_id);if(query.trim())void search(query,false,w.warehouse_id);}}>{w.warehouse_name==="Gudang Offline Store"?"Offline Store":w.warehouse_name}</button>)}</div>
 </section>
 {camera&&<CameraScanner onClose={closeCamera} onScan={value=>{closeCamera();setQuery(value);void search(value,true);}}/>}
 {error&&<p role="alert" className="qsError">{error}</p>}
 {loading&&<p role="status" className="qsState">Memuat stok terbaru…</p>}
 {!ready&&!error&&<p role="status" className="qsState">Memeriksa akses gudang…</p>}
 {ready&&!searched&&!loading&&!error&&!query.trim()&&<p className="qsState">Ketik nama, kode produk atau scan barcode untuk mulai.</p>}
 {searched&&<><div className="qsSummary"><p><b>{cards.length} SKU</b> · Dicek {updated} WIB</p><button type="button" className="qsButton" onClick={()=>void search(query)}><RefreshCw size={15}/>Muat ulang stok</button></div>
 {limited&&<p className="qsNotice">Hasil dibatasi 40 SKU per gudang. Ketik kode lebih spesifik.</p>}
 {!cards.length&&<p role="status" className="qsState">Produk tidak ditemukan. Periksa kode atau nama produk.</p>}</>}
 <div className="qsCards">{cards.map(c=><StockCard key={c.row.variant_id} c={c} expected={scopes}/>)}</div>
 </main></div>;
}
