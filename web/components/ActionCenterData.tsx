"use client";
import {createContext,useCallback,useContext,useEffect,useMemo,useRef,useState,type ReactNode} from "react";
import {createClient} from "@/utils/supabase/client";
import {Bell,ArrowRight} from "lucide-react";
import Link from "next/link";
export type ActionItem={id:string;module:string;title:string;detail:string;scope:string;state:"Segera"|"Terlambat"|"Menunggu";at:string;pic:string;mine:boolean;action:string;href:string;kind:string};
type Snapshot={rows:ActionItem[];failures:string[];checked:string[];as_of:string;role:string;pos_store?:string|null;adjustment_warehouses?:{id:string;name:string}[]};
type Model={data:Snapshot|null;items:ActionItem[];loading:boolean;error:boolean;refresh:()=>void};
const Context=createContext<Model>({data:null,items:[],loading:true,error:false,refresh:()=>{}});
const allowedLinks=new Set(["/pos/","/pos/?tindakan=koreksi","/pos/?persetujuan=1","/pos/?tindakan=pembatalan","/stock-movement/transfer/","/stock-movement/pantau-retur-vendor/","/stock-opname/","/products/","/event-refill/","/event-refill/?koreksi=1","/event-refill/?koreksiDisplay=1","/event-refill/?koreksiCepat=1","/pos-promos/","/kelola-event/","/stock-movement/adjustment/"]);
const uuidPattern=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function validRow(a:ActionItem){return a&&typeof a.id==="string"&&["Segera","Terlambat","Menunggu"].includes(a.state)&&(allowedLinks.has(a.href)||/^\/finance-audit\/\?mode=(event|regular)&shift=[0-9a-f-]{36}$/i.test(a.href)||/^\/event-refill\/\?permintaan=1&request=[0-9a-f-]{36}$/i.test(a.href)||/^\/pos\/\?event=[0-9a-f-]{36}$/i.test(a.href));}
export function ActionCenterProvider({children}:{children:ReactNode}){
 const db=useMemo(()=>createClient(),[]);const [data,setData]=useState<Snapshot|null>(null),[loading,setLoading]=useState(true),[error,setError]=useState(false),[local,setLocal]=useState<ActionItem[]>([]);
 const active=useRef(true), busy=useRef(false), version=useRef(0), actor=useRef(""), last=useRef(0);
 const read=useCallback(async(force=false)=>{
  if(busy.current||(!force&&(document.visibilityState==="hidden"||Date.now()-last.current<45000)))return;busy.current=true;const v=version.current;
  try{
   const user=await db.auth.getUser();if(!active.current||v!==version.current)return;
   if(user.error||!user.data.user){actor.current="";setData(null);setLocal([]);setError(false);return;}
   if(actor.current!==user.data.user.id){actor.current=user.data.user.id;setData(null);setLocal([]);}
   const r=await db.rpc("wms_action_center_v1");if(!active.current||v!==version.current)return;
   if(r.error||!Array.isArray(r.data?.rows)||!Array.isArray(r.data?.checked)||!Array.isArray(r.data?.failures)||!r.data.rows.every(validRow))throw Error("invalid");
   const original=r.data as Snapshot;
   if(original.role==="finance"){original.rows=[];original.failures=[];original.checked=[];original.pos_store=null;original.adjustment_warehouses=[];}
   // Finance alerts have their own fast, role-gated RPC; never suppress the existing center.
   const f=await db.rpc("wms_finance_alerts_v1");if(!active.current||v!==version.current)return;
   if(!f.error&&Array.isArray(f.data)&&f.data.every(validRow)){original.rows=[...original.rows,...f.data];original.checked=[...original.checked,"Audit Finance"];}
   else if(f.error){original.failures=[...original.failures,"Audit Finance"];}
   const snapshot={...original,rows:original.rows.map(x=>{const sale=x.id.startsWith("event-void:")?x.id.slice("event-void:".length):"";if(x.kind==="event-void"&&["owner","admin","sales_coordinator"].includes(original.role)&&uuidPattern.test(sale)&&(x.href==="/pos-promos/"||x.href==="/pos/?persetujuan=1"))return {...x,href:"/pos/event-void/?sale="+sale,action:"Tinjau void"};return x.href==="/pos-promos/"&&["event-payment","event-void","event-approval"].includes(x.kind)?{...x,href:"/kelola-event/",action:"Buka Kelola Event"}:x;})};setData(snapshot);setError(false);last.current=Date.now();
   const own:ActionItem[]=[];
   if(snapshot.pos_store){
    try{const p=JSON.parse(localStorage.getItem("pos-v1:"+actor.current+":"+snapshot.pos_store)||"null");
    if(p?.store===snapshot.pos_store&&typeof p.request==="string"&&/^[0-9a-f-]{36}$/i.test(p.request)&&!snapshot.rows.some(x=>x.id==="payment:"+p.request)){
     own.push({id:"payment:"+p.request,module:"Kasir Store",title:"Transaksi tertunda di perangkat ini",detail:"Cek status transaksi dan cocokkan pembayaran. Jangan tagih ulang.",scope:"Offline Store",state:p.confirmed?"Segera":"Menunggu",at:"",pic:"Anda",mine:true,action:"Cek status",href:"/pos/",kind:"payment"});
    }}catch{/* No usable local entry. */}
   }
   for(const w of snapshot.adjustment_warehouses||[]){
    if(!uuidPattern.test(w.id))continue;
    try{const draft=JSON.parse(localStorage.getItem("wms-adjustment-v64:"+actor.current+":"+w.id)||"null");
     if(draft?.pending?.p_warehouse_id===w.id&&typeof draft.pending.p_request_id==="string"&&uuidPattern.test(draft.pending.p_request_id)){
      own.push({id:"adjustment:"+draft.pending.p_request_id,module:"Penyesuaian Stok",title:"Penyesuaian tertunda di perangkat ini",detail:"Periksa status permintaan yang sama. Jangan membuat pengajuan ulang.",scope:w.name,state:"Segera",at:"",pic:"Anda",mine:true,action:"Buka penyesuaian",href:"/stock-movement/adjustment/?adjustmentWarehouse="+encodeURIComponent(w.id)+"&adjustmentRequest="+encodeURIComponent(draft.pending.p_request_id),kind:"adjustment"});
     }else if(Array.isArray(draft?.rows)&&draft.rows.length&&typeof draft.date==="string"&&draft.date<new Intl.DateTimeFormat("sv-SE",{timeZone:"Asia/Jakarta",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date())){
      own.push({id:"adjustment-draft:"+w.id,module:"Penyesuaian Stok",title:"Draf penyesuaian perlu dicek ulang",detail:"Saldo bisa berubah. Perbarui saldo dan cocokkan fisik.",scope:w.name,state:"Menunggu",at:"",pic:"Anda",mine:true,action:"Buka draf",href:"/stock-movement/adjustment/?adjustmentWarehouse="+encodeURIComponent(w.id)+"&adjustmentDraft=1",kind:"adjustment"});
     }
    }catch{/* No usable local draft. */}
   }
   setLocal(own);
  }catch{if(active.current&&v===version.current){setError(true);setData(null);setLocal([]);last.current=Date.now();}}
  finally{busy.current=false;if(active.current)setLoading(false);}
 },[db]);
 useEffect(()=>{active.current=true;void read(true);const timer=setInterval(()=>void read(),60000),focus=()=>void read(),visible=()=>{if(document.visibilityState==="visible")void read();};
  window.addEventListener("focus",focus);document.addEventListener("visibilitychange",visible);
  const {data:listener}=db.auth.onAuthStateChange((event,session)=>{if(event==="SIGNED_OUT"||event==="USER_UPDATED"||(actor.current&&session?.user.id!==actor.current)){version.current++;actor.current="";setData(null);setLocal([]);setError(false);last.current=0;if(event!=="SIGNED_OUT")setTimeout(()=>void read(true),200);}else if(event==="SIGNED_IN"&&!actor.current)setTimeout(()=>void read(true),200);});
  return()=>{active.current=false;version.current++;clearInterval(timer);window.removeEventListener("focus",focus);document.removeEventListener("visibilitychange",visible);listener.subscription.unsubscribe();};
 },[db,read]);
 const refresh=useCallback(()=>void read(true),[read]);
 const items=useMemo(()=>[...(data?.rows||[]),...local],[data,local]);
 return <Context.Provider value={{data,items,loading,error,refresh}}>{children}</Context.Provider>;
}
export const useActionCenter=()=>useContext(Context);
export function ActionBadge({count}:{count:number}){return count>0?<span aria-label={count+" tindakan"} className="inline-flex min-w-5 h-5 items-center justify-center rounded-full bg-rose-100 px-1.5 !text-rose-900 text-[11px] font-bold">{count>99?"99+":count}</span>:null;}
export function DashboardActions(){const {items,error,data}=useActionCenter();if(!items.length&&!error&&!data?.failures.length)return null;return <Link href="/action-center/" className="rounded-xl border border-teal-200 bg-white px-4 py-3 flex gap-3 items-center"><span className="rounded-lg bg-teal-50 text-teal-800 p-2"><Bell size={20}/></span><div className="flex-1"><b className="text-sm text-teal-950">Pusat Tindakan</b><p className="text-xs text-slate-600">{error?"Belum dapat memeriksa tugas":items.length+" tindakan perlu diselesaikan"}{data?.failures.length?" · Sebagian data belum tersedia":""}</p></div><ActionBadge count={items.length}/><ArrowRight size={17}/></Link>;}
