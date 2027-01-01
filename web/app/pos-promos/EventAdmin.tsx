"use client";
import {exportPosFile} from "../pos/exportFile";
import {useEffect,useMemo,useState,useRef} from "react";
import {createClient} from "@/utils/supabase/client";
import {createPortal} from "react-dom";
import "./event-admin.css";
import EventReturnBatch,{type ReturnPayload,type ReturnRow} from "./EventReturnBatch";
import {eventRackLabel} from "@/utils/eventRackLabel";
import {CheckCircle2,PackageCheck,Users,Box,CalendarClock,ArrowRight,ClipboardCheck} from 'lucide-react';
import {WmsActionIcon} from "@/components/wms/SearchControls";

type C={id:string;name:string;role:string};
type Rack={rack:string;rack_code:string;stage:string;stage_code:string;qc:string};
type Label={sku:string;qc:string;barcode:string;price:number};
type Incoming={line:string;sku:string;qty:number;qc:string;rack:string;transfer:string};
type Stock={sku:string;variant:string;rack:string;rack_code:string;qc:string;qty:number};
type Attempt={request:string;actor:string;state:string;total:number;method:string};
type VoidRow={sale:string;receipt:string;amount:number;reason:string;payments:{kind:string;amount:number}[]};
type ReceiptRow={receipt_no:string;cashier:string;actor?:string;time:string;total:number;voided:boolean;payments:{kind:string;amount:number}[];items:{sku:string;qc:string;qty:number;price:number}[]};
type Plan={phase:string;reserve_racks?:{rack:string;qc:string;code:string}[];reserve_stock?:Stock[];stage_stock:{sku:string;variant:string;stage:string;qc:string;rack_code:string;qty:number}[];return_transfers:{transfer:string;status:string}[];voids:VoidRow[];receipts:ReceiptRow[];methods:Record<string,number>;cashiers:string[]|null;active_cashiers?:string[];candidates:C[];racks:Rack[];labels:Label[];incoming:Incoming[];stock:Stock[];attempts:Attempt[];report:{omzet:number;target:number;shifts:{actor:string;net:number;opening:number;expected:number;counted:number|null;methods:Record<string,number>}[]}};
const money=(n:number)=>"Rp"+Number(n).toLocaleString("id-ID");
const btn="rounded-lg border px-3 py-2 text-sm font-semibold disabled:opacity-50";
function Barcode({code}:{code:string}){
 const [bars,setBars]=useState<{start:number;width:number}[]>([]),[width,setWidth]=useState(0);
 useEffect(()=>{let valid=true;void import("@zxing/library").then(({Code128Reader})=>{
  const patterns=(Code128Reader as unknown as {CODE_PATTERNS:number[][]}).CODE_PATTERNS;
  if(!patterns||!/^[A-Z0-9-]{3,40}$/.test(code))return;
  const vals=[104,...Array.from(code,c=>c.charCodeAt(0)-32)];const sum=vals.reduce((n,v,i)=>n+v*(i||1),0)%103;vals.push(sum,106);
  let x=10;const b:{start:number;width:number}[]=[];for(const v of vals){patterns[v].forEach((n,i)=>{if(i%2===0)b.push({start:x,width:n});x+=n;});}if(valid){setBars(b);setWidth(x+10);}
 });return()=>{valid=false};},[code]);
 return width?<svg viewBox={`0 0 ${width} 55`} aria-label={code} shapeRendering="crispEdges" className="ceBarcode"><rect width={width} height="55" fill="white"/>{bars.map((b,i)=><rect key={i} x={b.start} y={2} width={b.width} height={51} fill="black"/>)}</svg>:<p>Menyiapkan barcode…</p>;
}
type Readiness={
 opening:{scheduled:boolean;prepared:boolean;two_cashiers:boolean;regular_mode:boolean;regular_shifts:number;regular_payments:number;regular_cancellations:number;regular_corrections:number;sellable_qty:number;invalid_stock:number;transit_rows:number};
 closing:{event_shifts:number;event_payments:number;event_voids:number;balance_rows:number;returns:{reference:string;status:string}[]};
};
function ReadinessPanel({id,store,plan,onChanged,schedule}:{id:string;store:string;plan:Plan;onChanged:()=>Promise<Plan>;schedule?:string}){
 const db=useMemo(()=>createClient(),[]),lock=useRef(false);
 const [data,show]=useState<Readiness>(),[busy,setBusy]=useState(false),[notice,say]=useState('');
 const [old,setOld]=useState(''),[next,setNext]=useState(''),[reason,setReason]=useState('');
 const who=(cid:string)=>plan.candidates.find(c=>c.id===cid)?.name??'Kasir tidak lagi aktif';
 async function run(op:'check'|'replace_cashier'){
  if(lock.current)return;
  if(op==='replace_cashier'&&!confirm('Ganti '+who(old)+' dengan '+who(next)+'? Kasir baru harus membuka shift sendiri.'))return;
  lock.current=true;setBusy(true);say('');
  try{
   const response=await db.rpc('wms_clearance_readiness_v1',{op,p:op==='check'?{id,store}:{id,store,old,new:next,reason:reason.trim()}});
   if(response.error)throw Error(response.error.message);
   if(op==='check')show(response.data as Readiness);
   else{await onChanged();setOld('');setNext('');setReason('');show(undefined);say('Kasir pengganti ditugaskan. Minta kasir baru membuka shift dengan akun sendiri.');}
  }catch(e){say(e instanceof Error?e.message:'Tidak bisa membaca status. Muat ulang sebelum mengulang.');}
  finally{lock.current=false;setBusy(false);}
 }
 const o=data?.opening,c=data?.closing;
 const checks=o?[
  ['Jadwal WIB',o.scheduled?'Siap':'Belum masuk jadwal atau harga belum disetujui',o.scheduled],
  ['Rak & penugasan',o.prepared&&o.two_cashiers?'Siap':'Siapkan Event dan cek daftar kasir',o.prepared&&o.two_cashiers],
  ['Mode penjualan',o.regular_mode?'Siap':'Periksa pengaturan penjualan Reguler atau Event lain',o.regular_mode],
  ['Shift Reguler',o.regular_shifts?o.regular_shifts+' masih terbuka':'Tidak ada',!o.regular_shifts],
  ['Pembayaran Reguler',o.regular_payments?o.regular_payments+' belum selesai':'Tidak ada',!o.regular_payments],
  ['Pembatalan/koreksi Reguler',(o.regular_cancellations+o.regular_corrections)+' menunggu',!o.regular_cancellations&&!o.regular_corrections],
  ['Stok jual Event',o.sellable_qty+' pcs siap · '+o.invalid_stock+' baris perlu diperiksa',!!o.sellable_qty&&!o.invalid_stock],
  ['Rak penerimaan',o.transit_rows?o.transit_rows+' baris masih menunggu':'Kosong',!o.transit_rows],
 ]:null;
 const closingChecks=c?[
  ['Shift Event',c.event_shifts+' terbuka',!c.event_shifts],
  ['Pembayaran Event',c.event_payments+' belum selesai',!c.event_payments],
  ['Void Event',c.event_voids+' belum selesai',!c.event_voids],
  ['Saldo rak Event',c.balance_rows+' baris belum kosong',!c.balance_rows],
  ['Retur ke Gudang Utama',c.returns.length+' belum diterima penuh',!c.returns.length],
 ]:null;
 return <div id="ce-readiness" className="ceAdminBox"><h3>{plan.phase==="closing"||plan.phase==="closed"?"Cek kesiapan penutupan":plan.phase==="active"?"Cek transaksi & penutupan":"Cek kesiapan sebelum Hari H"}</h3>
  <button className={btn} type="button" disabled={busy} onClick={()=>void run('check')}><WmsActionIcon name="refresh"/>Cek kesiapan sistem</button>
  {!data&&schedule!==undefined&&plan.phase==="prepared"&&<div className="ceReady"><div><span>Jadwal harga (WIB)</span><b>{schedule==="Jadwal aktif"?"✓ Siap":"Belum siap · "+schedule}</b></div><div><span>Daftar kasir</span><b>{plan.cashiers&&plan.cashiers.length>=2&&plan.cashiers.length<=4&&plan.cashiers.every(x=>plan.candidates.some(c=>c.id===x))?"✓ Siap":"Belum siap"}</b></div><div><span>Stok siap jual</span><b>{plan.stock.reduce((n,x)=>n+x.qty,0)} pcs</b></div><div><span>Rak penerimaan Event</span><b>{plan.stage_stock.length?"Perlu diselesaikan":"✓ Kosong"}</b></div><div><span>Shift, pembayaran, dan koreksi Reguler</span><b>Belum diperiksa</b></div></div>}
  {data&&<><p>Hasil saat terakhir diperiksa. Tombol aktivasi/penutupan tetap memeriksa ulang.</p>
   {(plan.phase==='prepared'||plan.phase==='unprepared'?checks:closingChecks)?.map(([label,value,ok])=><div key={String(label)} className="ceLine"><span>{label}</span><b>{ok?'✓ ':'Belum · '}{value}</b></div>)}
   {(plan.phase==='active'||plan.phase==='closing')&&c?.returns.map(x=><p key={x.reference}>{x.reference} · {x.status}. Cocokkan fisik dengan Gudang Utama; jangan tandai diterima penuh kalau kurang.</p>)}</>}
  {plan.phase==='active'&&<details><summary>Ganti anggota daftar kasir (bila diperlukan)</summary><p>Kasir yang sudah terdaftar tidak perlu diganti saat pergantian shift. Untuk mengganti anggota daftar, tutup shift dan selesaikan pembayaran kasir lama.</p>
   <div className="ceTwo"><label>Kasir yang diganti<select value={old} onChange={e=>setOld(e.target.value)}><option value="">Pilih kasir</option>{(plan.cashiers??[]).map(x=><option key={x} value={x}>{who(x)}</option>)}</select></label>
   <label>Kasir pengganti<select value={next} onChange={e=>setNext(e.target.value)}><option value="">Pilih kasir pengganti</option>{plan.candidates.filter(x=>!plan.cashiers?.includes(x.id)).map(x=><option key={x.id} value={x.id}>{x.name}</option>)}</select></label></div>
   <label>Alasan penggantian<input placeholder="Contoh: kasir berhalangan" value={reason} maxLength={200} onChange={e=>setReason(e.target.value)}/></label>
   <button className={btn} type="button" disabled={busy||!old||!next||reason.trim().length<3} onClick={()=>void run('replace_cashier')}>Tugaskan kasir pengganti</button>
  </details>}
  <p role="status">{notice}</p>
 </div>;
}

