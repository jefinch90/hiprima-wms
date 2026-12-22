"use client";
import {findRankedVariants} from "@/utils/product-search";
import {useEffect,useMemo,useState} from "react";
import {createClient} from "@/utils/supabase/client";
import {WmsSearchField} from "@/components/wms/SearchControls";

type W={warehouse_id:string;warehouse_name:string;is_active:boolean};
type R={location_id:string;location_code:string;location_name:string;current_qty:number};
type S={id:string;sku:string;color:string|null;size:string|null};
export default function SmartLocationSettings({initialSku="",initialVariantId="",collapsible=false}:{initialSku?:string;initialVariantId?:string;collapsible?:boolean}={}){
 const [expanded,setExpanded]=useState(false);
 const supabase=useMemo(()=>createClient(),[]);
 const [allowed,setAllowed]=useState(false);
 const [warehouses,setWarehouses]=useState<W[]>([]);
 const [w,setW]=useState("");
 const [query,setQuery]=useState(initialSku);
 const [selected,setSelected]=useState<S|null>(initialVariantId?{id:initialVariantId,sku:initialSku,color:null,size:null}:null);
 const [matches,setMatches]=useState<S[]>([]);
 const [searchMsg,setSearchMsg]=useState("");
 const [warehouseError,setWarehouseError]=useState("");
 useEffect(()=>{let alive=true;void(async()=>{const {data:{user}}=await supabase.auth.getUser();if(!user)return;const p=await supabase.from("profiles").select("role,is_active").eq("id",user.id).maybeSingle();if(!alive||!p.data?.is_active||!["owner","admin"].includes(String(p.data.role)))return;setAllowed(true);const x=await supabase.rpc("wms_list_warehouses");if(!alive)return;if(x.error)setWarehouseError(x.error.message);else setWarehouses((x.data??[]) as W[]);})();return()=>{alive=false;};},[supabase]);
 useEffect(()=>{if(!allowed||initialVariantId||selected||query.trim().length<2)return;let alive=true;const timer=setTimeout(()=>{void(async()=>{const x=await findRankedVariants(supabase,query.trim(),12,true);if(!alive)return;if(x.error){setMatches([]);setSearchMsg(x.error.message);}else{setMatches((x.data??[]) as S[]);setSearchMsg(x.data?.length?"":"SKU aktif tidak ditemukan.");}})();},250);return()=>{alive=false;clearTimeout(timer);};},[allowed,initialVariantId,selected,query,supabase]);
 const lookupKey=allowed&&w&&selected?w+":"+selected.id:null;
 const [lookupState,setLookupState]=useState<{
  key:string;racks:R[];rack:string;msg:string
 }|null>(null);
 const lookup=lookupKey&&lookupState?.key===lookupKey?lookupState:null;
 const racks=lookup?.racks??[];
 const rack=lookup?.rack??"";
 const msg=lookup?.msg??"";
 const busy=Boolean(lookupKey&&!lookup);
 const setRack=(value:string)=>{
  if(!lookupKey)return;
  setLookupState(current=>current?.key===lookupKey
   ?{...current,rack:value}:current);
 };
 useEffect(()=>{
  if(!lookupKey||!w||!selected)return;
  let alive=true;
  const key=lookupKey;
  void(async()=>{
   let nextRacks:R[]=[];
   let nextRack="";
   let nextMsg="";
   try{
    const result=await supabase.rpc("wms_v47_default_lookup",{
     p_warehouse_id:w,p_sku:selected.sku
    });
    if(!result.error){
     const data=result.data as {
      variant_id:string;racks:R[];default_location_id:string|null
     };
     if(data.variant_id!==selected.id)throw Error("Identitas SKU tidak cocok");
     nextRacks=data.racks;
     nextRack=data.default_location_id??"";
     nextMsg=data.default_location_id
      ?"Default tersimpan dimuat (read-only)."
      :"Belum ada default tersimpan.";
    }else if(["PGRST202","42883"].includes(result.error.code)){
     const fallback=await supabase.rpc("wms_scoped_racks",{
      p_warehouse_id:w,p_variant_id:selected.id,
      p_area_code:"NORMAL",p_positive_only:false
     });
     if(fallback.error)throw Error(fallback.error.message);
     nextRacks=(fallback.data??[]) as R[];
     nextMsg="Migration belum aktif. Daftar rak tersedia untuk simulasi lokal; default tersimpan belum dapat dibaca.";
    }else{
     throw Error(result.error.message);
    }
   }catch(error){
    nextMsg=error instanceof Error?error.message:String(error);
   }
   if(alive)setLookupState({
    key,racks:nextRacks,rack:nextRack,msg:nextMsg
   });
  })();
  return()=>{alive=false;};
 },[lookupKey,w,selected,supabase]);
 const field="w-full min-w-0 rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-sm";if(!allowed)return null;
 return <section className="min-w-0 rounded-2xl border border-violet-200 bg-white p-4 space-y-3">{collapsible?<button type="button" aria-expanded={expanded} onClick={()=>setExpanded(!expanded)} className="flex w-full flex-wrap items-center justify-between gap-2 rounded-lg text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-teal-700"><span className="min-w-0"><span className="block font-semibold text-slate-900">Smart Default Location</span><span className="block text-xs text-slate-500">Lihat referensi rak utama per SKU · simpan terkunci</span></span><span className="ml-auto inline-flex items-center gap-2 rounded-lg border border-slate-300 px-3 py-2 text-xs font-semibold text-slate-700">{expanded?"Tutup":"Lihat Default"}<svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={expanded?"rotate-180":""}><path d="m6 9 6 6 6-6"/></svg></span></button>:<div className="flex flex-wrap items-center justify-between gap-2"><h2 className="font-semibold text-slate-900">Smart Default Location</h2><span className="rounded-full bg-amber-50 px-3 py-1 text-xs font-semibold text-amber-800">READ-ONLY · Simpan terkunci</span></div>}<div hidden={collapsible&&!expanded} className="space-y-3"><p className="text-xs text-slate-600">Satu rak NORMAL utama per SKU per gudang, termasuk stok nol. Memilih rak di sini tidak mengubah stok atau master.</p>{warehouseError&&<p role="alert" className="break-words rounded-lg bg-rose-50 p-2 text-xs text-rose-800">{warehouseError}</p>}<div className="grid gap-3 sm:grid-cols-2"><label className="min-w-0 text-sm font-medium">Gudang<select className={field+" mt-1"} value={w} onChange={e=>{setW(e.target.value);setLookupState(null);}}><option value="">Pilih gudang</option>{warehouses.map(x=><option key={x.warehouse_id} value={x.warehouse_id} disabled={!x.is_active}>{x.warehouse_name}{x.is_active?"":" (belum aktif)"}</option>)}</select></label><div className="min-w-0"><label className="text-sm font-medium">SKU<WmsSearchField className={field+" mt-1"} readOnly={!!initialVariantId} value={query} placeholder="Cari minimal 2 karakter SKU" onChange={e=>{setQuery(e.target.value);setSelected(null);setMatches([]);setLookupState(null);setSearchMsg("");}} onKeyDown={e=>{if(e.key==="Enter")e.preventDefault();}} onClear={()=>{setQuery("");setSelected(null);setMatches([]);setLookupState(null);setSearchMsg("");}}/></label>{!selected&&matches.length>0&&<div className="mt-1 max-h-48 overflow-auto rounded-xl border bg-white">{matches.map(s=><button type="button" className="block w-full border-b px-3 py-2 text-left text-sm hover:bg-violet-50" key={s.id} onClick={()=>{setSelected(s);setQuery(s.sku);setMatches([]);setLookupState(null);}}><b>{s.sku}</b><span className="ml-2 text-xs text-slate-500">{s.color} {s.size}</span></button>)}</div>}{!selected&&searchMsg&&<p className="mt-1 text-xs text-slate-600">{searchMsg}</p>}{selected&&<p className="mt-1 text-xs text-emerald-700">SKU dipilih: {selected.sku}</p>}</div></div>{busy&&<p className="text-xs text-slate-500">Memuat rak NORMAL...</p>}{w&&selected&&!busy&&<label className="block text-sm font-medium">Rak utama<select className={field+" mt-1"} value={rack} onChange={e=>setRack(e.target.value)}><option value="">Pilih rak NORMAL</option>{racks.map(r=><option key={r.location_id} value={r.location_id}>{r.location_code} — {r.current_qty} pcs</option>)}</select></label>}{msg&&<p role="status" className="break-words rounded-lg bg-slate-50 p-2 text-xs">{msg}</p>}<button type="button" disabled className="rounded-xl bg-slate-200 px-4 py-2 text-sm text-slate-500">Simpan Default (terkunci)</button></div></section>;
}
