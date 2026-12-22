"use client";
import {useEffect,useMemo,useRef,useState} from "react";
import Link from "next/link";
import {useRouter} from "next/navigation";
import Sidebar from "@/components/Sidebar";
import {createClient} from "@/utils/supabase/client";
import {WmsSearchField} from "@/components/wms/SearchControls";
import {Shirt,Boxes,ArrowLeftRight,ScanLine,RefreshCw,Info,PackageSearch,Clipboard,ArrowLeft,CheckCircle2,Truck,ChevronDown} from "lucide-react";
import {displayKey,type DisplayBatch,type DisplayPick} from "@/utils/display-handoff";
import "./display.css";

type Status="fill"|"main"|"transit"|"check"|"ready";
type Bucket="display"|"store"|"main"|"unknown";
type Rack={id:string;rack:string;name:string;qty:number;bucket:Bucket;issue_reason?:string|null};
type Variant={id:string;sku:string;barcode:string|null;size:string|null;racks:Rack[];incoming:number;docs:string[]};
type Row={product_id:string;color_group:string;color:string|null;code:string;name:string;image:string|null;color_images:unknown;focus:boolean;display:number;store:number;main:number;incoming:number;target:boolean;issue:boolean;status:Status;variants:Variant[]};
type Scope={allowed:boolean;can_store:boolean;can_main:boolean};
type Snapshot={as_of:string;scope:Scope;rows:Row[]};
type Filter="tasks"|"all"|Status;
const labels:Record<Status,string>={fill:"Isi dari Lt. 2",main:"Minta stok",transit:"Cek kiriman",check:"Cek fisik",ready:"Terdisplay"};
const filters:{id:Filter;label:string}[]=[{id:"tasks",label:"Perlu tindakan"},{id:"fill",label:"Isi Lt. 2"},{id:"main",label:"Minta stok"},{id:"transit",label:"Dalam perjalanan"},{id:"check",label:"Cek fisik"},{id:"ready",label:"Terdisplay"},{id:"all",label:"Semua"}];
const format=(n:number)=>n.toLocaleString("id-ID");
const rowKey=(r:Row)=>r.product_id+":"+r.color_group;
function recommend(r:Row,source:"store"|"main"){return r.variants.flatMap(v=>v.racks.filter(x=>x.bucket===source&&x.qty>0).map(x=>({r,v,x}))).sort((a,b)=>b.x.qty-a.x.qty||a.x.rack.localeCompare(b.x.rack)||a.v.sku.localeCompare(b.v.sku))[0]}
async function openBatch(db:ReturnType<typeof createClient>,router:ReturnType<typeof useRouter>,source:"store"|"main",items:DisplayPick[]){const u=await db.auth.getUser();if(!u.data.user)throw Error("Login kembali untuk membuka transfer.");const id=crypto.randomUUID(),actor=u.data.user.id,warehouse=source==="store"?"STORE":"UTAMA",mode=source==="store"?"rack":"dispatch";const payload:DisplayBatch={v:1,id,actor,warehouse,mode,created:Date.now(),items};try{sessionStorage.setItem(displayKey(actor),JSON.stringify(payload));}catch{throw Error("Browser tidak dapat menyiapkan draf. Coba kembali.");}router.push("/stock-movement/transfer/?"+new URLSearchParams({displayWarehouse:warehouse,displayMode:mode,displayBatch:id}).toString());}
const norm=(s:string)=>s.trim().toLowerCase().replace(/[ _-]+/g,"");
const validPhoto=(s:unknown):s is string=>typeof s==="string"&&s.length>0&&s.length<300&&!s.includes(":")&&!s.startsWith("/")&&!s.includes("\\")&&!s.split("/").some(x=>!x||x==="."||x==="..");
const colorKey=(s:string|null)=>s&&/^[a-z0-9 _-]+$/i.test(s.trim())?norm(s):"";
function choosePhoto(r:Row){const key=colorKey(r.color),dict=r.color_images;
 const pic=key&&dict&&typeof dict==="object"&&!Array.isArray(dict)?(dict as Record<string,unknown>)[key]:undefined;
 const variant=validPhoto(pic)?pic:"",cover=validPhoto(r.image)?r.image:"";
 const duplicate=!!variant&&!!dict&&typeof dict==="object"&&Object.entries(dict).some(([k,v])=>norm(k)!==key&&v===variant);
 return {path:variant||cover,reference:!variant||variant===cover||duplicate};
}
const fmtRack=(r:Rack)=>r.name&&r.name!==r.rack?r.name+" · "+r.rack:r.rack;
function searchMatches(r:Row,q:string){const t=norm(q);return !t||[r.code,r.name,r.color??"",...r.variants.flatMap(v=>[v.sku,v.barcode??"",v.size??""])].some(x=>norm(x).includes(t));}
function rackSummary(r:Row,b:Bucket){const list=[...new Set(r.variants.flatMap(v=>v.racks.filter(x=>x.bucket===b&&x.qty>0).map(x=>x.rack)))];return list.length?list.slice(0,2).join(", ")+(list.length>2?" +"+(list.length-2):""):"";}
function validSnap(x:unknown):x is Snapshot{if(!x||typeof x!=="object")return false;const a=x as Snapshot;return typeof a.as_of==="string"&&a.scope?.allowed===true&&Array.isArray(a.rows)&&a.rows.every(r=>typeof r.product_id==="string"&&typeof r.color_group==="string"&&["fill","main","transit","check","ready"].includes(r.status)&&[r.display,r.store,r.main,r.incoming].every(n=>Number.isSafeInteger(n)&&n>=0)&&Array.isArray(r.variants)&&r.variants.every(v=>typeof v.sku==="string"&&Array.isArray(v.racks)&&v.racks.every(r=>typeof r.rack==="string"&&Number.isSafeInteger(r.qty))));}
function Photo({row,db}:{row:Row;db:ReturnType<typeof createClient>}){const {path,reference}=choosePhoto(row);const [failed,setFailed]=useState(false);
 return <span className="dcPhoto">{path&&!failed?<img alt={reference?"Foto contoh produk":"Foto varian "+(row.color??"")} title={reference?"Foto contoh, bukan warna asli varian":row.color??""} src={db.storage.from("product-images").getPublicUrl(path).data.publicUrl} onError={()=>setFailed(true)} loading="lazy"/>:<PackageSearch size={23}/>} {path&&!failed&&reference&&<small className="dcPhotoRef" title="Foto contoh, bukan warna asli varian">Contoh</small>}</span>;
}
export default function DisplayControl(){const db=useMemo(()=>createClient(),[]),router=useRouter(),[data,setData]=useState<Snapshot|null>(null),[error,setError]=useState(""),[busy,setBusy]=useState(true),[filter,setFilter]=useState<Filter>("tasks"),[query,setQuery]=useState(""),[sort,setSort]=useState("priority"),[page,setPage]=useState(1),[selected,setSelected]=useState<Row|null>(null),[audit,setAudit]=useState(false),[picked,setPicked]=useState<string[]>([]),[batch,setBatch]=useState<"store"|"main"|null>(null);
 const active=useRef(true),serial=useRef(0),inFlight=useRef(false),actor=useRef<string|null>(null),selectionSource=useRef<"fill"|"main"|null>(null);
 const dialogOpen=()=>!!document.querySelector("dialog[open]");
 async function load(){
  if(inFlight.current||dialogOpen())return;
  const n=++serial.current;inFlight.current=true;setBusy(true);
  const latest=()=>active.current&&n===serial.current;
  const clear=()=>{setData(null);setPicked([]);setSelected(null);setBatch(null);setAudit(false)};
  try{
   const u=await db.auth.getUser();
   if(!latest())return;
   if(u.error&&(u.error.name==="AuthRetryableFetchError"||u.error.status===0||(u.error.status??0)>=500))throw Error("Koneksi belum stabil. Saldo belum dapat diperbarui.");
   if(!u.data.user){clear();router.replace("/login/");return}
   if(actor.current&&actor.current!==u.data.user.id)clear();
   actor.current=u.data.user.id;
   const res=await db.rpc("wms_display_control_v1",{p_scope_only:false});
   if(!latest())return;
   if(res.error&&(res.status===401||res.status===403||["42501","PGRST301","PGRST302"].includes(res.error.code))){clear();throw Error("Akses Kontrol Display tidak dapat diverifikasi.")}
   if(!res.error&&!validSnap(res.data)){clear();throw Error("Data atau akses Kontrol Display belum dapat diverifikasi.")}
   if(res.error||!validSnap(res.data))throw Error("Saldo belum dapat diperbarui. Coba Muat ulang.");
   // Jangan mengubah isi dialog yang sudah dibuka saat permintaan berjalan.
   if(dialogOpen())return;
   setData(res.data);setError("");
   const eligible=new Set(res.data.rows.filter(r=>r.status===selectionSource.current&&recommend(r,r.status==="fill"?"store":"main")).map(rowKey));
   setPicked(old=>old.filter(k=>eligible.has(k)));
  }catch(e){
   if(latest()){setError(e instanceof Error?e.message:"Gagal memuat stok.");setSelected(null);setBatch(null);setAudit(false)}
  }finally{if(latest()){inFlight.current=false;setBusy(false)}}
 }
 useEffect(()=>{active.current=true;void load();const {data:s}=db.auth.onAuthStateChange(e=>{if(e==="SIGNED_OUT"||e==="USER_UPDATED"){serial.current++;inFlight.current=false;actor.current=null;setData(null);setPicked([]);setSelected(null);setBatch(null);setAudit(false);router.replace("/login/")}});const visible=()=>{if(document.visibilityState==="visible")void load()};document.addEventListener("visibilitychange",visible);const timer=window.setInterval(visible,60000);return()=>{active.current=false;serial.current++;inFlight.current=false;s.subscription.unsubscribe();document.removeEventListener("visibilitychange",visible);window.clearInterval(timer)}},[db,router]); // data refresh only, never write
 const rows=data?.rows??[],covered=rows.filter(r=>r.target&&r.status==="ready").length,total=rows.filter(r=>r.target).length;
 const counts=Object.fromEntries(filters.map(f=>[f.id,rows.filter(r=>f.id==="all"||(f.id==="tasks"?r.status!=="ready":r.status===f.id)).length])) as Record<Filter,number>;
 const visible=rows.filter(r=>(filter==="all"||(filter==="tasks"?r.status!=="ready":r.status===filter))&&searchMatches(r,query));
 if(sort==="main")visible.sort((a,b)=>b.main-a.main||a.code.localeCompare(b.code));
 if(sort==="name")visible.sort((a,b)=>a.name.localeCompare(b.name)||a.code.localeCompare(b.code));
 const pageSize=30,maxPage=Math.max(1,Math.ceil(visible.length/pageSize)),at=Math.min(page,maxPage),slice=visible.slice((at-1)*pageSize,at*pageSize);
 const batchSource=filter==="fill"?"store":filter==="main"?"main":null;
 const eligible=batchSource?visible.filter(r=>!!recommend(r,batchSource)):[], chosen=eligible.filter(r=>picked.includes(rowKey(r))).slice(0,30);
 const view=(f:Filter)=>{selectionSource.current=f==="fill"||f==="main"?f:null;setFilter(f);setPage(1);setPicked([])};
 const toggle=(r:Row)=>setPicked(old=>old.includes(rowKey(r))?old.filter(x=>x!==rowKey(r)):old.length<30?[...old,rowKey(r)]:old);
 const chooseBox=(r:Row)=>batchSource?<input type="checkbox" aria-label={"Pilih "+r.code+" "+(r.color??"")} checked={picked.includes(rowKey(r))} disabled={!!error||!recommend(r,batchSource)||(!picked.includes(rowKey(r))&&picked.length>=30)} onChange={()=>toggle(r)}/>:null;

 function countCell(r:Row,b:Exclude<Bucket,"unknown">){const n=r[b];return <><strong className={n?"":"dcZero"}>{r.issue&&!n?"—":format(n)}</strong>{rackSummary(r,b)&&<small>{rackSummary(r,b)}</small>}</>}
 function product(r:Row){return <div className="dcProduct">{chooseBox(r)}<Photo key={rowKey(r)} row={r} db={db}/><div><b>{r.name}</b><small>{r.code} · {r.color||"Warna belum diisi"}</small>{r.focus&&<span className="dcFocus">Produk Fokus</span>}</div></div>}
 function action(r:Row){const title={fill:"Isi display",main:"Minta stok",transit:"Cek kiriman",check:"Cek fisik",ready:"Lihat lokasi"}[r.status];const Icon=r.status==="check"?ScanLine:r.status==="ready"?Info:r.status==="transit"?Truck:ArrowLeftRight;return <button type="button" className={"dcButton "+(["fill","main"].includes(r.status)?"dcPrimary":"")} disabled={!!error} onClick={()=>setSelected(r)}><Icon size={16}/>{title}</button>}
 const percent=total?Math.round(covered/total*100):null;
 const metricLink=(text:string)=><span className="dcMetricLink"><span>{text}</span><span className="arr" aria-hidden="true">→</span></span>;
 const stat=(f:Filter,label:string,Icon:typeof Shirt,value:number,desc:string,link:string)=><button type="button" className={"dcMetric"+(f==="check"&&value>0?" dcNeedsCheck":"")} onClick={()=>view(f)} disabled={!data} aria-pressed={filter===f}><span><Icon size={18}/>{label}</span><b>{format(value)}</b><span className="dcUnit">model × warna</span><span className={"dcActionHint"+(f==="check"&&!value?" ok":"")}>{desc}</span>{metricLink(link)}</button>;

 return <div className="flex min-h-screen min-w-0 bg-wms-cloud"><Sidebar/><main className="dcMain"><div className="dcWrap"><header className="dcHeader"><div><div className="dcEyebrow"><Shirt size={15}/> Offline Store</div><h1 data-wms-page-title="">Kontrol Display</h1><p>Pastikan setiap model dan warna ready tampil di lantai 1.</p></div><div className="dcHeadActions"><button className="dcButton" disabled={busy} onClick={()=>void load()}><RefreshCw size={17}/>Muat ulang</button><button className="dcButton dcPrimary" disabled={!data||!!error} onClick={()=>setAudit(true)}><ScanLine size={17}/>Audit display</button></div></header>
 {error?<div role="alert" className="dcAlert">{error} {data?"Data terakhir ditampilkan untuk referensi saja. Tindakan dinonaktifkan sampai saldo terbaru berhasil dimuat.":"Belum ada data stok yang dapat ditampilkan."}</div>:null}{busy&&!data?<div role="status" className="dcPanel">Memuat saldo rak STORE dan Gudang Utama…</div>:null}
 {data&&<><section className="dcMetrics" aria-label="Kelengkapan display"><button type="button" className="dcMetric dcCoverage" onClick={()=>view("all")} disabled={!data} aria-pressed={filter==="all"} aria-label={"Kelengkapan display: "+format(covered)+" dari "+format(total)+" model × warna, "+(percent===null?"belum ada target":percent+" persen")+". Lihat semua"}><span><Shirt size={18}/>Kelengkapan display</span><b>{format(covered)} / {format(total)}</b><small>{total?"model × warna tampil":"Belum ada target display"}</small><span className="dcGap">{total?format(total-covered)+" belum tampil":"—"}</span><span className="dcRing" aria-hidden="true" data-value={percent===null?"—":percent+"%"} style={{"--pct":(percent??0)+"%"} as React.CSSProperties}/>{metricLink("Lihat semua")}</button>{stat("fill","Isi dari Lt. 2",Boxes,counts.fill,"Lt. 2 → Display Lt. 1","Lihat daftar")}{stat("main","Minta stok Utama",ArrowLeftRight,counts.main,"Utama → STORE","Lihat kebutuhan")}{stat("check","Perlu cek fisik",ScanLine,counts.check,counts.check?"Saldo/lokasi perlu verifikasi":"Tidak ada data perlu verifikasi","Lihat detail")}</section>
 <div className="dcInfo dcInfoCompact"><span>Diperbarui {new Date(data.as_of).toLocaleTimeString("id-ID",{timeZone:"Asia/Jakarta",hour:"2-digit",minute:"2-digit"})} WIB</span><details><summary><Info size={15}/>Info stok</summary><div className="dcInfoDetail">Berdasarkan saldo WMS: stok NORMAL Reguler di STORE dan Gudang Utama, tidak termasuk Event, Reject, atau barang dalam perjalanan. Tetap cek fisik tiap tiang display.<br/>Data per {new Date(data.as_of).toLocaleString("id-ID",{timeZone:"Asia/Jakarta"})} WIB.</div></details></div>
 {counts.transit>0&&<button className="dcTransitNotice" onClick={()=>view("transit")}><Truck size={17}/><b>{format(counts.transit)} dalam perjalanan</b> · cek kiriman</button>}
 <section className="dcPanel"><div className="dcPanelHead"><div><h2>Prioritas hari ini</h2><p>{format(counts.tasks)} model × warna perlu tindakan</p></div><div className="dcSearch"><WmsSearchField className="w-full rounded-lg border bg-white px-3 py-3" value={query} onChange={e=>{setQuery(e.target.value);setPage(1);setPicked([])}} onClear={()=>{setQuery("");setPage(1);setPicked([])}} aria-label="Cari produk" placeholder="Cari SKU / nama / warna"/><label className="dcSort"><span className="sr-only">Urutkan</span><select aria-label="Urutkan" value={sort} onChange={e=>{setSort(e.target.value);setPage(1)}}><option value="priority">Prioritas</option><option value="main">Stok Utama terbanyak</option><option value="name">Nama produk A–Z</option></select></label></div></div>
 <div className="dcTabs" aria-label="Filter status">{filters.map(f=><button type="button" key={f.id} aria-pressed={filter===f.id} className={filter===f.id?"on":""} onClick={()=>view(f.id)}>{f.label} <b>{format(counts[f.id])}</b></button>)}</div>
 {batchSource&&eligible.length>0&&<div className="dcBatchBar"><div><b>{chosen.length} dipilih</b><small> · Maks. 30 pilihan per draf</small></div><div><button type="button" className="dcButton" disabled={!!error} onClick={()=>setPicked(eligible.slice(0,30).map(rowKey))}>{eligible.length<=30?"Pilih semua ("+eligible.length+")":"Pilih 30 teratas"}</button>{chosen.length>0&&<><button type="button" className="dcButton" onClick={()=>setPicked([])}>Reset pilihan</button><button className="dcButton dcPrimary" disabled={!!error} onClick={()=>setBatch(batchSource)}><ArrowLeftRight size={16}/>Siapkan {chosen.length} SKU</button></>}</div></div>}
 {slice.length?<><table className="dcTable"><thead><tr><th>Produk / warna</th><th>Display Lt. 1</th><th>STORE Lt. 2</th><th>Utama</th><th>Status</th><th>Tindakan</th></tr></thead><tbody>{slice.map(r=><tr key={rowKey(r)}><td>{product(r)}</td><td className="dcCount">{countCell(r,"display")}</td><td className="dcCount">{countCell(r,"store")}</td><td className="dcCount">{countCell(r,"main")}</td><td><span className={"dcTag "+r.status}>{labels[r.status]}</span>{r.incoming>0&&<small className="dcIncoming">{format(r.incoming)} pcs transit</small>}</td><td>{action(r)}</td></tr>)}</tbody></table><div className="dcCards">{slice.map(r=><article className="dcCard" key={rowKey(r)}><div className="dcCardHead">{product(r)}<span className={"dcTag "+r.status}>{labels[r.status]}</span></div><div className="dcStockGrid">{(["display","store","main"] as const).map((b,i)=><div className="dcCount" key={b}><span>{["Display","STORE Lt. 2","Utama"][i]}</span>{countCell(r,b)}</div>)}</div>{r.incoming>0&&<p className="dcIncoming"><Truck size={14}/> {format(r.incoming)} pcs dalam perjalanan</p>}{action(r)}</article>)}</div></>:<div className="dcEmpty"><CheckCircle2 size={25}/>{filter==="tasks"&&!query?"Tidak ada kekurangan dari saldo yang terbaca. Tetap audit fisik.":"Tidak ada produk sesuai filter."}</div>}
 <footer className="dcFooter"><span>{format(visible.length)} hasil · min. 1 pcs per model × warna</span><div><button className="dcButton" disabled={at===1} onClick={()=>setPage(at-1)}>Sebelumnya</button><span>{at}/{maxPage}</span><button className="dcButton" disabled={at>=maxPage} onClick={()=>setPage(at+1)}>Berikutnya</button></div></footer></section></>}
 {selected&&data&&<ActionDialog row={selected} scope={data.scope} close={()=>setSelected(null)}/>}
 {batch&&data&&<BatchDialog source={batch} rows={chosen} scope={data.scope} close={()=>setBatch(null)}/>}
 {audit&&<AuditDialog close={()=>setAudit(false)} writable={data?.scope.can_store===true}/>}
 </div></main></div>;
}
function Dialog({title,close,children}:{title:string;close:()=>void;children:React.ReactNode}){const ref=useRef<HTMLDialogElement>(null);useEffect(()=>{ref.current?.showModal();return()=>ref.current?.close()},[]);return <dialog ref={ref} className="dcDialog" aria-label={title} onCancel={e=>{e.preventDefault();close()}} onClick={e=>{if(e.target===ref.current)close()}}><div className="dcDialogInner"><h2>{title}</h2>{children}<button className="dcButton dcClose" onClick={close}>Tutup</button></div></dialog>}
function ActionDialog({row:r,scope,close}:{row:Row;scope:Scope;close:()=>void}){
 const db=useMemo(()=>createClient(),[]),router=useRouter(),[sending,setSending]=useState(false);
 const source=r.status==="fill"?"store":"main";
 const options=r.variants.flatMap(v=>v.racks.filter(x=>x.bucket===source&&x.qty>0).map(x=>({v,x}))).sort((a,b)=>b.x.qty-a.x.qty||a.x.rack.localeCompare(b.x.rack)||a.v.sku.localeCompare(b.v.sku));
 const [chosen,setChosen]=useState("0"),[qty,setQty]=useState("1"),[notice,setNotice]=useState("");const pick=options[Number(chosen)],amount=Number(qty),valid=!!pick&&/^[0-9]+$/.test(qty)&&Number.isSafeInteger(amount)&&amount>0&&amount<=pick.x.qty;
 const canMove=r.status==="fill"?scope.can_store:scope.can_main;
 async function prepare(){if(!valid||!pick||sending)return;setSending(true);try{await openBatch(db,router,source,[{key:rowKey(r),variant:pick.v.id,sku:pick.v.sku,source:pick.x.id,qty:amount}]);}catch(e){setNotice(e instanceof Error?e.message:"Gagal menyiapkan draf.");setSending(false);}}
 const request=valid&&pick?`Permintaan isi display | ${r.code} · ${r.name} · ${r.color??""}\nSKU: ${pick.v.sku}${pick.v.size?" · "+pick.v.size:""}\nSumber: ${source==="store"?"STORE Lt. 2":"Gudang Utama"} · ${fmtRack(pick.x)}\nQty: ${qty} pcs (NORMAL)\nTujuan: ${source==="store"?"Display Lt. 1":"STORE, lalu Display Lt. 1"}\nMohon cek stok fisik dan buat transfer resmi.\nBelum ada posting stok.`:"";
 async function copy(){try{await navigator.clipboard.writeText(request);setNotice("Permintaan disalin. Kirim ke PIC gudang; stok belum berubah.")}catch{setNotice("Salin teks permintaan di bawah secara manual.")}}
 const title=r.status==="fill"?"Isi display dari Lt. 2":r.status==="main"?"Minta stok dari Gudang Utama":r.status==="transit"?"Periksa kiriman":r.status==="check"?"Cek fisik / lokasi":"Lokasi display";
 return <Dialog title={title} close={close}><p className="dcSub">{r.code} · {r.name} · {r.color||"Warna belum diisi"}</p>
 {["fill","main"].includes(r.status)?<><label className="dcField">Pilih SKU dan rak sumber<select value={chosen} onChange={e=>{setChosen(e.target.value);setQty("1");setNotice("")}}>{options.map(({v,x},i)=><option value={i} key={v.id+":"+x.id}>{v.sku}{v.size?" · "+v.size:""} · {x.rack} · {x.qty} pcs</option>)}</select></label><label className="dcField">Qty (NORMAL)<input inputMode="numeric" value={qty} onChange={e=>setQty(e.target.value.replace(/[^0-9]/g,""))} aria-label="Jumlah untuk display"/></label><div className="dcCallout">{r.status==="fill"?"Lanjut ke Pindah antarrak, pilih tiang display dan konfirmasi fisik.":"Barang kiriman belum dianggap terdisplay. Terima resmi di STORE, lalu pindahkan ke display."} Tidak ada posting otomatis.</div>
 {r.incoming>0&&<p className="dcWarning">Ada {r.incoming} pcs dalam perjalanan; periksa kiriman sebelum menambah permintaan.</p>}
 <div className="dcDialogActions">{canMove&&valid?<button type="button" className="dcButton dcPrimary" disabled={sending} onClick={()=>void prepare()}><ArrowLeftRight size={17}/>{sending?"Menyiapkan…":"Siapkan draf transfer"}</button>:null}<button className="dcButton" disabled={!valid} onClick={()=>void copy()}><Clipboard size={16}/>Salin {source==="main"?"permintaan":"detail"}</button></div>
 {!canMove&&<p className="dcSub">Akun ini hanya bisa menyiapkan permintaan ke PIC gudang asal; izin transfer tidak ditambah.</p>}{notice&&<p role="status">{notice}</p>}{notice.startsWith("Salin teks")&&<textarea readOnly value={request} rows={7}/>}</>:r.status==="transit"?<><p>Stok dalam perjalanan: <b>{r.incoming} pcs</b>. Tujuan akhir belum tentu display.</p><ul className="dcRackList">{r.variants.filter(v=>v.incoming>0).map(v=><li key={v.id}><b>{v.sku}</b> · {v.incoming} pcs · {v.docs.join(", ")}</li>)}</ul><div className="dcCallout">Periksa dokumen penerimaan dahulu. Jangan meminta barang yang sama sebelum memastikan kirimannya.</div>{scope.can_store&&<Link className="dcButton dcPrimary" href="/stock-movement/transfer/?displayWarehouse=STORE&displayMode=receive"><Truck size={17}/>Buka penerimaan</Link>}</>:<><ul className="dcRackList">{r.variants.flatMap(v=>v.racks.filter(x=>r.status==="check"||x.bucket==="display").map(x=><li key={v.id+":"+x.id}><b>{v.sku}</b> · {fmtRack(x)} · {x.qty} pcs{x.bucket==="unknown"?" · "+(x.issue_reason??"Perlu cek"):""}</li>))}</ul><div className="dcCallout">{r.status==="check"?"Lokasi, saldo, atau kelayakan harga perlu verifikasi; jangan menganggap stok yang belum jelas sebagai nol.":"Saldo rak display tercatat. Jika fisik tidak sesuai, audit rak."}</div>{r.variants.some(v=>v.racks.some(x=>x.issue_reason==="Harga jual belum valid"))&&<Link className="dcButton" href="/products/">Cek master produk</Link>}<Link className="dcButton" href="/stock-opname/"><ScanLine size={17}/>Buka Stock Opname</Link></>}
 </Dialog>
}
function AuditDialog({close,writable}:{close:()=>void;writable:boolean}){return <Dialog title="Audit display per tiang" close={close}><p>Cek lokasi secara bergiliran memakai Stock Opname yang sudah ada. Pilih STORE dan tiang display, scan barcode asli, lalu cek jumlah fisik.</p><div className="dcCallout">Selisih mengikuti proses review Stock Opname. Tidak ada adjustment otomatis.</div>{writable?<Link className="dcButton dcPrimary" href="/stock-opname/"><ScanLine size={17}/>Buka Stock Opname</Link>:<p>Hubungi PIC gudang untuk melakukan audit fisik.</p>}</Dialog>}

