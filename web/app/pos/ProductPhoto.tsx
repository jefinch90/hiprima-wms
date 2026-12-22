"use client";
import {useRef,useState} from "react";
import {WmsActionIcon} from "@/components/wms/SearchControls";

type PhotoProduct={image_path?:string|null;color_image_paths?:unknown};
export type PhotoRow={id:string;color?:string|null;products:PhotoProduct|PhotoProduct[]|null};
export type Photo={src:string;cover?:string;reference:boolean};
export function SearchPhoto({photo,label}:{photo?:Photo;label:string}){
 const [failed,setFailed]=useState(0);
 const dialog=useRef<HTMLDialogElement>(null);
 const src=failed===0?photo?.src:failed===1?photo?.cover:undefined;
 const reference=Boolean(src&&(photo?.reference||failed===1));
 const photoLabel=reference?"Foto referensi · bukan warna varian":"Foto varian";
 const fail=()=>setFailed(v=>Math.max(v,failed+1));
 return <div className="photoTile">
   {src?<button type="button" className="thumb photoZoomTrigger" aria-label={"Perbesar foto "+label} aria-haspopup="dialog" onClick={()=>dialog.current?.showModal()}>
      <img key={src} src={src} alt="" loading="lazy" onError={fail}/><span className="photoZoomMark" aria-hidden="true">＋</span>
   </button>:<span className="thumb" aria-label="Foto belum tersedia">◇</span>}
   {reference&&<small className="photoReference">Foto referensi · bukan warna varian</small>}
   {src&&<dialog ref={dialog} className="posPhotoPreview" aria-label={"Foto "+label} onClick={e=>{if(e.target===e.currentTarget)dialog.current?.close();}}>
      <div className="posPhotoContent">
       <div className="row"><b>{label}</b><button type="button" className="light" autoFocus onClick={()=>dialog.current?.close()}><WmsActionIcon name="close"/>Tutup</button></div>
       <small>{photoLabel}</small>
       <img key={src} src={src} alt={photoLabel+" "+label} loading="lazy" onError={fail}/>
      </div>
   </dialog>}
 </div>;
}
export function photoColorKey(raw:unknown){
 if(typeof raw!=="string"||!/^[a-z0-9 _-]+$/i.test(raw.trim()))return "";
 return raw.trim().toLowerCase().replace(/[ _-]+/g,"");
}
export function photoPath(raw:unknown){
 if(typeof raw!=="string")return "";
 const p=raw.trim();
 return p&&p.length<300&&!p.startsWith("/")&&!p.includes(":")&&!p.includes("\\")&&!p.split("/").some(v=>v===".."||v==="."||!v)?p:"";
}
