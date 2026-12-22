"use client";

import {useEffect,useMemo,useRef,useState} from "react";
import Link from "next/link";
import {Settings2} from "lucide-react";
import WmsInsightHero from "@/components/wms/InsightHero";
import Sidebar from "@/components/Sidebar";
import {createClient} from "@/utils/supabase/client";
import {WmsSearchField,WmsActionIcon} from "@/components/wms/SearchControls";


type Customer={id:string;name:string;phone_hint:string;created_at:string;visits:number;last_visit:string|null;net:number};
type Listing={stats:{profiles:number;single_visit:number;repeat_visit:number;active_30:number;inactive_30:number;birthdays:number};total:number;rows:Customer[]};
type Ticket={id:string;receipt:string;at_time:string;method:string;paid:number;discounts:number;delta:number;net:number;items:{sku:string;product:string;qty:number}[];
 corrections:{kind:string;at_time:string;delta:number}[]};
type Detail={profile:{name:string;phone:string;registered:string;birthday:string|null;whatsapp:boolean};
 summary:{receipts:number;visits:number;last_visit:string|null;net:number};
 history:Ticket[];loyalty:{active:boolean;balance:number|null;joined:string|null;
 history:{id:string;receipt:string;earned:number;spent:number;balance_after:number;recorded_at:string}[]}};