function RegularPos3({id,store,phase}:{id:string;store:string;phase:string}){
 const db=useMemo(()=>createClient(),[]),[config,setConfig]=useState<{cashier:string|null;active:boolean;eligible:boolean;candidates:{id:string;name:string}[]}>(),[selected,setSelected]=useState(''),[on,setOn]=useState(false),[busy,setBusy]=useState(false),[notice,setNotice]=useState('');
 const guard=useRef(false);
 async function get(){const r=await db.rpc('wms_clearance_pos3_v1',{op:'get',p:{id,store}});if(r.error)throw Error(r.error.message);setConfig(r.data);setSelected(r.data.cashier??'');setOn(!!r.data.cashier);}
 useEffect(()=>{if(!['prepared','active','closing'].includes(phase))return;void get().catch(e=>setNotice(e.message));},[id,store,phase]);
 async function save(){if(guard.current||on&&!selected)return;guard.current=true;setBusy(true);setNotice('');try{const r=await db.rpc('wms_clearance_pos3_v1',{op:'set',p:{id,store,cashier:on?selected:null}});if(r.error)throw Error(r.error.message);setConfig(r.data);setNotice('✓ Pembagian POS 3 tersimpan. Mode mengikuti akun kasir.');}catch(e){setNotice(e instanceof Error?e.message:'Gagal menyimpan; periksa status.');}finally{guard.current=false;setBusy(false);}}
 if(!['prepared','active','closing'].includes(phase))return null;
 const editable=phase!=='closing',changed=Boolean(config?.cashier)!==on||(on&&selected!==(config?.cashier??''));
 return <div className="ceAdminBox cePos3"><div className="cePos3Head"><div><div className="cePos3Kicker">PEMBAGIAN KASIR</div><h3>POS 3 · Penjualan Reguler</h3><p>Opsional untuk pesanan non-Event. POS 1 &amp; 2 tetap Clearance.</p></div><label className="cePos3Switch"><input type="checkbox" checked={on} disabled={!config||!editable||busy} onChange={e=>setOn(e.target.checked)}/><span>{on?'Gunakan POS 3':'Nonaktif'}</span></label></div>
 {on&&<div className="cePos3Field"><label>Akun kasir Reguler<select value={selected} disabled={!config||!editable||busy} onChange={e=>setSelected(e.target.value)}><option value="">Pilih Sales Coordinator</option>{config?.candidates.map(x=><option key={x.id} value={x.id}>{x.name} · Sales Coordinator</option>)}</select></label><p>{selected&&config?.candidates.some(x=>x.id===selected)?'✓ Akses kasir, checkout & posting stok tersedia.':'Pilih Sales Coordinator dengan izin kasir, checkout dan posting stok.'}</p></div>}
 <div className="cePos3Hint">Mode otomatis mengikuti akun. Stok, harga, promo, Loyalty, struk dan kas Reguler maupun Event tetap terpisah.</div>
 {config?.cashier&&!config.eligible&&<p className="ceHold">Akun tersimpan tidak lagi memenuhi syarat; pilih akun yang aktif.</p>}
 {config?.active&&<div className="ceLine"><b>POS 3 Reguler aktif</b><a className={btn} href="/pos/?tindakan=pembatalan">Pembayaran tertunda</a><a className={btn} href="/pos/?tindakan=koreksi">Persetujuan koreksi</a></div>}
 <div className="cePos3Foot"><p>{phase==='prepared'?'Pengaturan ini tidak mengaktifkan Event sebelum hari H.':'Selesaikan shift dan pembayaran sebelum mengganti akun.'}</p><button type="button" className="cePos3Save" disabled={!config||!editable||busy||!changed||on&&!selected} onClick={()=>void save()}><WmsActionIcon name="save"/>Simpan pembagian kasir</button></div><p role="status">{notice}</p></div>;
}
export default function EventAdmin({id,store,name,schedule,starts,ends,onPrices}:{id:string;store:string;name:string;schedule:string;starts:string;ends:string;onPrices?:()=>void}){
 const db=useMemo(()=>createClient(),[]);const [p,set]=useState<Plan>(),[busy,lock]=useState(false),[msg,say]=useState(""),[failed,setFailed]=useState(false);
 const [roster,setRoster]=useState<string[]>([]),[label,select]=useState(""),[copies,count]=useState("1"),[print,showPrint]=useState(false);
 const mutex=useRef(false);
 const [batchPending,setBatchPending]=useState(false);
 const [sharedClosing,setSharedClosing]=useState<{session:boolean;unreviewed:number}|null>(null);
 useEffect(()=>{if(p?.phase!=="closing")return;let live=true;const check=async()=>{try{const u=await db.auth.getUser();if(!u.data.user)throw Error();const key="hiprima:event-closing-device:"+u.data.user.id;let dev=localStorage.getItem(key);if(!dev){dev=crypto.randomUUID();localStorage.setItem(key,dev)}const r=await db.rpc("wms_event_closing_count_v1",{op:"list",p:{device:dev}});if(r.error||r.data?.event!==id||!Array.isArray(r.data.groups))throw Error();if(live)setSharedClosing({session:!!r.data.session,unreviewed:r.data.groups.reduce((n:number,g:{issues?:{reviewed?:boolean}[]})=>n+(g.issues??[]).filter(x=>!x.reviewed).length,0)});}catch{if(live)setSharedClosing(null)}};void check();const timer=setInterval(()=>void check(),4000);return()=>{live=false;clearInterval(timer)}},[db,id,p?.phase]);
 const [stockSummary,setStockSummary]=useState<{main:number;shipping:number;receiving:number}|null>(null);
 useEffect(()=>{
  let alive=true;setStockSummary(null);
  if(!p||!["prepared","active"].includes(p.phase))return;
  void Promise.resolve(db.rpc("wms_event_reserve_v1",{op:"list",p:{}})).then(r=>{
    if(!alive||r.error||r.data?.event!==id||!Array.isArray(r.data?.rows))return;
    const rows=r.data.rows as {main:number;shipping:number;receiving:number}[];
    if(!rows.every(x=>[x.main,x.shipping,x.receiving].every(n=>typeof n==="number"&&Number.isFinite(n)&&n>=0)))return;
    setStockSummary(rows.reduce((a,x)=>({main:a.main+x.main,shipping:a.shipping+x.shipping,receiving:a.receiving+x.receiving}),{main:0,shipping:0,receiving:0}));
  }).catch(()=>{/* Summary failure never blocks preparation/activation. */});
  return ()=>{alive=false};
 },[p,id,db]);
 const jump=(target:string)=>document.getElementById(target)?.scrollIntoView({block:"start",behavior:"smooth"});
 const navigated=useRef(false);
 useEffect(()=>{if(!p||navigated.current)return;const intent=new URLSearchParams(window.location.search).get("tindakan");if(!["kasir","akhir-hari","pengaturan"].includes(intent??""))return;
 const requested=window.location.hash.slice(1),target=intent==="kasir"?"ce-sales":intent==="pengaturan"?"ce-rack-cashiers":requested==="ce-close"&&p.phase==="closing"?"ce-close":"ce-readiness";
 const frame=requestAnimationFrame(()=>{const node=document.getElementById(target)??document.getElementById("ce-readiness");if(node&&node.getClientRects().length){navigated.current=true;node.scrollIntoView({block:"start",behavior:"smooth"})}});return()=>cancelAnimationFrame(frame);
 },[p]);

 async function call(op:string,extra:object={}){const r=await db.rpc(op==="return_reserve"?"wms_event_reserve_v1":"wms_clearance_admin_v3",{op,p:{id,store,...extra}});if(r.error)throw Error(r.error.message||"Event belum bisa diproses.");return r.data;}
 async function refresh(){const x=await call("plan") as Plan;set(x);setRoster(x.cashiers??[]);return x;}
 async function run(job:()=>Promise<void>){if(mutex.current)return;mutex.current=true;lock(true);say("");setFailed(false);try{await job()}catch(e){setFailed(true);say(e instanceof Error?e.message:"Gagal memproses event.");try{await refresh();}catch{/* status uncertain; keep original error */}}finally{lock(false);mutex.current=false;}}
 useEffect(()=>{void run(async()=>{await refresh();})},[id,store]);
 function act(op:string,extra:object={}){void run(async()=>{await call(op,extra);await refresh();say(({setup:"Rak Event dan daftar kasir siap. POS Reguler tetap berjalan.",change_cashiers:"Penugasan kasir tersimpan.",receive:"Stok diterima di rak jual Event.",activate:"EVENT aktif. POS 3 mengikuti pembagian kasir.",begin_close:"Penutupan dimulai. Tidak ada checkout baru.",dispatch_return:"Barang dikirim. Tunggu penerimaan Gudang Utama.",return_reserve:"Cadangan Lt. 3 dikirim. Tunggu penerimaan Gudang Utama.",finish:"EVENT selesai · POS Reguler kembali aktif.",void:"Void berhasil dicatat.",cancel_unpaid:"Reservasi belum dibayar dibatalkan."} as Record<string,string>)[op]||"Berhasil dicatat.");});}
 const eventQty=p?.stock.reduce((n,x)=>n+x.qty,0)??0,transitQty=p?.stage_stock.reduce((n,x)=>n+x.qty,0)??0,reserveQty=p?.reserve_stock?.reduce((n,x)=>n+x.qty,0)??0;
 const cashiersReady=!!p?.cashiers&&p.cashiers.length>=2&&p.cashiers.length<=4&&p.cashiers.every(c=>p.candidates.some(x=>x.id===c));
 const rosterReady=roster.length>=2&&roster.length<=4&&roster.every(c=>p?.candidates.some(x=>x.id===c));
 const rosterChanged=JSON.stringify(roster)!==JSON.stringify(p?.cashiers??[]);
 const activationReady=schedule==="Jadwal aktif"&&eventQty>0&&transitQty===0&&cashiersReady;
 function chooseCashier(cid:string){setRoster(old=>old.includes(cid)?old.filter(x=>x!==cid):old.length<4?[...old,cid]:old);}
 const rosterPicker=<div className="ceRoster"><div className="ceRosterHeader"><b>Kasir yang boleh bertugas</b><span>{roster.length}/4 dipilih</span></div><p>Pilih 2–4 akun aktif. Maksimal 2 shift Event terbuka bersamaan.</p>
  <div className="ceRosterGrid">{p?.candidates.map(c=>{const checked=roster.includes(c.id);return <label key={c.id} className={'ceRosterCard '+(checked?'selected':'')}><input type="checkbox" checked={checked} disabled={busy||!checked&&roster.length>=4} onChange={()=>chooseCashier(c.id)}/><span><b>{c.name}</b><small>{c.role==='owner'?'Owner':c.role==='admin'?'Admin':c.role==='warehouse_staff'?'Staf Store':c.role==='operational_manager'?'Operasional':'Pengelola Gudang'}</small></span></label>})}</div>
  {!p?.candidates.length&&<p role="status">Belum ada akun kasir STORE yang tersedia. Muat ulang atau periksa akses staf.</p>}</div>;
 async function runReturnBatch(payload:ReturnPayload|{request:string;check_only:true}){
  if(mutex.current)throw Error("Masih ada proses Event berjalan");
  mutex.current=true;lock(true);say("");setFailed(false);
  try{const r=await db.rpc("wms_event_return_batch_v1",{p:{id,store,...payload}});if(r.error)throw Error(r.error.message);
   try{await refresh();}catch{/* RPC result remains authoritative. */}return r.data;
  }finally{lock(false);mutex.current=false;}
 }
 const batchRows:ReturnRow[]=p?[...p.stock.map(x=>({sku:x.sku,variant:x.variant,source:x.rack,qc:x.qc,qty:x.qty,kind:"display" as const})),...(p.reserve_stock??[]).map(x=>({sku:x.sku,variant:x.variant,source:x.rack,qc:x.qc,qty:x.qty,kind:"reserve" as const})),...p.stage_stock.map(x=>({sku:x.sku,variant:x.variant,source:x.stage,qc:x.qc,qty:x.qty,kind:"stage" as const}))]:[];
 function sendRemaining(x:Stock){if(!p)return;const stage=p.racks.find(r=>r.rack===x.rack)?.stage;if(!stage)return;
  if(p.stage_stock.some(v=>v.stage===stage&&v.variant===x.variant)){say("Ada barang di rak transit untuk SKU ini. Kirim saldo transit dahulu.");setFailed(true);return;}
  if(!confirm("Pastikan "+x.qty+" pcs "+x.sku+" · "+x.qc+" sudah dihitung, diperiksa, dan siap dikirim ke Gudang Utama. Lanjutkan?"))return;
  void run(async()=>{await call("return_stage",{request:crypto.randomUUID(),rack:x.rack,variant:x.variant,qty:x.qty,confirmed:true});const fresh=await refresh();const remaining=fresh.stage_stock.find(v=>v.stage===stage&&v.variant===x.variant);
   if(!remaining||remaining.qty!==x.qty)throw Error("Saldo transit berubah. Periksa stok sebelum mengirim.");await call("dispatch_return",{request:crypto.randomUUID(),variant:x.variant,stage,qty:x.qty,confirmed:true});await refresh();say("Sisa "+x.qty+" pcs dikirim. Tunggu penerimaan Gudang Utama.");});
 }

 async function exportReport(){if(!p)return;const Excel=await import("exceljs"),b=new Excel.Workbook();const summary=b.addWorksheet("Ringkasan");summary.addRows([["Event",name],["Omzet",p.report.omzet],["Target",p.report.target]]);for(const [method,net] of Object.entries(p.methods))summary.addRow([method,net]);const sh=b.addWorksheet("Shift");sh.addRow(["Kasir","Net","Modal","Ekspektasi kas","Kas terhitung","Selisih"]);for(const t of p.report.shifts)sh.addRow([t.actor,t.net,t.opening,t.expected,t.counted,t.counted==null?null:t.counted-t.expected]);const detail=b.addWorksheet("Struk");detail.addRow(["No Struk","Waktu WIB","Kasir","Metode","Total","Status","SKU","QC","Qty","Harga"]);for(const t of p.receipts)for(const l of t.items)detail.addRow([t.receipt_no,new Date(t.time).toLocaleString("id-ID",{timeZone:"Asia/Jakarta"}),(p.candidates.find(x=>x.id===(t.actor??t.cashier))?.name??t.cashier),t.payments.map(x=>x.kind).join(", "),t.total,t.voided?"Void":"Selesai",l.sku,l.qc,l.qty,l.price]);const stock=b.addWorksheet("Sisa");stock.addRow(["SKU","QC","Rak","Qty"]);for(const l of [...p.stock,...p.stage_stock])stock.addRow([l.sku,l.qc,l.rack_code,l.qty]);exportPosFile(new Blob([await b.xlsx.writeBuffer() as ArrayBuffer]),"Laporan_Event.xlsx");}
 const chosen=p?.labels.find(l=>l.barcode===label),qty=Number(copies);
 async function exportLabels(){const Excel=await import("exceljs");const b=new Excel.Workbook();const sh=b.addWorksheet("Barcode Event");sh.addRow(["SKU","QC","HARGA_EVENT","BARCODE"]);sh.getColumn(4).numFmt="@";for(const l of p?.labels??[])sh.addRow([l.sku,l.qc,l.price,l.barcode]);exportPosFile(new Blob([await b.xlsx.writeBuffer() as ArrayBuffer]),"Barcode_Event.xlsx");}
 return <section className={"ceAdmin "+(p&&["prepared","active"].includes(p.phase)?"ceAdminSplit":"")}><div className="ceAdminHeader"><div><b className="text-lg">Ringkasan & operasional Event</b><p className="cePhaseBadge">{p?.phase==="active"?"Event aktif":p?.phase==="closing"?"Penutupan Event":p?.phase==="closed"?"Event selesai":p?.phase==="prepared"?"Persiapan · Event belum aktif":"Belum disiapkan"}</p></div><button type="button" className={btn} disabled={busy} onClick={()=>void run(async()=>{await refresh();})}><WmsActionIcon name="refresh"/>Muat ulang</button></div>
 {(msg||busy)&&<p role={failed?"alert":"status"} className={"ceStatus ceNotice"+(failed?" ceNoticeError":"")}>{busy?"Memproses…":msg}</p>}
 {!p?<p>Memuat status event…</p>:<>
 <div className="ceSteps ceStepsFive" aria-label="Tahapan Event">
  <button type="button" className="ceStep done" onClick={()=>onPrices?.()}><CheckCircle2 size={21}/><span><b>1. Harga &amp; SKU</b><small>Harga disetujui</small></span></button>
  <button type="button" className={'ceStep '+(p.phase==='unprepared'?'current':'done')} onClick={()=>jump("ce-rack-cashiers")}><Users size={21}/><span><b>2. Rak &amp; Kasir</b><small>{p.phase==='unprepared'?'Siapkan sekarang':cashiersReady?(p.cashiers?.length??0)+' kasir terdaftar':'Periksa kasir'}</small></span></button>
  <button type="button" className={'ceStep '+(p.phase==='prepared'?'current':p.phase==='unprepared'?'':'done')} onClick={()=>p.phase==='unprepared'?jump("ce-rack-cashiers"):jump(p.phase==='closing'||p.phase==='closed'?"ce-sales":"ce-stock")}><PackageCheck size={21}/><span><b>3. Persiapan Stok</b><small>{p.phase==='unprepared'?'Setelah rak siap':eventQty+' pcs siap jual'}</small></span></button>
  <button type="button" className={'ceStep '+(p.phase==='active'?'current':p.phase==='closing'||p.phase==='closed'?'done':'')} onClick={()=>jump(p.phase==='active'||p.phase==='closing'||p.phase==='closed'?"ce-sales":"ce-readiness")}><CalendarClock size={21}/><span><b>4. Penjualan</b><small>{p.phase==='active'?'Event aktif':p.phase==='closing'||p.phase==='closed'?'Penjualan berakhir':'Aktifkan saat hari H'}</small></span></button>
  <button type="button" className={'ceStep '+(p.phase==='closing'?'current':p.phase==='closed'?'done':'')} onClick={()=>jump(p.phase==='closing'?"ce-close":p.phase==='active'||p.phase==='closed'?"ce-sales":"ce-readiness")}><ClipboardCheck size={21}/><span><b>5. Penutupan</b><small>{p.phase==='closing'?'Kembalikan sisa stok':p.phase==='closed'?'Selesai':'Setelah event'}</small></span></button>
 </div>
 {p.phase==='unprepared'&&<div className="ceNext ceNextHero"><div><small>LANGKAH BERIKUTNYA</small><h3>Siapkan rak &amp; kasir</h3><p>Pilih 2–4 kasir bergiliran. Maksimal dua shift Event aktif sekaligus; POS Reguler tetap berjalan.</p><button type="button" className="ceDanger mt-3" onClick={()=>jump("ce-rack-cashiers")}><Users size={17} className="inline mr-1"/> Atur kasir Event <ArrowRight size={17} className="inline ml-1"/></button></div></div>}
 {p.phase==='prepared'&&<div className="ceNext ceNextHero"><div><small>LANGKAH BERIKUTNYA</small><h3>{eventQty>0?"Cek penerimaan dan kesiapan hari H":"Siapkan stok untuk Event"}</h3><p>Gudang Utama kirim melalui Smart Transfer. Tim Store terima dan periksa fisik. Alokasikan ke Display Lt. 1 atau Cadangan Lt. 3.</p><div className="ceNextActions"><a href="/event-refill/" className="ceDanger inline-flex items-center gap-2"><PackageCheck size={17}/>Buka Refill Event <ArrowRight size={17}/></a><a href="/stock-movement/transfer/" className={btn}>Smart Transfer</a>{eventQty>0&&<button type="button" className={btn} onClick={()=>jump("ce-readiness")}>Cek kesiapan</button>}</div></div><div className="ceNextCount"><span>Stok siap jual</span><strong>{eventQty} <small>pcs</small></strong><p>{eventQty>0?"Stok di rak jual Event.":"Belum ada stok di rak jual Event."}</p></div></div>}
 {p.phase==='active'&&<div className="ceNext ceNextHero"><div><small>EVENT BERJALAN</small><h3>Pantau penjualan dan refill</h3><p>Stok cadangan Lt. 3 dipindahkan ke Display Lt. 1 sebelum dijual.</p><div className="ceNextActions"><a href="/event-refill/" className="ceDanger inline-flex gap-2 items-center"><PackageCheck size={17}/>Buka Refill Event</a><button type="button" className={btn} onClick={()=>jump("ce-sales")}>Lihat penjualan</button></div></div><div className="ceNextCount"><span>Omzet Event</span><strong>{money(p.report.omzet)}</strong><small>Target {money(p.report.target)}</small></div></div>}
 {p.phase==='closing'&&<div className="ceNext ceNextHero"><div><small>LANGKAH BERIKUTNYA</small><h3>Selesaikan penutupan</h3><p>Periksa shift, pembayaran, dan sisa stok. Tunggu konfirmasi barang kembali dari Gudang Utama.</p><button type="button" className="ceDanger mt-3" onClick={()=>jump("ce-close")}>Lanjut penutupan <ArrowRight size={17} className="inline"/></button></div></div>}
 {p.phase==="unprepared"&&<div id="ce-rack-cashiers" className="ceAdminBox"><h3>Siapkan daftar kasir Event</h3><p>Rak jual dan rak penerimaan dibuat otomatis sesuai kondisi barang.</p>{rosterPicker}
 <button type="button" className="ceDanger ceSetupAction" disabled={busy||!rosterReady} onClick={()=>{if(confirm("Buat rak kosong EVENT dan daftarkan "+roster.length+" kasir? Maksimal 2 shift aktif. Penjualan Event tetap OFF."))act("setup",{cashiers:roster})}}><Box size={17} className="inline mr-2"/>Siapkan rak &amp; kasir</button></div>}
 {p.phase==="unprepared"&&<details className="ceOptional"><summary>Pemeriksaan kesiapan sistem (opsional sebelum rak siap)</summary><ReadinessPanel id={id} store={store} plan={p} onChanged={refresh}/></details>}
 {p.phase!=="unprepared"&&<><div id="ce-rack-cashiers" className="ceAdminBox"><h3><Users size={18} className="inline mr-2 text-teal-700"/>Pembagian Kasir · POS 1 &amp; 2 Event</h3><details className="ceOptional"><summary>Lihat lokasi dan kode rak Event</summary><div className="ceTwo mt-2">{p.racks.flatMap(r=>[{code:r.stage_code,receiving:true},{code:r.rack_code,receiving:false}]).map(x=><div className="ceRackAlias" key={x.code}><b>{eventRackLabel(x.code)??x.code}</b><small>{x.receiving?"Tujuan penerimaan Smart Transfer":"Stok siap dijual melalui POS Event"}</small><span title={x.code}>Kode rak: {x.code}</span></div>)}{(p.reserve_racks??[]).map(x=><div className="ceRackAlias" key={x.rack}><b>{eventRackLabel(x.code)??x.code}</b><small>Cadangan khusus Event · belum bisa dijual</small><span>{x.code}</span></div>)}</div><div className="ceRosterHeader"><b>{p.cashiers?.length??0} kasir terdaftar</b>{p.active_cashiers&&<span>{p.active_cashiers.length}/2 shift aktif</span>}</div>
</details>
 <div className="ceRosterGrid">{(p.cashiers??[]).map(cid=><div key={cid} className="ceRosterCard"><Users size={17}/><span><b>{p.candidates.find(x=>x.id===cid)?.name??'Akun tidak aktif'}</b><small>{p.active_cashiers?.includes(cid)?'Shift aktif':'Siap bergiliran'}</small></span></div>)}</div>
 {p.phase==="prepared"&&<details><summary>Ubah daftar kasir</summary>{rosterPicker}<button className={btn} type="button" disabled={busy||!rosterReady||!rosterChanged} onClick={()=>act("change_cashiers",{cashiers:roster})}>Simpan daftar kasir</button></details>}
 {(p.phase==="prepared"||p.phase==="active")&&<RegularPos3 id={id} store={store} phase={p.phase}/>}
 <details className="ceOptional"><summary>Kode internal Event (opsional, tidak perlu cetak ulang barcode)</summary><button type="button" className={btn} onClick={()=>void run(exportLabels)} disabled={busy||!p.labels.length}>Unduh Excel barcode</button><div className="ceTwo"><label>Pilih label<select value={label} onChange={e=>select(e.target.value)}><option value="">Pilih SKU × QC</option>{p.labels.map(l=><option key={l.barcode} value={l.barcode}>{l.sku} · {l.qc} · {money(l.price)}</option>)}</select></label><label>Jumlah label<input value={copies} onChange={e=>count(e.target.value)} inputMode="numeric"/></label></div>
 {chosen&&<><div className="ceLabel"><b>{chosen.sku} · {chosen.qc}</b><Barcode code={chosen.barcode}/><small>{chosen.barcode} · {money(chosen.price)}</small></div><button type="button" className={btn} disabled={!Number.isInteger(qty)||qty<1||qty>100} onClick={()=>{showPrint(true);setTimeout(()=>window.print(),600);}}>Cetak label</button></>}
 {print&&chosen&&createPortal(<div className="ceLabelPrint">{Array.from({length:Math.min(100,Math.max(1,qty))},(_,i)=><div key={i} className="ceLabel"><b>{chosen.sku} · {chosen.qc}</b><Barcode code={chosen.barcode}/><small>{chosen.barcode} · {money(chosen.price)}</small></div>)}</div>,document.body)}
 {print&&<button type="button" className={btn} onClick={()=>showPrint(false)}>Tutup pratinjau label</button>}</details></div>
 {(p.phase==="prepared"||p.phase==="active")&&<div id="ce-stock" className="ceAdminBox"><h3><Box size={18} className="inline mr-2 text-teal-700"/>Posisi Stok Event</h3><div className="ceStockGrid"><div><small>Gudang Utama</small><b>{stockSummary?stockSummary.main+" pcs":"—"}</b><span>Siap dipindahkan</span></div><div><small>Display Lt. 1</small><b>{eventQty} pcs</b><span>Siap dijual di POS</span></div><div><small>Cadangan Lt. 3</small><b>{reserveQty} pcs</b><span>Refill ke display dahulu</span></div><div><small>Dalam proses</small><b>{stockSummary?(stockSummary.shipping+stockSummary.receiving)+" pcs": "—"}</b><span>Belum bisa dijual</span></div></div><p className="text-sm text-slate-500">Gudang Utama kirim lewat Smart Transfer. Terima dan cek fisik sebelum alokasi ke display/cadangan. Selisih terbuka tidak boleh masuk rak jual.</p><a href="/event-refill/" className={btn+" inline-flex items-center gap-2 justify-self-start"}><PackageCheck size={18}/>Buka Refill Event &amp; penerimaan</a>
 {!p.incoming.length&&<p>{eventQty>0?"Tidak ada penerimaan baru yang menunggu.":transitQty>0?"Stok transit belum lolos verifikasi.":"Belum ada transfer lengkap terverifikasi."}</p>}{p.incoming.length>0&&<p><b>{p.incoming.length} baris siap dialokasikan.</b> Buka Refill Event untuk memilih Display Lt. 1 atau Cadangan Lt. 3.</p>}

 </div>}
 {p.phase==="prepared"&&<div className="ceActivation"><ReadinessPanel id={id} store={store} plan={p} onChanged={refresh} schedule={schedule}/><p className="text-sm text-slate-600">Pastikan perangkat kasir siap. Sistem memeriksa ulang semua syarat saat aktivasi.</p>
 <button type="button" className="ceDanger ceActivateButton" disabled={busy||!activationReady} onClick={()=>{if(confirm("Aktifkan transaksi event sekarang? Reguler hanya untuk POS 3 bila ditugaskan. Pastikan shift dan pembayaran Reguler sudah diselesaikan, daftar kasir serta perangkat siap."))act("activate",{confirmed:true});}}>Aktifkan Event</button>{!activationReady&&<p className="ceHold">Belum dapat diaktifkan: {[schedule!=="Jadwal aktif"?"belum masuk jadwal":null,!cashiersReady?"daftar kasir belum siap":null,eventQty<=0?"stok siap jual masih kosong":null,transitQty>0?"barang di rak penerimaan belum selesai":null].filter(Boolean).join(", ")}.</p>}</div>}
 {(p.phase==="active"||p.phase==="closing"||p.phase==="closed")&&<><ReadinessPanel id={id} store={store} plan={p} onChanged={refresh}/></>}
 {(p.phase==="active"||p.phase==="closing"||p.phase==="closed")&&<div id="ce-sales" className="ceAdminBox"><h3>Laporan Penjualan &amp; Kasir Event</h3><button className={btn} type="button" onClick={()=>void run(exportReport)} disabled={busy}>Unduh laporan Excel</button>{p.phase!=="closed"&&<p>Kasir terdaftar masuk POS Event melalui menu Kasir. Maksimal dua shift aktif pada waktu yang sama.</p>}<p>Omzet <b>{money(p.report.omzet)}</b> · Target {money(p.report.target)}</p><p>{p.receipts.length} struk · {p.report.shifts.length} shift</p>{Object.entries(p.methods).map(([method,net])=><p key={method}>{method} · {money(net)}</p>)}{p.report.shifts.map((s,i)=><div className="ceLine" key={i}><span>{s.actor} · {money(s.net)} · {s.counted==null?"Shift aktif":"Tutup shift"}</span><span>Kas {money(s.expected)} {s.counted!=null&&"· Selisih "+money(s.counted-s.expected)}</span></div>)}
 {p.voids.length>0&&<a className={btn} href="/pos/event-void/">Persetujuan Transaksi ({p.voids.length}) →</a>}{p.attempts.map(x=><div className="ceLine" key={x.request}><span>{x.actor} · {x.method} · {money(x.total)} · {x.state==="prepared"?"Pembayaran disiapkan":"Sudah dibayar · struk belum terbit"}</span>{x.state==="prepared"&&<button className={btn} type="button" onClick={()=>{if(confirm("Bukti EDC/QRIS/transfer/tunai dipastikan tidak diterima? Batalkan reservasi?"))act("cancel_unpaid",{request:x.request,confirmed:true});}}>Batalkan belum dibayar</button>}</div>)}
 {p.phase==="active"&&<button className="ceDanger" type="button" onClick={()=>{if(confirm("Hentikan checkout baru? Kasir dapat menyelesaikan pembayaran tertunda dan tutup shift."))act("begin_close",{confirmed:true});}}>Mulai Penutupan Event</button>}</div>}
 {p.phase==="closing"&&<div id="ce-close" className="ceAdminBox"><h3>Kembalikan sisa stok</h3><p>Tutup semua shift aktif dan selesaikan seluruh pembayaran. Periksa barang fisik lalu kirim sisa ke Gudang Utama. Sistem mencatat transit dan pengiriman secara resmi. Tim Gudang Utama konfirmasi penerimaan melalui Smart Transfer.</p><a href="/event-opname/" className="rounded-xl border border-teal-800 bg-teal-800 text-white p-3 font-bold text-center">Smart Scan Opname Bersama · 2 scanner</a>{sharedClosing?.session?<p className="text-sm text-teal-900 font-semibold">Sesi opname bersama aktif. Pengiriman hanya dari hasil lokasi yang sudah dikunci.</p>:sharedClosing===null?<p className="text-sm">Memeriksa status sesi opname sebelum membuka pengiriman manual…</p>:<><EventReturnBatch id={id} store={store} rows={batchRows} busy={busy} blocked={p.report.shifts.some(s=>s.counted==null)||!!p.attempts.length||!!p.voids.length} onBatch={runReturnBatch} onPending={setBatchPending}/><details className="rounded-lg border p-3"><summary className="font-semibold cursor-pointer min-h-[44px] flex items-center">Kirim satu per satu (alternatif)</summary>{p.stock.map(x=><div className="ceLine" key={x.rack+x.variant}><span>{x.sku} · {x.qc} · {x.qty} pcs</span><button type="button" className={btn} disabled={busy||batchPending||p.report.shifts.some(s=>s.counted==null)||!!p.attempts.length} onClick={()=>sendRemaining(x)}>Kirim ke Gudang Utama</button></div>)}
 {(p.reserve_stock??[]).length>0&&<><h3>Sisa Cadangan Lt. 3</h3>{(p.reserve_stock??[]).map(x=><div className="ceLine" key={x.rack+x.variant}><span>{x.sku} · {x.qc} · {x.qty} pcs</span><button type="button" className={btn} disabled={busy||batchPending||p.report.shifts.some(s=>s.counted==null)||p.attempts.length>0} onClick={()=>{if(confirm("Pastikan "+x.qty+" pcs sudah dihitung fisik dan siap dikirim dari Cadangan Lt. 3 ke Gudang Utama."))act("return_reserve",{request:crypto.randomUUID(),variant:x.variant,rack:x.rack,qty:x.qty,confirmed:true})}}>Kirim cadangan ke Gudang Utama</button></div>)}</>}<p>Saldo Rak penerimaan Event: {p.stage_stock.reduce((n,x)=>n+x.qty,0)} pcs</p>{p.stage_stock.map((x,i)=><div key={i} className="ceLine"><span>{x.sku} · {x.qc} · <span title={x.rack_code}>{eventRackLabel(x.rack_code)??x.rack_code}</span> · {x.qty} pcs</span><button type="button" className={btn} disabled={busy||batchPending} onClick={()=>{if(confirm("Kirim resmi "+x.qty+" pcs ke Gudang Utama?"))act("dispatch_return",{request:crypto.randomUUID(),variant:x.variant,stage:x.stage,qty:x.qty,confirmed:true});}}>Kirim ke Gudang Utama</button></div>)}</details></>}{p.return_transfers.map(x=><p key={x.transfer}>{x.transfer} · {x.status==="RECEIVED"?"Diterima Gudang Utama":x.status==="IN_TRANSIT"?"Dalam perjalanan · menunggu penerimaan":x.status}</p>)}<button className="ceDanger" type="button" disabled={busy||batchPending||sharedClosing===null||!!sharedClosing?.unreviewed||p.stock.length>0||(p.reserve_stock??[]).length>0||p.attempts.length>0||p.stage_stock.length>0||p.return_transfers.some(x=>x.status!=="RECEIVED")||p.voids.length>0||p.report.shifts.some(s=>s.counted==null)} onClick={()=>{if(confirm("Pastikan transfer sisa diterima UTAMA dan rekonsiliasi selesai. Kembali ke POS Reguler?"))act("finish",{confirmed:true});}}>Selesaikan event & aktifkan Reguler</button></div>}</>}
 </>}</section>
}

