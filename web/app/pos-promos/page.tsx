"use client";
import {useCallback,useEffect,useMemo,useRef,useState} from "react";
import {usePathname} from "next/navigation";
import "./promo.css";
import {Tags,Percent,CalendarDays,ClipboardCheck,Save,Send,Calculator,Sparkles,RefreshCw,BarChart3} from "lucide-react";
import FocusEditor from "./FocusEditor";
import EventSalesAnalysis from "./EventSalesAnalysis";
import {Bulk,EventPrices} from "./Tools";
import {format,type Product} from "./pricing";
import RupiahInput from "@/components/RupiahInput";
import {isWholeRupiah,storedWholeRupiah,rupiahInputError} from "@/utils/rupiah";
import Sidebar from "@/components/Sidebar";
import {createClient} from "@/utils/supabase/client";
import {WmsSearchField,WmsActionIcon} from "@/components/wms/SearchControls";


const noEnd="infinity";
const unavailable="Manajemen Promo tidak tersedia untuk akun atau penugasan STORE ini.";
const empty={title:"",kind:"sku",formula:"discount",min_qty:"1",pack:"2",bonus:"1",unit:"%",amount:"",minimum:"0",maximum:"",threshold:"0",starts:"",ends:""};
type Terms=typeof empty;
type Choice={id:string;label:string;rank?:number;product_id?:string;product_name?:string;product_code?:string;color?:string;size?:string;exact_sku?:boolean};
type Row=Terms&{full_note_voucher?:boolean;full_note_gift?:boolean;hpp_warning?:boolean|null;scope_snapshot?:boolean;partial_hpp?:boolean;hpp_issue?:{count:number;skus:string[]}|null;needs_reapproval?:boolean;gift_kind:string;gifts:string[];rewards:Choice[]|null;components:Record<string,number>;margin:number|null;choices:Choice[]|null;targets:string[];id:string;rev:number;state:string;phase:string;mine:boolean;review:boolean;author_role:string};
type Board={owner?:boolean;boss:boolean;manager:boolean;store:string;rows:Row[];regular_sales?:boolean;regular_promo_live?:boolean};
const phases:Record<string,string>={draft:"Draf",submitted:"Menunggu",approved:"Disetujui",rejected:"Ditolak",scheduled:"Terjadwal",active:"Aktif di simulasi",expired:"Kedaluwarsa"};
const btn="rounded-lg bg-emerald-900 text-white px-4 py-3 disabled:opacity-50";
export default function Promotions(){
 const pathname=usePathname();
 const eventOnly=pathname?.replace(/\/+$/,"")==="/kelola-event";
 const db=useMemo(()=>createClient(),[]);
 const [actor,setActor]=useState<string|null>(null);
 useEffect(()=>{
  let active=true;
  const {data}=db.auth.onAuthStateChange((event,session)=>{
   if(!active)return;
   const id=event==="SIGNED_OUT"?"":session?.user?.id;
   if(id!==undefined||event==="INITIAL_SESSION")setActor(id??"");
  });
  return ()=>{active=false;data.subscription.unsubscribe()};
 },[db]);
 return actor?<PromoEditor key={actor+":"+eventOnly} actor={actor} eventOnly={eventOnly}/>:<div className="flex min-h-screen bg-stone-50"><Sidebar/><main role="status" className="p-4">{actor===null?"Memeriksa akses STORE…":"Silakan login kembali."}</main></div>;
}
function PromoEditor({actor,eventOnly}:{actor:string;eventOnly:boolean}){
 const [tab,changeTab]=useState(eventOnly?"approval":"regular");
 const tabKey=(eventOnly?"event:tab:":"promo:tab:")+actor;
 useEffect(()=>{try{if(eventOnly){const intent=new URLSearchParams(window.location.search).get("tindakan");if(intent==="harga"){changeTab("event");return;}if(intent==="analisis"){changeTab("analysis");return;}if(["void","kasir","akhir-hari","pengaturan"].includes(intent??"")){changeTab("approval");return;}}const v=sessionStorage.getItem(tabKey);if(eventOnly?(v==="approval"||v==="event"||v==="analysis"):(v==="regular"||v==="regularApproval"||v==="focus"))changeTab(v!)}catch{}},[tabKey,eventOnly]);
 function setTab(next:string){changeTab(next);try{sessionStorage.setItem(tabKey,next)}catch{}}
 const db=useMemo(()=>createClient(),[]);
 const [catalog,setCatalog]=useState<Product[]|null>(null);
 const [catalogState,setCatalogState]=useState<"loading"|"ready"|"error">("loading"),[catalogRetry,setCatalogRetry]=useState(0);
 const [board,setBoard]=useState<Board>(),[editing,setEditing]=useState<Row>(),[terms,setTerms]=useState(empty);
 const [giftKind,setGiftKind]=useState("same"),[gifts,setGifts]=useState<Choice[]>([]),[giftQuery,setGiftQuery]=useState(""),[matches,setMatches]=useState<Choice[]>([]);
 const [giftSearchState,setGiftSearchState]=useState<"idle"|"loading"|"done"|"error">("idle"),[giftSearchRetry,setGiftSearchRetry]=useState(0);
 const [mixed,setMixed]=useState(false),[parts,setParts]=useState<Record<string,string>>({});
 const [giftPrice,setGiftPrice]=useState(""),[giftQty,setGiftQty]=useState("1"),[prices,setPrices]=useState<Record<string,string>>({});
 useEffect(()=>{
   let current=true;
   setMatches([]);
   if(!board||!giftQuery.trim()||giftKind==="same"){setGiftSearchState("idle");return;}
   setGiftSearchState("loading");
   const timer=setTimeout(async()=>{
    for(let attempt=0;attempt<2&&current;attempt++){
     try{
      const {data,error}=await db.rpc("wms_pos_promo_pilot",{op:"search",p:{store:board.store,kind:giftKind,q:giftQuery.trim()}});
      if(!current)return;
      if(!error&&Array.isArray(data)){setMatches(data);setGiftSearchState("done");return;}
     }catch{if(!current)return;}
     if(attempt===0)await new Promise(resolve=>setTimeout(resolve,500));
    }
    if(current)setGiftSearchState("error");
   },250);
   return ()=>{current=false;clearTimeout(timer)};
 },[giftKind,giftQuery,board?.store,db,giftSearchRetry]);
 function resetSelectors(){
   setGifts([]);setGiftQuery("");setGiftKind("same");setMixed(false);setParts({});setPrices({});pick([]);search("");
 }
 const [choices,pick]=useState<Choice[]>([]),[query,search]=useState(""),[results,show]=useState<Choice[]>([]);
 const [skuOpen,setSkuOpen]=useState<Record<string,boolean>>({});
 const [searchState,setSearchState]=useState<"idle"|"loading"|"done"|"error">("idle"),[searchRetry,setSearchRetry]=useState(0);
 const [person,assign]=useState(""),[price,setPrice]=useState(""),[qty,setQty]=useState("1");
 const [busy,setBusy]=useState(false),[notice,setNotice]=useState("");
 const [formError,setFormError]=useState<{key?:keyof Terms;text:string}>();
 const minimum=editing?storedWholeRupiah(editing.minimum):"0";
 const wholeNote=(t:Terms)=>t.kind==="cart"&&t.unit==="%"&&Number(t.amount)===100&&["discount","clearance"].includes(t.formula);
 const canSavePublish=!!board?.boss&&(!editing||(editing.mine&&editing.state==="draft"));
 const [formSuccess,setFormSuccess]=useState("");
 const [rowStatus,setRowStatus]=useState<{id:string;ok:boolean;text:string}>();
 const storeId=board?.store;
 useEffect(()=>{
  let current=true;
  let request:AbortController|null=null;
  let timeout:ReturnType<typeof setTimeout>|undefined;
  let retryTimer:ReturnType<typeof setTimeout>|undefined;
  setCatalog(null);setCatalogState("loading");
  if(!storeId)return ()=>{current=false};
  async function fetchCatalog(attempt:number){
   if(!current)return;
   const controller=new AbortController();request=controller;
   timeout=setTimeout(()=>controller.abort(),12000);
   try{
    const result=await db.rpc("wms_event_p0",{op:"catalog",p:{store:storeId,actor}}).abortSignal(controller.signal);
    if(!current)return;
    const valid=!result.error&&Array.isArray(result.data)&&result.data.length>0&&result.data.every((r:unknown)=>{
     if(!r||typeof r!=="object")return false;const x=r as Product;
     return typeof x.id==="string"&&typeof x.sku==="string"&&!!x.sku.trim()&&typeof x.name==="string"&&typeof x.model==="string"&&Number.isSafeInteger(x.master)&&x.master>0&&typeof x.regular==="boolean";
    });
    if(valid){setCatalog(result.data as Product[]);setCatalogState("ready");return;}
    console.warn("Event catalog unavailable",result.error?.code??"INVALID_OR_EMPTY");
   }catch{if(!current)return;console.warn("Event catalog request failed");}
   finally{clearTimeout(timeout);}
   if(!current)return;
   if(attempt<2)retryTimer=setTimeout(()=>void fetchCatalog(attempt+1),attempt===0?800:1800);
   else setCatalogState("error");
  }
  void fetchCatalog(0);
  return ()=>{current=false;request?.abort();clearTimeout(timeout);clearTimeout(retryTimer)};
 },[db,storeId,actor,catalogRetry]);
 const seq=useRef(0),store=useRef(""),saving=useRef(false);
 const [reset,setReset]=useState(false);
 const load=useCallback(async()=>{
  const ticket=++seq.current;
  try{
   const {data,error}=await db.rpc(eventOnly?"wms_event_price_access_v1":"wms_pos_promo_pilot",{op:"list",p:{}});
   if(ticket!==seq.current)return;
   if(error||!data?.store||!Array.isArray(data.rows))throw Error();
   if(store.current&&store.current!==data.store){
    setBoard(undefined);setReset(true);return;
   }
   store.current=data.store;
   setBoard(data);
   setNotice(old=>old===unavailable?"":old);
  }catch{if(ticket===seq.current){setBoard(undefined);setNotice(unavailable)}}
 },[db,eventOnly]);
 useEffect(()=>{
  void load();
  const timer=setInterval(()=>{if(!saving.current)void load()},30000);
  return ()=>{seq.current++;clearInterval(timer)};
 },[load]);
 const draftKey=board&&!eventOnly?"hiprima:promo:v1:"+actor+":"+board.store:"";
 const hydrated=useRef(false);
 useEffect(()=>{
  if(!draftKey||!board||hydrated.current)return;
  hydrated.current=true;
  try{
   const raw=sessionStorage.getItem(draftKey);
   if(!raw)return;
   const d=JSON.parse(raw);
   const validList=(a:unknown)=>Array.isArray(a)&&a.every(x=>typeof x?.id==="string"&&typeof x.label==="string");
   const validMap=(a:unknown)=>!!a&&typeof a==="object"&&!Array.isArray(a)&&Object.values(a).every(v=>typeof v==="string");
   const row=d.id===null?undefined:board.rows.find(r=>r.mine&&r.state!=="submitted"&&r.id===d.id&&r.rev===d.rev);
   if(!(d.time<=Date.now()&&Date.now()-d.time<43200000)||(!row&&d.id!==null)||
    !validMap(d.terms)||!Object.keys(empty).every(k=>typeof d.terms[k]==="string")||
    !validList(d.choices)||!validList(d.gifts)||!validMap(d.parts)||!validMap(d.prices)||
    typeof d.mixed!=="boolean"||![d.giftKind,d.query,d.giftQuery,d.price,d.qty,d.giftPrice,d.giftQty].every(v=>typeof v==="string")){
     sessionStorage.removeItem(draftKey);setNotice("Draf lokal kedaluwarsa atau versi berubah. Periksa daftar promo.");return;
   }
   setEditing(row);setTerms({...d.terms,threshold:d.terms.threshold==="00"?"0":d.terms.threshold,maximum:d.terms.maximum==="9007199254740991"?"":d.terms.maximum});pick(d.choices);search(d.query);setGiftKind(d.giftKind);
   setGifts(d.gifts);setGiftQuery(d.giftQuery);setMixed(d.mixed);setParts(d.parts);
   setPrice(d.price);setQty(d.qty);setGiftPrice(d.giftPrice);setGiftQty(d.giftQty);setPrices(d.prices);
   setNotice("Draf lokal dipulihkan. Periksa sebelum menyimpan.");
  }catch{setNotice("Draf lokal tidak dapat dibaca.")}
 },[board,draftKey]);
 const skipFirst=useRef(true);
 useEffect(()=>{
  if(!draftKey||!hydrated.current)return;
  if(skipFirst.current){skipFirst.current=false;return}
  try{
   if(!editing&&JSON.stringify(terms)===JSON.stringify(empty)&&!choices.length&&!query&&!gifts.length&&!giftQuery&&!mixed&&!price&&!giftPrice&&qty==="1"&&giftQty==="1"){
    sessionStorage.removeItem(draftKey);return;
   }
   sessionStorage.setItem(draftKey,JSON.stringify({time:Date.now(),id:editing?.id??null,rev:editing?.rev,terms,choices,query,giftKind,gifts,giftQuery,mixed,parts,price,qty,giftPrice,giftQty,prices}));
  }catch{setNotice("Penyimpanan lokal gagal. Jangan tutup halaman sebelum menyimpan.")}
 },[draftKey,editing,terms,choices,query,giftKind,gifts,giftQuery,mixed,parts,price,qty,giftPrice,giftQty,prices]);
 const matchedProducts=useMemo(()=>{
   const found=new Map<string,{id:string;name:string;code:string;items:Choice[]}>();
   for(const row of results){
    if(!row.product_id||!row.product_name)continue;
    const item=found.get(row.product_id);
    if(item)item.items.push(row);
    else found.set(row.product_id,{id:row.product_id,name:row.product_name,code:row.product_code||"",items:[row]});
   }
   return [...found.values()];
 },[results]);
 useEffect(()=>{
  let current=true;
  const q=query.trim(),sku=terms.kind==="sku";
  show([]);setSkuOpen({});
  if(!storeId||terms.kind==="cart"||q.length<(sku?2:1)){setSearchState("idle");return;}
  setSearchState("loading");
  const timer=setTimeout(async()=>{
   try{
    for(let attempt=0;attempt<2&&current;attempt++){
     try{
      const {data,error}=await db.rpc("wms_pos_promo_pilot",{op:"search",p:{store:storeId,kind:terms.kind,q,...(sku?{view:"variants"}:{})}});
      if(!current)return;
      if(!error&&Array.isArray(data)){show(data);setSearchState("done");return;}
     }catch{if(!current)return;}
     if(attempt===0)await new Promise(resolve=>setTimeout(resolve,500));
    }
    if(current)setSearchState("error");
   }catch{if(current)setSearchState("error");}
  },220);
  return ()=>{current=false;clearTimeout(timer)};
 },[query,storeId,terms.kind,db,searchRetry]);
 function edit(row?:Row){
  try{if(draftKey)sessionStorage.removeItem(draftKey)}catch{/* warning on next autosave */}
  setFormError(undefined);setFormSuccess("");setPrice("");setQty("1");setGiftPrice("");setGiftQty("1");
  resetSelectors();
  setGiftKind(row?.gift_kind??"same");setGifts(row?.rewards??[]);
  if(row&&Object.keys(row.components).length){setMixed(true);setParts(Object.fromEntries(Object.entries(row.components).map(([id,n])=>[id,String(n)])))}
  setEditing(row);pick(row?.choices??[]);search("");
  setTerms(row?Object.fromEntries(Object.keys(empty).map(k=>[k,["threshold","minimum","maximum"].includes(k)||(k==="amount"&&row.unit==="Rp")?storedWholeRupiah(row[k as keyof Terms]):String(row[k as keyof Terms])])) as Terms:empty);
  if(row&&storedWholeRupiah(row.maximum)==="9007199254740991")setTerms(t=>({...t,maximum:""}));
  window.scrollTo(0,0);
 }
 async function act(op:string,row?:Row,publishNow=false){
  if(busy||!board||saving.current||reset)return;
  if(op==="publish"||publishNow){
   const confirmTerms=op==="publish"?row:terms;
   if(!confirmTerms)return;
   const warning=wholeNote(confirmTerms)?"Diskon 100% dapat menggratiskan seluruh nota"+(confirmTerms.ends===noEnd?" dan tidak punya tanggal berakhir.":"."):"Promo berlaku sesuai jadwal. Pastikan nilai dan dampak marginnya sudah benar.";
   if(!window.confirm(warning+" Terbitkan promo ini?"))return;
  }
  const write=op==="create"||op==="edit";
  if(write){
   setFormError(undefined);setFormSuccess("");
   const m=Number(terms.maximum||Number.MAX_SAFE_INTEGER);
   const limit=(x:string,lo:number,hi:number)=>x!==""&&Number.isSafeInteger(Number(x))&&Number(x)>=lo&&Number(x)<=hi;
   const amountValid=terms.unit==="Rp"?isWholeRupiah(terms.amount)&&Number(terms.amount)>0:/^\d{1,3}(?:\.\d{1,2})?$/.test(terms.amount)&&Number(terms.amount)>0&&Number(terms.amount)<=100;
   const issue=!isWholeRupiah(terms.threshold,true)?{key:"threshold" as const,text:rupiahInputError}
    :!isWholeRupiah(terms.maximum,true)?{key:"maximum" as const,text:rupiahInputError}
    :!isWholeRupiah(minimum)?{text:"Minimum potongan lama tidak valid. Periksa promo sebelum menyimpan."}
    :!amountValid?{key:"amount" as const,text:terms.unit==="Rp"?rupiahInputError:"Diskon persen harus lebih dari 0 dan maksimal 100, hingga dua desimal."}
    :terms.threshold!=="0"&&!limit(terms.threshold,1,Number.MAX_SAFE_INTEGER)?{key:"threshold" as const,text:"Isi minimum belanja lebih dari Rp0, atau matikan syarat ini."}
    :terms.min_qty!=="1"&&!limit(terms.min_qty,2,9999)?{key:"min_qty" as const,text:"Isi 2–9.999 pcs, atau matikan syarat ini."}
    :!Number.isSafeInteger(m)||m<Math.max(1,Number(minimum))?{key:"maximum" as const,text:"Isi batas yang sah dan tidak di bawah minimum potongan lama."}
    :!terms.starts?{key:"starts" as const,text:"Isi tanggal mulai promo."}
    :terms.ends!==noEnd&&(!terms.ends||terms.ends<=terms.starts)?{key:"ends" as const,text:"Waktu berakhir harus setelah waktu mulai."}
    :Number(terms.amount)<=0?{key:"amount" as const,text:"Isi nilai promo lebih dari 0."}:null;
   if(issue){setFormError(issue);return}
  }
  setRowStatus(undefined);saving.current=true;seq.current++;
  setBusy(true);setNotice("");
  try{
   const auth=await db.auth.getUser();
   if(auth.error||auth.data.user?.id!==actor)throw Error();
   const p={store:board.store,...(op==="publish"||publishNow?{confirmed:true}:{}),...(publishNow?{publish:true}:{}),...(["grant","revoke"].includes(op)?{person,granted:op==="grant"}:{}),...(row?{id:row.id,rev:row.rev}:{}),...(["create","edit"].includes(op)?{terms:{...terms,minimum,maximum:terms.maximum||"9007199254740991",targets:choices.map(x=>x.id),gift_kind:giftKind,gifts:gifts.map(x=>x.id),components:mixed?Object.fromEntries(choices.map(x=>[x.id,Number(parts[x.id]??1)])):{}}}:{})};
   const {data,error}=await db.rpc("wms_pos_promo_pilot",{op:["grant","revoke"].includes(op)?"assign":op,p});
   if(error)throw error;
   assign("");
   const published=data?.phase==="active"?"Promo aktif.":data?.phase==="scheduled"?"Promo terjadwal.":"Promo diterbitkan; penjualan atau promo live masih OFF.";
   if(write){edit();setFormSuccess(publishNow?published:"Draf tersimpan. Buka Persetujuan Promo untuk lanjut.");if(data?.id)setRowStatus({id:data.id,ok:true,text:publishNow?published:"Draf tersimpan."});}
   else if(row)setRowStatus({id:row.id,ok:true,text:({submit:"Berhasil diajukan. Menunggu persetujuan akun lain.",approve:"Promo disetujui.",publish:published,reject:"Promo ditolak.",deactivate:"Promo dinonaktifkan."} as Record<string,string>)[op]??"Perubahan promo tersimpan."});
   else setNotice("Izin STORE diperbarui.");
  }catch(error){
   if(write)setFormError({text:publishNow?((error as {code?:string}|null)?.code==="P7503"?"Tidak diterbitkan: HPP belum valid atau sasaran promo tidak lagi tersedia. Periksa data atau simpan sebagai draf.":"Simpan & Terbitkan belum berhasil. Periksa akses, syarat, jadwal, dan versi promo."):"Draf belum tersimpan. Periksa syarat, target, jadwal, dan versi promo, lalu coba lagi."});
   else if(row)setRowStatus({id:row.id,ok:false,text:(error as {code?:string}|null)?.code==="P7503"?"Gagal terbitkan: HPP belum valid atau sasaran promo tidak lagi tersedia.":"Gagal: akses, status, jadwal, atau syarat promo belum valid."});
   else setNotice("Izin belum berubah. Periksa akses dan akun yang dipilih.");
  }
  finally{await load();saving.current=false;setBusy(false)}
 }
 function field(k:keyof Terms,label:string,type="text",min=0){
  const error=formError?.key===k?formError.text:undefined;
  const attrs={"aria-invalid":error?true:undefined,"aria-describedby":error?"promo-error-"+k:undefined};
  const feedback=error?<small role="alert" id={"promo-error-"+k} className="block text-red-700">{error}</small>:null;
  if(["maximum","threshold"].includes(k)||(k==="amount"&&terms.unit==="Rp")){
   const invalid=terms[k]!==""&&!isWholeRupiah(terms[k]);
   return <label>{label}<RupiahInput {...attrs} required={k==="amount"} placeholder={k==="maximum"?"Tanpa batas tambahan":"0"} value={terms[k]} onValue={value=>{
     setFormError(undefined);setTerms(t=>({...t,[k]:value}));
   }}/>{invalid?<small role="alert" className="block text-red-700">{rupiahInputError}</small>:feedback}</label>;
  }
  return <label>{label}<input type={type} {...attrs} required={k!=="min_qty"} maxLength={80} min={type==="number"?min:undefined}
   step={k==="amount"&&terms.unit==="%"?"0.01":type==="number"?1:undefined}
   max={k==="amount"&&terms.unit==="%"?100:undefined}
   value={terms[k]} onChange={e=>{setFormError(undefined);setTerms({...terms,[k]:k==="min_qty"&&e.target.value==="1"?"":e.target.value})}}/>{feedback}</label>
 }
 if(reset)return <p role="alert">Penugasan STORE berubah. Muat ulang halaman.</p>;
 const {formula}=terms;
 const standard=["discount","clearance"].includes(formula);
 const n=Number(qty),v=Number(price),a=Number(terms.amount),b=Number(terms.pack),giftValue=Number(giftPrice),g=Number(giftQty);
 const packValue=choices.reduce((sum,c)=>sum+Number(prices[c.id])*Number(parts[c.id]??1),0);
 const distinct=giftKind!=="same";
 const overlap=distinct&&giftKind===terms.kind&&gifts.some(x=>choices.some(y=>x.id===y.id));
 const gross=mixed?packValue*n:v*n+(distinct?giftValue*g:0);
 const positiveWhole=(value:number)=>Number.isSafeInteger(value)&&value>0;
 const enough=mixed?choices.length>=2&&choices.every(c=>positiveWhole(Number(prices[c.id]))):positiveWhole(v)&&(!distinct||positiveWhole(giftValue));
 const eligible=mixed?n*choices.reduce((s,c)=>s+Number(parts[c.id]??1),0):n;
 const raw=mixed?gross-a*n:distinct?Math.min(Math.floor(n/b),Math.floor(g/Number(terms.bonus)))*Number(terms.bonus)*giftValue:formula==="gift"?Math.floor(n/(b+Number(terms.bonus)))*Number(terms.bonus)*v:
  formula==="bundle"?Math.floor(n/b)*(b*v-a):formula==="special"?n*(v-a):terms.unit==="%"?Math.round(gross*Math.round(a*100)/10000):a;
 const cut=Math.max(0,Math.min(gross,raw,Number(terms.maximum||Number.MAX_SAFE_INTEGER)));
 const moneyPreviewValid=isWholeRupiah(terms.threshold,true)&&isWholeRupiah(terms.maximum,true)&&(terms.unit!=="Rp"||isWholeRupiah(terms.amount));
 const preview=moneyPreviewValid&&eligible>=Number(terms.min_qty)&&gross>=Number(terms.threshold)&&cut>=Number(minimum)?cut:0;
 return <div className="flex min-h-screen bg-stone-50"><Sidebar/><main className="hp-promo p-4 mx-auto max-w-7xl min-w-0 flex-1">
 {eventOnly&&board?.boss&&<a href="/event-refill/" className="text-sm text-teal-800 font-semibold inline-block mb-3">‹ Operasional Event</a>}
 <h1 className="font-bold text-2xl">{eventOnly?<CalendarDays className="inline mr-2" size={24}/>:<Tags className="inline mr-2" size={23}/>} {eventOnly?"Kelola Event":"Manajemen Promo · STORE"}</h1>
 <p>{eventOnly?"Kelola harga, stok, kasir, penjualan, dan penutupan Event.":board?.regular_sales?(board.regular_promo_live?"POS Reguler aktif. Hanya promo disetujui yang bisa dipakai.":"Penjualan reguler aktif. Promo masih OFF; draf tetap bisa disiapkan."):"Mode uji coba. Satu promo dengan penghematan terbesar."}{!eventOnly&&" Harga master tidak berubah."}</p>
 <p role="status" className="my-3 font-semibold">{notice||(!board?"Memeriksa akses STORE…":"")}</p>
 {board&&<>
 <nav className="flex flex-wrap gap-2 border-b my-4">{(eventOnly?[{id:"approval",label:"Ringkasan & Operasional",Icon:ClipboardCheck},{id:"event",label:"Harga & SKU",Icon:CalendarDays},...(board.boss?[{id:"analysis",label:"Analisis Penjualan",Icon:BarChart3}]:[])]:[{id:"regular",label:"Promo Reguler",Icon:Percent},{id:"regularApproval",label:"Persetujuan Promo",Icon:ClipboardCheck},{id:"focus",label:"Produk Fokus POS",Icon:Sparkles}]).map(({id,label,Icon})=><button key={id} type="button" aria-pressed={tab===id} onClick={()=>setTab(id)} className={`flex items-center gap-2 px-4 py-3 ${tab===id?"border-b-2 border-emerald-800 text-emerald-900 font-semibold":"text-slate-600"}`}><Icon size={17}/>{label}</button>)}{!eventOnly&&<a href="/kelola-event/" className="ml-auto inline-flex items-center gap-2 rounded-lg border border-teal-200 px-3 py-2 text-sm font-semibold text-teal-800"><CalendarDays size={17}/>Kelola Event</a>}</nav>
 {tab==="focus"&&<FocusEditor key={actor+board.store} store={board.store}/>}
 {eventOnly&&tab==="analysis"&&(board.boss?<EventSalesAnalysis key={actor+board.store} store={board.store}/>:<p>Analisis khusus Owner/Admin STORE.</p>)}
 {eventOnly&&<div hidden={tab==="analysis"}>
 {catalogState==="ready"&&catalog?<EventPrices approval={tab==="approval"} visible={tab==="event"||tab==="approval"} key={actor+board.store} store={board.store} actor={actor} boss={board.boss} owner={board.owner===true} catalog={catalog} dedicated onPrices={()=>setTab("event")} onOverview={()=>setTab("approval")}/>:<section className="rounded-xl border border-teal-200 bg-white p-5 space-y-2">
  <h2 className="text-base font-semibold">{catalogState==="error"?"Katalog harga Event belum tersedia":"Memuat katalog harga Event…"}</h2>
  <p role={catalogState==="error"?"alert":"status"} className="text-sm text-slate-700">{catalogState==="error"?"Koneksi katalog belum berhasil. Draf sebelumnya tetap tersimpan; tidak perlu mengubah atau mengimpor ulang SKU. Coba muat ulang katalog.":"Tunggu sampai katalog siap agar setiap SKU dapat divalidasi dengan benar."}</p>
  <button type="button" disabled={catalogState==="loading"} className="rounded-lg border border-teal-300 px-4 py-2 font-semibold text-teal-800 disabled:opacity-50" onClick={()=>setCatalogRetry(n=>n+1)}><RefreshCw size={16} className="inline mr-2"/>Muat ulang katalog</button>
 </section>}
 </div>}<div hidden={eventOnly||tab!=="regular"}>
 {board.boss&&<details className="my-4"><summary>Izin khusus Sales Coordinator</summary>
 <p>Hanya promo STORE. Gunakan ID profil akun yang sudah diverifikasi.</p>
 <input className="p-2 border w-full" placeholder="UUID profil" value={person} onChange={e=>assign(e.target.value)}/>
 <button disabled={busy||!person} className={btn} onClick={()=>act("grant")}>Beri izin</button>
 <button disabled={busy||!person} className="p-3" onClick={()=>act("revoke")}>Cabut izin</button></details>}
 <div className="grid gap-4 lg:grid-cols-[minmax(0,7fr)_minmax(0,3fr)] items-start"><form className="rounded-xl bg-white p-4 shadow-sm" onSubmit={e=>{e.preventDefault();const submitter=(e.nativeEvent as SubmitEvent).submitter;void act(editing?"edit":"create",editing,submitter instanceof HTMLButtonElement&&submitter.value==="publish")}}>
 <h2 className="font-bold mb-3">{editing?"Ubah dan kembalikan ke draf":"Buat draf"}</h2>
 <fieldset disabled={busy} className="grid gap-3 sm:grid-cols-2 [&_input]:border [&_select]:border [&_input]:rounded-lg [&_select]:rounded-lg [&_input]:p-2 [&_select]:p-2 [&_input]:w-full [&_select]:w-full [&_label]:min-w-0">
 {field("title","Nama promo")}
 <label>Skema<select value={formula} onChange={e=>{resetSelectors();setTerms({...terms,kind:"sku",formula:e.target.value,amount:e.target.value==="gift"?"1":"",unit:"Rp",pack:"2",bonus:"1"})}}>
 <option value="discount">Diskon</option><option value="special">Harga spesial per unit</option><option value="gift">Beli X gratis Y</option><option value="bundle">Harga bundel</option><option value="clearance">Clearance · potongan</option></select></label>
 {formula==="bundle"&&<label>Susunan<select value={mixed?"mix":"same"} onChange={e=>{resetSelectors();setMixed(e.target.value==="mix");setTerms({...terms,kind:"sku",pack:"2"})}}><option value="same">SKU sama</option><option value="mix">Kombinasi SKU</option></select></label>}
 {formula==="gift"&&<label>Hadiah Y<select value={giftKind} onChange={e=>{setGiftKind(e.target.value);setGifts([]);setGiftQuery("");if(terms.kind==="cart"){setTerms({...terms,kind:"sku"})}}}><option value="same">SKU yang sama</option><option value="sku">SKU hadiah</option><option value="category">Kategori hadiah</option></select></label>}
 <label>{distinct?"Syarat beli X":"Sasaran"}<select disabled={mixed} value={terms.kind} onChange={e=>{pick([]);search("");setTerms({...terms,kind:e.target.value})}}><option value="sku">SKU</option><option value="category">Kategori</option>{!distinct&&<option value="cart">Seluruh keranjang</option>}</select></label>
 {terms.kind!=="cart"&&<div><label>{terms.kind==="sku"?"Cari produk atau SKU":"Cari kategori"}<WmsSearchField aria-label={terms.kind==="sku"?"Cari produk atau SKU":"Cari kategori"} autoComplete="off" value={query} maxLength={80} placeholder={terms.kind==="sku"?"Contoh: Venisha, T142, atau T142-Black":undefined} onChange={e=>search(e.target.value)} onClear={()=>{search("");show([]);setSearchState("idle");}}/></label>
 {terms.kind==="sku"?<div className="mt-2 max-h-64 overflow-y-auto rounded-lg">
  {(query.trim().length<2||searchState==="loading"||searchState==="error"||(searchState==="done"&&!matchedProducts.length))&&<small role="status" className="text-slate-600">{query.trim().length<2?"Ketik minimal 2 karakter.":searchState==="loading"?"Mencari produk STORE…":searchState==="error"?"Pencarian belum berhasil. Coba ulang.":"Produk atau SKU tidak ditemukan di STORE."}</small>}
  {matchedProducts.map(group=>{
   const open=skuOpen[group.id]??group.items.some(v=>v.exact_sku);
   return <div key={group.id} className="mb-1 rounded-lg border border-slate-200 bg-white">
    <button className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left" type="button" aria-expanded={open} onClick={()=>setSkuOpen(prev=>({...prev,[group.id]:!open}))}>
     <span className="min-w-0 break-words"><b>{group.name}</b>{group.code&&<small className="ml-2">{group.code}</small>}</span><small className="shrink-0">{group.items.length} varian · {open?"▴":"▾"}</small>
    </button>
    {open&&<div className="border-t border-slate-100">{group.items.map(v=>{
     const selected=choices.some(x=>x.id===v.id);
     return <label className="flex min-h-10 items-center gap-2 px-3 py-1" key={v.id}>
      <input type="checkbox" style={{width:"auto"}} checked={selected} disabled={!selected&&choices.length>=100} onChange={()=>pick(prev=>prev.some(x=>x.id===v.id)?prev.filter(x=>x.id!==v.id):prev.length>=100?prev:[...prev,{id:v.id,label:v.label}])}/>
      <span className="min-w-0 break-words">{v.label}{(v.color||v.size)&&<small className="ml-2">{[v.color,v.size].filter(Boolean).join(" · ")}</small>}</span>
     </label>;
    })}</div>}
   </div>;
  })}
  {results.length>=80&&<small>Hasil dibatasi. Ketik SKU yang lebih spesifik.</small>}
 </div>:<div className="max-h-40 overflow-auto">{results.filter(x=>!choices.some(y=>y.id===x.id)).map(x=><button className="p-2" type="button" key={x.id} onClick={()=>pick([...choices,x])}>+ {x.label}</button>)}</div>}
 {searchState==="error"&&<button type="button" className="mt-2 rounded-lg border border-teal-300 px-3 py-1 text-sm" onClick={()=>setSearchRetry(n=>n+1)}><RefreshCw size={14} className="inline mr-1"/>Coba lagi</button>}
 {choices.map(x=><button aria-label={"Lepas "+x.label} className="p-2 bg-emerald-100 rounded m-1" type="button" key={x.id} onClick={()=>pick(choices.filter(y=>y.id!==x.id))}>{x.label} ×</button>)}</div>}
 {terms.kind==="sku"&&catalogState!=="ready"&&<div className="sm:col-span-2 rounded-lg border border-teal-200 p-3 text-sm"><p role="status">{catalogState==="error"?"Katalog daftar SKU belum tersedia. Pilihan produk tetap tersimpan.":"Memuat katalog untuk tambah beberapa SKU…"}</p>{catalogState==="error"&&<button type="button" className="mt-2 rounded-lg border border-teal-300 px-3 py-2" onClick={()=>setCatalogRetry(n=>n+1)}><RefreshCw size={16} className="inline mr-2"/>Muat ulang katalog</button>}</div>}
 {catalog&&terms.kind==="sku"&&<Bulk catalog={catalog} matchIds={results.some(r=>r.rank===0||r.exact_sku)?[]:results.map(r=>r.product_id??"")} choices={choices} apply={items=>{pick(items);search("");show([])}} amount={terms.amount} special={formula==="special"}/>}
 {mixed&&<div>{choices.map(c=><label key={c.id}>Jumlah {c.label} per paket<input type="number" min="1" max="9999" required value={parts[c.id]??"1"} onChange={e=>setParts({...parts,[c.id]:e.target.value})}/></label>)}<small>Pilih minimal dua SKU. Hanya paket lengkap yang dihitung.</small></div>}
 {distinct&&<div><label>Cari hadiah {giftKind==="sku"?"SKU":"kategori"}<WmsSearchField value={giftQuery} maxLength={80} onChange={e=>setGiftQuery(e.target.value)} onClear={()=>{setGiftQuery("");setMatches([]);}}/></label>
 <p role="status" className="text-sm text-slate-600">{giftSearchState==="loading"?"Mencari hadiah…":giftSearchState==="error"?"Pencarian hadiah belum berhasil.":giftSearchState==="done"&&!matches.length?"Hadiah tidak ditemukan.":""}</p>{giftSearchState==="error"&&<button type="button" className="rounded-lg border border-teal-300 px-3 py-1 text-sm" onClick={()=>setGiftSearchRetry(n=>n+1)}><RefreshCw size={14} className="inline mr-1"/>Coba lagi</button>}
 <div className="max-h-40 overflow-auto">{matches.filter(x=>!gifts.some(y=>y.id===x.id)).map(x=><button type="button" key={x.id} className="p-2" onClick={()=>setGifts([...gifts,x])}>Hadiah + {x.label}</button>)}</div>
 {gifts.map(x=><button className="p-2 bg-emerald-100 rounded m-1" type="button" key={x.id} onClick={()=>setGifts(gifts.filter(y=>y.id!==x.id))}>{x.label} ×</button>)}
 <p role={overlap?"alert":undefined}>Target pembelian dan hadiah tidak boleh beririsan. Pindai semua hadiah. Prioritas harga hadiah tertinggi.</p></div>}

 {!mixed&&["gift","bundle"].includes(formula)&&<>{field("pack",formula==="gift"?"Beli X":"Isi bundel","number",formula==="gift"?1:2)}
 {formula==="gift"&&field("bonus","Gratis Y","number",1)}
 {!distinct&&<small>Per SKU yang sama, gabung semua rak. Hanya kelompok lengkap termasuk unit gratis di keranjang.</small>}</>}
 {standard&&<label>Jenis diskon<select value={terms.unit} onChange={e=>setTerms({...terms,unit:e.target.value,amount:""})}><option>%</option><option>Rp</option></select></label>}
 {formula!=="gift"&&field("amount",standard?(terms.unit==="Rp"?"Potongan nominal (Rp)":"Diskon (%)"):formula==="bundle"?"Harga bundel (Rp)":"Harga per unit (Rp)","number",terms.unit==="%"?0.01:1)}
 <details className="sm:col-span-2" key={editing?.id??"new"}>
 <summary>Syarat tambahan</summary>
 <div className="grid gap-3 sm:grid-cols-2">
 {([{key:"threshold",off:"0",label:"Minimum belanja",help:"Dihitung dari subtotal sebelum diskon.",input:"Nominal minimum belanja (Rp)"},
    {key:"min_qty",off:"1",label:"Minimal jumlah barang promo",help:"Hanya menghitung barang yang masuk sasaran promo.",input:"Jumlah minimum (pcs)"}] as const).map(({key,off,label,help,input})=>
  <div key={key}><label className="flex items-center gap-2"><input style={{width:"auto"}} type="checkbox" checked={terms[key]!==off} onChange={e=>{setFormError(undefined);setTerms({...terms,[key]:e.target.checked?"":off})}}/>{label}</label>
   {terms[key]!==off&&<>{field(key,input,"number",key==="min_qty"?2:1)}<small>{help}</small></>}
  </div>)}
 {field("maximum","Maksimum potongan (Rp)","number",1)}
 {Number(minimum)>0&&<small>Aturan lama tetap berlaku: minimum potongan Rp{format(minimum)}.</small>}
 </div></details>
 {field("starts","Mulai WIB","datetime-local")}
 <div><label className="flex items-center gap-2"><input style={{width:"auto"}} type="checkbox" checked={terms.ends===noEnd} onChange={e=>{setFormError(undefined);setTerms({...terms,ends:e.target.checked?noEnd:""});}}/>Tanpa tanggal berakhir</label>
 {terms.ends===noEnd?<small>Berlaku setelah disetujui dan waktu mulai tiba, sampai dinonaktifkan.</small>:field("ends","Berakhir WIB","datetime-local")}</div>
 <small className="sm:col-span-2">Di bawah minimum, promo dilewati. Perubahan membatalkan persetujuan lama.</small>
 <details className="sm:col-span-2 bg-emerald-50 p-3"><summary>Simulasi {mixed?"paket lengkap":distinct?"satu SKU beli dan satu hadiah":"satu SKU sesuai"}</summary>
 {mixed?choices.map(c=><label key={c.id}>Harga satuan {c.label}<input type="number" min={1} value={prices[c.id]??""} onChange={e=>setPrices({...prices,[c.id]:e.target.value})}/></label>):
 <label>Harga normal (Rp)<input type="number" min={1} value={price} onChange={e=>setPrice(e.target.value)}/></label>}
 {distinct&&<><label>Harga satuan hadiah<input type="number" min={1} value={giftPrice} onChange={e=>setGiftPrice(e.target.value)}/></label><label>Unit hadiah dipindai<input type="number" min={0} value={giftQty} onChange={e=>setGiftQty(e.target.value)}/></label></>}
 <label>{mixed?"Paket":"Unit"}<input type="number" min={1} value={qty} onChange={e=>setQty(e.target.value)}/></label>
 {moneyPreviewValid&&enough&&n>0&&terms.amount&&Number.isSafeInteger(preview)&&<b>Hemat Rp{preview.toLocaleString("id-ID")} · Neto Rp{(gross-preview).toLocaleString("id-ID")}</b>}</details>
 {board.boss&&wholeNote(terms)&&<small className="sm:col-span-2 font-semibold text-amber-800">Diskon 100% dapat menggratiskan seluruh nota. Simpan draf tidak mengaktifkannya.</small>}
 {formSuccess&&<p role="status" className="sm:col-span-2 text-emerald-900">{formSuccess}</p>}
 {formError&&!formError.key&&<p role="alert" className="sm:col-span-2 text-red-700">{formError.text}</p>}
 <button disabled={overlap||(distinct&&!gifts.length)||(mixed&&choices.length<2)||(terms.kind!=="cart"&&!choices.length)} className={btn}><Save size={16} className="inline mr-2"/>Simpan draf</button>
 {canSavePublish&&<button type="submit" value="publish" disabled={overlap||(distinct&&!gifts.length)||(mixed&&choices.length<2)||(terms.kind!=="cart"&&!choices.length)} className={btn}>Simpan &amp; Terbitkan</button>}{editing&&<button type="button" onClick={()=>edit()}><WmsActionIcon name="close"/>Batal</button>}
 </fieldset></form><aside className="bg-white rounded-xl p-4 shadow-sm lg:sticky lg:top-4"><h2 className="font-bold"><Calculator size={18} className="inline mr-2"/>Ringkasan Promo</h2><p className="mt-3 text-slate-600">{choices.length} target terpilih</p><p className="mt-2 text-2xl font-bold text-emerald-800">{moneyPreviewValid&&formula==="special"&&Number(terms.amount)>0?"Rp"+format(terms.amount):moneyPreviewValid&&enough?"Rp"+format(String(gross-preview)):"—"}</p><small>{formula==="special"?"Harga per unit":"Neto simulasi"}</small><p className="mt-3 text-sm">Harga master tidak berubah.</p></aside></div></div><div hidden={eventOnly||tab!=="regularApproval"}>
 <h2 className="mt-6 font-bold">Persetujuan promo reguler · WIB</h2>
 {board.rows.map(r=><article key={r.id} className="bg-white rounded-xl shadow-sm p-4 mt-3 break-words">
 <strong>{r.title} · {r.phase==="active"&&board.regular_sales?(board.regular_promo_live?"Aktif":"Jadwal siap · promo OFF"):phases[r.phase]??r.phase}</strong>
 <p>{r.mine?"Saya":r.author_role.replaceAll("_"," ")} · v{r.rev} · {r.kind==="cart"?"Keranjang":r.kind+" "+(r.choices??[]).map(x=>x.label+(r.components[x.id]?" × "+r.components[x.id]:"")).join(", ")}</p>
 <p>{r.formula==="gift"?"Beli "+r.pack+" gratis "+r.bonus+" "+(r.gift_kind==="same"?"SKU sama":r.gift_kind+" "+(r.rewards??[]).map(x=>x.label).join(", ")):r.formula==="bundle"?"Bundel "+(Object.keys(r.components).length?"kombinasi":r.pack)+" = Rp"+r.amount:r.formula+" "+r.amount+" "+r.unit}{Number(r.min_qty)>1?" · Min. "+r.min_qty+" pcs":""}{Number(r.threshold)>0?" · Belanja min. Rp"+format(String(r.threshold)):""}{Number(r.minimum)>0?" · Min. potongan Rp"+format(String(r.minimum)):""}{Number(r.maximum)<Number.MAX_SAFE_INTEGER?" · Maks. potongan Rp"+format(String(r.maximum)):""}</p>
 {board.boss&&<p>Margin minimum konservatif per unit · {r.margin==null?"HPP belum valid":"Rp"+r.margin.toLocaleString("id-ID")}</p>}
 {r.hpp_issue&&<p className="text-amber-800" role="status">Riwayat HPP belum valid: {r.hpp_issue.skus.join(", ")}{r.hpp_issue.count>r.hpp_issue.skus.length?" dan "+(r.hpp_issue.count-r.hpp_issue.skus.length)+" SKU lain":""}. {(r.full_note_voucher||r.full_note_gift)?"Promo tidak dihitung sebagian; lengkapi HPP barang yang akan dijual.":r.partial_hpp&&(r.scope_snapshot||r.state!=="approved")?"SKU ini tidak ikut cakupan diskon sampai HPP valid dan revisi promo disetujui.":"Lengkapi di Master Product & SKU sebelum menyetujui."}</p>}
 {r.full_note_gift?<p className="text-teal-800">GIFT 100% seluruh nota: semua SKU reguler siap jual dengan HPP valid, termasuk SKU baru. Kasir wajib pilih manual.</p>:r.full_note_voucher?<p className="text-teal-800">Voucher nota berlaku untuk seluruh barang siap jual dengan HPP valid, termasuk SKU baru dan perubahan harga. Maksimum Rp1.000.000 per nota.</p>:r.scope_snapshot&&<p className="text-slate-600">Harga jual atau HPP naik tidak membatalkan promo untuk SKU yang sudah disetujui dan HPP-nya valid. Cakupan dan syarat tetap. SKU baru atau harga jual turun perlu ditinjau ulang.</p>}
 {board.boss&&r.hpp_warning&&<p role="status" className="mt-2 rounded-lg bg-amber-50 p-2 font-semibold text-amber-900">Periksa margin: setelah HPP naik, harga promo bisa di bawah modal. Promo tetap aktif.</p>}
 {r.needs_reapproval&&<p className="text-amber-800" role="status">Persetujuan lama belum punya rincian SKU yang bisa diverifikasi. Tinjau dan terbitkan ulang promo ini sekali.</p>}
 <p>{r.starts.replace("T"," ")} · {r.ends===noEnd?"Tanpa tanggal berakhir":"Berakhir "+r.ends.replace("T"," ")}</p>
 {r.ends===noEnd&&r.kind==="cart"&&["discount","clearance"].includes(r.formula)&&r.unit==="%"&&Number(r.amount)===100&&
  <p className="font-semibold text-amber-800">{Number(r.maximum)===Number.MAX_SAFE_INTEGER?"Seluruh nota gratis · tanpa tanggal berakhir.":"Diskon 100% nota dengan batas potongan · tanpa tanggal berakhir."}</p>}
 {rowStatus?.id===r.id&&<p role={rowStatus.ok?"status":"alert"} className={rowStatus.ok?"text-emerald-900":"text-red-700"}>{rowStatus.text}</p>}
 <fieldset disabled={busy} className="mt-2 flex flex-wrap gap-2">
 {r.mine&&r.state!=="submitted"&&!(board.regular_sales&&r.state==="approved")&&<button className={btn} onClick={()=>{edit(r);setTab("regular")}}><WmsActionIcon name="edit"/>Ubah</button>}
 {board.boss&&r.mine&&r.state==="draft"&&r.phase!=="expired"&&r.margin!=null&&(!r.hpp_issue||r.partial_hpp)&&<button className={btn} onClick={()=>act("publish",r)}>Terbitkan</button>}
 {r.mine&&r.state==="draft"&&r.phase!=="expired"&&<button className={btn} onClick={()=>act("submit",r)}><Send size={16} className="inline mr-2"/>Ajukan</button>}
 {board.manager&&r.state==="approved"&&<button className="border rounded px-3" onClick={()=>act("deactivate",r)}>Nonaktifkan</button>}
 {r.review&&(!r.gifts.length||r.gifts.length===r.rewards?.length)&&(r.kind==="cart"||r.targets.length===r.choices?.length)&&<><button className={btn} disabled={!!r.hpp_issue&&!r.partial_hpp} onClick={()=>act("approve",r)}><WmsActionIcon name="approval"/>Setujui</button><button className="px-4 border rounded-lg" onClick={()=>act("reject",r)}>Tolak</button></>}
 </fieldset></article>)}</div></>}
 </main></div>
}