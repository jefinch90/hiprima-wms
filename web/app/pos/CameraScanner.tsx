"use client";
import {useEffect,useRef,useState} from "react";

export function validCameraCode(value:string){
 return /^[A-Za-z0-9][A-Za-z0-9._ -]{0,79}$/.test(value.trim());
}
type Props={onScan:(value:string)=>void;onClose:()=>void};
export default function CameraScanner({onScan,onClose}:Props){
 const dialog=useRef<HTMLDialogElement>(null),video=useRef<HTMLVideoElement>(null);
 const callbacks=useRef({onScan,onClose});callbacks.current={onScan,onClose};
 const [message,setMessage]=useState("Menyiapkan kamera…");
 useEffect(()=>{
   let cancelled=false,done=false;
   let stream:MediaStream|undefined,controls:{stop:()=>void|Promise<void>}|undefined;
   const stop=()=>{
     cancelled=true;
     try{void Promise.resolve(controls?.stop()).catch(()=>{});}catch{/* Always stop owned tracks below. */}
     stream?.getTracks().forEach(t=>t.stop());
     if(video.current)video.current.srcObject=null;
   };
   const hidden=()=>{if(document.hidden){stop();callbacks.current.onClose();}};
   if(typeof dialog.current?.showModal==="function")dialog.current.showModal();else dialog.current?.setAttribute("open","");
   document.addEventListener("visibilitychange",hidden);
   window.addEventListener("pagehide",stop);
   void (async()=>{
     try{
       if(!navigator.mediaDevices?.getUserMedia||!window.isSecureContext)throw Error("UNSUPPORTED");
       const {BrowserMultiFormatReader}=await import("@zxing/browser");
       if(cancelled)return;
       stream=await navigator.mediaDevices.getUserMedia({audio:false,video:{facingMode:{ideal:"environment"},width:{ideal:1280},height:{ideal:720}}});
       if(cancelled){stream.getTracks().forEach(t=>t.stop());return;}
       if(!video.current){stop();return;}
       const reader=new BrowserMultiFormatReader(undefined,{delayBetweenScanAttempts:120,delayBetweenScanSuccess:600});
       setMessage("Arahkan barcode produk ke dalam bingkai.");
       controls=await reader.decodeFromStream(stream,video.current,(result,_error,active)=>{
         if(cancelled||done||!result)return;
         const code=result.getText().trim();
         if(!validCameraCode(code)){setMessage("Kode tidak sesuai format SKU/barcode. Scan label produk WMS.");return;}
         done=true;
         try{void Promise.resolve(active.stop()).catch(()=>{});}catch{/* Track cleanup still runs. */}
         stop();
         callbacks.current.onScan(code);
       });
       if(cancelled){try{void Promise.resolve(controls.stop()).catch(()=>{});}catch{}stream.getTracks().forEach(t=>t.stop());}
     }catch(e){
       if(cancelled)return;
       stop();
       const name=e instanceof Error?e.name:"";
       const unsupported=e instanceof Error&&e.message==="UNSUPPORTED";
       setMessage(unsupported?"Kamera tidak didukung di browser ini. Gunakan scanner atau ketik SKU.":name==="NotAllowedError"?"Izin kamera ditolak. Gunakan scanner atau ketik SKU.":name==="NotFoundError"?"Kamera tidak ditemukan. Gunakan scanner atau ketik SKU.":"Kamera belum bisa digunakan. Tutup lalu coba kembali, atau gunakan scanner.");
     }
   })();
   return()=>{stop();document.removeEventListener("visibilitychange",hidden);window.removeEventListener("pagehide",stop);};
 },[]);
 return <dialog ref={dialog} className="posCameraDialog" aria-label="Scan barcode produk" onCancel={e=>{e.preventDefault();onClose();}}>
  <div className="posCameraHeader"><b>Scan barcode produk</b><button type="button" className="light" onClick={onClose}>Tutup kamera</button></div>
  <div className="posCameraVideo"><video ref={video} autoPlay muted playsInline aria-label="Pratinjau kamera belakang"/><span className="posCameraFrame" aria-hidden="true"/></div>
  <p role="status">{message}</p><small>Kamera hanya digunakan untuk membaca kode. Tidak ada foto atau video yang diunggah.</small>
 </dialog>;
}
