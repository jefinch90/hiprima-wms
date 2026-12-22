"use client";
import {useEffect,useState} from "react";
import {createClient} from "@/utils/supabase/client";
import {WmsSearchField} from "@/components/wms/SearchControls";


type RecordRow={id:string;at_time:string;action:string;tender?:string;net?:number;
 lines?:{sku:string;qty:string;price:string;net?:string}[];
 promo:string;rev:number;stamp:string;title:string;starts:string;ends:string;state:string};
const stamp=(date:string)=>new Date(date).toLocaleString("id-ID",{timeZone:"Asia/Jakarta"})+" WIB";
const money=(value:number)=>"Rp"+value.toLocaleString("id-ID");
export default function ReadHistory({op}:{op:"pos"|"promo"}){
 const [rows,setRows]=useState<RecordRow[]>([]),[offset,page]=useState(0),[filter,search]=useState("");
 const [status,message]=useState("Memuat…");
 useEffect(()=>{
  let current=true;
  message("Memuat…");setRows([]);
  void (async()=>{
   const {data,error}=await createClient().rpc("wms_scom_read_v1",{op,start_row:offset});
   if(!current)return;
   if(error||!Array.isArray(data)){message("Riwayat tidak tersedia.");return}
   setRows(data);message("");
  })();
  return ()=>{current=false};
 },[op,offset]);
 const visible=rows.filter(r=>JSON.stringify(r).toLowerCase().includes(filter.trim().toLowerCase()));
 return <section className="my-4 rounded-xl bg-white p-4 shadow-sm">
 <h2 className="font-bold">{op==="pos"?"Riwayat transaksi dan shift":"Riwayat promo · status saat perubahan"}</h2>
 <WmsSearchField aria-label="Cari di halaman ini" className="my-2 border rounded p-2 max-w-full" placeholder="Cari di halaman ini" value={filter} onChange={e=>search(e.target.value)} onClear={()=>{search("");}}/>
 <p role="status">{status||(!visible.length?"Tidak ada hasil.":op==="pos"?"Neto hasil halaman ini "+money(visible.reduce((sum,r)=>sum+(r.action==="close"?0:Number(r.net??0)),0)):"")}</p>
 {visible.map(r=>op==="pos"?<details className="border-t py-2 break-words" key={r.id}>
 <summary>{stamp(r.at_time)} · {r.action} {r.tender} {r.net!=null&&money(r.net)}</summary>
 <p>{r.id}</p>{r.lines?.map((l,i)=><p key={i}>{l.sku} · {l.qty} × {money(Number(l.price))} {l.net!=null&&" · Neto "+money(Number(l.net))}</p>)}
 </details>:<p className="border-t py-2 break-words" key={r.promo+r.rev}>{r.title} · v{r.rev} · {r.action} · {r.state} · {stamp(r.stamp)}<br/>{stamp(r.starts)} – {stamp(r.ends)}</p>)}
 <div className="flex gap-4 mt-2">
 <button disabled={!offset} onClick={()=>page(offset-50)}>Sebelumnya</button>
 <button disabled={rows.length!==50} onClick={()=>page(offset+50)}>Berikutnya</button></div></section>
}
