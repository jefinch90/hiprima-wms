"use client";
import {ActionLabel} from "./ActionLabel";
import {useEffect,useRef,useState} from "react";

export function validCameraCode(value:string){
 return /^[A-Za-z0-9][A-Za-z0-9._ -]{0,79}$/.test(value.trim());
}
type CameraCapabilities=MediaTrackCapabilities & {focusMode?:string[];torch?:boolean;zoom?:{min:number;max:number;step?:number}};
type CameraConstraint=MediaTrackConstraintSet & {focusMode?:string;torch?:boolean;zoom?:number};
type Props={onScan:(value:string)=>void;onClose:()=>void};
export default function CameraScanner({onScan,onClose}:Props){
 const dialog=useRef<HTMLDialogElement>(null),video=useRef<HTMLVideoElement>(null);
 const callbacks=useRef({onScan,onClose});callbacks.current={onScan,onClose};
 const [message,setMessage]=useState("Menyiapkan kamera…");
 const cameraTrack=useRef<MediaStreamTrack|null>(null);
 const [torchAvailable,setTorchAvailable]=useState(false),[torchOn,setTorchOn]=useState(false);
 const [zoomLevels,setZoomLevels]=useState<number[]>([]),[zoomIndex,setZoomIndex]=useState(0);
 const [adjusting,setAdjusting]=useState(false);
 const adjust=async(change:CameraConstraint,onSuccess:()=>void)=>{
   if(!cameraTrack.current||adjusting)return;
   const track=cameraTrack.current;
   setAdjusting(true);
   try{await track.applyConstraints({advanced:[change]});if(track.readyState!=="ended")onSuccess();}
   catch{if(track.readyState!=="ended")setMessage("Pengaturan kamera ini tidak didukung. Coba atur jarak dan cahaya.");}
   finally{setAdjusting(false);}
 };
 useEffect(()=>{
   let cancelled=false,done=false;
   let stream:MediaStream|undefined,controls:{stop:()=>void|Promise<void>}|undefined;
   const stop=()=>{
     cancelled=true;cameraTrack.current=null;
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
       const [{BrowserMultiFormatReader},{DecodeHintType}]=await Promise.all([import("@zxing/browser"),import("@zxing/library")]);
       if(cancelled)return;
       stream=await navigator.mediaDevices.getUserMedia({audio:false,video:{facingMode:{ideal:"environment"},width:{ideal:1920},height:{ideal:1080},frameRate:{ideal:24,max:30}}});
       if(cancelled){stream.getTracks().forEach(t=>t.stop());return;}
       if(!video.current){stop();return;}
       const track=stream.getVideoTracks()[0];cameraTrack.current=track??null;
       if(track){
         try{
           const caps=track.getCapabilities?.() as CameraCapabilities|undefined;
           if(caps?.focusMode?.includes("continuous")){
             try{await track.applyConstraints({advanced:[{focusMode:"continuous"} as CameraConstraint]});}catch{/* Device default focus remains available. */}
           }
           if(cancelled)return;
           setTorchAvailable(caps?.torch===true);
           if(caps?.zoom&&Number.isFinite(caps.zoom.min)&&Number.isFinite(caps.zoom.max)){
             const base=Math.max(caps.zoom.min,Math.min(caps.zoom.max,1));
             const next=Math.min(caps.zoom.max,base*2);
             if(next>base*1.15)setZoomLevels([base,next]);
           }
         }catch{/* Unsupported capabilities never block scanning. */}
       }
       if(cancelled)return;
       const hints=new Map([[DecodeHintType.TRY_HARDER,true]]);
       const reader=new BrowserMultiFormatReader(hints,{delayBetweenScanAttempts:220,delayBetweenScanSuccess:600});
       setMessage("Penuhi bingkai dengan garis barcode, lalu tahan HP sampai fokus.");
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
  <div className="posCameraHeader"><b>Scan barcode produk</b><button type="button" className="light" onClick={onClose}><ActionLabel icon="x">Tutup kamera</ActionLabel></button></div>
  <div className="posCameraVideo"><video ref={video} autoPlay muted playsInline aria-label="Pratinjau kamera belakang"/><span className="posCameraFrame" aria-hidden="true"/></div>
  {(torchAvailable||zoomLevels.length>1)&&<div className="posCameraTools">
   {torchAvailable&&<button type="button" disabled={adjusting} onClick={()=>void adjust({torch:!torchOn},()=>setTorchOn(v=>!v))} aria-pressed={torchOn}><ActionLabel icon="torch">{torchOn?"Matikan lampu":"Nyalakan lampu"}</ActionLabel></button>}
   {zoomLevels.length>1&&<button type="button" disabled={adjusting} onClick={()=>void adjust({zoom:zoomLevels[1-zoomIndex]},()=>setZoomIndex(v=>1-v))}><ActionLabel icon={zoomIndex?"unzoom":"zoom"}>{zoomIndex?"Zoom normal":"Perbesar barcode"}</ActionLabel></button>}
  </div>}
  <p role="status">{message}</p><small>Kamera hanya digunakan untuk membaca kode. Tidak ada foto atau video yang diunggah.</small>
 </dialog>;
}
