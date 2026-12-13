"use client";
import {useEffect,useMemo,useState} from 'react';
import Link from 'next/link';
import {useRouter} from 'next/navigation';
import {Boxes,PackageCheck,PackageMinus,PackagePlus,ClipboardCheck,Truck,RefreshCw,AlertTriangle,PackageSearch,ArrowLeftRight} from 'lucide-react';
import Sidebar from '@/components/Sidebar';
import {WmsPageHeader,WmsGreeting,WmsMetricCard,WmsDailyFocus} from '@/components/wms/DesignSystem';
import {createClient} from '@/utils/supabase/client';
type WarehouseRow={id:string;name:string;is_active:boolean};
type Snapshot={version:string;role:string;phase:string;as_of:string;day:string;selected:string|null;warehouses:WarehouseRow[];stock:{total:number;normal:number;defect:number;reject:number;sku_count:number};activity:{inbound:number;outbound:number};in_transit:number;open_opnames:number};
const fmt=(n:number)=>new Intl.NumberFormat('id-ID').format(n);
const validQty=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=0;
function validSnapshot(v:unknown,role:string,scope:string):v is Snapshot{
 if(!v||typeof v!=='object')return false;
 const s=v as Snapshot;
 return s.version==='V6.7.2'&&s.role===role&&['warehouse_manager','warehouse_staff','viewer'].includes(s.role)&&['PREPARATION','IMPORTING','READY','LIVE'].includes(s.phase)&&s.selected===(scope||null)&&typeof s.as_of==='string'&&Number.isFinite(Date.parse(s.as_of))&&Array.isArray(s.warehouses)&&s.warehouses.every(w=>w&&typeof w.id==='string'&&typeof w.name==='string'&&typeof w.is_active==='boolean')&&(!scope||s.warehouses.some(w=>w.id===scope))&&!!s.stock&&!!s.activity&&[s.stock.total,s.stock.normal,s.stock.defect,s.stock.reject,s.stock.sku_count,s.activity.inbound,s.activity.outbound,s.in_transit,s.open_opnames].every(validQty)&&s.stock.normal+s.stock.defect+s.stock.reject===s.stock.total;
}
export default function DashboardLegacy({displayName,role}:{displayName:string;role:string}){
 const db=useMemo(()=>createClient(),[]),router=useRouter();
 const [scope,setScope]=useState(''),[refresh,setRefresh]=useState(0),[snapshot,setSnapshot]=useState<Snapshot|null>(null),[warehouses,setWarehouses]=useState<WarehouseRow[]>([]),[error,setError]=useState(''),[busy,setBusy]=useState(true);
 useEffect(()=>{let active=true;setBusy(true);setSnapshot(null);setError('');void(async()=>{try{
 const auth=await db.auth.getUser();if(auth.error)throw auth.error;if(!auth.data.user){router.replace('/login');return;}
 const {data,error}=await db.rpc('wms_operational_dashboard_v672',{p_warehouse_id:scope||null});if(error)throw error;
 if(!validSnapshot(data,role,scope))throw Error('Respons dashboard tidak valid.');
 if(active){setSnapshot(data);setWarehouses(data.warehouses);}
 }catch(e){if(active){setError(e instanceof Error?e.message:typeof e==='object'&&e!==null&&'message' in e?String(e.message):'Data dashboard tidak tersedia');setWarehouses([]);}}finally{if(active)setBusy(false);}})();return()=>{active=false;};},[db,router,scope,refresh,role]);
 const s=snapshot?.selected===(scope||null)?snapshot:null;
 const viewer=role==='viewer',manager=role==='warehouse_manager';
 const allowed=!busy&&!!s&&s.warehouses.length>0;
 const quick=[{label:'Persediaan',href:'/inventory/',Icon:Boxes},...(!viewer?[{label:'Barang masuk',href:'/stock-movement/inbound/',Icon:PackagePlus},{label:'Barang keluar',href:'/stock-movement/outbound/',Icon:PackageMinus},{label:'Transfer',href:'/stock-movement/transfer/',Icon:ArrowLeftRight},{label:'Retur masuk',href:'/stock-movement/return-in/',Icon:PackageCheck},{label:'Retur keluar',href:'/stock-movement/return-out/',Icon:PackageMinus},{label:'Stock opname',href:'/stock-opname/',Icon:ClipboardCheck}]:[]),...(manager?[{label:'Adjustment',href:'/stock-movement/adjustment/',Icon:ClipboardCheck},{label:'Warehouse Intelligence',href:'/warehouse-intelligence/',Icon:PackageSearch}]:[])];
 const focus=!s?null:!s.warehouses.length?{title:'Belum ada gudang yang ditugaskan',description:'Hubungi administrator untuk penugasan gudang.',icon:AlertTriangle}:s.phase!=='LIVE'?{title:'Sistem masih dalam persiapan',description:'Saldo belum merupakan stok operasional resmi. Posting tetap terkunci.',icon:AlertTriangle}:viewer?{title:'Pantau saldo persediaan',description:'Akun hanya dapat melihat ringkasan.',icon:Boxes}:s.open_opnames>0?{title:`${fmt(s.open_opnames)} sesi opname terbuka`,description:'Periksa pekerjaan penghitungan yang belum selesai.',icon:ClipboardCheck,href:'/stock-opname/',actionLabel:'Buka opname'}:s.in_transit>0?{title:`${fmt(s.in_transit)} pcs dalam perjalanan`,description:'Periksa pengiriman atau penerimaan sesuai gudang.',icon:Truck,href:'/stock-movement/transfer/',actionLabel:'Buka transfer'}:{title:'Siap memantau pekerjaan gudang',description:'Gunakan akses cepat untuk memilih pekerjaan.',icon:PackageCheck};
 return <div className="flex min-h-screen w-full max-w-full"><Sidebar/><main data-wms-operational="wms-v672-operational-ready" className="min-w-0 flex-1 overflow-x-clip p-4 md:p-6"><div className="mx-auto max-w-[1600px] space-y-4">
 <WmsPageHeader eyebrow="PT Prima Berkah Mulia · V6.7.2" title={<WmsGreeting name={displayName}/>} description="Ringkasan operasional sesuai hak akses gudang." actions={<button type="button" disabled={busy} onClick={()=>{if(error)setScope('');setRefresh(x=>x+1);}} className="inline-flex items-center gap-2 rounded-xl bg-white px-4 py-2 text-sm font-semibold text-slate-800 disabled:opacity-50"><RefreshCw size={16}/>{busy?'Memuat...':'Muat ulang'}</button>}/>
 <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">{s?s.phase==='LIVE'?'LIVE · Ringkasan hanya-baca.':`${s.phase} · Saldo persiapan, posting transaksi terkunci.`:'Status operasional belum terverifikasi.'}</div>
 <section className="rounded-2xl border border-slate-200 bg-white p-3"><label className="block text-sm font-semibold" htmlFor="dash-scope">Gudang</label><select id="dash-scope" className="mt-1 w-full rounded-xl border border-slate-200 p-3 sm:max-w-md" value={scope} disabled={busy||!warehouses.length} onChange={e=>{setScope(e.target.value);setSnapshot(null);}}><option value="">Semua gudang yang diizinkan</option>{warehouses.map(w=><option key={w.id} value={w.id}>{w.name}{w.is_active?'':' (nonaktif)'}</option>)}</select>{s&&<p className="mt-2 text-xs text-slate-500">Data per {new Date(s.as_of).toLocaleString('id-ID',{timeZone:'Asia/Jakarta'})} WIB</p>}</section>
 {error&&<div role="alert" className="rounded-xl border border-red-200 bg-red-50 p-4 text-red-800">Data tidak tersedia: {error}. Gunakan Muat ulang.</div>}
 {busy&&<p role="status" className="text-sm text-slate-500">Membaca ringkasan gudang...</p>}
 {focus&&<WmsDailyFocus {...focus}/>}
 {allowed&&s&&<><section aria-label="Operasional hari ini" className="rounded-2xl border border-slate-200 bg-white p-3"><h2 className="mb-3 font-bold">Operasional hari ini</h2><div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">{([{label:'Inbound hari ini',value:fmt(s.activity.inbound)+' pcs',icon:PackagePlus},{label:'Outbound hari ini',value:fmt(s.activity.outbound)+' pcs',icon:PackageMinus},{label:'Transfer berjalan',value:fmt(s.in_transit)+' pcs',icon:Truck},{label:'Stock opname terbuka',value:fmt(s.open_opnames),icon:ClipboardCheck}]).map(m=><WmsMetricCard key={m.label} {...m}/>)}</div><p className="mt-2 text-xs text-slate-500">Inbound dan outbound sejak Go Live; transfer dihitung unik dalam cakupan. Semua angka mengikuti gudang terpilih.</p></section>
 <section aria-label="Akses cepat" className="rounded-2xl border border-slate-200 bg-white p-3"><h2 className="mb-3 font-bold">Akses cepat</h2><nav className="flex flex-wrap gap-2">{quick.map(({label,href,Icon})=><Link key={href} href={href} className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-slate-200 px-3 py-2 text-sm font-semibold hover:border-teal-600"><Icon size={17}/>{label}</Link>)}</nav></section>
 <section aria-label="Saldo persediaan" className="rounded-2xl border border-slate-200 bg-white p-3"><h2 className="mb-3 font-bold">Saldo persediaan tercatat</h2><div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">{([{label:'Total stok',value:fmt(s.stock.total)+' pcs',detail:fmt(s.stock.sku_count)+' SKU berstok',icon:Boxes},{label:'Normal',value:fmt(s.stock.normal)+' pcs',icon:PackageCheck},{label:'Defect',value:fmt(s.stock.defect)+' pcs',icon:AlertTriangle},{label:'Reject',value:fmt(s.stock.reject)+' pcs',icon:PackageMinus}]).map(m=><WmsMetricCard key={m.label} {...m}/>)}</div></section></>}
 <p className="text-xs text-slate-500">Dashboard operasional V6.7.2 · Hanya baca · Tidak memuat informasi finansial.</p>
 </div></main></div>;
}
