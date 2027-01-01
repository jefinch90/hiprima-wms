"use client";
import {sameSkuCode} from "@/utils/sku-search";

import {useEffect,useMemo,useRef,useState} from "react";
import Clearance from "./Clearance";
import {Camera, ScanLine, ShoppingBag} from "lucide-react";
import {CashierHeader,CashierSteps,WelcomeReminder} from "./CashierChrome";
import {SearchPhoto,photoColorKey,photoPath,type Photo,type PhotoRow} from "./ProductPhoto";
import QuickStockView from "../quick-stock/QuickStockView";
import Sidebar from "@/components/Sidebar";
import {createClient} from "@/utils/supabase/client";
import {Operations,type Desk,type Ticket} from "./Operations";
import {available,isDisplayRack,pickRack,pickAutoAddRack,validateDisplay,variantGroups} from "./rack-priority";
import FocusProducts,{type FocusProduct} from "./FocusProducts";
import CameraScanner,{validCameraCode} from "./CameraScanner";
import {ActionLabel,paymentIcon} from "./ActionLabel";
import "./pos.css";
import {WmsSearchField} from "@/components/wms/SearchControls";


type Row={variant:string;location:string;sku:string;barcode:string|null;product:string;color:string;size:string;source:string;rack:string;qty:number;price:number;qc?:string;impf_alias?:boolean};
type Line=Row&{count:number};
type Access=Desk&{pos3?:boolean;pos3_review?:boolean;sc_correction?:boolean;promo_live?:boolean;staff_payments?:boolean;store:string;sales:boolean;crm:boolean;loyalty:boolean;loyalty_v2?:boolean;minimum_redeem?:number|null;earn_step:number|null;redeem_value:number|null};
// Persist only a safe menu name for this browser tab, account, warehouse and mode.
// Never persist a payment review, receipt preview, form, or approval checkbox.
const panelKey=(id:string,desk:Desk)=>"pos-menu-v1:"+id+(desk.correction_only?":supervisor":":store");
function canResumePanel(name:string,desk:Desk){
 if(desk.correction_only)return name==="Lainnya"||name==="Persetujuan";
 if(name==="Laporan penjualan"||name==="Pembatalan tertunda")return desk.supervisor;
 return ["Lainnya","Riwayat","Persetujuan","Shift","Struk"].includes(name);
}
function readPanel(id:string,desk:Desk){
 try{const saved=sessionStorage.getItem(panelKey(id,desk))??"";return canResumePanel(saved,desk)?saved:"";}catch{return "";}
}
type CancelRow={request_id:string;method:string;edc:string|null;amount:number;reason:string;cashier:string;submitted_at:string};
type Customer={id:string;name:string;balance:number|null};
type Choice="best"|"none"|{id:string;rev:number};
type Option={id:string;rev:number;title:string;saving:number;manual_only?:boolean;scope:"sku"|"receipt"};
type Allocation={variant:string;location:string;discount:number;net:number};
type Order={choice?:Choice;promo?:object;shift:string|null;payment_source?:"staff"|"staff_confirmed";edc_bank?:"BCA"|"BNI";redeem:number;earn_step:number|null;redeem_value:number|null;request:string;store:string;lines:{variant:string;location:string;qty:number;price:number}[];total:number;method:string;paid:number;confirmed:boolean;evidence:string|null;customer:string|null};
const money=(n:number)=>"Rp"+n.toLocaleString("id-ID");
const key=(r:Row)=>r.variant+":"+r.location;
function stockText(qty:number,inCart:number){
 if(qty===0)return inCart?"Stok rak habis · periksa keranjang":"Stok rak habis";
 if(inCart>qty)return "Stok kurang · "+qty+" pcs di rak";
 if(inCart===qty)return inCart+" pcs di keranjang · tidak bisa tambah lagi";
 return (inCart?inCart+" pcs di keranjang · ":"")+"Bisa tambah "+(qty-inCart)+" pcs";
}
const displayRackNames:Record<string,string>={
 "D1-DINDING":"Dinding","D1-RAK-HITAM":"Rak Hitam",
 "D1-P01":"Patung 1","D1-P02":"Patung 2","D1-P03":"Patung 3","D1-P04":"Patung 4","D1-P05":"Patung 5"
};
const storeRackPattern=/^S2-R[0-9]{2}-[A-Z]$/i;
function source(r:Row,regular=true){
 const code=r.rack?.trim(),name=r.source?.trim();
 if(!code)return name||"Rak belum diketahui";
 if(!regular)return [name?.toLowerCase()!==code.toLowerCase()?name:null,"Rak "+code].filter(Boolean).join(" · ");
 if(r.qc==='DEFECT')return 'IMPF · Display Lt. 1 · '+code.toUpperCase();
 if(isDisplayRack(r))return "Display Lt. 1 · "+(displayRackNames[code.toUpperCase()]??code.toUpperCase());
 const standard=name?.split(" / ",1)[0];
 if(standard&&storeRackPattern.test(standard))return "Gudang Lt. 2 · "+standard.toUpperCase();
 return name&&name.toLowerCase()!==code.toLowerCase()?name:"Rak "+code;
}
const details=(r:Row)=>[r.color,r.size,r.sku,r.qc==='DEFECT'&&r.location==='a261d834-b7bb-4a9e-9ed9-181a649b987a'?'IMPF':null].filter(Boolean).join(" · ");
const methods=["Tunai","QRIS","Debit","Kredit","Transfer"];
const banks=["BCA","BNI"] as const;
const digits=(s:string)=>s.replace(/\D/g,"");
const rupiah=(v:string)=>v?money(Number(v)):"";
function caretAfter(value:string,n:number){
 if(!value)return 0;
 let i=2;
 while(i<value.length&&n>0){if(value[i]!==".")n--;i++;}
 return i;
}