const num=new Intl.NumberFormat("id-ID");
const rupiah=(v:number)=>"Rp"+num.format(v);
const date=new Intl.DateTimeFormat("id-ID",{timeZone:"Asia/Jakarta",dateStyle:"medium",timeStyle:"short"});
const when=(s:string|null)=>s?date.format(new Date(s))+" WIB":"—";
const size=25;
const field="block w-full min-w-0 rounded-lg border border-emerald-900/20 bg-white px-3 py-2.5 text-base text-emerald-950";
const button="rounded-lg border border-emerald-900/20 bg-white px-3 py-2 text-sm font-semibold text-emerald-900 hover:bg-emerald-50 focus-visible:outline-2 disabled:opacity-40";
const primary="rounded-lg bg-emerald-900 px-4 py-2.5 text-sm font-semibold text-white hover:bg-emerald-800 focus-visible:outline-2 disabled:opacity-40";
const card="rounded-2xl border border-emerald-900/15 bg-white p-4 sm:p-5";
function Metric({label,value}:{label:string;value:string|number}){
 return <div className="min-w-0 rounded-xl border border-emerald-900/10 bg-emerald-50/70 px-3 py-2.5"><span className="block text-xs text-emerald-900/80">{label}</span><strong className="block break-words text-lg tabular-nums">{value}</strong></div>;
}
function Pages({offset,total,busy,change}:{offset:number;total:number;busy:boolean;change:(n:number)=>void}){
 return total>size?<div className="mt-4 flex flex-wrap items-center justify-between gap-2"><button className={button} disabled={!offset||busy} onClick={()=>change(offset-size)}>Sebelumnya</button><small>{offset+1}–{Math.min(offset+size,total)} dari {total}</small><button className={button} disabled={busy||offset+size>=total||offset+size>20000} onClick={()=>change(offset+size)}>Berikutnya</button></div>:null;
}
export default function StoreCrm(){
 const db=useMemo(()=>createClient(),[]);
 const generation=useRef(0);
 const [canManageLoyalty,setCanManageLoyalty]=useState(false);
 const [query,setQuery]=useState(""),[birthday,setBirthday]=useState(false);
 const [list,setList]=useState<Listing>(),[detail,setDetail]=useState<Detail>();
 const [selected,select]=useState(""),[listOffset,listAt]=useState(0),[historyOffset,historyAt]=useState(0);
 const [filter,setFilter]=useState({query:"",birthday:false});
 const [busy,setBusy]=useState(true),[error,setError]=useState("");
 async function listCustomers(values:{query:string;birthday:boolean},offset:number){
  const seq=++generation.current;setBusy(true);setError("");setList(undefined);
  const r=await Promise.resolve(db.rpc("wms_store_crm_v1",{p:{op:"list",offset,...values}})).catch(()=>null);
  if(seq!==generation.current)return;
  if(r&&!r.error&&Array.isArray(r.data?.rows)&&r.data?.stats){setList(r.data);listAt(offset);setFilter(values);}
  else setError(r?.error?.message==="Akses CRM STORE ditolak"?"CRM hanya tersedia untuk Owner/Admin yang berwenang di STORE.":"Daftar pelanggan belum bisa dibuka. Coba lagi atau periksa akses.");
  setBusy(false);
 }
 async function view(id:string,offset:number){
  const seq=++generation.current;setBusy(true);setError("");select(id);setDetail(undefined);
  const r=await Promise.resolve(db.rpc("wms_store_crm_v1",{p:{op:"detail",id,offset}})).catch(()=>null);
  if(seq!==generation.current)return;
  if(r&&!r.error&&r.data?.profile&&Array.isArray(r.data?.history)){setDetail(r.data);historyAt(offset);}
  else setError("Profil tidak tersedia. Kembali ke daftar lalu coba lagi.");
  setBusy(false);
 }
 useEffect(()=>{
  let current=true;let initial:string|undefined;
  void db.auth.getUser().then(r=>{if(current){initial=r.data.user?.id;void listCustomers({query:"",birthday:false},0);}});
  void Promise.resolve(db.rpc("wms_store_loyalty_draft_v1",{p:{op:"read"}})).then(r=>{if(current)setCanManageLoyalty(!r.error&&r.data?.activation_ready===false);}).catch(()=>{});
  const {data}=db.auth.onAuthStateChange((event,session)=>{
   if(event==="SIGNED_OUT"||event==="USER_UPDATED"||(initial&&session?.user.id&&initial!==session.user.id)){
    ++generation.current;setCanManageLoyalty(false);setList(undefined);setDetail(undefined);select("");setBusy(false);
    setError("Sesi berubah. Masuk kembali untuk melihat data pelanggan.");
   }
  });
  return()=>{current=false;++generation.current;data.subscription.unsubscribe();};
 // The initial fetch belongs only to this session.
 // eslint-disable-next-line react-hooks/exhaustive-deps
 },[db]);
 function back(){++generation.current;select("");setDetail(undefined);setError("");setBusy(false);}
 const stat=list?.stats;
 const p=detail?.profile,t=detail?.summary,l=detail?.loyalty;
 return <div className="flex min-h-screen bg-[#f4f6f2] text-[#183d32]"><Sidebar/><main data-hp-theme-surface="crm" className="min-w-0 flex-1 space-y-4 p-3 sm:p-6 lg:p-8">
  <header className={card+" flex flex-wrap items-start justify-between gap-3"}><div><div className="text-xs font-semibold tracking-wider text-emerald-800">CRM · GUDANG OFFLINE STORE</div><h1 className="mt-1 text-2xl font-bold">Pelanggan</h1>
  <p className="mt-1 text-sm text-emerald-950/75">Data dari struk WMS POS yang tertaut. Transaksi tamu dan histori iSeller tidak termasuk.</p></div>
  {canManageLoyalty && <Link href="/crm/loyalty/" className={button+" inline-flex min-h-11 items-center gap-2"}><Settings2 size={17} aria-hidden="true"/> Pengaturan Loyalty</Link>}</header>
  {error&&<p role="alert" className="rounded-xl bg-red-50 p-3 text-sm text-red-900">{error}</p>}
  {busy&&<p role="status" className="text-sm">Memuat data CRM…</p>}
  {!selected&&<>
   {stat&&<>
    <WmsInsightHero title="Database pelanggan" value={stat.profiles.toLocaleString("id-ID")}
      description="Profil CRM STORE · transaksi tamu tidak termasuk"
      detail={[{label:"Belanja berulang",value:stat.repeat_visit.toLocaleString("id-ID")+" pelanggan"},{label:"Aktif 30 hari",value:stat.active_30.toLocaleString("id-ID")+" pelanggan"}]}
      ratio={{label:"Repeat rate",value:stat.profiles>0?100*stat.repeat_visit/stat.profiles:null}}/>
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-3" aria-label="Ringkasan STORE">
      <Metric label="Belanja sekali" value={stat.single_visit}/><Metric label="Tidak belanja >30 hari" value={stat.inactive_30}/><Metric label="Ulang tahun bulan ini" value={stat.birthdays}/>
    </div></>}
   <section className={card} aria-label="Cari pelanggan">
    <form className="flex flex-wrap items-end gap-2" onSubmit={e=>{e.preventDefault();void listCustomers({query:query.trim(),birthday},0);}}>
      <label className="min-w-44 flex-1 text-sm font-semibold">Nama atau nomor HP persis<WmsSearchField className={field} maxLength={80} value={query} onChange={e=>setQuery(e.target.value)} placeholder="Ketik nama atau nomor HP" autoComplete="off" onClear={()=>{setQuery("");void listCustomers({query:"",birthday},0);}} clearDisabled={busy} forceClear={!!filter.query}/></label>
      <label className="self-center text-sm"><input type="checkbox" checked={birthday} onChange={e=>setBirthday(e.target.checked)}/> Ulang tahun bulan ini</label>
      <button className={primary} disabled={busy||query.trim().length===1}><WmsActionIcon name="search"/>Cari</button>
      <button className={button} type="button" disabled={busy} onClick={()=>{setQuery("");setBirthday(false);void listCustomers({query:"",birthday:false},0);}}><WmsActionIcon name="reset"/>Reset</button>
    </form>
    {list&&<><div className="mt-4 space-y-2">{list.rows.map(row=><article className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-2 rounded-xl border border-emerald-900/10 p-3" key={row.id}>
     <div className="min-w-0"><h2 className="break-words font-semibold">{row.name}</h2><p className="text-xs text-emerald-900/80">{row.phone_hint} · {row.visits} belanja · {when(row.last_visit)}</p>
      <strong className="text-sm">{rupiah(row.net)} <span className="font-normal">bersih</span></strong></div>
     <button className={button} disabled={busy} onClick={()=>void view(row.id,0)}>Lihat profil</button>
    </article>)}
    {!list.rows.length&&<p className="text-sm">Tidak ada pelanggan untuk filter ini.</p>}</div>
    <Pages offset={listOffset} total={list.total} busy={busy} change={n=>void listCustomers(filter,n)}/></>}
   </section>
  </>}
  {selected&&<button className={button} onClick={back}>← Daftar pelanggan</button>}
  {p&&t&&l&&detail&&<>
   <section aria-label="Profil pelanggan" className={card}><h2 className="break-words text-xl font-bold">{p.name}</h2>
    <dl className="mt-3 grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
     <div><dt className="text-emerald-900/80">Nomor HP</dt><dd className="break-all font-semibold">{p.phone}</dd></div>
     <div><dt className="text-emerald-900/80">Terdaftar</dt><dd>{when(p.registered)}</dd></div>
     <div><dt className="text-emerald-900/80">Ulang tahun (hari/bulan)</dt><dd>{p.birthday?p.birthday.split("-").reverse().join("/"):"—"}</dd></div>
     <div><dt className="text-emerald-900/80">Izin WhatsApp</dt><dd>{p.whatsapp?"Tercatat":"Tidak ada"}</dd></div>
    </dl></section>
   <div className="grid grid-cols-2 gap-2 lg:grid-cols-4"><Metric label="Total belanja bersih" value={rupiah(t.net)}/><Metric label="Pembelian (tidak termasuk void)" value={t.visits}/>
    <Metric label="Rata-rata per pembelian" value={t.visits?rupiah(Math.round(t.net/t.visits)):"—"}/><Metric label="Pembelian terakhir" value={when(t.last_visit)}/></div>
   <section aria-label="Riwayat pembelian" className={card}><h2 className="text-lg font-bold">Riwayat pembelian</h2>
    <p className="text-sm text-emerald-950/75">Total bersih sudah memperhitungkan diskon serta retur, void, dan tukar yang selesai.</p>
    <div className="mt-3 space-y-2">{detail.history.map(x=><details key={x.id} className="rounded-xl border border-emerald-900/15 p-3">
     <summary className="cursor-pointer break-words font-semibold">{x.receipt} · {rupiah(x.net)}</summary>
     <p className="my-2 text-sm">{when(x.at_time)} · {x.method} · Dibayar {rupiah(x.paid)} · Diskon {rupiah(x.discounts)}</p>
     <ul className="list-inside list-disc break-words text-sm">{x.items.map((it,i)=><li key={i}>{it.sku||it.product||"Barang"}{it.sku&&it.product?" · "+it.product:""} × {it.qty}</li>)}</ul>
     {x.corrections.map((k,i)=><p key={i} className="mt-2 rounded-lg bg-amber-50 px-2 py-1 text-sm">{k.kind} selesai · {when(k.at_time)} · {k.delta<0?"−":"+"}{rupiah(Math.abs(k.delta))}</p>)}
    </details>)}</div>
    {!detail.history.length&&<p className="mt-3 text-sm">Belum ada struk WMS yang tertaut.</p>}
    {detail.history.length<1&&historyOffset>0?<button className={button} onClick={()=>void view(selected,0)}>Kembali ke struk terbaru</button>:<Pages offset={historyOffset} total={t.receipts} busy={busy} change={n=>void view(selected,n)}/>}
   </section>
   <section aria-label="Loyalty pelanggan" className={card}><h2 className="text-lg font-bold">Loyalty <small className="ml-2 rounded-full bg-emerald-50 px-2 py-1 text-xs">{l.active?"Aktif":"Belum aktif"}</small></h2>
    <p className="mt-1 text-sm">{l.balance==null?"Belum terdaftar Loyalty.":"Saldo: "+num.format(l.balance)+" poin · Terdaftar "+when(l.joined)}</p>
    {!l.active&&<p className="text-sm">Penambahan dan penukaran poin belum diaktifkan.</p>}
    {l.history.length?<div className="mt-2"><b className="text-sm">Maksimal 25 catatan terbaru</b><ul className="space-y-1 text-sm">{l.history.map(x=><li key={x.id} className="break-words">{when(x.recorded_at)} · {x.receipt} · +{x.earned} / −{x.spent} · Saldo {x.balance_after}</li>)}</ul></div>:<p className="mt-2 text-sm">Belum ada riwayat poin.</p>}
   </section>
  </>}
 </main></div>;
}