function BatchDialog({source,rows,scope,close}:{source:"store"|"main";rows:Row[];scope:Scope;close:()=>void}){
 const db=useMemo(()=>createClient(),[]),router=useRouter(),[busy,setBusy]=useState(false),[notice,setNotice]=useState("");
 const selected=rows.flatMap(r=>{const x=recommend(r,source);return x?[x]:[]}).sort((a,b)=>a.x.rack.localeCompare(b.x.rack,undefined,{numeric:true})||a.v.sku.localeCompare(b.v.sku));
 const canMove=source==="store"?scope.can_store:scope.can_main;
 const picks=selected.map(({r,v,x})=>({key:rowKey(r),variant:v.id,sku:v.sku,source:x.id,qty:1}));
 const request=["DAFTAR BARANG UNTUK DISPLAY · NORMAL",source==="store"?"STORE Lt. 2 → Display Lt. 1":"UTAMA → STORE → Display Lt. 1",...selected.map(({r,v,x})=>x.rack+" | "+v.sku+" | "+(r.color??"")+(v.size?" "+v.size:"")+" | 1 pcs"),"Cek fisik dan buat transfer resmi. Belum ada dokumen atau posting."].join("\n");
 async function prepare(){if(busy||!picks.length)return;setBusy(true);try{await openBatch(db,router,source,picks)}catch(e){setNotice(e instanceof Error?e.message:"Gagal menyiapkan draf.");setBusy(false);}}
 async function copy(){try{await navigator.clipboard.writeText(request);setNotice("Daftar disalin. Kirim ke satu PIC gudang asal.");}catch{setNotice("Salin manual daftar di bawah.");}}
 return <Dialog title={source==="store"?"Siapkan barang display":"Daftar permintaan stok"} close={close}><p className="dcSub">{selected.length} SKU · 1 pcs per model × warna · rekomendasi rak dengan stok tersedia terbanyak.</p><ul className="dcRackList dcBatchList">{selected.map(({r,v,x})=><li key={rowKey(r)}><strong>{x.rack}</strong><span><b>{v.sku}</b> · {r.color??""}{v.size?" · "+v.size:""}<small>{r.name}</small></span><b>1 pcs</b></li>)}</ul><div className="dcCallout">Ambil barang sesuai urutan rak. Sistem cek ulang stok dan kebutuhan display saat membuka draf. Baris berubah/terdisplay akan dilewati dengan catatan. Konfirmasi fisik serta posting tetap di Smart Transfer.</div><div className="dcDialogActions">{canMove&&selected.length>0&&<button className="dcButton dcPrimary" disabled={busy} onClick={()=>void prepare()}><ArrowLeftRight size={16}/>{busy?"Menyiapkan…":"Siapkan draf "+selected.length+" SKU"}</button>}<button className="dcButton" disabled={!selected.length} onClick={()=>void copy()}><Clipboard size={16}/>Salin daftar</button></div>{!canMove&&<p className="dcSub">Daftar ini untuk satu PIC gudang asal. Tidak ada permintaan yang tercatat sebelum PIC membuat transfer resmi.</p>}{notice&&<p role="status">{notice}</p>}{notice.startsWith("Salin manual")&&<textarea readOnly rows={8} value={request}/>}</Dialog>
}