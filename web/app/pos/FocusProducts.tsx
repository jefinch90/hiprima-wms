"use client";
import {useEffect,useMemo,useState,type ReactNode} from "react";
import {Image as PhotoIcon,Sparkles,ChevronRight} from "lucide-react";
import {createClient} from "@/utils/supabase/client";
import {photoPath} from "./ProductPhoto";
import "./focus-products.css";
export type FocusProduct = {id:string;code:string;name:string;image:string|null;qty:number;min_price:number;max_price:number};
type Group = {title:string;products:FocusProduct[]};
const money=(n:number)=>"Rp"+n.toLocaleString("id-ID");
function validProduct(x:unknown):x is FocusProduct {
 if(!x||typeof x!=="object")return false;
 const p=x as FocusProduct;
 return typeof p.id==="string"&&typeof p.code==="string"&&typeof p.name==="string"&&Number.isSafeInteger(p.qty)&&p.qty>0&&Number.isSafeInteger(p.min_price)&&p.min_price>0&&Number.isSafeInteger(p.max_price)&&p.max_price>=p.min_price;
}
function Cover({url,name}:{url:string;name:string}){
 const [failed,fail]=useState(false);
 return <div className="fp-cover">{url&&!failed?<img src={url} alt={name} loading="lazy" onError={()=>fail(true)}/>:<PhotoIcon size={28} aria-label="Foto belum tersedia"/>}</div>;
}
export default function FocusProducts({store,onPick,fallback,disabled}:{store:string;onPick:(product:FocusProduct)=>void;fallback:ReactNode;disabled:boolean}){
 const db=useMemo(()=>createClient(),[]); const [groups,setGroups]=useState<Group[]>([]);
 useEffect(()=>{
  let live=true, seq=0;let timeout:ReturnType<typeof setInterval>|undefined;
  async function load(){const token=++seq;try{
    const {data,error}=await db.rpc("wms_pos_focus_v1",{op:"display",p:{store}});
    if(!live||token!==seq)return;
    if(error||!Array.isArray(data)){setGroups([]);return;}
    setGroups(data.filter(g=>g&&typeof g.title==="string"&&Array.isArray(g.products)).map(g=>({title:g.title,products:g.products.filter(validProduct)})).filter(g=>g.products.length));
  }catch{if(live&&token===seq)setGroups([]);}}
  void load();timeout=setInterval(()=>void load(),30000);window.addEventListener("focus",load);
  return()=>{live=false;seq++;if(timeout)clearInterval(timeout);window.removeEventListener("focus",load);};
 },[db,store]);
 if(!groups.length)return <>{fallback}</>;
 return <div className="fp-panel" aria-label="Produk Fokus">
  <div className="fp-heading"><div><h3><Sparkles size={18} aria-hidden="true"/> Produk Fokus</h3><p>Rekomendasi penawaran hari ini</p></div><small>{groups.reduce((n,g)=>n+g.products.length,0)} produk</small></div>
  <div className="fp-groups">{groups.map(g=><div className="fp-group" key={g.title}><div className="fp-group-head"><strong>{g.title}</strong><small>{g.products.length} produk</small></div>
   <div className="fp-grid">{g.products.map(p=>{const path=photoPath(p.image);const url=path?db.storage.from("product-images").getPublicUrl(path).data.publicUrl:"";
     return <div className="fp-card" key={p.id}><Cover key={url} url={url} name={p.name}/><div className="fp-detail"><strong>{p.name}</strong><small>{p.qty.toLocaleString("id-ID")} pcs di Store</small><b>{money(p.min_price)}{p.max_price!==p.min_price?" – "+money(p.max_price):""}</b><button type="button" className="light" disabled={disabled} onClick={()=>onPick(p)}>Lihat varian <ChevronRight size={14} aria-hidden="true"/></button></div></div>;
   })}</div></div>)}</div>
 </div>;
}
