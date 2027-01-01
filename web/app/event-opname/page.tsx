
"use client";
import { useEffect,useMemo,useRef,useState } from "react";
import { createClient } from "@/utils/supabase/client";
import Sidebar from "@/components/Sidebar";
import { ScanLine,CheckCircle2,Users,LockKeyhole,Undo2,RefreshCw,AlertTriangle,PackageCheck,ArrowRight,Database } from "lucide-react";
import { validSkuInput } from "@/utils/sku-search";
type Zone={zone:"A"|"B";actor:string|null;name:string|null;device:string|null;state:"open"|"counting"|"submitted";pieces:number;last:string|null};
type Row={variant:string;sku:string;expected:number;current:number;countA:number;countB:number;status:"match"|"short"|"excess"|"uncounted"|"stale"|"sent"};
type Issue={code:string;sku?:string;kind:"unknown"|"ambiguous"|"unexpected"|"qc_mismatch";qty:number;zone:"A"|"B";reviewed?:boolean};
type Group={source:string;kind:"display"|"reserve"|"stage";qc:string;label:string;revision:number;sealed:boolean;zones:Zone[];rows:Row[];issues:Issue[]};
type Board={event:string;store:string;name:string;actor:string;canReview:boolean;session:string|null;groups:Group[];updated:string;phase:"closing"};
type Receipt={request:string;sku?:string;kind:string;qty:number;total?:number;undoable:boolean;message:string};
type Pending={op:"scan"|"manual"|"undo";p:{request:string;session:string;source:string;zone:"A"|"B";device:string;[key:string]:unknown}};
const fmt=(n:number)=>Number(n).toLocaleString("id-ID");
const card="rounded-xl border border-slate-200 bg-white p-4 space-y-3 min-w-0";
const ctl="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm min-w-0";
const btn="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-semibold disabled:opacity-50";
const primary=btn+" !bg-teal-800 !text-white !border-teal-800";
const labels:Record<Row["status"],string>={match:"Cocok",short:"Kurang",excess:"Lebih",uncounted:"Belum",stale:"Saldo berubah",sent:"Dikirim"};
const issueLabel:Record<Issue["kind"],string>={unknown:"Barcode tidak ditemukan",ambiguous:"Barcode ambigu",unexpected:"Di luar daftar",qc_mismatch:"QC berbeda"};
export default function EventOpnamePage(){
 const db=useMemo(()=>createClient(),[]);
 const [board,setBoard]=useState<Board>(),[source,setSource]=useState(""),[zone,setZone]=useState<"A"|"B">("A"),[device,setDevice]=useState("");
 const [code,setCode]=useState(""),[notice,setNotice]=useState(""),[bad,setBad]=useState(false),[busy,setBusy]=useState(false),[scanBusy,setScanBusy]=useState(false),[queue,setQueue]=useState<Pending[]>([]),[last,setLast]=useState<Receipt|null>(null),[confirmation,setConfirmation]=useState(false),[filter,setFilter]=useState("all"),[search,setSearch]=useState("");
 const [sendSelected,setSendSelected]=useState<Set<string>>(new Set()),[sendConfirmed,setSendConfirmed]=useState(false),[batchBusy,setBatchBusy]=useState(false),[pendingBatch,setPendingBatch]=useState<Record<string,unknown>|null>(null),[returnNotice,setReturnNotice]=useState(""),[headNotFound,setHeadNotFound]=useState(false);
 const [manual,setManual]=useState(false),[manualSku,setManualSku]=useState(""),[manualQty,setManualQty]=useState(""),[reason,setReason]=useState("");
 const queueRef=useRef<Pending[]>([]),draining=useRef(false),blocked=useRef(false),serial=useRef(0),input=useRef<HTMLInputElement>(null),keyRef=useRef(""),deviceRef=useRef(""),batchKey=useRef(""),actorRef=useRef("");
 const focus=()=>setTimeout(()=>input.current?.focus(),0);
 async function call(op:string,p:Record<string,unknown>={}){
  const r=await db.rpc("wms_event_closing_count_v1",{op,p});if(r.error)throw Error(r.error.message);if(!r.data)throw Error("Balasan server tidak tersedia");return r.data;
 }
 async function load(dev=deviceRef.current){
  const ticket=++serial.current,b=await call("list",{device:dev}) as Board;
  if(ticket===serial.current){if(!b.event||b.phase!=="closing"||!Array.isArray(b.groups))throw Error("Sesi penutupan Event belum tersedia");setBoard(b);}
 }
 function saveQueue(q:Pending[]){if(!keyRef.current)throw Error("Perangkat belum siap");localStorage.setItem(keyRef.current,JSON.stringify(q));queueRef.current=q;setQueue(q);}
 useEffect(()=>{let live=true;void(async()=>{try{
  const user=await db.auth.getUser();if(user.error||!user.data.user)throw Error("Login kembali terlebih dahulu");
  const k="hiprima:event-closing-device:"+user.data.user.id;let d=localStorage.getItem(k);
  if(!d){d=crypto.randomUUID();localStorage.setItem(k,d)}
  if(!live)return;actorRef.current=user.data.user.id;deviceRef.current=d;setDevice(d);keyRef.current=k+":queue";batchKey.current=k+":dispatch";
  const pending=localStorage.getItem(batchKey.current);if(pending)setPendingBatch(JSON.parse(pending));
  const raw=localStorage.getItem(keyRef.current);if(raw){const q=JSON.parse(raw);if(!Array.isArray(q))throw Error("Antrean lokal tidak valid");queueRef.current=q;setQueue(q);blocked.current=q.length>0;}
  await load(d);if(queueRef.current.length){setBad(true);setNotice("Ada scan belum terkonfirmasi. Coba ulang antrean yang sama.");}
 }catch(e){if(live){setBad(true);setNotice(e instanceof Error?e.message:"Gagal membuka opname");}}})();const {data:auth}=db.auth.onAuthStateChange((event,session)=>{if(event==="SIGNED_OUT"||(actorRef.current&&session?.user?.id&&session.user.id!==actorRef.current)){blocked.current=true;serial.current++;deviceRef.current="";keyRef.current="";batchKey.current="";setBoard(undefined);setDevice("");setQueue([]);setPendingBatch(null);setLast(null);if(event!=="SIGNED_OUT")window.location.reload();}});const interval=setInterval(()=>{if(deviceRef.current&&!draining.current&&!blocked.current)void load().catch(()=>{});},2500);return()=>{live=false;clearInterval(interval);auth.subscription.unsubscribe()}},[db]);
 const group=board?.groups.find(x=>x.source===source)??board?.groups[0],mine=group?.zones.find(z=>z.zone===zone);
 const owns=!!board?.session&&mine?.actor===board.actor&&mine.device===device&&mine.state==="counting"&&!group?.sealed;
 const ownSubmitted=mine?.actor===board?.actor&&mine?.device===device&&mine?.state==="submitted";
 const changesBlocked=busy||scanBusy||queue.length>0||batchBusy;
 const say=(s:string,error=false)=>{setNotice(s);setBad(error)};
 async function action(op:string,p:Record<string,unknown>={}){
  if(changesBlocked)return;setBusy(true);setConfirmation(false);
  try{await call(op,{...p,session:board?.session,device});await load();say(op==="claim"?"Zona "+zone+" aktif. Scan barang satu per satu.":op==="seal"?"Hasil lokasi dikunci. Belum ada perubahan stok.":op==="submit"?"Zona selesai. Tunggu pemeriksaan supervisor.":"Tersimpan di server.");if(op==="claim")focus()}catch(e){say(e instanceof Error?e.message:"Gagal memproses",true)}finally{setBusy(false);}
 }
 async function drain(){
  if(draining.current||!queueRef.current.length)return;draining.current=true;blocked.current=false;setScanBusy(true);setHeadNotFound(false);
  try{do{while(queueRef.current.length){
    const head=queueRef.current[0],r=await call(head.op,head.p) as Receipt;
    if(r.request!==head.p.request||!["match","unexpected","unknown","ambiguous","qc_mismatch"].includes(r.kind))throw Error("Status scan belum pasti");
    saveQueue(queueRef.current.slice(1));setLast(head.op==="undo"?null:r);say(r.message,r.kind!=="match");
   }await load();}while(queueRef.current.length&&deviceRef.current);
  }catch(e){blocked.current=queueRef.current.length>0;say((e instanceof Error?e.message:"Koneksi terputus")+(queueRef.current.length?". Antrean dipertahankan. Jangan scan ulang barang yang sama; coba ulang antrean.":". Scan sudah tercatat; sinkronkan rekap kembali."),true)}
  finally{draining.current=false;setScanBusy(false);focus();}
 }
 async function checkHead(){
  if(draining.current||scanBusy||!queueRef.current.length)return;draining.current=true;setScanBusy(true);setHeadNotFound(false);
  try{const head=queueRef.current[0],v=await call("status",head.p) as Receipt;
   if(v.request!==head.p.request)throw Error("Status belum pasti");
   if(v.kind==="NOT_FOUND"){setHeadNotFound(true);say("Server belum mencatat scan ini. Ulangi permintaan, atau keluarkan scan dari antrean hanya setelah fisik diperiksa.",true);return;}
   if(!["match","unexpected","unknown","ambiguous","qc_mismatch"].includes(v.kind))throw Error("Status belum pasti");
   saveQueue(queueRef.current.slice(1));blocked.current=queueRef.current.length>0;setLast(head.op==="undo"?null:v);say(v.message,v.kind!=="match");await load();
  }catch(e){say(e instanceof Error?e.message:"Status belum pasti",true)}finally{draining.current=false;setScanBusy(false);focus();}
 }
 function discardHead(){
  if(!headNotFound||!queueRef.current.length||scanBusy||draining.current)return;
  if(!confirm("Server belum mencatat scan ini. Pastikan barang dikembalikan ke kelompok belum dihitung atau hitung ulang secara fisik. Keluarkan dari antrean?"))return;
  try{saveQueue(queueRef.current.slice(1));setHeadNotFound(false);blocked.current=queueRef.current.length>0;say("Scan belum tercatat dihapus dari antrean; periksa fisik sebelum ulang.");focus()}catch{say("Antrean tidak dapat diperbarui.",true)}
 }
 function add(op:Pending["op"],fields:Record<string,unknown>){
  if(!owns||!group||!board?.session||blocked.current||busy||queueRef.current.length>=100)return false;
  try{const job:Pending={op,p:{request:crypto.randomUUID(),session:board.session,source:group.source,zone,device,...fields}};
   saveQueue([...queueRef.current,job]);setConfirmation(false);void drain();return true;
  }catch{say("Gagal menyimpan antrean. Barang ini belum dihitung.",true);return false;}
 }
 function enqueue(raw:string){if(!validSkuInput(raw)){say("Barcode tidak valid; tidak dihitung.",true);focus();return;}if(add("scan",{code:raw.trim()})){setCode("");focus();}else say("Scan belum dicatat. Tunggu antrean atau pilih zona aktif.",true);}
 const rows=group?.rows??[],issues=group?.issues??[],filtered=rows.filter(r=>(filter==="all"||filter===r.status)&&(!search.trim()||r.sku.toLowerCase().includes(search.trim().toLowerCase())));
 const counted=rows.filter(r=>r.countA+r.countB>0),matched=rows.filter(r=>r.status==="match").length;
 const sealReady=!!group&&group.zones.length===2&&group.zones.every(z=>z.state==="submitted")&&!group.sealed;
 const sendEligible=group?.sealed?rows.filter(r=>r.status==="match"&&r.expected===r.current&&r.countA+r.countB===r.expected&&!issues.some(x=>x.sku===r.sku)):[];
 const sendRows=sendEligible.filter(r=>sendSelected.has(r.variant)).slice(0,100),sendQty=sendRows.reduce((n,r)=>n+r.expected,0);
 useEffect(()=>{setSendSelected(new Set());setSendConfirmed(false)},[group?.source,group?.revision]);
 useEffect(()=>{if(sendRows.length!==sendSelected.size){setSendSelected(new Set(sendRows.map(r=>r.variant)));setSendConfirmed(false)}},[rows,sendSelected]);
 async function dispatch(p:Record<string,unknown>,check=false){
  if(batchBusy||!batchKey.current)return;setBatchBusy(true);setReturnNotice("");
  try{const r=await db.rpc("wms_event_return_batch_v1",{p:check?{id:p.id,store:p.store,request:p.request,check_only:true}:p});if(r.error)throw Error(r.error.message);
   const v=r.data;if(v?.request_id!==p.request)throw Error("Status pengiriman belum pasti");
   if(check&&v.status==="NOT_FOUND"){setReturnNotice("Belum tercatat. Ulangi permintaan yang sama; jangan membuat permintaan baru.");return;}
   const requested=p.lines as {variant:string;qty:number}[];const all=[...(v.sent??[]),...(v.skipped??[])];
   if(!["IN_TRANSIT","NO_MATCH"].includes(v.status)||all.length!==requested.length||new Set(all.map(x=>x.variant)).size!==all.length||!requested.every(l=>all.some(x=>x.variant===l.variant&&x.qty===l.qty))||v.status==="IN_TRANSIT"&&(!v.transfer?.transfer_no||v.transfer?.status!=="IN_TRANSIT")||v.status==="NO_MATCH"&&(v.sent?.length!==0||v.transfer!=null))throw Error("Status hasil batch belum pasti");
   localStorage.removeItem(batchKey.current);setPendingBatch(null);setSendSelected(new Set());setSendConfirmed(false);setReturnNotice(v.status==="IN_TRANSIT"?v.transfer.transfer_no+" · "+v.sent.length+" SKU dikirim. Tunggu penerimaan Gudang Utama. "+v.skipped.length+" dilewati.":"Tidak ada baris dikirim; periksa rekap.");await load();
  }catch(e){setReturnNotice((e instanceof Error?e.message:"Status belum pasti")+". Cek status atau ulangi nomor permintaan yang sama.");}finally{setBatchBusy(false);}
 }
 function prepareBatch(){if(!board?.canReview||!board.session||!group?.sealed||!sendConfirmed||!sendRows.length||pendingBatch||batchBusy)return;
  if(!confirm("Kirim "+sendRows.length+" SKU · "+sendQty+" pcs yang telah terkunci? Gudang Utama menerima terpisah."))return;
  const p={id:board.event,store:board.store,request:crypto.randomUUID(),source:group.source,qc:group.qc,kind:group.kind,count_session:board.session,count_revision:group.revision,confirmed:true,lines:sendRows.map(r=>({variant:r.variant,qty:r.expected,physical:r.countA+r.countB}))};
  try{localStorage.setItem(batchKey.current,JSON.stringify(p));setPendingBatch(p);void dispatch(p)}catch{setReturnNotice("Draf pengiriman gagal disimpan; belum dikirim.");}
 }
 const manualRow=rows.find(r=>r.variant===manualSku),ownQty=manualRow?(zone==="A"?manualRow.countA:manualRow.countB):0;
 return <div className="flex min-h-screen bg-slate-50"><Sidebar/><main className="flex-1 min-w-0 max-w-[1280px] mx-auto p-3 md:p-6 space-y-4">
 <header className="rounded-2xl bg-gradient-to-br from-teal-900 to-teal-700 text-white p-4 md:p-6"><div className="flex flex-wrap gap-3 justify-between items-start"><div><p className="text-xs font-bold text-teal-100">PENUTUPAN EVENT · OPNAME BERSAMA</p><h1 className="text-2xl md:text-3xl font-bold flex items-center gap-2" style={{color:"#fff"}}><ScanLine color="#fff"/>Smart Scan Clearance</h1><p className="text-sm mt-1">{board?.name??"Memuat Event…"}</p></div><span className="rounded-full bg-white/20 px-3 py-2 text-sm flex gap-2 items-center"><Database size={15}/> Data bersama</span></div><p className="mt-3 text-sm text-teal-50">1 scan = 1 pcs. Pisahkan barang fisik ke zona A dan B agar tidak dihitung dua kali. Tidak ada posting stok dari layar ini.</p></header>
 {notice&&<p role={bad?"alert":"status"} className={"rounded-xl p-3 text-sm font-semibold "+(bad?"bg-amber-50 text-amber-900":"bg-teal-50 text-teal-900")}>{notice}</p>}
 {!board?<p>Memeriksa sesi dan akses STORE…</p>:!board.session?<section className={card}><h2 className="font-bold text-lg">Mulai sesi opname penutupan</h2><p>Zona fisik dan saldo awal disimpan di server.</p>{board.canReview?<button type="button" className={primary} style={{minHeight:44}} onClick={()=>void action("start",{confirmed:true})}>Buat sesi opname bersama</button>:<p>Owner/Admin perlu membuka sesi terlebih dahulu.</p>}</section>:<>
 <section className={card}><h2 className="font-bold flex items-center gap-2"><PackageCheck className="text-teal-700"/> 1. Lokasi dan kondisi aktual</h2><label className="block text-sm font-semibold">Pilih rak / kondisi<select className={ctl+" w-full mt-1"} style={{minHeight:44}} value={group?.source??""} disabled={changesBlocked} onChange={e=>{setSource(e.target.value);setZone("A");setLast(null);setCode("");setConfirmation(false);setFilter("all");setSearch("");setManual(false)}}>{board.groups.map(g=><option key={g.source} value={g.source}>{g.label} · {g.qc} {g.sealed?"· Terkunci":""}</option>)}</select></label>
 {group&&<><div className="grid grid-cols-2 gap-2">{group.zones.map(z=><button type="button" key={z.zone} aria-pressed={zone===z.zone} className={"rounded-xl border p-3 text-left "+(zone===z.zone?"border-teal-700 bg-teal-50":"bg-white")} style={{minHeight:104}} disabled={changesBlocked||group.sealed} onClick={()=>{setZone(z.zone);setLast(null);setCode("");setConfirmation(false);setManual(false)}}><span className="text-sm font-bold flex gap-1 items-center"><Users size={16}/> Zona {z.zone}</span><b className="block text-xl text-teal-900">{fmt(z.pieces)} pcs</b><span className="text-xs block">{z.name??"Belum ditugaskan"} · {z.state==="submitted"?"Selesai":z.state==="counting"?"Menghitung":"Tersedia"}</span></button>)}</div>
 <p className="text-xs text-slate-600">Jangan memindahkan barang yang sudah dihitung ke zona lain. Tandai barang yang telah discan.</p>
 {!group.sealed&&!mine?.actor&&<button type="button" className={primary+" w-full"} style={{minHeight:44}} disabled={changesBlocked} onClick={()=>{if(confirm("Pastikan zona fisik "+zone+" terpisah dan belum dihitung petugas lain."))void action("claim",{source:group.source,zone,confirmed:true})}}>Ambil zona {zone}</button>}
 {!group.sealed&&mine?.actor&&!owns&&!ownSubmitted&&<p className="bg-amber-50 text-amber-900 p-2 rounded-lg text-sm">Zona {zone} sedang ditangani perangkat lain.</p>}</>}
 </section>
 {group&&<div className="grid lg:grid-cols-2 gap-4 items-start">
 <section className={card}><h2 className="font-bold flex items-center gap-2"><ScanLine className="text-teal-700"/> 2. Scan barang fisik</h2><div className="rounded-xl bg-teal-900 text-white p-3 text-sm"><b>{group.label} · {group.qc} · Zona {zone}</b><p className="text-teal-100">Scanner USB / Bluetooth. Enter = +1 pcs.</p></div>
 <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-2"><input ref={input} aria-label="Barcode atau SKU lengkap" className={ctl+" w-full text-base"} style={{minHeight:52}} value={code} autoComplete="off" enterKeyHint="go" maxLength={80} placeholder="Scan barcode / SKU" disabled={!owns||busy||blocked.current||manual} onChange={e=>setCode(e.target.value)} onKeyDown={e=>{if(e.key==="Enter"){e.preventDefault();if(!e.repeat)enqueue(code)}}}/><button type="button" className={primary} style={{minHeight:52}} disabled={!owns||!code.trim()||busy||blocked.current||manual} onClick={()=>enqueue(code)}>Scan</button></div>
 <p className="text-xs text-slate-600">{queue.length?queue.length+" scan menunggu sinkronisasi":"Antrean kosong · data pusat"} {scanBusy?"· Menyimpan…":""}</p>
 {!!queue.length&&!scanBusy&&<div className="flex flex-wrap gap-2"><button type="button" className={btn} style={{minHeight:44}} onClick={()=>void checkHead()}>Cek status scan</button><button type="button" className={primary} style={{minHeight:44}} onClick={()=>void drain()}>Coba ulang antrean yang sama</button>{headNotFound&&<button type="button" className={btn} style={{minHeight:44}} onClick={discardHead}>Hapus scan belum tercatat</button>}</div>}
 {last&&<div className={"rounded-xl border p-3 "+(last.kind==="match"?"bg-teal-50 border-teal-200":"bg-amber-50 border-amber-300")}><p className="text-xs font-semibold">SCAN TERAKHIR · {last.kind==="match"?"TERCATAT":"PERLU CEK"}</p><b className="block text-lg">{last.sku??last.kind} · {last.qty>0?"+":""}{last.qty} pcs</b><p className="text-sm">{last.total!=null?"Total bersama: "+fmt(last.total)+" pcs":"Pengecualian, bukan stok"}</p></div>}
 <div className="flex flex-wrap gap-2"><button type="button" className={btn+" flex items-center gap-2"} style={{minHeight:44}} disabled={!owns||changesBlocked||!mine?.last} onClick={()=>{if(mine?.last)add("undo",{scan:mine.last})}}><Undo2 size={16}/> Undo terakhir</button><button type="button" className={btn} style={{minHeight:44}} disabled={!owns||changesBlocked} onClick={()=>{setManual(!manual);setManualSku("");setManualQty("");setReason("")}}>Isi qty / hitung ulang</button></div>
 {manual&&<section className="rounded-xl border bg-slate-50 p-3 space-y-2"><b>Hitung ulang zona {zone} saja</b><select className={ctl+" w-full"} value={manualSku} onChange={e=>{setManualSku(e.target.value);setManualQty("")}}><option value="">Pilih SKU pasti</option>{rows.map(r=><option key={r.variant} value={r.variant}>{r.sku}</option>)}</select><p className="text-sm">Fisik zona saat ini: {ownQty} pcs</p><input className={ctl+" w-full"} aria-label="Qty fisik zona baru" value={manualQty} inputMode="numeric" placeholder="Qty fisik baru" onChange={e=>setManualQty(e.target.value)}/><input className={ctl+" w-full"} aria-label="Alasan hitung ulang" value={reason} placeholder="Alasan hitung ulang" onChange={e=>setReason(e.target.value)}/><button className={primary+" w-full"} type="button" style={{minHeight:44}} disabled={!manualRow||!/^\d{1,6}$/.test(manualQty)||reason.trim().length<5||changesBlocked} onClick={()=>{if(manualRow&&confirm("Simpan jumlah fisik aktual zona ini?")&&add("manual",{variant:manualRow.variant,qty:Number(manualQty),expected_count:ownQty,reason:reason.trim(),confirmed:true}))setManual(false)}}>Simpan hasil hitung ulang</button></section>}
 {owns&&<><label className="flex items-start gap-2 text-sm bg-slate-50 rounded-lg p-3"><input type="checkbox" checked={confirmation} onChange={e=>setConfirmation(e.target.checked)} disabled={changesBlocked||manual}/>Seluruh barang di zona ini sudah discan, dipisah, dan tidak dihitung ulang di zona lain.</label><button type="button" className={primary+" w-full"} style={{minHeight:44}} disabled={!confirmation||changesBlocked||manual} onClick={()=>void action("submit",{source:group.source,zone,confirmed:true})}><CheckCircle2 className="inline mr-1" size={18}/> Selesai hitung zona {zone}</button></>}
 {ownSubmitted&&<p className="rounded-lg bg-teal-50 text-teal-900 p-3 text-sm">Zona selesai. Hasil masuk rekap bersama.</p>}</section>
 <section className={card}><h2 className="font-bold flex items-center gap-2"><Users className="text-teal-700"/> 3. Rekap bersama</h2><div className="grid grid-cols-2 gap-2 text-sm"><div className="rounded-lg bg-teal-50 p-3">Tercatat<b className="block text-xl text-teal-900">{counted.length}/{rows.length} SKU</b></div><div className="rounded-lg bg-teal-50 p-3">Fisik gabungan<b className="block text-xl text-teal-900">{fmt(rows.reduce((n,r)=>n+r.countA+r.countB,0))} pcs</b></div><div className="rounded-lg bg-white border p-3">Cocok<b className="block text-xl">{matched} SKU</b></div><div className="rounded-lg bg-amber-50 p-3">Perlu cek<b className="block text-xl text-amber-900">{rows.filter(r=>r.status!=="match"&&r.status!=="uncounted").length+issues.length}</b></div></div>
 <div className="grid sm:grid-cols-2 gap-2"><input className={ctl+" w-full"} style={{minHeight:44}} aria-label="Cari rekap SKU" placeholder="Cari SKU" value={search} onChange={e=>setSearch(e.target.value)}/><select className={ctl} style={{minHeight:44}} aria-label="Filter rekap" value={filter} onChange={e=>setFilter(e.target.value)}><option value="all">Semua status</option>{Object.entries(labels).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select></div>
 <div className="max-h-[350px] overflow-auto rounded-lg border"><div className="grid grid-cols-[minmax(0,1.6fr)_repeat(4,minmax(0,.75fr))] gap-1 text-xs bg-slate-100 p-2 font-bold"><span>SKU</span><span>WMS</span><span>A</span><span>B</span><span>Total</span></div>{filtered.map(r=><div className="grid grid-cols-[minmax(0,1.6fr)_repeat(4,minmax(0,.75fr))] gap-1 border-t p-2 text-xs" key={r.variant}><span className="break-all"><b>{r.sku}</b><span className={r.status==="match"?"block text-teal-700":"block text-amber-800"}>{labels[r.status]}</span></span><span>{r.expected}</span><span>{r.countA}</span><span>{r.countB}</span><b>{r.countA+r.countB}</b></div>)}</div>
 {issues.length>0&&<div className="rounded-lg border border-amber-300 bg-amber-50 p-3"><b className="text-amber-900 text-sm flex gap-2 items-center"><AlertTriangle size={16}/> Barang perlu diperiksa</b>{issues.map((x,i)=><div key={i} className="text-xs py-1"><p>{x.sku??x.code} · {x.qty} pcs · zona {x.zone} · {issueLabel[x.kind]} {x.reviewed?"· Direview":""}</p>{board.canReview&&group.sealed&&!x.reviewed&&<button type="button" className={btn} style={{minHeight:44}} disabled={changesBlocked} onClick={()=>{const reason=prompt("Catatan pemeriksaan fisik (bukan adjustment otomatis)");if(!reason?.trim()||reason.trim().length<5)return;const reference=prompt("Nomor dokumen/rujukan pemeriksaan");if(!reference?.trim())return;void action("review_issue",{source:group.source,zone:x.zone,kind:x.kind,code:x.code,reason:reason.trim(),reference:reference.trim(),confirmed:true})}}>Catat pemeriksaan</button>}</div>)}</div>}
 {board.canReview&&<><button type="button" className={primary+" w-full flex items-center justify-center gap-2"} style={{minHeight:44}} disabled={!sealReady||changesBlocked} onClick={()=>{if(confirm("Kunci hasil "+group.label+" "+group.qc+" pada revisi "+group.revision+"? Kedua zona tidak dapat scan lagi. Stok belum berubah."))void action("seal",{source:group.source,revision:group.revision,confirmed:true})}}><LockKeyhole size={16}/> Kunci hasil lokasi</button>{group.sealed?<div className="rounded-xl border border-teal-200 bg-teal-50 p-3 space-y-2"><b>Review pengiriman · hasil terkunci</b><p className="text-sm">{sendEligible.length} SKU cocok dan siap dipilih; maksimum 100 per dokumen. Tidak ada transfer otomatis.</p>{pendingBatch?<div className="space-y-2"><p>Permintaan kirim tersimpan. Pastikan status sebelum mengulang.</p><button className={btn} disabled={batchBusy} onClick={()=>void dispatch(pendingBatch,true)}>Cek status</button><button className={primary} disabled={batchBusy} onClick={()=>void dispatch(pendingBatch)}>Ulangi permintaan sama</button></div>:<><button type="button" className={btn} style={{minHeight:44}} disabled={!sendEligible.length||batchBusy} onClick={()=>{setSendSelected(new Set(sendEligible.slice(0,100).map(r=>r.variant)));setSendConfirmed(false)}}>Pilih yang cocok (maks.100)</button><div className="max-h-56 overflow-auto bg-white rounded-lg border">{sendEligible.map(r=><label key={r.variant} className="flex items-center justify-between gap-2 px-2 border-b text-sm" style={{minHeight:44}}><span>{r.sku} · {r.expected} pcs</span><input type="checkbox" checked={sendSelected.has(r.variant)} disabled={batchBusy||!sendSelected.has(r.variant)&&sendRows.length>=100} onChange={e=>{setSendSelected(old=>{const n=new Set(old);if(e.target.checked)n.add(r.variant);else n.delete(r.variant);return n});setSendConfirmed(false)}}/></label>)}</div><label className="flex gap-2 text-sm"><input type="checkbox" checked={sendConfirmed} disabled={!sendRows.length||batchBusy} onChange={e=>setSendConfirmed(e.target.checked)}/> Saya telah memeriksa hasil terkunci dan barang terpilih siap dikirim.</label><button type="button" className={primary+" w-full"} style={{minHeight:44}} disabled={!sendConfirmed||!sendRows.length||batchBusy} onClick={prepareBatch}>Kirim {sendRows.length} SKU · {sendQty} pcs</button></>}{returnNotice&&<p role="status" className="text-sm">{returnNotice}</p>}<a href="/kelola-event/?tindakan=akhir-hari" className={btn+" flex justify-center items-center gap-2"}>Pantau penerimaan <ArrowRight size={16}/></a></div>:<p className="text-xs">Kunci hanya setelah kedua zona selesai. Selisih tetap harus diperiksa. Tidak ada transfer otomatis.</p>}</>}
 </section></div>}
 </>}
 <button type="button" className={btn+" flex gap-2 items-center"} style={{minHeight:44}} disabled={changesBlocked} onClick={()=>void load().catch(e=>say(String(e),true))}><RefreshCw size={16}/> Sinkronkan rekap</button>
 </main></div>
}