function cashOptions(due:number){
 return [...new Set([10000,50000,100000].map(step=>(Math.floor(due/step)+1)*step))]
   .filter(n=>Number.isSafeInteger(n)&&n>due).slice(0,3);
}
export default function Store(){
 const db=useMemo(()=>createClient(),[]);
 const [eventId,setEventId]=useState("");
 const [supervisionOnly,setSupervisionOnly]=useState(false),[settingsHold,setSettingsHold]=useState("");
 const [access,setAccess]=useState<Access>(),[identity,setIdentity]=useState("");
 const [error,setError]=useState(""),[busy,setBusy]=useState(false),lock=useRef(false);
 const [query,setQuery]=useState(""),[items,setItems]=useState<Row[]>([]),[searched,setSearched]=useState(false);
 const [cart,setCart]=useState<Line[]>([]),[pending,setPending]=useState<Order|null>(null);
 const [customer,setCustomer]=useState<Customer|null>(null),[phone,setPhone]=useState(""),[name,setName]=useState("");
 const [guest,setGuest]=useState(false),[crmOpen,setCrmOpen]=useState(false);
 const [birthday,setBirthday]=useState(""),[consent,setConsent]=useState(false),[adding,setAdding]=useState(false);
 const [method,setMethod]=useState("Tunai"),[cash,setCash]=useState(""),[edc,setEdc]=useState<""|"BCA"|"BNI">(""),[confirmed,setConfirmed]=useState(false);
 const [armed,setArmed]=useState<Order|null>(null);
 const [journal,setJournal]=useState(false);
 const [canRetryPending,setCanRetryPending]=useState(false);
 const [prepared,setPrepared]=useState<{key:string;request:string;until:number}>();
 const [prepIssue,setPrepIssue]=useState("");
 const [safeRuntime,setSafeRuntime]=useState(false);
 useEffect(()=>{try{const key="hiprima-pos-capability:"+crypto.randomUUID();localStorage.setItem(key,"1");sessionStorage.setItem(key,"1");const ok=localStorage.getItem(key)==="1"&&sessionStorage.getItem(key)==="1"&&typeof navigator.locks?.request==="function";localStorage.removeItem(key);sessionStorage.removeItem(key);setSafeRuntime(ok);}catch{setSafeRuntime(false);}},[]);
 const [receipt,setReceipt]=useState("");
 const [completed,setCompleted]=useState<{owner:string;ticket:Ticket}>();
 const lastTicket=completed?.owner===identity?completed?.ticket:undefined;
 const [redemption,setRedemption]=useState(""),[optIn,setOptIn]=useState(false);
 const loyaltyVisible=!eventId&&!!(access?.loyalty||access?.loyalty_v2);
 const member=loyaltyVisible&&customer?.balance!=null;
 const [holdInfo,setHoldInfo]=useState<{request:string;total:number;status?:string|null}>();
 const [holdReason,setHoldReason]=useState("");
 const gross=cart.reduce((s,x)=>s+x.price*x.count,0);
 const redeem=member?Number(redemption):0;
 const eligibleGross=cart.filter(x=>x.qc!=='DEFECT').reduce((s,x)=>s+x.price*x.count,0);
 const limit=member?Math.min(customer?.balance??0,Math.floor(eligibleGross/(access?.redeem_value||Infinity))):0;
 const invalidPoints=!Number.isSafeInteger(redeem)||redeem<0||redeem>limit
  || (redeem>0&&redeem<(access?.minimum_redeem??1));
 const discount=invalidPoints?0:redeem*(access?.redeem_value??0);
 function invalidCash(){
   setCash("");setConfirmed(false);setCashError("Gunakan rupiah bulat tanpa tanda atau desimal, maksimal "+money(Number.MAX_SAFE_INTEGER)+".");
 }
 function editCash(el:HTMLInputElement,insert:string,remove=""){
   const display=rupiah(cash);
   let a=digits(display.slice(0,el.selectionStart??display.length)).length;
   let b=digits(display.slice(0,el.selectionEnd??display.length)).length;
   if(a===b&&remove==="Backspace")a=Math.max(0,a-1);
   if(a===b&&remove==="Delete")b++;
   const raw=cash.slice(0,a)+insert+cash.slice(b);
   if(!/^\d*$/.test(raw)||!Number.isSafeInteger(Number(raw)))return invalidCash();
   const next=raw.replace(/^0+(?=\d)/,"");
   setCash(next);setCashError("");setConfirmed(false);
   const pos=caretAfter(rupiah(next),a+insert.length-(raw.length-next.length));
   requestAnimationFrame(()=>{if(document.activeElement===el)el.setSelectionRange(pos,pos);});
 }
 const [panel,setPanel]=useState("");
 const [quickStock,setQuickStock]=useState(false);
 const resumeCancel=useRef(false);
 const [cancelForm,setCancelForm]=useState(false),[cancelReason,setCancelReason]=useState("");
 const [cancelWaiting,setCancelWaiting]=useState(false),[cancelRequest,setCancelRequest]=useState("");
 const [cancelRows,setCancelRows]=useState<CancelRow[]>([]),[cancelTarget,setCancelTarget]=useState<CancelRow>();
 const [decisionNote,setDecisionNote]=useState(""),[noPayment,setNoPayment]=useState(false);
 const [cancelLoaded,setCancelLoaded]=useState(false);
 function showPanel(name:string){
   setPanel(name);
   if(identity&&access&&!eventId){
     try{const k=panelKey(identity,access);if(canResumePanel(name,access))sessionStorage.setItem(k,name);else sessionStorage.removeItem(k);}catch{/* Storage unavailable: navigation remains functional. */}
   }
   window.scrollTo(0,0);
   if(!name&&step===0)refocus.current=true;
 }
 const [reselect,requireChoice]=useState(false);
 const [choice,choose]=useState<Choice>("none");
 const [retry,reload]=useState(0);
 const [hppBlock,setHppBlock]=useState("");
 const [reviewed,accept]=useState("");
 const [trial,setTrial]=useState<{options:Option[];invalid:boolean;allocation:Allocation[];scope:Option["scope"]|null;key:string;saving:number;title:string;expires:number;stamp:object}|null>(null);
 const [step,setStep]=useState(0),[removed,setRemoved]=useState<Line>(),[blocked,setBlocked]=useState(false);
 const frozen=busy||!!pending||!!armed||blocked;
 const live=access?.promo_live===true&&access.sales===true;
 const canSimulate=!eventId&&(access?.sales===false||live)&&access.loyalty===false&&!!identity&&!pending&&!armed&&!blocked&&
   (!discount||access?.loyalty_v2===true)&&!!cart.length&&cart.every(x=>x.count<=x.qty)&&Number.isSafeInteger(gross);
 const requestKey=canSimulate?JSON.stringify({identity,live,choice,retry,store:access?.store,lines:cart.map(({variant,location,count,price})=>({variant,location,qty:count,price}))}):"";
 useEffect(()=>{
   let stopped=false,timer:number,refreshTimer:number;
   setTrial(null);
   if(!requestKey)return;
   async function refreshQuote(){
     const start=performance.now();
     let delay=15000;
     try{
       const {store,lines,choice:requested}=JSON.parse(requestKey);
       const {data,error}=await db.rpc("wms_pos_promo_pilot",{op:"quote",p:{store,lines,choice:requested}});
       if(stopped)return;
       setHppBlock(error?.message==="POS_PROMO_HPP"?requestKey:"");
       if(error||data?.gross!==gross||!Number.isSafeInteger(data.saving)||data.saving<0||data.saving>gross||!(data.ttl>0))throw Error();
       const expires=start+Math.min(30,data.ttl)*1000;
       if(!Array.isArray(data.options)||!Array.isArray(data.allocation)||typeof data.invalid!=="boolean"||
          expires<=performance.now()||(!data.invalid&&typeof requested==="object"&&(data.id!==requested.id||data.rev!==requested.rev))||
          (requested==="none"&&(data.mode!=="none"||data.saving!==0||data.id!==null||data.invalid)))throw Error();
       const {gross:base,saving,title,id,rev,scope,mode,allocation,options,invalid}=data;
       const stamp={gross:base,saving,title,id,rev,scope,mode,allocation};
       if(invalid)requireChoice(true);
       setTrial({stamp,key:requestKey,title:title||"",saving,expires,scope,allocation,options,invalid});
       delay=Math.max(50,expires-performance.now()-500);
       clearTimeout(timer);timer=window.setTimeout(()=>{if(!stopped)setTrial(prev=>prev?.expires===expires?null:prev)},Math.max(0,expires-performance.now()));
     }catch{if(!stopped)setTrial(null)}
     if(!stopped)refreshTimer=window.setTimeout(refreshQuote,delay);
   }
   timer=window.setTimeout(refreshQuote,100);
   return ()=>{stopped=true;clearTimeout(timer);clearTimeout(refreshTimer)};
 },[db,requestKey,gross,eventId]);
 const response=canSimulate&&trial?.key===requestKey&&trial.expires>performance.now()?trial:null;
 const stale=reselect||response?.invalid;
 const quote=response&&!stale?response:null;
 const saving=quote?.saving??0;
 const total=gross-discount-(live?saving:0),paid=method==="Tunai"?Number(cash):total;
 const [cashError,setCashError]=useState("");
 const giftMethod="Gratis";
 const gift=!!access?.sales&&live&&typeof choice==="object"&&quote?.scope==="receipt"&&gross>0&&saving===gross&&total===0;
 const giftPayment=pending?pending.method===giftMethod:armed?armed.method===giftMethod:gift;
 const tenderMethod=armed?.method??method,tenderEdc=armed?.edc_bank??edc;
 const tenderCash=armed?.method==="Tunai"?String(armed.paid):cash;
 const tenderPaid=armed?.paid??paid;
 const staffEnabled=!!access?.sales&&!!access.staff_payments;
 const paymentReady=confirmed&&!!cart.length&&!invalidPoints&&(gift||(method==="Tunai"
   ?!!cash&&!cashError&&Number.isSafeInteger(paid)&&paid>=total
   :staffEnabled&&total>0&&(method!=="Debit"||!!edc)));

 const needsQuote=(access?.sales===false||live)&&access?.loyalty===false;
 const reviewKey=!pending&&!blocked&&cart.length&&!invalidPoints&&(!needsQuote||quote)&&cart.every(x=>x.count<=x.qty)
  ?JSON.stringify([identity,access?.sales,live,access?.shift,cart.map(x=>[key(x),x.count,x.price]),customer?.id,redeem,discount,quote?.stamp]):"";
 const accepted=!!reviewKey&&reviewed===reviewKey;
 useEffect(()=>{
   if(!cart.length){choose("none");requireChoice(false)}
   if(!pending&&!armed&&!accepted){
     accept("");setConfirmed(false);setEdc("");setCash("");setCashError("");
     if(step===2)setStep(1);
   }
 },[accepted,reviewKey,pending,armed,step,cart.length]);
 const ready=safeRuntime&&accepted&&paymentReady&&!!access?.shift&&!cart.some(x=>x.count>x.qty)&&(!live||!!quote);
 const due=pending?.total??armed?.total??(live?total:total-saving);
 const gateEnabled=!!access?.sales&&!eventId&&!access.loyalty&&!access.correction_only;
 const prepareKey=safeRuntime&&gateEnabled&&accepted&&!frozen&&!blocked&&!!access?.shift&&(!live||!!quote)
  &&(gift||(method==="Tunai"&&total>=0)||(staffEnabled&&total>0&&(method!=="Debit"||!!edc)))
  ?JSON.stringify({shift:access.shift,redeem,earn_step:access.earn_step,redeem_value:access.redeem_value,store:access.store,
     ...(live&&quote?{choice,promo:quote.stamp}:{}),total,method:gift?giftMethod:method,
     ...(gift||method==="Tunai"?{}:{payment_source:"staff_confirmed",...(method==="Debit"&&edc?{edc_bank:edc}:{})}),
     customer:customer?.id??null,evidence:null,
     lines:cart.map(x=>({variant:x.variant,location:x.location,price:x.price,qty:x.count}))}):"";
 const isPrepared=!!prepareKey&&prepared?.key===prepareKey&&prepared.until>performance.now();
 useEffect(()=>{
   if(!prepareKey)return;
   let stop=false,job:number,expiry:number;
   async function prepare(){
     try{
       let device=sessionStorage.getItem("pos-payment-device-v1");
       if(!device){device=crypto.randomUUID();sessionStorage.setItem("pos-payment-device-v1",device);}
       const draft=JSON.parse(prepareKey);
       const start=performance.now();
       const {data,error}=await db.rpc("wms_pos_payment_attempt_v1",{op:"prepare",p:{store:draft.store,browser:device,draft}});
       if(stop)return;
       if(data?.state==="paid_pending"&&data.order?.store===draft.store){
          const id="pos-v1:"+identity;
          if(!localStorage.getItem(id))localStorage.setItem(id,JSON.stringify(data.order));
          if(localStorage.getItem(id)===JSON.stringify(data.order)){setJournal(true);setPending(data.order);return;}
       }
       if(error||data?.state!=="prepared"||data?.total!==draft.total||typeof data?.request!=="string"||data?.ttl!==90)throw Error();
       const until=start+90000;
       if(until<=performance.now())throw Error();
       setPrepared({key:prepareKey,request:data.request,until});
       setPrepIssue("");
       clearTimeout(expiry);
       expiry=window.setTimeout(()=>{if(!stop)setPrepared(old=>old?.until===until?undefined:old)},Math.max(0,until-performance.now()));
       if(!stop)job=window.setTimeout(prepare,Math.max(500,until-performance.now()-15000));
     }catch{
       if(!stop){setPrepared(undefined);setPrepIssue("Belum siap menerima pembayaran. Periksa stok, promo, shift, atau koneksi.");job=window.setTimeout(prepare,5000);}
     }
   }
   setPrepIssue("");
   job=window.setTimeout(prepare,100);
   return()=>{stop=true;clearTimeout(job);clearTimeout(expiry);};
 },[db,identity,prepareKey]);
 function confirmTender(checked:boolean){
   if(!safeRuntime)return;
   if(!gateEnabled){setConfirmed(checked);return;}
   if(!checked||!isPrepared||!prepared||!access||blocked||busy)return;
   const {request}=prepared;
   const order:Order={...JSON.parse(prepareKey),request,confirmed:true,paid:gift?0:paid};
   if(!Number.isSafeInteger(order.paid)||order.paid<order.total)return;
   try{
     if(localStorage.getItem(storage)||localStorage.getItem(storage+":ops"))throw Error();
     // Preserve a confirmed payment as soon as staff ticks the existing checkbox.
     localStorage.setItem(storage,JSON.stringify(order));localStorage.setItem(storage+":prepared",request);
     setJournal(true);setArmed(order);setStep(2);
   }catch{setError("Pembayaran belum bisa disimpan di perangkat. Jangan tagih ulang. Hubungi supervisor.");}
 }
 const scope=quote?.title??"";
 const linePromo=quote?.scope==="sku";
 const allocation=(x:Line)=>linePromo?quote?.allocation.find(a=>a.variant===x.variant&&a.location===x.location)?.discount??0:0;
 const sample=reviewKey?{method:gift?giftMethod:method,tender:!gift&&method==="Tunai"&&cash&&!cashError?paid:null,subtotal:gross,saving,scope,linePromo,points:discount,total:due,pilot:access?.sales===false,
   lines:cart.map(x=>({product:x.product,sku:x.sku,color:x.color,size:x.size,qty:x.count,price:x.price,rack:source(x,!eventId),discount:allocation(x)}))}:undefined;
 const hppLocked=live&&!!requestKey&&hppBlock===requestKey;
 const promoIssue=hppLocked?"Promo tidak bisa dipakai karena ada SKU tanpa riwayat HPP valid. Konfirmasi harga normal ke pelanggan sebelum lanjut.":stale?"Promo tidak berlaku lagi. Pilih ulang di keranjang.":"Harga dan promo belum terverifikasi.";
 const armedGross=armed?.lines.reduce((n,l)=>n+l.price*l.qty,0)??0;
 const breakdown=armed?armedGross>armed.total&&<div className="breakdown">
   <div>Subtotal <b>{money(armedGross)}</b></div>
   <div>Potongan tercatat <b>−{money(armedGross-armed.total)}</b></div>
 </div>:saving>0&&<div className="breakdown">
   <div>Subtotal <b>{money(gross)}</b></div>
   <div>{linePromo?"Promo SKU":"Promo nota"}{!live&&" · simulasi"} <b>−{money(saving)}</b></div>
   <small>{scope}</small>
 </div>;
 function resetQuote(){
   accept("");setTrial(null);setCash("");setCashError("");setConfirmed(false);setEdc("");
 }
 function newTransaction(){
   if(busy||pending||armed||blocked||cart.length)return;
   setReceipt("");setQuery("");setItems([]);setSearched(false);setMethod("Tunai");
   setStep(0);showPanel("");
 }
 function goPay(){
   showPanel("");setStep(2);
   requestAnimationFrame(()=>{
     const el=document.getElementById("paymentPanel");
     if(window.matchMedia("(min-width:961px)").matches)el?.scrollIntoView({block:"start"});
     (el?.querySelector<HTMLElement>("#cashReceived")??el?.querySelector<HTMLElement>("button[aria-pressed=true]")??el)?.focus({preventScroll:true});
   });
 }
 function backToCart(){
   showPanel("");setStep(1);
   document.querySelector(".hp-pos .rail")?.scrollTo(0,0);
 }
 function navigate(n:number){
   if(armed)return;
   if(n===2){
     if(pending||accepted){goPay();return}
     if(!cart.length||stale){backToCart();return}
     showPanel("Tinjau pesanan");return;
   }
   setStep(n);
   requestAnimationFrame(()=>{window.scrollTo(0,0);if(!n)scan.current?.focus();});
 }
 function continuePayment(){
   if(!reviewKey||frozen||(needsQuote&&(!quote||quote.expires<=performance.now())))return;
   if(eventId||!cart.some(isDisplayRack)){accept(reviewKey);goPay();return;}
   void run(async()=>{
     for(const group of variantGroups(cart).filter(group=>group.some(isDisplayRack))){
       const rows=await exactRackRows(group[0]);
       if(!validateDisplay(rows,group)){
         backToCart();throw Error("Stok atau harga berubah. Periksa stok pada lokasi yang dipilih. Jangan terima pembayaran dulu.");
       }
     }
     if(needsQuote&&(!quote||quote.expires<=performance.now())){
       throw Error("Harga belum terverifikasi. Tinjau ulang sebelum menerima pembayaran.");
     }
     accept(reviewKey);goPay();
   });
 }
 async function refresh(){
   const next=await rpc("access",{});
   if(next?.store!==access?.store)throw Error("Gudang berubah.");
   if(next.sales!==access?.sales||next.loyalty!==access?.loyalty||next.promo_live!==access?.promo_live){resetQuote();choose("none");requireChoice(false);}
   if(next.shift!==access?.shift){setConfirmed(false);setEdc("");}
   setAccess(next);
 }
 async function exactRackRows(r:Row):Promise<Row[]>{
   const rows:Row[]=await rpc("search",{q:r.sku});
   if(!Array.isArray(rows)||rows.length>=60)throw Error("Stok semua rak belum bisa dipastikan. Minta supervisor memeriksa.");
   return rows.filter(x=>x.variant===r.variant&&x.sku===r.sku);
 }
 function searchProduct(raw:string,fromCamera=false,scanEnter=false){
   const q=raw.trim();
   if(!q||frozen||lock.current)return;
   const token=++serial.current;setSearchMessage("");setScanStatus("");
   if(q.length>80||fromCamera&&!validCameraCode(q)){setItems([]);setSearched(true);setSearchMessage("Kode barcode tidak valid. Periksa label produk.");return;}
   void run(async()=>{
   if(token!==serial.current)return;try{
   refocus.current=true;
   setItems([]);setPhotos({});setSearched(false);
   const rows:Row[]=await rpc("search",{q});
   if(token!==serial.current)return;
   if(!Array.isArray(rows))throw Error("Hasil pencarian tidak valid");
   const barcodeRows=rows.filter(r=>sameSkuCode(r.barcode,q));
   const skuRows=rows.filter(r=>sameSkuCode(r.sku,q));
   let exactRows=[...new Map([...barcodeRows,...skuRows].map(r=>[key(r),r])).values()];
   let mappedLegacy=false;
   if(!exactRows.length&&rows.length&&(fromCamera||scanEnter||/[/-]/.test(q))){
     const a=await db.rpc("wms_barcode_alias_resolve_v1",{p_code:q});if(token!==serial.current)return;
     if(!a.error&&typeof a.data==="string"&&!sameSkuCode(a.data,q)){exactRows=rows.filter(r=>sameSkuCode(r.sku,a.data));mappedLegacy=exactRows.length>0;}
   }
   // Legacy labels can contain spaces/hyphens unlike the canonical SKU.
   // The server checks uniqueness against the entire master, not the currently available search rows.
   if(!eventId&&!exactRows.length
       &&(fromCamera||scanEnter||rows.length===0||/[ -]/.test(q))&&validCameraCode(q)&&/[a-z]/i.test(q)&&/[0-9]/.test(q)){
     const legacy=await db.rpc("wms_pos_legacy_barcode_v1",{p:{store:access?.store,q}});
     if(token!==serial.current)return;
     if(legacy.error)throw Error("Pencarian barcode lama gagal. Coba cari SKU manual.");
     const answer=legacy.data;
     if(answer?.status==="ambiguous"||answer?.status==="not_ready"){
       setSearched(true);setSearchMessage(answer.status==="ambiguous"
         ?"Barcode lama ambigu. Cari SKU manual dan laporkan ke admin."
         :"SKU dikenali, tetapi tidak ada stok STORE siap jual atau harga belum valid.");
       return;
     }
     if(answer?.status==="match"){
       if(!Array.isArray(answer.rows)||!answer.rows.length||answer.rows.length>=60||new Set(answer.rows.map((r:Row)=>r.variant)).size!==1)throw Error("Pemetaan barcode tidak valid");
       exactRows=answer.rows;mappedLegacy=true;
     }else if(answer?.status!=="unknown")throw Error("Pemetaan barcode tidak valid");
   }
   if((fromCamera||exactRows.length>0||mappedLegacy)&&(!exactRows.length||new Set(exactRows.map(r=>r.variant)).size!==1||exactRows.length>=60)){
     setSearched(true);
     setSearchMessage(!exactRows.length?"Barcode tidak ditemukan pada stok siap jual. Periksa label atau cari SKU manual.":"Barcode ambigu atau rak belum lengkap. Cari SKU manual dan laporkan ke admin.");
     return;
   }
   if(token!==serial.current)return;
   const matches=[...new Map((exactRows.length||fromCamera||mappedLegacy?exactRows:rows).map(r=>[key(r),r])).values()];
   setItems(matches);setSearched(true);
   if(trial&&cart.some(line=>matches.some(r=>key(r)===key(line)&&(r.qty<line.count||r.price!==line.price))))resetQuote();
   setCart(prev=>prev.map(line=>{
     const fresh=matches.find(r=>key(r)===key(line));
     return fresh?{...line,qty:fresh.qty}:line;
   }));
   // Enter (HID scanner) or camera is an explicit scan action. Cari remains browse-only.
   // The server resolves the entire master including ambiguity before the search limit.
   if(!eventId&&(fromCamera||scanEnter)&&exactRows.length&&!mappedLegacy){
     const complete=mappedLegacy||(rows.length<60&&rows.every(r=>r.variant===exactRows[0].variant));
     const chosen=complete?pickAutoAddRack(matches,cart):undefined;
     if(chosen&&change(chosen,1)){
       setScanStatus("Ditambahkan 1 pcs · "+chosen.sku+" · "+source(chosen));
       setQuery("");setItems([]);setPhotos({});setSearched(false);refocus.current=true;
     }else if(!chosen){
       setScanStatus("Pilih kondisi Normal atau IMPF dan lokasi fisik barang yang diambil.");
     }
   }else if(mappedLegacy){
     setScanStatus("Label lama berbeda tanda baca. Periksa SKU fisik dan pilih manual.");
   }else if(!eventId&&scanEnter&&!exactRows.length&&matches.length){
     setScanStatus("Belum ada kecocokan SKU persis. Pilih manual setelah memeriksa label.");
   }
   }catch(e){if(token===serial.current)setSearchMessage(e instanceof Error&&e.message.includes("ambigu")?e.message:eventId?"Periksa periode, persetujuan, stok dan akses event.":"Pencarian gagal. Periksa kode dan koneksi.")}
   });
 }
 function openFocusProduct(product:FocusProduct){
   if(eventId||frozen||lock.current||!access?.sales)return;
   const token=++serial.current;
   setQuery(product.code);setSearchMessage("");setScanStatus("");setPhotos({});setItems([]);setSearched(false);
   void run(async()=>{
     if(token!==serial.current)return;
     const {data,error}=await db.rpc("wms_pos_focus_v1",{op:"browse",p:{store:access.store,product:product.id}});
     if(token!==serial.current)return;
     setSearched(true);
     if(error||!Array.isArray(data)){setSearchMessage("Produk Fokus belum bisa dibuka. Cari SKU secara manual.");return;}
     const rows=data as Row[];
     setItems(rows);
     if(!rows.length)setSearchMessage("Stok siap jual berubah atau grup tidak aktif. Cari SKU lain.");
   });
 }
 function focusSearch(){scan.current?.focus();scan.current?.select();}
 function addRack(r:Row){
   if(frozen)return;
   if(change(r,1))focusSearch();
 }
 function undo(){
   if(!removed||frozen)return;
   void run(async()=>{
     const rows:Row[]=!eventId&&isDisplayRack(removed)?await exactRackRows(removed):await rpc("search",{q:removed.sku});
     const fresh=rows.find(x=>key(x)===key(removed));
     const current=cart.find(x=>key(x)===key(removed));
     if(!fresh||fresh.price!==removed.price||current&&current.price!==fresh.price||
       (current?.count??0)+removed.count>Math.min(fresh.qty,9999)||!current&&cart.length>=100)
       throw Error("Tidak bisa urungkan. Periksa stok, rak atau harga.");
     change(fresh,removed.count);setRemoved(undefined);
   });
 }
 const serial=useRef(0);
 const [searchMessage,setSearchMessage]=useState(""),[scanStatus,setScanStatus]=useState("");
 const [cameraOpen,setCameraOpen]=useState(false);
 const matchGroups=eventId?items.map(r=>[r]):variantGroups(items);
 const cartGroups=eventId?cart.map(r=>[r]):variantGroups(cart);
 const scan=useRef<HTMLInputElement>(null),refocus=useRef(false);
 const [photos,setPhotos]=useState<Record<string,Photo>>({});
 useEffect(()=>{if(cameraOpen&&(panel||frozen||step!==0||!access))setCameraOpen(false);},[cameraOpen,panel,frozen,step,access]);
 useEffect(()=>{
   if(!frozen&&!panel&&refocus.current){
     refocus.current=false;scan.current?.focus();scan.current?.select();
   }
 },[frozen,items,panel]);
 useEffect(()=>{
   if(!access||!items.length)return;
   let live=true;
   const cards=new Map(items.map(r=>[r.variant,photoColorKey(r.color)]));
   const ids=[...cards.keys()];
   // One optional batch under the existing Master Produk permissions.
   void (async()=>{
     const richer=await db.from("product_variants").select("id,color,products(image_path,color_image_paths)").in("id",ids);
     let data=richer.data as PhotoRow[]|null;
     if(richer.error&&["42703","PGRST204"].includes(richer.error.code)){
       const legacy=await db.from("product_variants").select("id,products(image_path)").in("id",ids);
       data=legacy.error?null:legacy.data as PhotoRow[]|null;
     }
     if(!live||!data)return;
     const urls:Record<string,Photo>={};
     const bucket=db.storage.from("product-images");
     const asUrl=(p:string)=>p?bucket.getPublicUrl(p).data.publicUrl:"";
     for(const row of data){
       const product=Array.isArray(row.products)?row.products[0]:row.products;
       if(!product)continue;
       const cover=asUrl(photoPath(product.image_path));
       const color=cards.get(row.id),dict=product.color_image_paths;
       let path="";
       if(color&&photoColorKey(row.color)===color&&dict&&typeof dict==="object"&&!Array.isArray(dict)&&Object.prototype.hasOwnProperty.call(dict,color))
         path=photoPath((dict as Record<string,unknown>)[color]);
       const selected=asUrl(path);
       if(selected||cover)urls[row.id]={src:selected||cover,cover:selected&&cover&&selected!==cover?cover:undefined,reference:!selected||selected===cover};
     }
     setPhotos(urls);
   })().catch(()=>{/* Local placeholder remains if the optional lookup fails. */});
   return()=>{live=false;};
 },[access,db,items]);
 const storage="pos-v1:"+identity;
 useEffect(()=>{
   let live=true,actor="";
   (async()=>{
     const {data}=await db.auth.getUser();
     if(!data.user)throw Error();
     actor=data.user.id;
     const corrections=new URLSearchParams(window.location.search).get("persetujuan")==="1";
     let a=await db.rpc(corrections?"wms_pos_store_supervisor_v1":"wms_pos_store_v1",{op:"access",p:{}});
     if(!corrections&&a.error?.code==="P0001")a=await db.rpc("wms_pos_store_supervisor_v1",{op:"access",p:{}});
     if(!live)return;
     if(a.error||!a.data?.store)throw Error();
     const id=data.user.id+":"+a.data.store;
     const params=new URLSearchParams(window.location.search);
     let event=params.get("event")||"";
     if(!a.data.correction_only&&!a.data.sales&&!(a.data.pos3_review&&["koreksi","pembatalan"].includes(params.get("tindakan")??""))){
       const mode=await db.rpc("wms_clearance_admin_v3",{op:"route",p:{}});
       if(!live)return;
       if(!mode.error&&mode.data?.event){
        if(!mode.data.cashier){
         if(a.data.manager===true&&a.data.correction_only!==true){
          // Owner/Admin supervision is deliberately not a cashier lane. Backend settings
          // permission and existing journal remain authoritative; no shift or gate changes.
          const journalKey="pos-v1:"+id;
          let hold="",resume="";
          try{
           if(localStorage.getItem(journalKey))hold="Ada pembayaran Reguler belum selesai. Selesaikan jurnal terlebih dahulu.";
           else {const raw=localStorage.getItem(journalKey+":ops");if(raw){const t=JSON.parse(raw);if(t?.op==="settings"&&t?.p?.store===a.data.store&&typeof t.p.request==="string")resume="Struk";else hold="Ada operasi Reguler belum selesai. Selesaikan melalui pengawasan Reguler."}}
          }catch{hold="Jurnal perangkat tidak dapat diperiksa. Muat ulang atau hubungi PIC.";}
          setSettingsHold(hold);setSupervisionOnly(true);setIdentity(id);setAccess(a.data);
          setPanel(!hold&&(resume||params.get("tindakan")==="struk")?"Struk":"");return;
         }
         setError("Mode Event aktif. Hanya kasir terdaftar yang boleh bertransaksi. Maksimal dua shift aktif bersamaan. Hubungi Owner/Admin jika belum terdaftar.");return;
        }
        if(event&&event!==mode.data.event)throw Error();event=mode.data.event;
       }
     }
     const saved=localStorage.getItem("pos-v1:"+id);
     if((params.has("event")||event)&&!a.data.correction_only){
      if(!/^[a-f0-9-]{36}$/i.test(event)||a.data.sales!==false||a.data.loyalty!==false||saved||localStorage.getItem("pos-v1:"+id+":ops"))throw Error();
      setEventId(event);
     }
     if(saved&&!a.data.correction_only){
       const prev=JSON.parse(saved);
       if(prev?.store!==a.data.store||!prev.request||!prev.lines?.length)throw Error();
       setJournal(localStorage.getItem("pos-v1:"+id+":prepared")===prev.request);
       setPending(prev);
     }else if(!event&&!a.data.correction_only&&a.data.sales){
       const r=await db.rpc("wms_pos_payment_attempt_v1",{op:"recover",p:{store:a.data.store}});
       if(!live)return;
       if(r.error&&!["PGRST202","42883"].includes(r.error.code))throw Error();
       if(r.data?.order?.store===a.data.store&&r.data.order.request&&r.data.order.lines?.length){
         const current=localStorage.getItem("pos-v1:"+id);
         if(!current){localStorage.setItem("pos-v1:"+id,JSON.stringify(r.data.order));localStorage.setItem("pos-v1:"+id+":prepared",r.data.order.request);}
         if(localStorage.getItem("pos-v1:"+id)===JSON.stringify(r.data.order)){setJournal(true);setPending(r.data.order);}
         else throw Error();
       }
     }
     const checkoutPending=!a.data.correction_only&&!!localStorage.getItem("pos-v1:"+id);
     const target=params.get("tindakan")==="koreksi"?"Persetujuan":params.get("tindakan")==="pembatalan"?"Pembatalan tertunda":params.get("persetujuan")==="1"?"Persetujuan":"";
     const resumed=!params.has("event")&&!checkoutPending?(target&&canResumePanel(target,a.data)?target:readPanel(id,a.data)):"";
     // A recovered checkout always owns the main screen until verified.
     resumeCancel.current=resumed==="Pembatalan tertunda";
     setPanel(resumed);setBlocked(!!localStorage.getItem("pos-v1:"+id+":ops"));setIdentity(id);setAccess(a.data);
   })().catch(()=>{if(live)setError("POS terkunci. Periksa login, izin STORE dan koneksi.");});
   const {data}=db.auth.onAuthStateChange((event,session)=>{
     if(event==="SIGNED_OUT"||event==="USER_UPDATED"||(actor&&session?.user.id&&session.user.id!==actor)){
       live=false;setTrial(null);setAccess(undefined);window.location.reload();
     }
   });
   return()=>{live=false;data.subscription.unsubscribe();};
 },[db]);
 async function run(job:()=>Promise<unknown>){
   if(lock.current||!access)return;
   lock.current=true;setBusy(true);setError("");
   try{
     const auth=await db.auth.getUser();
     if(auth.data.user?.id+":"+access.store!==identity){setTrial(null);setAccess(undefined);throw Error("Sesi berubah. Muat ulang.");}
     await job();
   }catch(e){setError(e instanceof Error?e.message:"Permintaan gagal. Periksa koneksi.");}
   finally{lock.current=false;setBusy(false);}
 }
 async function rpc(op:string,fields:object){
   if(supervisionOnly&&(!access?.manager||!(op==="access"||op==="settings"||op==="status"&&(fields as {action?:string}).action==="settings")))throw Error("Mode pengawasan hanya mengizinkan pengaturan struk.");
   const p=access?.correction_only&&op==="access"?{}:{store:access?.store,...fields};
   const r=access?.correction_only?await db.rpc("wms_pos_store_supervisor_v1",{op,p}):op==="report"?await db.rpc("wms_pos_store_report_v1",{p}):await db.rpc("wms_pos_store_v1",{op,p});
   if(r.error&&op==="search"&&r.error.message==="Barcode atau SKU ambigu. Cari SKU lengkap.")throw Error(r.error.message);
   if(r.error&&(op==="find"||op==="create")){
     const allowed=["Nomor HP tidak valid","Nomor terdaftar. Gunakan Cari.","Persetujuan simpan profil wajib","Tanggal lahir tidak valid","Nama pelanggan tidak valid","CRM terkunci","CRM belum aktif"];
     throw Error(allowed.includes(r.error.message)?r.error.message:"Profil belum bisa diproses. Periksa koneksi dan cari nomor dahulu.");
   }
   if(r.error&&["request","approve","decline","execute"].includes(op)&&r.error.code==="22P02")
     throw Object.assign(Error("Data koreksi tidak dapat dibaca. Tidak ada perubahan dari percobaan ini. Hubungi supervisor."),{rollback:true});
   if(r.error&&op==="request"&&r.error.message==="Pengajuan koreksi masih aktif. Buka Riwayat atau Persetujuan.")
     throw Object.assign(Error(r.error.message),{rollback:true});
   if(r.error&&["P0001","P0002","23505","23514"].includes(r.error.code)&&r.error.message!=="Konflik request")
     throw Object.assign(Error(r.error.message?.startsWith("Promo berubah")?"Promo berubah. Pilih ulang dan tinjau pesanan.":"Transaksi ditolak. Periksa akses, shift, stok dan bukti sebelum melanjutkan."),{rollback:true});
   if(r.error)throw Error(op==="create"?"Profil belum tersimpan. Cari nomor dahulu.":"Tidak dapat memverifikasi respons. Periksa akses dan koneksi.");
   return r.data;
 }
 function change(r:Row,delta:number){
   if(frozen)return false;
   setReceipt("");setConfirmed(false);setEdc("");
   const found=cart.find(x=>key(x)===key(r));
   if(found&&found.price!==r.price){setError("Harga berubah. Hapus baris lama dahulu.");return false;}
   const count=(found?.count??0)+delta;
   if((delta>0&&count>Math.min(r.qty,9999))||(!found&&cart.length>=100)){setError("Batas jumlah tercapai.");return false;}
   accept("");if(trial)resetQuote();
   setCart(prev=>found?prev.map(x=>key(x)===key(r)?{...x,count}:x).filter(x=>x.count>0):[...prev,{...r,count}]);
   return true;
 }
 function clearRewards(){
   setRedemption("");setOptIn(false);setConfirmed(false);setEdc("");
 }
 function join(){
   if(!customer||!optIn||!loyaltyVisible||frozen)return;
   void run(async()=>{
     const r=await rpc("join",{customer:customer.id,opt_in:true});
     if(r?.id!==customer.id||!Number.isSafeInteger(r.balance))throw Error("Cek ulang keanggotaan.");
     setCustomer({...customer,balance:r.balance});clearRewards();
   });
 }
 function chooseGuest(focus=true){
   setCustomer(null);setName("");setPhone("");setBirthday("");setConsent(false);setAdding(false);setCrmOpen(false);setGuest(true);clearRewards();
   if(focus){scan.current?.focus();scan.current?.select();}
 }
 function profile(op:"find"|"create"){
   void run(async()=>{
     const r=await rpc(op,{phone,...(op==="create"?{name,birthday,profile_consent:consent}:{})});
     if(!r?.id){setAdding(true);setError("Nomor belum terdaftar. Lengkapi profil atau lanjut sebagai tamu.");return;}
     clearRewards();setCustomer(r);setAdding(false);setCrmOpen(false);setGuest(false);setConsent(false);setBirthday("");setName("");setPhone("");
     refocus.current=true;
   });
 }
 async function cancelRpc(op:string,fields:object){
   const r=await db.rpc("wms_pos_checkout_cancel_v1",{op,p:{store:access?.store,...fields}});
   if(r.error)throw Error("Pembatalan belum dapat diverifikasi. Jangan ulang transaksi. Periksa izin STORE atau hubungi admin.");
   return r.data;
 }
 function checkLoyaltyHold(){
   if(!access||pending||armed||busy)return;
   void run(async()=>{
     const r=await db.rpc("wms_pos_payment_attempt_v1",{op:"loyalty_prepared",p:{store:access.store}});
     if(r.error)throw Error("Status poin belum bisa diperiksa.");
     setHoldInfo(r.data?.request?r.data:undefined);
     if(!r.data?.request){accept("");setPrepared(undefined);setReceipt("Tidak ada poin yang ditahan.");}
   });
 }
 function cancelLoyaltyHold(){
   if(!access||!holdInfo||pending||armed||busy||holdReason.trim().length<5)return;
   void run(async()=>{
     const r=await db.rpc("wms_pos_payment_attempt_v1",{op:"loyalty_cancel",p:{store:access.store,request:holdInfo.request,reason:holdReason.trim()}});
     if(r.error||r.data?.status!=="pending")throw Error("Pembatalan belum terverifikasi. Jangan tagih ulang.");
     setHoldInfo({...holdInfo,status:"pending"});setHoldReason("");setPrepared(undefined);accept("");
     setReceipt("Pembatalan dikirim. Supervisor harus memastikan pembayaran belum diterima.");
   });
 }
 function unlockCancelled(){
   localStorage.removeItem(storage);localStorage.removeItem(storage+":prepared");setJournal(false);setCanRetryPending(false);setArmed(null);
   setPending(null);setCancelForm(false);setCancelWaiting(false);setCancelReason("");setCancelRequest("");
   setConfirmed(false);setCash("");setEdc("");setMethod("Tunai");accept("");setTrial(null);reload(x=>x+1);
   setStep(cart.length?1:0);showPanel("");
   setReceipt("Permintaan lama dibatalkan. Cek keranjang dan buat transaksi baru bila masih diperlukan.");
 }
 function sendCancel(){
   if(busy||blocked||!pending||!navigator.locks||cancelReason.trim().length<5||cancelReason.trim().length>200)return;
   const order=pending;
   void run(()=>navigator.locks.request(storage,async()=>{
     if(localStorage.getItem(storage)!==JSON.stringify(order)||localStorage.getItem(storage+":ops"))throw Error("Permintaan berubah. Muat ulang lalu cek status.");
     const r=await cancelRpc("submit",{request:order.request,checkout:order,reason:cancelReason.trim()});
     if(r?.request!==order.request)throw Error("Status belum pasti. Jangan buat ulang.");
     if(r.status==="cancelled"){unlockCancelled();return;}
     if(r.status==="pending"){setCancelWaiting(true);setCancelRequest(order.request);setCancelForm(false);return;}
     if(r.status==="recorded")throw Error("Sudah tercatat di WMS. Cocokkan struk melalui Riwayat dan tekan Cek status.");
     if(r.status==="declined")throw Error("Pembatalan ditolak. Cocokkan bukti pembayaran dengan supervisor.");
     throw Error("Permintaan mungkin masih diproses. Cek status sebelum melanjutkan.");
   }));
 }
 useEffect(()=>{
   if(!resumeCancel.current||!identity||!access||panel!=="Pembatalan tertunda"||!access.supervisor||access.correction_only)return;
   resumeCancel.current=false;void run(readCancelQueue);
 },[identity,access,panel]);
 async function readCancelQueue(){
   const rows=await cancelRpc("queue",{});
   if(!Array.isArray(rows))throw Error("Daftar pembatalan belum terverifikasi.");
   setCancelRows(rows);setCancelLoaded(true);
 }
 function decideCancel(approve:boolean){
   if(!cancelTarget||busy||decisionNote.trim().length<5||decisionNote.trim().length>200||(approve&&!noPayment))return;
   const target=cancelTarget;
   void run(async()=>{
     const r=await cancelRpc(approve?"approve":"decline",{request:target.request_id,reason:decisionNote.trim(),...(approve?{checked:noPayment}:{})});
     if(r?.request!==target.request_id)throw Error("Status pembatalan belum pasti.");
     if(r.status==="processing")throw Error("Transaksi masih diproses. Cek kembali sebelum memutuskan.");
     if(!["cancelled","declined","recorded"].includes(r.status))throw Error("Status pembatalan belum terverifikasi.");
     setReceipt(r.status==="cancelled"?"Permintaan dibatalkan. Minta kasir tekan Cek status.":r.status==="recorded"?"Transaksi sudah tercatat, tidak dibatalkan. Periksa Riwayat.":"Pembatalan ditolak. Rekonsiliasi pembayaran sebelum mencoba ulang.");
     setCancelTarget(undefined);setDecisionNote("");setNoPayment(false);await readCancelQueue();
   });
 }
 function checkout(statusOnly=false){
   if(live&&!pending&&!armed&&(!quote||performance.now()>=quote.expires))return;
   if(eventId||!access||blocked||(!statusOnly&&!access.sales)||!navigator.locks||(!pending&&!armed&&(gateEnabled||!ready)))return;
   void run(()=>navigator.locks.request(storage,async()=>{
     const prior=localStorage.getItem(storage);
     if(localStorage.getItem(storage+":ops")||prior!==((pending||armed)?JSON.stringify(pending||armed):null))throw Error("Request berubah. Muat ulang.");
     const order=pending??armed??{shift:access.shift,redeem,earn_step:access.earn_step,redeem_value:access.redeem_value,store:access.store,request:crypto.randomUUID(),...(live&&quote?{choice,promo:quote.stamp}:{}),total,paid:gift?0:paid,method:gift?giftMethod:method,confirmed,
       ...(gift||method==="Tunai"?{}:{payment_source:"staff_confirmed" as const,...(method==="Debit"&&edc?{edc_bank:edc}:{})}),customer:customer?.id??null,evidence:null,
       lines:cart.map(x=>({variant:x.variant,location:x.location,price:x.price,qty:x.count}))};
     localStorage.setItem(storage,JSON.stringify(order));setPending(order);setArmed(null);setCanRetryPending(false);
     const keepPayment=!!armed||!!pending?.confirmed||order.confirmed;
     const preparedPayment=journal||!!armed||localStorage.getItem(storage+":prepared")===order.request;
     const r=statusOnly?await rpc("status",{request:order.request,action:"checkout",payload:order}):await (preparedPayment?
       Promise.resolve(db.rpc("wms_pos_payment_attempt_v1",{op:"submit",p:{store:order.store,order}})).then(({data,error})=>{
         if(error)throw Error("Status pembayaran belum terverifikasi. Jangan tagih ulang; tekan Cek status.");
         return data;
       }):rpc("checkout",order)).catch((e:{rollback?:boolean;message:string})=>{
       if(e?.rollback&&live&&choice!=="best"&&e.message.startsWith("Promo berubah"))requireChoice(true);
       if(!keepPayment&&!pending&&e?.rollback&&localStorage.getItem(storage)===JSON.stringify(order)){
         localStorage.removeItem(storage);setPending(null);setConfirmed(false);setEdc("");accept("");reload(v=>v+1);
       }
       throw e;
     });
     if(r?.request===order.request&&r.status==="cancel_cancelled"){
       if(preparedPayment&&order.confirmed)throw Error("Permintaan dibatalkan sebelum tercatat. Pembayaran sudah dikonfirmasi; hubungi supervisor dan jangan tagih ulang.");
       unlockCancelled();return;
     }
     if(r?.request===order.request&&r.status==="cancel_pending"){setCancelWaiting(true);setCancelRequest(order.request);return;}
     if(r?.request===order.request&&r.status==="paid_pending"){
       throw Error("Pembayaran tercatat untuk ditinjau, tetapi struk belum terbit. Kode "+(r.code||"POS")+"; jangan tagih ulang. Periksa dengan supervisor.");
     }
     if(r?.status==="unknown"){
       setCancelWaiting(false);setCancelRequest("");setCanRetryPending(statusOnly);
       throw Error(preparedPayment&&order.confirmed?"Struk belum tercatat. Jangan tagih ulang. Minta supervisor mencocokkan bukti pembayaran sebelum memulihkan.":"Belum ada bukti transaksi tercatat. Cek pembayaran sebelum mengulang atau mengajukan batal.");
     }
     if(r?.request!==order.request||(order.method===giftMethod&&(r.method!==giftMethod||r.paid!==0))||(order.payment_source&&(r.payment_source!==order.payment_source||r.method!==order.method||(order.payment_source==="staff_confirmed"&&(r.edc_bank??null)!==(order.edc_bank??null))))||r.total!==order.total||r.spent!==(order.redeem??0)||r.change!==order.paid-order.total||
       r.lines?.length!==order.lines.length||!r.lines.every((x:{movement:string})=>x.movement))throw Error("Bukti belum terverifikasi.");
     localStorage.removeItem(storage);localStorage.removeItem(storage+":prepared");setJournal(false);setCanRetryPending(false);setPending(null);setArmed(null);setRemoved(undefined);setScanStatus("");setCart([]);setStep(0);setCash("");setEdc("");setConfirmed(false);chooseGuest(false);setGuest(false);setItems([]);setSearched(false);
     if(r.action==="checkout"&&r.time&&r.style){
       setCompleted({owner:identity,ticket:r as Ticket});
       showPanel("Struk transaksi");
     }else{setCompleted(undefined);showPanel("");}
     setReceipt("Transaksi "+(r.receipt_no||r.request)+" · "+money(r.total)+(r.method===giftMethod?" · Gratis, tanpa pembayaran":" · Kembali "+money(r.change))+(r.balance!=null?" · Poin +"+r.earned+" / −"+r.spent+" · Saldo "+r.balance:""));
   }));
 }
 const [full,setFull]=useState(false),[screenHint,hint]=useState("");
 const ownsScreen=useRef(false);
 useEffect(()=>{
   function sync(){
     const on=document.fullscreenElement===document.documentElement&&ownsScreen.current;
     setFull(on);if(!on)ownsScreen.current=false;
   }
   document.addEventListener("fullscreenchange",sync);
   return ()=>{document.removeEventListener("fullscreenchange",sync);
     if(ownsScreen.current&&document.fullscreenElement===document.documentElement)void document.exitFullscreen().catch(()=>{});
   };
 },[]);
 async function toggleScreen(){
   hint("");
   try{
     if(full){await document.exitFullscreen();return}
     if(!document.fullscreenEnabled||document.fullscreenElement)throw Error();
     ownsScreen.current=true;
     await document.documentElement.requestFullscreen();
   }catch{ownsScreen.current=!!document.fullscreenElement&&full;hint("Gunakan menu layar penuh browser jika tombol tidak tersedia.")}
 }
 if(!access)return <div className="flex"><Sidebar/><main className="p-6" role="status">{error||"Memeriksa akses STORE…"}</main></div>;
 if(supervisionOnly)return <div className="flex min-h-screen"><Sidebar/><main className="hp-pos" data-tools={true}>
 <header><div><small>OWNER / ADMIN · OFFLINE STORE</small><h1>Pengawasan POS</h1><p>{access.cashier_name||"Owner / Admin"}</p></div></header>
 {!access.manager?<p role="alert">Akses pengaturan tidak tersedia. Muat ulang untuk memeriksa izin akun.</p>:<>
 <div className="banner"><b>Mode Event aktif</b><p>Kasir Event dan POS 3 tetap berjalan. Halaman pengawasan tidak membuka shift, keranjang atau pembayaran.</p></div>
 {error&&<p role="alert">{error}</p>}
 {settingsHold&&<p role="alert">{settingsHold}</p>}
 {!panel&&<section className="desk tools" aria-label="Tindakan pengawasan POS">
 <h2>Pengawasan & pengaturan</h2>
 <button disabled={!!settingsHold||busy||blocked} onClick={()=>setPanel("Struk")}><ActionLabel icon="receipt">Pengaturan Struk</ActionLabel><small>Logo, alamat, footer · Reguler & Event</small></button>
 {access.pos3_review&&<a className="block rounded-lg border border-teal-200 p-3 my-2 text-teal-900 font-semibold" href="/pos/?tindakan=koreksi">Persetujuan Transaksi · Reguler <small className="block font-normal">Void, retur dan koreksi POS 3</small></a>}
 <a className="block rounded-lg border border-teal-200 p-3 my-2 text-teal-900 font-semibold" href="/pos/event-void/">Persetujuan Transaksi <small className="block font-normal">Reguler & Event · Ajukan, setujui, proses</small></a>
 <a className="block rounded-lg border border-teal-200 p-3 my-2 text-teal-900 font-semibold" href="/action-center/">Pusat Tindakan <small className="block font-normal">Semua permintaan sesuai tanggung jawab</small></a>
 </section>}
 {!settingsHold&&<Operations key={identity} printable={false} continuePayment={()=>{}} backToCart={()=>{}} issue="" tab={panel==="Struk"?"Struk":""} setTab={v=>setPanel(v==="Struk"?"Struk":"")} desk={access} storage={storage} busy={busy} pending={false} refresh={refresh} run={run} rpc={rpc} block={setBlocked}/>}
 </>}
 </main></div>;
 if(access.correction_only)return <div className="flex min-h-screen"><Sidebar/><main className="hp-pos" data-tools={true}>
 <header><div><h1>Persetujuan Transaksi · Reguler</h1><small>Sales Coordinator · Gudang Offline Store</small>
 <p>{access.cashier_name||"Akun Sales Coordinator"}</p></div></header>
 <p>{access.reversals?"Tinjau pengajuan. Persetujuan tidak memproses stok atau dana.":"Koreksi transaksi Reguler belum diaktifkan."}</p>
 <a className="block rounded-lg border border-teal-200 p-3 my-2 text-teal-900 font-semibold" href="/pos/event-void/">Persetujuan Transaksi</a>
 {error&&<p role="alert">{error}</p>}
 <Operations printable={false} continuePayment={()=>{}} backToCart={()=>{}} issue="" tab={panel||"Lainnya"} setTab={showPanel}
  key={identity} desk={access} storage={storage} busy={busy} pending={false} refresh={refresh} run={run} rpc={rpc} block={setBlocked}/>
 </main></div>;
 if(quickStock&&!eventId&&!frozen&&!panel&&step<2)return <QuickStockView onBack={()=>{setQuickStock(false);requestAnimationFrame(()=>scan.current?.focus());}}/>;
 if(eventId)return <div className="flex min-h-screen" data-pos-full={full}><Sidebar/><Clearance key={identity+eventId} id={eventId} store={access.store} identity={identity} cashierName={access.cashier_name} style={access.style} toggle={toggleScreen} full={full}/></div>;
 return <div className="flex min-h-screen" data-pos-full={full}><Sidebar/><main className="hp-pos hp-pos-workspace" data-step={step} data-tools={!!panel} data-reviewed={accepted||!!armed}>
 <CashierHeader mode="Reguler" context="Offline Store" terminalLabel={access.pos3?"POS 3":undefined} name={access.cashier_name||"Nama akun belum diisi"} shift={!!access.shift} full={full} toggle={toggleScreen} panel={panel} showMore={panel!=="Struk transaksi"} moreDisabled={busy||!!armed} onMore={()=>showPanel(panel?"":"Lainnya")} onStock={!frozen&&!panel&&step<2?()=>{setCameraOpen(false);setQuickStock(true);window.scrollTo(0,0);}:undefined}/>
 {screenHint&&<p role="status">{screenHint}</p>}
 {!access.sales&&<p className="banner pilot"><b>{access.pos3_review?"Pemeriksaan Reguler · penjualan terkunci":"Uji coba · Penjualan terkunci"}</b> · Stok tidak dipesan.</p>}
 <Operations newTransaction={newTransaction} lastTicket={lastTicket} printable={accepted&&!!sample?.pilot} sample={sample} continuePayment={continuePayment} backToCart={backToCart} issue={promoIssue} tab={panel} setTab={showPanel} key={identity} desk={access} storage={storage} busy={busy} pending={!!pending||!!armed} refresh={refresh} run={run} rpc={rpc} block={setBlocked}/>
 {!pending&&<CashierSteps step={step} go={navigate} disabled={()=>!!armed}/>}
 {!panel&&access.sales&&!access.shift&&<div className="banner shiftStart"><div><b>Shift belum dibuka</b><p>Buka shift dengan modal awal aktual sebelum menerima pembayaran.</p></div><button type="button" disabled={frozen} onClick={()=>showPanel("Shift")}><ActionLabel icon="open">Buka shift</ActionLabel></button></div>}
 {panel==="Pembatalan tertunda"&&access.supervisor&&!access.correction_only&&<div className="desk" aria-label="Antrean pembatalan">
   <button className="light" disabled={busy} onClick={()=>void run(readCancelQueue)}><ActionLabel icon="refresh">Muat permintaan</ActionLabel></button>
   {cancelLoaded&&!cancelRows.length&&<p>Tidak ada permintaan pembatalan menunggu.</p>}
   {cancelRows.map(x=><div key={x.request_id}>
     <button className="light" disabled={busy} onClick={()=>{setCancelTarget(x);setDecisionNote("");setNoPayment(false);}}>
       {x.cashier} · {x.method}{x.edc?" EDC "+x.edc:""} · {money(x.amount)} · {new Date(x.submitted_at).toLocaleString("id-ID",{timeZone:"Asia/Jakarta"})} WIB
     </button><p>{x.reason}</p>
   </div>)}
   {cancelTarget&&<fieldset disabled={busy}>
     <legend>Periksa {cancelTarget.cashier} · {money(cancelTarget.amount)}</legend>
     <p>ID permintaan: {cancelTarget.request_id}</p>
     <label>Catatan keputusan <input value={decisionNote} onChange={e=>setDecisionNote(e.target.value)} maxLength={200}/></label>
     <label><input type="checkbox" checked={noPayment} onChange={e=>setNoPayment(e.target.checked)}/> Saya sudah cek: pembayaran gagal/batal atau tidak diterima. Jika belum jelas, jangan setujui.</label>
     <button type="button" disabled={!noPayment||decisionNote.trim().length<5} onClick={()=>decideCancel(true)}><ActionLabel icon="check">Setujui pembatalan</ActionLabel></button>
     <button type="button" disabled={decisionNote.trim().length<5} onClick={()=>decideCancel(false)}><ActionLabel icon="x">Tolak pembatalan</ActionLabel></button>
   </fieldset>}
 </div>}
 {pending&&<div className="banner">
   <p role="alert">{pending.method==="Gratis"?"Nota gratis · struk belum terbit":pending.confirmed?"Sudah dibayar · struk belum terbit":"Permintaan tertunda"} · <strong>{money(pending.total)}</strong> · {pending.method}{pending.edc_bank?" EDC "+pending.edc_bank:""} · {pending.lines.reduce((n,l)=>n+l.qty,0)} pcs.</p>
   {pending.confirmed&&pending.method!=="Gratis"&&<p>Konfirmasi staf tersimpan. Ini bukan verifikasi bank. Jangan tagih ulang.</p>}
   <button type="button" disabled={busy} onClick={()=>checkout(true)}><ActionLabel icon="refresh">Cek status</ActionLabel></button>
   {cancelWaiting&&cancelRequest===pending.request?<p role="status">Menunggu supervisor STORE. Setelah diputuskan, tekan Cek status.</p>:
     !journal&&<button type="button" className="light" disabled={busy||blocked} onClick={()=>setCancelForm(v=>!v)}><ActionLabel icon="cancel">Batalkan permintaan tertunda</ActionLabel></button>}
   {canRetryPending&&!cancelWaiting&&<details><summary>Opsi pemulihan</summary>
      <p>Gunakan hanya setelah mencocokkan bukti pembayaran asli. POS tidak menagih kartu atau rekening.</p>
      <button type="button" className="light" disabled={busy||blocked||!access.sales} onClick={()=>checkout()}><ActionLabel icon="refresh">Coba ulang request yang sama</ActionLabel></button>
   </details>}
   {cancelForm&&!(cancelWaiting&&cancelRequest===pending.request)&&<fieldset disabled={busy}>
     <legend>Ajukan pembatalan</legend>
     <p>Untuk pembayaran yang gagal, batal, atau tidak diterima. Ini bukan refund dan tidak mengubah struk atau stok.</p>
     <label>Alasan <input value={cancelReason} maxLength={200} onChange={e=>setCancelReason(e.target.value)} /></label>
     <button type="button" disabled={cancelReason.trim().length<5} onClick={sendCancel}><ActionLabel icon="send">Ajukan ke supervisor</ActionLabel></button>
   </fieldset>}
 </div>}
 {error&&<p role="alert">{error}</p>}{receipt&&panel!=="Struk transaksi"&&<p role="status">{receipt}</p>}{lastTicket&&!pending&&!armed&&!cart.length&&!panel&&<button type="button" className="light" onClick={()=>showPanel("Struk transaksi")}><ActionLabel icon="receipt">Lihat struk terakhir</ActionLabel></button>}
 {!pending&&<div className="panels"><section inert={!!armed}>
 {access.crm&&<div className="crmStart" aria-label="Pelanggan">
 <div className="crmTitle"><h2>Pelanggan</h2><small>{customer?.name??(guest?"Tamu":"Opsional")}</small></div>
 {!crmOpen?<div className="crmCompact">
 {!customer&&!guest&&<WelcomeReminder/>}
 <div className="crmQuick">
 <button type="button" className="light" aria-expanded={false} disabled={frozen} onClick={()=>setCrmOpen(true)}><ActionLabel icon="user">{customer||guest?"Ubah pelanggan":"Pilih pelanggan"}</ActionLabel></button>
 {!guest&&<button type="button" className="light" disabled={frozen} onClick={()=>{setError("");chooseGuest();}}><ActionLabel icon="guest">Tamu</ActionLabel></button>}
 </div></div>:<>
 {!customer&&!guest&&<WelcomeReminder/>}
 <div className="row crmFields">
 <label>Nama pelanggan<input autoComplete="off" value={name} maxLength={80} disabled={frozen} onChange={e=>{setName(e.target.value);setConsent(false);}} placeholder="Nama pelanggan"/></label>
 <label>Nomor HP<input autoComplete="off" type="tel" value={phone} maxLength={32} disabled={frozen} onChange={e=>{setPhone(e.target.value);setConsent(false);}} placeholder="08… atau +62…"/></label>
 </div>
 <div className="row crmActions">
 <button type="button" disabled={frozen||!phone.trim()} onClick={()=>profile("find")}><ActionLabel icon="search">Cari nomor</ActionLabel></button>
 <button type="button" className="light" disabled={frozen} onClick={()=>setAdding(!adding)}><ActionLabel icon={adding?"x":"addUser"}>{adding?"Sembunyikan data tambahan":"+ Pelanggan baru"}</ActionLabel></button>
 <button type="button" className="light" disabled={frozen} onClick={()=>{setCrmOpen(false);setAdding(false);setConsent(false);setError("");}}><ActionLabel icon="x">Tutup</ActionLabel></button>
 </div>
 {adding&&<fieldset className="crmMore" disabled={frozen}>
 <label>Ulang tahun (opsional)<input autoComplete="off" placeholder="MM-DD, contoh 04-23" value={birthday} maxLength={5} onChange={e=>setBirthday(e.target.value)}/></label>
 <label><input type="checkbox" checked={consent} onChange={e=>setConsent(e.target.checked)}/> Pelanggan setuju nama dan nomor HP disimpan</label>
 <button type="button" disabled={!phone.trim()||!name.trim()||!consent} onClick={()=>profile("create")}><ActionLabel icon="save">Simpan dan pilih</ActionLabel></button>
 </fieldset>}
 </>}
 </div>}
 {access.sc_correction&&<a className="light reviewOrder" href="/pos/?persetujuan=1"><ActionLabel icon="approval">Persetujuan Transaksi · Reguler</ActionLabel></a>}
 <div className="row scanHeading"><h2>Scan atau cari produk</h2><button type="button" className="light cameraTrigger" aria-haspopup="dialog" disabled={frozen} onClick={()=>{setStep(0);setCameraOpen(true);}}><Camera size={17} aria-hidden="true"/> Scan kamera</button></div>
 {cameraOpen&&!panel&&!frozen&&step===0&&<CameraScanner onClose={()=>{setCameraOpen(false);requestAnimationFrame(()=>scan.current?.focus());}} onScan={value=>{setCameraOpen(false);setQuery(value);searchProduct(value,true);}}/>}
 <form onSubmit={e=>{e.preventDefault();searchProduct(query);}}><WmsSearchField ref={scan} autoFocus aria-label="SKU atau barcode" placeholder="Barcode, SKU atau nama" enterKeyHint="search" value={query} disabled={frozen} onKeyDown={e=>{if(e.key==="Enter"&&!e.nativeEvent.isComposing){e.preventDefault();if(!e.repeat)searchProduct(query,false,true);}}} onChange={e=>{serial.current++;setQuery(e.target.value);setSearchMessage("");setScanStatus("");setSearched(false);setItems([]);}} onClear={()=>{serial.current++;setQuery("");setSearchMessage("");setScanStatus("");setSearched(false);setItems([]);}}/><button disabled={frozen||!query.trim()}><ActionLabel icon="search">Cari</ActionLabel></button>
 <button type="button" className="light resetSearch" aria-label="Reset pencarian" onClick={()=>{
   serial.current++;setSearchMessage("");setScanStatus("");setItems([]);setPhotos({});setSearched(false);setQuery("");
   refocus.current=true;scan.current?.focus();
 }}><ActionLabel icon="reset">Reset</ActionLabel></button></form>{searchMessage&&<p role="alert">{searchMessage}</p>}{scanStatus&&<p role="status" className="rounded-lg bg-teal-50 p-2 font-semibold text-teal-900">{scanStatus}</p>}
 <p>{eventId?"Simulasi harga event · Pilih QC dan rak fisik. Tanpa diskon tambahan.":"Scan kode persis: pilih kondisi/lokasi bila ada pilihan. IMPF harga Clearance, tanpa promo/poin atau Retur/Tukar. Klik Cari untuk lihat saja."}</p>
 {items.length>=60&&<p role="status">Hasil dibatasi. Ketik SKU lebih lengkap untuk mencari varian lain.</p>}
 {!items.length&&(!eventId&&access.sales&&!frozen&&!searched&&!query.trim()?<FocusProducts store={access.store} disabled={frozen} onPick={openFocusProduct} fallback={<div className="empty productEmpty"><ScanLine size={32} aria-hidden="true"/><b>Siap scan produk</b><span>Scan barcode atau ketik SKU/nama produk di atas.</span></div>}/>:<div className="empty productEmpty"><ScanLine size={32} aria-hidden="true"/><b>{searched?"Tidak ada varian siap jual":"Siap scan produk"}</b><span>{searched?"Cek SKU, stok dan harga.":"Scan barcode atau ketik SKU/nama produk di atas."}</span></div>)}
 {matchGroups.map(group=>{
   const {primary}=pickRack(group,cart);
   const r=eventId?(primary??group[0]):group[0];
   const inCart=cart.find(x=>key(x)===key(r))?.count??0;
   return <article key={eventId?key(r):r.variant+':'+(r.qc||'NORMAL')} className={"match"+(!eventId?" freeSource":"")}>
     <SearchPhoto key={JSON.stringify(photos[r.variant]||null)} photo={photos[r.variant]} label={r.sku+" · "+r.color}/>
     <div><b>{r.product}</b><p>{details(r)}</p>{!eventId&&<b className="sourcePrice">{money(r.price)}</b>}
       {eventId&&<small><b>{source(r,false)}</b>{stockText(r.qty,inCart)}</small>}</div>
     {eventId?<div><b>{money(r.price)}</b><button disabled={frozen||!primary} onClick={()=>addRack(r)}><ActionLabel icon="cart">+ Keranjang</ActionLabel></button></div>:
      <div className="posSourceChoices" aria-label={"Pilih sumber stok "+r.sku}>
       <small className="sourceHeading">Ambil barang dari</small>
       {group.map(x=><button type="button" key={key(x)} className="posSourceChoice" disabled={frozen||available(x,cart)<=0} aria-label={"Tambah "+x.sku+" dari "+source(x)} onClick={()=>addRack(x)}>
         <span><b>{source(x).split(" · ")[0]}</b>{source(x).includes(" · ")&&<small>{source(x).split(" · ").slice(1).join(" · ")}</small>}<small className="sourceQuantity">{available(x,cart)} pcs tersedia{cart.some(y=>key(y)===key(x))?" · "+(cart.find(y=>key(y)===key(x))?.count??0)+" di keranjang":""}</small>{x.price!==r.price&&<small>{money(x.price)}</small>}</span><span className="sourcePlus" aria-hidden="true">+</span>
       </button>)}
      </div>}
   </article>;
 })}
 </section><div className="rail">

 <section className="cartPanel" inert={!!armed}>
 {removed&&<div className="banner">{removed.sku} · {source(removed,!eventId)} × {removed.count} dihapus <button disabled={frozen} onClick={undo}><ActionLabel icon="undo">Urungkan</ActionLabel></button></div>}
 <h2>Keranjang <small>{cart.reduce((n,r)=>n+r.count,0)} pcs</small></h2>
 {!cart.length&&<div className="cartEmpty"><ShoppingBag size={28} aria-hidden="true"/><b>Keranjang masih kosong</b><p>Barang yang dipilih akan tampil di sini.</p></div>}
 {cartGroups.map(group=>{
   const first=group[0];
   return <article key={eventId?key(first):first.variant+':'+(first.qc||'NORMAL')} className="cartSku">
     <div><b>{first.product}</b><p>{details(first)}</p></div>
     {group.map(r=><div key={key(r)} className="cartRack">
       <div><small><b>{source(r,!eventId)}</b>{stockText(r.qty,r.count)}</small><br/>{money(r.price*r.count)}
       {allocation(r)>0&&<small> · Diskon SKU −{money(allocation(r))} · Neto {money(r.price*r.count-allocation(r))}</small>}</div>
       <div><div className="row"><button disabled={frozen} aria-label={"Kurangi "+r.sku+" dari "+source(r,!eventId)} onClick={()=>change(r,-1)}>−</button>{r.count}
       {<button disabled={frozen||r.count>=Math.min(r.qty,9999)} aria-label={"Tambah "+r.sku+" dari "+source(r,!eventId)} onClick={()=>change(r,1)}>+</button>}</div>
       <button className="remove" disabled={frozen} onClick={()=>{setRemoved(r);change(r,-r.count);if(window.matchMedia("(min-width:961px)").matches)document.querySelector(".hp-pos .rail")?.scrollTo(0,0);}}><ActionLabel icon="trash">Hapus</ActionLabel></button></div>
     </div>)}
   </article>;
 })}
 {canSimulate&&response&&(response.options.length>0||stale)&&<div className="trial"><label>Promo tersedia
 <select aria-label="Promo tersedia" disabled={frozen} value={stale?"stale":typeof choice==="string"?choice:choice.id}
   onChange={e=>{
     const option=response.options.find(x=>x.id===e.target.value);
     resetQuote();reload(v=>v+1);requireChoice(false);choose(option?{id:option.id,rev:option.rev}:"none");
   }}>
   {stale&&<option disabled value="stale">Pilih ulang promo</option>}
   <option value="none">Tanpa promo</option>
   {response.options.map((x,i)=><option key={x.id} value={x.id}>{x.manual_only?"Manual · ":i===0?"Rekomendasi · ":""}{x.scope==="sku"?"SKU":"Nota"} · {x.title} −{money(x.saving)}</option>)}
 </select></label></div>}
 {canSimulate&&!quote&&<p role="alert">{promoIssue} {!response&&<button className="light" onClick={()=>{requireChoice(false);choose("none");reload(v=>v+1);}}><ActionLabel icon="refresh">Cek ulang</ActionLabel></button>}
 {hppLocked&&<button className="light" disabled={frozen} onClick={()=>{resetQuote();requireChoice(false);choose("none");}}><ActionLabel icon="next">Lanjut tanpa promo</ActionLabel></button>}</p>}
 {quote?.scope==="receipt"&&quote.saving>0&&cart.some(r=>
    quote.allocation.some(x=>x.variant===r.variant&&x.location===r.location&&x.discount===0))&&
   <small role="status">Sebagian barang tidak ikut diskon nota. Lihat potongan tiap barang di keranjang.</small>}
 {quote&&eventId&&<small>Harga Event diterapkan · Tanpa diskon tambahan.</small>}
 {quote&&!saving&&!eventId&&<small>{choice==="none"?(cart.some(r=>r.qc==="DEFECT")?"Harga sesuai kondisi · tanpa promo":"Harga normal · tanpa promo"):"Tidak ada promo yang sesuai."}</small>}
 {breakdown}
 <div className="sum">{saving&&!live?"Total simulasi":"Total tagihan"} <b>{money(due)}</b></div>
 </section>{loyaltyVisible&&<section aria-label="Loyalty" inert={!!armed}>
 <h2>Loyalty <small>{member?customer?.balance+" poin":"Keanggotaan"}</small></h2>
 {!customer?<p>Pilih pelanggan untuk melihat saldo.</p>:!member?
 <><label><input type="checkbox" disabled={frozen} checked={optIn} onChange={e=>setOptIn(e.target.checked)}/> Pelanggan setuju menjadi anggota loyalty</label>
 <button disabled={!optIn||frozen} onClick={join}><ActionLabel icon="addUser">Daftar anggota</ActionLabel></button></>:
 <><label>Tukar poin · Min. {access.minimum_redeem??1} · Maks. {limit}<input type="number" min={0} max={limit} disabled={frozen||!access.sales} value={redemption} onChange={e=>{setRedemption(e.target.value);setConfirmed(false);setEdc("");}}/></label>
 {invalidPoints?<p role="alert">Periksa saldo dan batas penukaran poin.</p>:<p>Potongan {money(discount)} · Estimasi +{Math.floor(Math.max(0,eligibleGross-(live?(quote?.saving??0):0)-discount)/(access.earn_step||Infinity))} poin setelah transaksi berhasil.</p>}</>}
 </section>}
 {!pending&&<section id="paymentPanel" tabIndex={-1} data-reviewed={accepted||!!armed}><h2>Pembayaran</h2>
 {armed?<div className="paymentConfirmed" role="status"><b>{giftPayment?"Nota gratis dikonfirmasi":"Pembayaran dikonfirmasi"}</b><p>Belum tercatat sebagai struk. {giftPayment?"":"Jangan tagih ulang. "}Tekan Selesaikan transaksi.</p></div>:gateEnabled&&accepted&&<p role="status">{!safeRuntime?"Perangkat belum mendukung penyimpanan atau pengaman transaksi. Jangan terima pembayaran; gunakan Chrome terbaru.":isPrepared?"Siap terima pembayaran":prepIssue||"Memeriksa pesanan. Jangan terima pembayaran dulu."}</p>}
 {!accepted&&!pending&&!armed&&<div className="reviewGate"><p>{cart.length?"Periksa barang dan promo sebelum menerima pembayaran.":"Tambahkan barang untuk melanjutkan."}</p><button className="reviewOrder" disabled={!cart.length||frozen} onClick={()=>navigate(2)}><ActionLabel icon="review">Tinjau pesanan</ActionLabel></button></div>}
 {access.loyalty_v2&&!pending&&!armed&&<details><summary>Pesanan poin tertahan?</summary>
   <button type="button" className="light" disabled={busy} onClick={checkLoyaltyHold}>Cek pesanan</button>
   {holdInfo&&<p>Pesanan {money(holdInfo.total)} · {holdInfo.status==="pending"?"Menunggu supervisor":"Poin masih ditahan"}</p>}
   {holdInfo&&holdInfo.status!=="pending"&&<><label>Alasan pembatalan <input value={holdReason} onChange={e=>setHoldReason(e.target.value)} maxLength={200}/></label>
   <button type="button" className="light" disabled={busy||holdReason.trim().length<5} onClick={cancelLoyaltyHold}>Ajukan batal sebelum bayar</button></>}
 </details>}
 <fieldset style={{display:"contents"}} disabled={!!armed||(!accepted&&!pending)}>{!giftPayment&&<div className="row methods">{methods.map(x=><button key={x} disabled={frozen} aria-pressed={tenderMethod===x} onClick={()=>{setMethod(x);setCash("");setCashError("");setConfirmed(false);setEdc("");}}><ActionLabel icon={paymentIcon(x)}>{x}</ActionLabel></button>)}</div>}
 {breakdown}
 <div className="amountDue"><span>Total tagihan{saving>0&&!live&&<small>Simulasi</small>}</span><strong>{money(due)}</strong></div>
 {giftPayment?<><p>Promo menutup seluruh tagihan. Tidak ada pembayaran.</p>
 <label><input type="checkbox" disabled={frozen||!safeRuntime||(gateEnabled&&!isPrepared)} checked={!!armed||confirmed} onChange={e=>confirmTender(e.target.checked)}/> Konfirmasi serahkan barang gratis</label></>:tenderMethod==="Tunai"?<>
 <label htmlFor="cashReceived">Uang diterima</label>
 <input className="cash" id="cashReceived" aria-label="Uang diterima" type="text" inputMode="numeric" autoComplete="off" placeholder="Nominal tunai" value={rupiah(tenderCash)} disabled={frozen}
   onPaste={e=>{
     e.preventDefault();
     const v=e.clipboardData.getData("text").trim();
     if(!/^(?:Rp\s*)?(?:\d+|[1-9]\d{0,2}(?:\.\d{3})+)$/i.test(v))return invalidCash();
     editCash(e.currentTarget,digits(v));
   }}
   onDrop={e=>e.preventDefault()}
   onKeyDown={e=>{
     if(e.key==="Backspace"||e.key==="Delete"){e.preventDefault();editCash(e.currentTarget,"",e.key);}
   }}
   onChange={e=>{
     const el=e.currentTarget,ev=e.nativeEvent as InputEvent;
     const value=el.value,old=rupiah(cash);
     if((ev.inputType==="insertFromPaste"||ev.inputType==="insertFromDrop"))return invalidCash();
     if(ev.data&&!/^\d+$/.test(ev.data))return invalidCash();
     const end=el.selectionStart??value.length;
     const n=digits(value.slice(0,end)).length;
     const raw=digits(value);
     if(!/^(?:Rp)?[\d.]*$/.test(value)||!Number.isSafeInteger(Number(raw))||
       (value.includes(".")&&!old.includes("."))||value.split(".").length>old.split(".").length)return invalidCash();
     if(raw===cash&&value.length<old.length&&ev.inputType?.startsWith("delete")){
       const pos=caretAfter(old,n);el.setSelectionRange(pos,pos);
       return editCash(el,"",ev.inputType.endsWith("Backward")?"Backspace":"Delete");
     }
     const next=raw.replace(/^0+(?=\d)/,"");
     setCash(next);setCashError("");setConfirmed(false);
     const pos=caretAfter(rupiah(next),n-(raw.length-next.length));
     requestAnimationFrame(()=>{if(document.activeElement===el)el.setSelectionRange(pos,pos);});
   }}/>
 {!!cart.length&&!pending&&<div className="quickCash">{[due,...cashOptions(due)].map((amount,i)=>
   <button className="light" key={amount} disabled={frozen||!Number.isSafeInteger(amount)||amount<0}
     onClick={()=>{setCash(String(amount));setCashError("");setConfirmed(false);}}>{i===0?"Uang Pas":money(amount)}</button>)}</div>}
 {!armed&&cashError?<p role="alert">{cashError}</p>:!tenderCash?<p>Masukkan nominal tunai.</p>:!!cart.length&&
   <div className="change" data-short={tenderPaid<due} role="status"><span>{tenderPaid<due?"Kurang bayar":tenderPaid===due?"Bayar pas":"Kembalian"}</span><strong>{money(Math.abs(tenderPaid-due))}</strong></div>}
 {access.sales&&<label><input type="checkbox" disabled={frozen||!cash||paid<total||!cart.length||!safeRuntime||(gateEnabled&&!isPrepared)} checked={!!armed||confirmed} onChange={e=>confirmTender(e.target.checked)}/> Tunai sudah diterima</label>}
 </>:<>
 {tenderMethod==="Debit"&&<fieldset className="mt-2"><legend>Pilih mesin EDC</legend><div className="row" role="group" aria-label="Mesin EDC Debit">
 {banks.map(bank=><button type="button" className="light" key={bank} disabled={frozen||!staffEnabled} aria-pressed={tenderEdc===bank} onClick={()=>{setEdc(bank);setConfirmed(false);}}><ActionLabel icon="edc">EDC {bank}</ActionLabel></button>)}
 </div></fieldset>}
 <p>{tenderMethod==="Transfer"?<>Cek dana <b>{money(due)}</b> sudah masuk di rekening toko. Jangan mengandalkan screenshot pelanggan.</>:<>Periksa status berhasil dan nominal <b>{money(due)}</b> di {tenderMethod==="QRIS"?"aplikasi merchant":tenderMethod==="Debit"&&tenderEdc?"EDC "+tenderEdc:"terminal EDC"}.</>} POS hanya mencatat konfirmasi staf.</p>
 <label><input type="checkbox" disabled={frozen||!staffEnabled||(tenderMethod==="Debit"&&!edc)||!cart.length||total<=0||!safeRuntime||(gateEnabled&&!isPrepared)} checked={!!armed||confirmed} onChange={e=>confirmTender(e.target.checked)}/> {tenderMethod==="Transfer"?"Saya sudah memastikan dana masuk sebesar ":"Saya sudah memeriksa pembayaran "+tenderMethod+" berhasil sebesar "}{money(due)}.</label>
 {!staffEnabled&&<p>Konfirmasi staf belum aktif.</p>}
 </>}
 </fieldset>
 {accepted&&sample?.pilot&&<button type="button" className="light printSample" disabled={frozen} onClick={()=>window.print()}><ActionLabel icon="print">Cetak · SIMULASI</ActionLabel></button>}
 <button className="pay" onClick={()=>checkout()} disabled={!access.sales||busy||blocked||(!armed&&(!ready||gateEnabled))}><ActionLabel icon={access.sales?"complete":"lock"}>{!access.sales?"Penjualan belum aktif":giftPayment?"Selesaikan nota gratis":"Selesaikan transaksi"}</ActionLabel></button>
 </section>}</div></div>}
 {!pending&&!armed&&<footer className="dock"><div><small>{cart.reduce((n,r)=>n+r.count,0)} pcs<span className="dockTotalLabel"> · {saving&&!live?"Total simulasi":"Total"}</span></small><b>{money(due)}</b></div>
 <button onClick={()=>navigate(step===2?0:step+1)}><ActionLabel icon={step===0?"cart":step===1?"wallet":"scan"}>{["Keranjang","Lanjut bayar","Scan lagi"][step]}</ActionLabel></button></footer>}</main></div>;
}
