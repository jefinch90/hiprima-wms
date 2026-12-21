"use client";

import Link from "next/link";
import {useEffect,useMemo,useRef,useState,type FormEvent} from "react";
import {ArrowLeft,Calculator,Coins,Gift,ChevronDown,RefreshCw,Save,WalletCards} from "lucide-react";
import Sidebar from "@/components/Sidebar";
import RupiahInput from "@/components/RupiahInput";
import {createClient} from "@/utils/supabase/client";
import {isWholeRupiah} from "@/utils/rupiah";

type Draft={revision:number;earn_step:number;redeem_value:number;minimum_redeem:number;saved_at:string|null;activation_ready:false};
const number=new Intl.NumberFormat("id-ID");
const date=new Intl.DateTimeFormat("id-ID",{timeZone:"Asia/Jakarta",dateStyle:"medium",timeStyle:"short"});
const money=(n:number)=>"Rp"+number.format(n);
const field="mt-1.5 block min-h-11 w-full min-w-0 rounded-xl border border-slate-300 bg-white px-3 py-2 font-semibold text-wms-ocean";
const helper="mt-1 block text-xs leading-relaxed text-slate-600";
const safeRange=(x:unknown,min:number,max:number):x is number=>typeof x==="number"&&Number.isSafeInteger(x)&&x>=min&&x<=max;
function readDraft(value:unknown):Draft {
  const d=value as Draft|null;
  if(!d||!safeRange(d.revision,0,1000000000)||!safeRange(d.earn_step,1,1000000000)||
    !safeRange(d.redeem_value,1,d.earn_step)||!safeRange(d.minimum_redeem,1,100000)||d.activation_ready!==false)
    throw Error("Pengaturan Loyalty belum bisa dibaca.");
  return d;
}
export default function LoyaltySettings(){
 const db=useMemo(()=>createClient(),[]);
 const [draft,setDraft]=useState<Draft>(),[earn,setEarn]=useState(""),[value,setValue]=useState(""),[minimum,setMinimum]=useState("");
 const [demo,setDemo]=useState("250000"),[notice,setNotice]=useState(""),[error,setError]=useState("");
 const [busy,setBusy]=useState(false),[reload,setReload]=useState(0),[loading,setLoading]=useState(true);
 const run=useRef(false),session=useRef(0);
 const [live,setLive]=useState<{enabled:boolean;revision:number|null}>();
 function show(d:Draft){setDraft(d);setEarn(String(d.earn_step));setValue(String(d.redeem_value));setMinimum(String(d.minimum_redeem));}
 useEffect(()=>{
   let active=true;
   const generation=++session.current;
   const {data:sub}=db.auth.onAuthStateChange(event=>{
    if(event==="SIGNED_OUT"||event==="USER_UPDATED"){
      session.current++;setLive(undefined);setDraft(undefined);setEarn("");setValue("");setMinimum("");setNotice("");setError("Sesi berubah. Masuk kembali untuk membuka pengaturan.");setLoading(false);
    }
   });
   async function load(){
    try{
     const r=await db.rpc("wms_store_loyalty_draft_v1",{p:{op:"read"}});
     if(r.error)throw Error(r.error.message);
     if(active&&generation===session.current)show(readDraft(r.data));
     const mode=await db.rpc("wms_loyalty_release_mode_v3",{p:{op:"read"}});
     if(active&&generation===session.current&&typeof mode.data?.enabled==="boolean")setLive(mode.data);
    }catch(e){if(active&&generation===session.current)setError(e instanceof Error?e.message:"Pengaturan tidak tersedia.");}
    finally{if(active&&generation===session.current)setLoading(false);}
   }
   void load();
   return()=>{active=false;session.current++;sub.subscription.unsubscribe();};
 },[db,reload]);
 const valid=isWholeRupiah(earn)&&isWholeRupiah(value)&&safeRange(Number(earn),1,1000000000)&&safeRange(Number(value),1,Number(earn))&&/^[1-9]\d*$/.test(minimum)&&safeRange(Number(minimum),1,100000);
 const dirty=draft&&(draft.earn_step!==Number(earn)||draft.redeem_value!==Number(value)||draft.minimum_redeem!==Number(minimum)||draft.revision===0);
 const demoEarned=valid&&isWholeRupiah(demo,true)?Math.floor(Number(demo||0)/Number(earn)):null;
 async function save(e:FormEvent<HTMLFormElement>){
  e.preventDefault(); if(!draft||!valid||!dirty||run.current)return;
  run.current=true;setBusy(true);setError("");setNotice("");const generation=session.current;
  try{
   const r=await db.rpc("wms_store_loyalty_draft_v1",{p:{op:"save",revision:draft.revision,earn_step:Number(earn),redeem_value:Number(value),minimum_redeem:Number(minimum)}});
   if(r.error)throw Error(r.error.message);
   if(generation===session.current){show(readDraft(r.data));setNotice("Draf tersimpan. Belum berlaku di POS.");}
  }catch(e){if(generation===session.current)setError(e instanceof Error?e.message:"Draf belum tersimpan.");}
  finally{run.current=false;setBusy(false);}
 }
 async function setMode(enabled:boolean){
  if(!live||!draft||run.current||(enabled&&(dirty||draft.revision<1)))return;
  if(!window.confirm(enabled?"Aktifkan Loyalty untuk POS Reguler STORE dengan draf ini?":"Nonaktifkan Loyalty untuk transaksi baru?"))return;
  run.current=true;setBusy(true);setError("");setNotice("");const generation=session.current;
  try{
    const r=await db.rpc("wms_loyalty_release_mode_v3",{p:enabled?{op:"on",revision:draft.revision}:{op:"off"}});
    if(r.error)throw Error(r.error.message);
    if(generation===session.current){setLive(r.data);setNotice(enabled?"Loyalty aktif. Kasir bisa muat ulang POS.":"Loyalty nonaktif untuk transaksi baru.");}
  }catch(e){if(generation===session.current)setError(e instanceof Error?e.message:"Status Loyalty belum berubah.");}
  finally{run.current=false;setBusy(false);}
 }
 function reread(){
  if(busy||loading)return;
  if(draft&&draft.revision>0&&dirty&&!window.confirm("Buang perubahan yang belum disimpan?"))return;
  setLoading(true);setError("");setNotice("");setDraft(undefined);setReload(n=>n+1);
 }
 return <div className="flex min-h-screen bg-slate-50"><Sidebar/>
  <main className="min-w-0 flex-1 space-y-4 p-3 sm:p-6 lg:p-8">
   <header className="relative rounded-2xl bg-wms-ocean p-4 text-white sm:p-6">
    <Link href="/crm/" className="inline-flex min-h-9 items-center gap-2 text-sm font-semibold !text-white hover:underline"><ArrowLeft size={16} aria-hidden="true"/> CRM · Pelanggan</Link>
    <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-2">
     <h1 className="flex items-center gap-2 text-2xl font-bold !text-white"><Gift size={24} aria-hidden="true"/> Pengaturan Loyalty</h1>
     {!loading&&draft&&live&&<span role="status" className={"inline-flex w-fit items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-semibold "+(live.enabled?"bg-emerald-100 !text-emerald-950":"bg-slate-100 !text-slate-800")}><span aria-hidden="true" className={"size-1.5 rounded-full "+(live.enabled?"bg-emerald-700":"bg-slate-500")}/>{live.enabled?"Aktif · POS Reguler":"Nonaktif · POS Reguler"}</span>}
    </div>
    <p className="mt-2 text-sm !text-teal-50">Atur perolehan dan penukaran poin pelanggan STORE.</p>
    {!loading&&draft&&live&&<details className="group mt-3 sm:absolute sm:right-6 sm:top-6 sm:z-10 sm:mt-0">
     <summary className="inline-flex min-h-9 cursor-pointer list-none items-center gap-1.5 rounded-lg border border-white/40 bg-white/10 px-3 text-sm font-semibold !text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white [&::-webkit-details-marker]:hidden">Kelola<ChevronDown size={15} aria-hidden="true" className="transition-transform group-open:rotate-180"/></summary>
     <div className="mt-2 min-w-0 rounded-xl border border-slate-200 bg-white p-2 text-slate-900 sm:absolute sm:right-0 sm:w-56 sm:shadow-lg">
      <p className="px-2 py-1 text-xs font-semibold text-slate-600">Khusus Owner/Admin</p>
      <button type="button" className={"block min-h-10 w-full rounded-lg px-2 text-left text-sm font-semibold disabled:opacity-50 "+(live.enabled?"!text-rose-800 hover:bg-rose-50":"!text-emerald-900 hover:bg-emerald-50")} disabled={busy||(!live.enabled&&(!draft.revision||!!dirty))} onClick={()=>void setMode(!live.enabled)}>
       {live.enabled?"Nonaktifkan Loyalty":"Aktifkan Loyalty"}
      </button>
      {!live.enabled&&(!draft.revision||!!dirty)&&<p className="px-2 text-xs text-slate-600">Simpan draf sebelum aktivasi.</p>}
     </div>
    </details>}
   </header>
   {loading&&<p role="status" className="rounded-xl bg-white p-4">Memeriksa akses dan draf…</p>}
   {error&&<p role="alert" className="rounded-xl border border-rose-100 bg-rose-50 p-3 text-sm text-rose-900">{error}</p>}
   {!loading&&!draft&&<button type="button" onClick={reread} className="rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold">Coba lagi</button>}
   {draft&&<>
    {!loading&&!live&&<p role="status" className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-950">Status aktivasi Loyalty belum bisa diperiksa. Klik Muat ulang untuk mencoba lagi.</p>}
    <div className="grid min-w-0 gap-4 lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
     <form onSubmit={save} className="min-w-0 rounded-2xl border border-slate-200 bg-white p-4 sm:p-5">
      <h2 className="text-lg font-bold text-wms-ocean">Aturan poin</h2>
      {live?.enabled&&live.revision!==null&&<p className={helper}>Versi aturan {live.revision}</p>}
      <fieldset disabled={busy} className="mt-4 space-y-4">
       <label className="block font-semibold"><Coins size={17} aria-hidden="true" className="mr-1 inline text-teal-800"/> Belanja untuk dapat 1 poin
        <RupiahInput required className={field} value={earn} onValue={setEarn} aria-describedby="loyalty-earn-help"/>
        <span id="loyalty-earn-help" className={helper}>Dihitung dari jumlah yang benar-benar dibayar. Sisa nominal dibulatkan ke bawah per struk.</span>
       </label>
       <label className="block font-semibold"><WalletCards size={17} aria-hidden="true" className="mr-1 inline text-teal-800"/> Nilai 1 poin saat ditukar
        <RupiahInput required className={field} value={value} onValue={setValue} aria-describedby="loyalty-value-help"/>
        <span id="loyalty-value-help" className={helper}>Nominal rupiah yang dipotong untuk setiap poin yang dipakai.</span>
       </label>
       <label className="block font-semibold"><Gift size={17} aria-hidden="true" className="mr-1 inline text-teal-800"/> Minimal poin per penukaran
        <input required className={field} type="number" min={1} max={100000} step={1} value={minimum} onChange={e=>setMinimum(e.target.value)} aria-describedby="loyalty-min-help"/>
        <span id="loyalty-min-help" className={helper}>Pelanggan harus memakai setidaknya jumlah ini dalam sekali penukaran.</span>
       </label>
       {!valid&&<p role="alert" className="text-sm text-rose-800">Gunakan angka bulat positif. Nilai satu poin tidak boleh melebihi nominal belanja untuk mendapatkannya.</p>}
       <div className="flex flex-wrap items-center gap-2">
        <button type="submit" disabled={!dirty||!valid||busy} className="inline-flex min-h-11 items-center gap-2 rounded-xl bg-wms-ocean px-4 text-sm font-semibold !text-white disabled:opacity-50"><Save size={16} aria-hidden="true"/> {busy?"Menyimpan…":"Simpan draf"}</button>
        <button type="button" onClick={reread} className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-slate-300 px-3 text-sm font-semibold"><RefreshCw size={15} aria-hidden="true"/> Muat ulang</button>
       </div>
      </fieldset>
      {notice&&<p role="status" className="mt-3 text-sm font-semibold text-teal-900">{notice}</p>}
      {draft.saved_at&&<p className={helper}>Draf versi {draft.revision} · {date.format(new Date(draft.saved_at))} WIB</p>}
      <p className="mt-3 rounded-lg bg-slate-50 px-3 py-2 text-xs leading-relaxed text-slate-700">Draf tidak mengubah aturan aktif, poin, atau struk. Pelanggan hanya ikut Loyalty setelah setuju dan mendaftar.</p>
     </form>
     <section className="h-fit rounded-2xl border border-slate-200 bg-white p-4 sm:p-5" aria-label="Simulasi poin">
      <h2 className="flex items-center gap-2 text-lg font-bold text-wms-ocean"><Calculator size={20} aria-hidden="true" className="text-teal-800"/> Simulasi poin</h2>
      <label className="mt-3 block text-sm font-semibold">Contoh nilai yang dibayar
       <RupiahInput className={field} value={demo} onValue={setDemo}/>
      </label>
      <dl aria-live="polite" className="mt-3 space-y-2 rounded-xl bg-teal-50 p-3 text-sm">
       <div className="flex justify-between gap-2"><dt>Poin didapat</dt><dd className="font-bold">{demoEarned===null?"—":number.format(demoEarned)+" poin"}</dd></div>
       <div className="flex justify-between gap-2"><dt>Potongan saat tukar minimum</dt><dd className="font-bold">{valid?money(Number(value)*Number(minimum)):"—"}</dd></div>
      </dl>
      <p className={helper}>Simulasi tidak menambah poin atau membuat transaksi.</p>
     </section>
    </div>
   </>}
  </main></div>;
}
