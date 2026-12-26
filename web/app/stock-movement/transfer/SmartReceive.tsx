"use client";
import {useEffect,useRef,useState} from "react";
import {ScanBarcode,Camera,Check,Undo2,AlertTriangle,ArrowLeft,RefreshCw,Search} from "lucide-react";
import EventReceiveAllocation,{type AllocationConfirm} from "./EventReceiveAllocation";
import CameraScanner from "../../pos/CameraScanner";
import {rowSkuMatches,skuSearchKey,validSkuInput,skuCodeContains} from "@/utils/sku-search";
import {eventRackLabel} from "@/utils/eventRackLabel";
type Rack={id:string;code:string};
type Line={id:string;variant:string;sku:string;barcode:string|null;aliases?:string[];qc:string;sent:number;received:number;remaining:number;from_rack:string;racks:Rack[]};
type Data={status:string;can_act:boolean;reason:string|null;event:boolean;remaining:number;lines:Line[];ambiguous_codes?:string[]};
type Row={qty:number;rack:string};
type Draft={basis:number;rows:Record<string,Row>};
type Payload={p_request_id:string;p_transfer_id:string;p_expected_remaining:number;p_lines:{line_id:string;qty:number;location:string;confirmed:true}[];allocation?:{existing:{line_id:string;qty:number}[];slow:boolean}};
type Result={request_id:string;transfer_no:string;status:string;received_now:number;remaining:number;allocated_qty?:number};
type Api={rpc(name:string,args:Record<string,unknown>):PromiseLike<{data:unknown;error:{message:string;code?:string}|null}>};
const button="inline-flex items-center justify-center gap-2 rounded-lg border border-teal-200 bg-white px-3 py-2 font-semibold text-teal-800 disabled:opacity-50";
const primary=button+" !bg-teal-700 !text-white !border-teal-700";
const card="rounded-xl border border-teal-100 bg-white p-3 sm:p-4";
const field="min-w-0 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm";
const fmt=(n:number)=>n.toLocaleString("id-ID");
const rackName=(r:Rack)=>eventRackLabel(r.code)??r.code;
export default function SmartReceive({db,account,id,no,source,target,seed,enabled,approver,onClose,onPosted}:{db:Api;account:string;id:string;no:string;source:string;target:string;seed:Record<string,Row>;enabled:boolean;approver:boolean;onClose:()=>void;onPosted:(result:Result)=>void}){
 const key="hiprima:smart-receive:v1:"+account+":"+id, pendingKey=key+":pending";
 const [data,setData]=useState<Data>(),[draft,setDraft]=useState<Draft>(),[pending,setPending]=useState<Payload>(),[busy,setBusy]=useState(false),[error,setError]=useState(""),[message,setMessage]=useState(""),[mode,setMode]=useState<"pcs"|"group">("pcs"),[text,setText]=useState(""),[camera,setCamera]=useState(false),[choice,setChoice]=useState<Line[]>([]),[group,setGroup]=useState<Line>(),[qty,setQty]=useState(""),[last,setLast]=useState<{id:string;previous:Row}|null>(null),[filter,setFilter]=useState<"ready"|"waiting"|"received"|"all">("waiting"),[search,setSearch]=useState("");
 const [allocationVersion,setAllocationVersion]=useState(0);
 const input=useRef<HTMLInputElement>(null),draftRef=useRef<Draft|undefined>(undefined),lock=useRef(false),seedRef=useRef(seed);
 const focus=()=>requestAnimationFrame(()=>input.current?.focus({preventScroll:true}));
 function save(next:Draft){try{localStorage.setItem(key,JSON.stringify(next));draftRef.current=next;setDraft(next);return true;}catch{setError("Draf tidak dapat disimpan. Hentikan scan dan hubungi admin.");return false;}}
 async function load(remainder?:Record<string,Row>,isInitial=false){
  setBusy(true);setError("");
  try{
   const r=await db.rpc("wms_smart_receive_state_v1",{p_transfer_id:id});if(r.error)throw Error(r.error.message);
   const d=r.data as Data;if(!d||!Array.isArray(d.lines)||!Number.isSafeInteger(d.remaining))throw Error("Rincian kiriman tidak valid");
   const raw=localStorage.getItem(pendingKey);if(raw){const p=JSON.parse(raw) as Payload;if(p.p_transfer_id!==id||!Array.isArray(p.p_lines)||!p.p_request_id)throw Error("Request tersimpan tidak valid. Hubungi admin.");setPending(p);}else setPending(undefined);
   const stored=localStorage.getItem(key);const old=stored?JSON.parse(stored) as Draft:undefined;
   const keep=remainder??(old&&(old.basis===d.remaining||!!raw)?old.rows:undefined)??(!old&&isInitial?seedRef.current:{});
   if(old&&old.basis!==d.remaining&&!remainder&&!raw)setMessage("Sisa kiriman berubah. Scan lama tidak digunakan; cek ulang fisik yang belum diterima.");
   const rows:Record<string,Row>={};for(const l of d.lines.filter(l=>l.remaining>0)){const v=keep[l.id];rows[l.id]={qty:v&&Number.isSafeInteger(v.qty)&&v.qty>=0&&v.qty<=l.remaining?v.qty:0,rack:v&&l.racks.some(r=>r.id===v.rack)?v.rack:l.racks.length===1?l.racks[0].id:""};}
   setData(d);if(!raw)save({basis:d.remaining,rows});else{draftRef.current={basis:d.remaining,rows};setDraft(draftRef.current);}
   setLast(null);setChoice([]);setGroup(undefined);focus();
  }catch(e){setError(e instanceof Error?e.message:"Gagal memuat dokumen");}finally{setBusy(false);}
 }
 useEffect(()=>{void load(undefined,true);/* keyed per account and transfer */},[id,account]); // eslint-disable-line react-hooks/exhaustive-deps
 const lines=data?.lines??[], rows=draft?.rows??{}, open=lines.filter(l=>l.remaining>0), isReady=(l:Line)=>l.remaining>0&&rows[l.id]?.qty===l.remaining&&l.racks.some(r=>r.id===rows[l.id]?.rack);
 const ready=open.filter(isReady), total=ready.reduce((n,l)=>n+l.remaining,0), sent=lines.reduce((n,l)=>n+l.sent,0), received=lines.reduce((n,l)=>n+l.received,0), checked=open.reduce((n,l)=>n+(rows[l.id]?.qty??0),0);
 const blocked=busy||!data?.can_act||!!pending||!enabled||!draft||lock.current;
 function change(l:Line,patch:Partial<Row>,undoable=false){
  if(blocked||!draftRef.current)return false;
  const prev=draftRef.current.rows[l.id];if(!prev)return false;
  const next={...prev,...patch}; if(!Number.isSafeInteger(next.qty)||next.qty<0||next.qty>l.remaining){setError("Qty melebihi sisa kiriman.");return false;}
  if(next.rack&&!l.racks.some(r=>r.id===next.rack)){setError("Rak tujuan tidak sesuai.");return false;}
  if(!save({...draftRef.current,rows:{...draftRef.current.rows,[l.id]:next}}))return false;
  setLast(undoable?{id:l.id,previous:prev}:null);setError("");setMessage(next.qty===l.remaining?l.sku+" · "+l.qc+" · lengkap":l.sku+" · "+l.qc+" · "+next.qty+"/"+l.remaining+" pcs");return true;
 }
 function pick(l:Line){if(blocked)return;setChoice([]);const row=draftRef.current?.rows[l.id];if(!row||l.remaining===0||row.qty>=l.remaining){setError("Baris ini sudah lengkap atau diterima. Jangan scan ulang.");focus();return;} if(mode==="group"){setGroup(l);setQty("");return;}change(l,{qty:row.qty+1},true);focus();}
 function scan(raw:string){if(blocked||choice.length||group)return;setText("");setError("");if(!validSkuInput(raw)){setError("Barcode tidak valid.");focus();return;}if(data?.ambiguous_codes?.includes(skuSearchKey(raw))){setError("Kode cocok dengan beberapa produk di master. Cek SKU dan barcode sebelum menerima.");focus();return;}
  const matches=lines.filter(l=>rowSkuMatches(l,raw));if(!matches.length){setError("SKU tidak ada dalam dokumen kiriman ini.");focus();return;}
  if(new Set(matches.map(l=>l.variant)).size!==1){setError("Barcode ambigu. Gunakan SKU unik setelah cek label.");focus();return;}
  if(matches.length>1){setChoice(matches);return;}pick(matches[0]);}
 function undo(){if(blocked||!last||!draftRef.current)return;const l=lines.find(x=>x.id===last.id);if(l)change(l,last.previous);setLast(null);focus();}
 async function post(replay?:Payload,allocation?:AllocationConfirm){
  if(lock.current||!enabled||!replay&&(allocation?(busy||!!pending||!!group||!!choice.length||!data?.event||!approver):blocked||!total||!!group||!!choice.length)||!navigator.locks){if(!navigator.locks)setError("Browser tidak mendukung pengaman transaksi.");return;}
  if(!allocation&&!window.confirm(replay?"Periksa ulang request yang sama?":"Terima "+fmt(total)+" pcs yang sudah dicek SKU, kondisi dan jumlahnya? Sisanya tetap menunggu QC."))return;
  lock.current=true;setBusy(true);setError("");
  try{await navigator.locks.request(pendingKey,async()=>{
   const stored=localStorage.getItem(pendingKey);if(stored!==(replay?JSON.stringify(replay):null))throw Error("Ada request lain. Muat ulang sebelum melanjutkan.");
   const args:Payload=replay??{p_request_id:crypto.randomUUID(),p_transfer_id:id,p_expected_remaining:data!.remaining,p_lines:ready.filter(l=>!allocation||allocation.newIds.includes(l.id)).map(l=>({line_id:l.id,qty:l.remaining,location:rows[l.id].rack,confirmed:true})),...(allocation?{allocation:{existing:allocation.existing,slow:allocation.slow}}:{})};
   localStorage.setItem(pendingKey,JSON.stringify(args));setPending(args);
   const res=args.allocation?await db.rpc("wms_event_receive_allocate_v1",{p_request:args.p_request_id,p_docs:[args.p_transfer_id],p_mode:"single",p_receive:{p_lines:args.p_lines,p_expected_remaining:args.p_expected_remaining},p_existing:args.allocation.existing,p_confirmed:true,p_slow:args.allocation.slow}):await db.rpc("wms_post_smart_receive_v1",args);
   if(res.error){if(["P0001","22P02","22003","23514","42501","23503","23505","P0002","55P03","40P01"].includes(res.error.code??"")){localStorage.removeItem(pendingKey);setPending(undefined);}throw Error(res.error.message);}
   const result=res.data as Result;if(result?.request_id!==args.p_request_id||result.transfer_no!==no||!["PARTIAL","RECEIVED"].includes(result.status)||result.received_now!==args.p_lines.reduce((n,l)=>n+l.qty,0)||(args.p_lines.length>0&&result.remaining!==args.p_expected_remaining-result.received_now)|| (args.allocation&&result.allocated_qty!==args.p_lines.reduce((n,l)=>n+l.qty,0)+args.allocation.existing.reduce((n,l)=>n+l.qty,0)))throw Error("Status belum pasti. Periksa request yang sama; jangan posting ulang.");
   // Never retain scan quantities that have already been posted.
   const rest={...(draftRef.current?.rows??{})};for(const l of args.p_lines)delete rest[l.line_id];
   localStorage.removeItem(pendingKey);setPending(undefined);setMessage(result.allocated_qty?fmt(result.allocated_qty)+" pcs telah masuk Cadangan Lt.3, siap Smart Refill.":fmt(result.received_now)+" pcs berhasil diterima. Sisa "+fmt(result.remaining)+" pcs.");if(result.received_now>0)onPosted(result);setAllocationVersion(v=>v+1);await load(rest);
  });}catch(e){setError(e instanceof Error?e.message:"Status belum pasti.");}finally{lock.current=false;setBusy(false);}
 }
 const displayed=lines.filter(l=>(filter==="all"||filter==="ready"&&isReady(l)||filter==="waiting"&&l.remaining>0&&!isReady(l)||filter==="received"&&l.received>0)&&(!search||skuCodeContains(l.sku,search)||skuCodeContains(l.barcode,search)));
 return <section className="space-y-3 pb-4">
  <div className="flex flex-wrap items-start justify-between gap-2"><div><button type="button" className={button} disabled={busy||!!pending} onClick={onClose}><ArrowLeft size={16}/> Dokumen masuk</button><h2 className="mt-2 text-xl font-bold text-teal-950">Terima Barang · Smart Scan</h2><p className="text-sm text-slate-600">{no} · {source} → {target}</p></div><button type="button" className={button} disabled={busy||!!pending} onClick={()=>void load()}><RefreshCw size={16}/> Muat ulang</button></div>
  {error&&<p role="alert" className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800">{error}</p>}
  {message&&<p role="status" className="rounded-lg bg-teal-50 p-2 text-sm text-teal-800">{message}</p>}
  {pending&&<div className="rounded-lg bg-amber-50 p-3 text-amber-900"><b>Request belum pasti</b><p>Jangan membuat posting baru.</p><button type="button" className={button} disabled={busy||!enabled} onClick={()=>void post(pending)}>Cek request yang sama</button></div>}
  {data?.event&&<EventReceiveAllocation key={allocationVersion} db={db} docs={[id]} newLines={ready.map(l=>({line_id:l.id,sku:l.sku,qc:l.qc,qty:l.remaining,no}))} received={received} remaining={data.remaining} approver={approver} disabled={busy||!!pending||!enabled||!!group||!!choice.length} onConfirm={p=>void post(undefined,p)}/>}
  {!data?<p>Memuat rincian…</p>:!data.can_act?<p className={card}>{data.reason??"Dokumen tidak dapat diterima."}</p>:<>
   <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">{[["Jumlah kiriman",sent],["Sudah diterima",received],["Siap terima",total],["Menunggu QC / belum lengkap",data.remaining-total]].map(([label,n],i)=><div key={label} className={card+(i===2?" !bg-teal-700 !text-white":"")}><p className="text-xs font-medium">{label}</p><b className="block text-2xl">{fmt(Number(n))} pcs</b>{i===2&&<small>{ready.length} baris lengkap</small>}</div>)}</div>
   <div className="grid gap-3 lg:grid-cols-[1.25fr_1fr]"><div className={card}><div className="flex items-center justify-between"><h3 className="flex items-center gap-2 font-bold"><ScanBarcode size={18}/> Smart Scan QC</h3><span className="text-xs font-semibold text-teal-700">● Siap scan</span></div><p className="mt-1 text-sm text-slate-600">Cek fisik dan kondisi, baru scan barcode asli.</p>
    <div className="my-3 grid grid-cols-2 gap-2">{(["pcs","group"] as const).map(m=><button type="button" key={m} className={button+" flex-col items-start text-left "+(mode===m?"!bg-teal-50 !border-teal-700":"")} disabled={blocked||!!group||!!choice.length} aria-pressed={mode===m} onClick={()=>{setMode(m);focus();}}><b>{m==="pcs"?"Scan per pcs":"Scan kelompok"}</b><small>{m==="pcs"?"+1 setiap scan":"SKU & QC sama, isi qty"}</small></button>)}</div>
    <form className="flex gap-2" onSubmit={e=>{e.preventDefault();scan(text);}}><input ref={input} className={field+" flex-1"} value={text} onChange={e=>setText(e.target.value)} maxLength={120} disabled={blocked||!!group||!!choice.length} placeholder="Scan / ketik barcode" aria-label="Scan barcode penerimaan"/><button type="submit" className={button} disabled={blocked||!text||!!group||!!choice.length}><Search size={16}/><span className="sr-only">Cari barcode</span></button><button type="button" className={primary} disabled={blocked||!!group||!!choice.length} onClick={()=>setCamera(true)}><Camera size={18}/><span className="hidden sm:inline">Kamera</span></button></form>
    <p className="mt-2 text-xs">QC kiriman: <b>{[...new Set(lines.map(l=>l.qc))].join(" / ")}</b> · Pastikan kondisi fisik sama.</p>
    {choice.length>0&&<div className="mt-3 rounded-lg border border-amber-200 bg-amber-50 p-2"><b>Pilih kondisi / rak asal yang sesuai fisik</b>{choice.map(l=><button type="button" key={l.id} className={button+" mt-2 flex w-full justify-between"} disabled={blocked||!l.remaining||rows[l.id]?.qty>=l.remaining} onClick={()=>pick(l)}>{l.sku} · {l.qc} · {l.from_rack}<span>{l.remaining-(rows[l.id]?.qty??0)} pcs sisa</span></button>)}<button type="button" className={button+" mt-2"} onClick={()=>{setChoice([]);focus();}}>Batal</button></div>}
    {group&&<div className="mt-3 rounded-lg border border-teal-200 bg-teal-50 p-3"><b>{group.sku} · {group.qc}</b><p className="text-xs">Masukkan tambahan pcs yang sudah dicek (SKU dan kondisi sama).</p><div className="mt-2 flex gap-2"><input className={field+" w-24"} inputMode="numeric" value={qty} onChange={e=>setQty(e.target.value.replace(/[^0-9]/g,""))} aria-label="Qty kelompok lolos QC"/><button type="button" className={primary} disabled={blocked||!/^\d+$/.test(qty)||Number(qty)<=0} onClick={()=>{const q=Number(qty),old=draftRef.current?.rows[group.id]?.qty??0;if(change(group,{qty:old+q},true)){setGroup(undefined);focus();}}}>Tambah qty</button><button type="button" className={button} onClick={()=>{setGroup(undefined);focus();}}>Batal</button></div></div>}
    {last&&(()=>{const l=lines.find(x=>x.id===last.id);return l?<div className="mt-3 rounded-lg border border-teal-200 bg-teal-50 p-3"><div className="flex justify-between"><div><small>Scan terakhir</small><p className="font-bold">{l.sku} · {l.qc}</p></div><b className="text-xl text-teal-700">{rows[l.id]?.qty??0}/{l.remaining}</b></div><div className="mt-2 flex justify-between gap-2"><span className="text-teal-800">{isReady(l)?"✓ Lengkap":"Lanjut scan"}</span><button type="button" className={button} disabled={blocked} onClick={undo}><Undo2 size={16}/> Undo scan terakhir</button></div></div>:null;})()}
   </div><div className={card}><h3 className="font-bold">Ringkasan penerimaan</h3><p className="text-sm text-slate-600">Hanya baris lengkap yang masuk stok tujuan.</p><div className="my-3 space-y-2 text-sm"><p className="flex justify-between border-b pb-2"><span>Sudah lolos QC (termasuk belum lengkap)</span><b>{fmt(checked)} pcs</b></p><p className="flex justify-between border-b pb-2"><span>Siap posting</span><b className="text-teal-700">{fmt(total)} pcs</b></p>{data.event&&<p>Rak tujuan: <b>EVENT TERIMA sesuai QC</b></p>}</div><p className="rounded-lg bg-teal-50 p-3 text-sm text-teal-800">Barang belum lengkap tetap dalam perjalanan. {data.event?"Setelah diterima satu baris lengkap, Owner/Admin bisa alokasikan ke Cadangan Lt. 3.":""}</p><div className="mt-3 flex items-start gap-2 rounded-lg bg-amber-50 p-2 text-xs text-amber-900"><AlertTriangle size={17}/><div><b>Barang bermasalah?</b><p>Jangan scan. Pisahkan fisiknya, laporkan ke pengawas. {data.event?<a className="font-bold underline" href="/event-refill/?koreksi=1">Koreksi Kiriman Event</a>:"Gunakan alur koreksi kiriman."} Jangan tutup sebagai kurang bila QC belum selesai.</p></div></div></div></div>
   <section className={card}><div className="flex flex-wrap justify-between gap-2"><h3 className="font-bold">Daftar barang kiriman</h3><input className={field} placeholder="Cari SKU" value={search} onChange={e=>setSearch(e.target.value)}/></div><div className="my-3 flex flex-wrap gap-2">{([["waiting","Menunggu QC",open.length-ready.length],["ready","Siap terima",ready.length],["received","Diterima",lines.filter(l=>l.received>0).length],["all","Semua",lines.length]] as const).map(([f,t,n])=><button type="button" key={f} className={button+" text-xs "+(filter===f?"!bg-teal-50 !border-teal-700":"")} onClick={()=>setFilter(f)}>{t} ({n})</button>)}</div>
   <div className="max-h-[48vh] overflow-auto divide-y">{displayed.map(l=><div key={l.id} className="grid grid-cols-2 items-center gap-2 py-2 sm:grid-cols-[1fr_100px_120px_1fr]"><div><b className="text-sm">{l.sku}</b><p className="text-xs text-slate-500">{l.qc} · {l.from_rack}</p></div><small>Kirim {l.sent} · diterima {l.received}</small>{l.remaining>0?<><label className="text-xs">Lolos QC<input type="number" inputMode="numeric" min={0} max={l.remaining} className={field+" block w-full"} value={rows[l.id]?.qty??0} disabled={blocked} onChange={e=>{if(/^\d+$/.test(e.target.value))change(l,{qty:Number(e.target.value)});}}/></label><label className="text-xs">Rak tujuan<select className={field+" block w-full"} value={rows[l.id]?.rack??""} disabled={blocked||l.racks.length===1} onChange={e=>change(l,{rack:e.target.value})}><option value="">Pilih rak</option>{l.racks.map(r=><option key={r.id} value={r.id}>{rackName(r)}</option>)}</select></label></>:<span className="font-semibold text-teal-700">✓ Diterima</span>}</div>)}</div>{!displayed.length&&<p className="py-4 text-center text-sm text-slate-500">Tidak ada barang pada filter ini.</p>}</section>
   <div className="sticky bottom-0 z-20 flex items-center justify-between gap-2 rounded-xl border border-teal-200 bg-white p-3 shadow-lg"><div><b className="text-teal-800">{fmt(total)} pcs siap diterima</b><p className="text-xs">{ready.length} baris lengkap · sisanya lanjut QC</p></div><button type="button" className={data.event&&approver?button:primary} disabled={blocked||!total||!!group||!!choice.length} onClick={()=>void post()}><Check size={18}/> {data.event?approver?"Terima dahulu ke rak penerimaan":"Terima & ajukan alokasi":"Terima"} {fmt(total)} pcs</button></div>
  </>}
  {camera&&<CameraScanner onClose={()=>{setCamera(false);focus();}} onScan={raw=>{setCamera(false);scan(raw);}}/>}
 </section>;
}
