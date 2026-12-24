"use client";
import {ActionLabel} from "./ActionLabel";
import {useEffect,useRef,useState} from "react";
export function validCameraCode(value:string){return /^[A-Za-z0-9][A-Za-z0-9._ /-]{0,79}$/.test(value.trim());}
type Caps=MediaTrackCapabilities & {focusMode?:string[];torch?:boolean;zoom?:{min:number;max:number;step?:number}};
type Constraint=MediaTrackConstraintSet & {focusMode?:string;torch?:boolean;zoom?:number};
type Settings=MediaTrackSettings & {zoom?:number;torch?:boolean};
type Props={onScan:(value:string)=>void;onClose:()=>void};
export default function CameraScanner(props:Props){
 const [native,setNative]=useState(()=>typeof document!=="undefined"&&document.documentElement.getAttribute("data-hiprima-native-scan")==="ready");
 return native?<NativeCameraRequest {...props} onFallback={()=>setNative(false)}/>:<WebCameraScanner {...props}/>;
}
function NativeCameraRequest({onScan,onClose,onFallback}:Props&{onFallback:()=>void}){
 const dialog=useRef<HTMLDialogElement>(null),callbacks=useRef({onScan,onClose,onFallback});callbacks.current={onScan,onClose,onFallback};
 const [state,setState]=useState<"waiting"|"started"|"unavailable">("waiting");
 useEffect(()=>{
   let active=true;const id=crypto.randomUUID();
   if(typeof dialog.current?.showModal==="function")dialog.current.showModal();else dialog.current?.setAttribute("open","");
   const timer=window.setTimeout(()=>{if(active)setState("unavailable");},3000);
   function result(e:Event){
     const detail=(e as CustomEvent).detail;if(!active||detail?.id!==id)return;
     if(detail.status==="started"){window.clearTimeout(timer);setState("started");return;}
     if(detail.status==="unavailable"){window.clearTimeout(timer);setState("unavailable");return;}
     if(!["ok","fallback","cancel"].includes(detail.status))return;
     active=false;window.clearTimeout(timer);
     if(detail.status==="ok"&&typeof detail.code==="string"&&validCameraCode(detail.code))callbacks.current.onScan(detail.code.trim());
     else if(detail.status==="fallback")callbacks.current.onFallback();
     else callbacks.current.onClose();
   }
   document.addEventListener("hiprima:native-scan-result",result);
   // Defer until the first effect survives the mount; StrictMode cleanup never starts an extra camera.
   const launch=window.setTimeout(()=>{if(active)document.dispatchEvent(new CustomEvent("hiprima:native-scan-request",{detail:{id}}));},0);
   return()=>{active=false;window.clearTimeout(timer);window.clearTimeout(launch);document.removeEventListener("hiprima:native-scan-result",result);document.dispatchEvent(new CustomEvent("hiprima:native-scan-cancel",{detail:{id}}));};
 },[]);
 return <dialog ref={dialog} className="posCameraDialog" aria-label="Scan barcode produk" onCancel={e=>{e.preventDefault();onClose();}}>
  <div className="posCameraHeader"><b>Scan barcode produk</b><button type="button" className="light" onClick={onClose}><ActionLabel icon="x">Tutup kamera</ActionLabel></button></div>
  <p role="status">{state==="unavailable"?"Kamera native belum siap. Buka ulang aplikasi atau gunakan kamera web.":state==="started"?"Kamera Android terbuka. Posisikan barcode di bingkai.":"Membuka kamera Android…"}</p>
  {state!=="started"&&<div className="posCameraTools"><button type="button" onClick={onFallback}>Gunakan kamera web</button></div>}
 </dialog>;
}
function WebCameraScanner({onScan,onClose}:Props){
 const dialog=useRef<HTMLDialogElement>(null),video=useRef<HTMLVideoElement>(null),frame=useRef<HTMLDivElement>(null);
 const callbacks=useRef({onScan,onClose});callbacks.current={onScan,onClose};
 const trackRef=useRef<MediaStreamTrack|null>(null),zoomRef=useRef<{base:number;next:number}|null>(null);
 const softRef=useRef(1),adjustingRef=useRef(false);
 const [message,setMessage]=useState("Menyiapkan kamera…");
 const [ready,setReady]=useState(false),[torchAvailable,setTorchAvailable]=useState(false),[torchOn,setTorchOn]=useState(false);
 const [zoomed,setZoomed]=useState(false),[soft,setSoft]=useState(1),[adjusting,setAdjusting]=useState(false);
 async function adjust(kind:"torch"|"zoom"){
   const track=trackRef.current;if(!track||adjustingRef.current||track.readyState==="ended")return;
   adjustingRef.current=true;setAdjusting(true);
   try{
     if(kind==="torch"){
       try{await track.applyConstraints({advanced:[{torch:!torchOn} as Constraint]});
         const reported=(track.getSettings?.() as Settings|undefined)?.torch;
         if(typeof reported==="boolean"&&reported===torchOn)throw Error();
         if(trackRef.current===track)setTorchOn(!torchOn);
       }catch{if(trackRef.current===track){setTorchAvailable(false);setMessage("Lampu tidak tersedia. Gunakan pencahayaan ruangan.");}}
     }else{
       const next=!zoomed;let scale=next?2:1;
       const levels=zoomRef.current;
       if(levels){
         try{
           const target=next?levels.next:levels.base;
           await track.applyConstraints({advanced:[{zoom:target} as Constraint]});
           const actual=(track.getSettings?.() as Settings|undefined)?.zoom;
           if(typeof actual==="number"&&Math.abs(actual-target)<Math.max(.15,target*.1))scale=1;
           else if(next){try{await track.applyConstraints({advanced:[{zoom:levels.base} as Constraint]});}catch{/* Device may retain its own zoom. */}}
         }catch{/* Use a centered digital crop when hardware zoom is unavailable. */}
       }
       if(trackRef.current===track){softRef.current=scale;setSoft(scale);setZoomed(next);}
     }
   }finally{adjustingRef.current=false;setAdjusting(false);}
 }
 useEffect(()=>{
   let cancelled=false,done=false,timer:number|undefined,stream:MediaStream|undefined;
   const stop=()=>{cancelled=true;trackRef.current=null;if(timer!==undefined)window.clearTimeout(timer);stream?.getTracks().forEach(t=>t.stop());if(video.current)video.current.srcObject=null;};
   const hidden=()=>{if(document.hidden){stop();callbacks.current.onClose();}};
   if(typeof dialog.current?.showModal==="function")dialog.current.showModal();else dialog.current?.setAttribute("open","");
   document.addEventListener("visibilitychange",hidden);window.addEventListener("pagehide",stop);
   void (async()=>{
     try{
       if(!navigator.mediaDevices?.getUserMedia||!window.isSecureContext)throw Error("UNSUPPORTED");
       const [{BrowserMultiFormatReader},{DecodeHintType}]=await Promise.all([import("@zxing/browser"),import("@zxing/library")]);if(cancelled)return;
       stream=await navigator.mediaDevices.getUserMedia({audio:false,video:{facingMode:{ideal:"environment"},width:{ideal:1920},height:{ideal:1080},frameRate:{ideal:24,max:30}}});
       if(cancelled){stream.getTracks().forEach(t=>t.stop());return;}
       const v=video.current;if(!v){stop();return;}
       const track=stream.getVideoTracks()[0];trackRef.current=track??null;
       if(track){
         try{
           const caps=track.getCapabilities?.() as Caps|undefined;
           if(caps?.focusMode?.includes("continuous"))try{await track.applyConstraints({advanced:[{focusMode:"continuous"} as Constraint]});}catch{}
           if(cancelled)return;setTorchAvailable(caps?.torch===true);
           if(caps?.zoom&&Number.isFinite(caps.zoom.min)&&Number.isFinite(caps.zoom.max)){
             const actual=(track.getSettings?.() as Settings|undefined)?.zoom;
             const base=Math.max(caps.zoom.min,Math.min(caps.zoom.max,typeof actual==="number"&&Number.isFinite(actual)?actual:1));
             const next=Math.min(caps.zoom.max,base*2);if(next>base*1.15)zoomRef.current={base,next};
           }
         }catch{/* Missing capabilities never block scanning. */}
       }
       if(cancelled)return;
       v.srcObject=stream;await v.play();if(cancelled)return;
       const canvas=document.createElement("canvas"),ctx=canvas.getContext("2d",{willReadFrequently:true});
       if(!ctx)throw Error("UNSUPPORTED");
       const reader=new BrowserMultiFormatReader(new Map([[DecodeHintType.TRY_HARDER,true]]));
       setReady(true);setMessage("Penuhi bingkai dengan garis barcode, lalu tahan HP sampai fokus.");
       const tick=()=>{
         if(cancelled||done)return;
         if(!adjustingRef.current&&v.readyState>=2&&v.videoWidth>0&&v.videoHeight>0&&frame.current){
           try{
             // Decode exactly the visible camera area; never auto-add codes cropped outside the preview.
             const box=frame.current.getBoundingClientRect(),w=v.videoWidth,h=v.videoHeight;
             const scale=Math.min(box.width/w,box.height/h)*softRef.current;
             if(scale>0){
               const cw=Math.max(1,Math.min(w,Math.floor(box.width/scale))),ch=Math.max(1,Math.min(h,Math.floor(box.height/scale)));
               if(canvas.width!==cw||canvas.height!==ch){canvas.width=cw;canvas.height=ch;}
               ctx.drawImage(v,(w-cw)/2,(h-ch)/2,cw,ch,0,0,cw,ch);
               const code=reader.decodeFromCanvas(canvas).getText().trim();
               if(!validCameraCode(code)){setMessage("Kode tidak sesuai format SKU/barcode. Scan label produk WMS.");}
               else{done=true;stop();callbacks.current.onScan(code);return;}
             }
           }catch{/* Frames without a readable barcode are normal. */}
         }
         timer=window.setTimeout(tick,220);
       };tick();
     }catch(e){
       if(cancelled)return;stop();
       const name=e instanceof Error?e.name:"",unsupported=e instanceof Error&&e.message==="UNSUPPORTED";
       setMessage(unsupported?"Kamera tidak didukung di browser ini. Gunakan scanner atau ketik SKU.":name==="NotAllowedError"?"Izin kamera ditolak. Gunakan scanner atau ketik SKU.":name==="NotFoundError"?"Kamera tidak ditemukan. Gunakan scanner atau ketik SKU.":"Kamera belum bisa digunakan. Tutup lalu coba kembali, atau gunakan scanner.");
     }
   })();
   return()=>{stop();document.removeEventListener("visibilitychange",hidden);window.removeEventListener("pagehide",stop);};
 },[]);
 return <dialog ref={dialog} className="posCameraDialog" aria-label="Scan barcode produk" onCancel={e=>{e.preventDefault();onClose();}}>
  <div className="posCameraHeader"><b>Scan barcode produk</b><button type="button" className="light" onClick={onClose}><ActionLabel icon="x">Tutup kamera</ActionLabel></button></div>
  <div className="posCameraVideo" ref={frame}><video ref={video} style={{transform:"scale("+soft+")"}} autoPlay muted playsInline aria-label="Pratinjau kamera belakang"/><span className="posCameraFrame" aria-hidden="true"/></div>
  <div className="posCameraTools">
   <button type="button" disabled={!ready||!torchAvailable||adjusting} onClick={()=>void adjust("torch")} aria-pressed={torchOn}><ActionLabel icon="torch">{!ready||torchAvailable?(torchOn?"Matikan lampu":"Nyalakan lampu"):"Lampu tidak tersedia"}</ActionLabel></button>
   <button type="button" disabled={!ready||adjusting} onClick={()=>void adjust("zoom")} aria-pressed={zoomed}><ActionLabel icon={zoomed?"unzoom":"zoom"}>{zoomed?"Zoom normal":"Perbesar barcode"}</ActionLabel></button>
  </div>
  <p role="status">{message}{soft>1&&" · Zoom tampilan 2×; atur jarak jika belum terbaca."}</p><small>Kamera hanya membaca kode. Foto/video tidak diunggah.</small>
 </dialog>;
}
