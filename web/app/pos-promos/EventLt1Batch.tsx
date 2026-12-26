"use client";
import {useEffect,useMemo,useRef,useState} from "react";
import {ArrowRight,Camera,CheckCircle2,Download,Package,RefreshCw,ScanLine,Upload,AlertTriangle} from "lucide-react";
import {createClient} from "@/utils/supabase/client";
import {sameSkuCode,skuCodeContains,validSkuInput} from "@/utils/sku-search";
import {WmsSearchField} from "@/components/wms/SearchControls";
import CameraScanner from "../pos/CameraScanner";
import RupiahInput from "@/components/RupiahInput";
import {exportPosFile} from "../pos/exportFile";
import {money} from "./pricing";
import "./event-lt1-batch.css";

export type Lt1Row={variant:string;sku:string;barcode:string|null;product:string;master:number;source:string;source_code:string;qty:number;registered:boolean;approved_price:number|null;position:string|null;display_qty:number;blocked:string|null};
type Place={id:string;code:string};
type Pick={row:Lt1Row;qty:string;price:string;position:string};
type Index=Record<string,Pick>;
type Line={variant:string;source:string;position:string;qty:number;expected:number;master:number;price:number;display_qty:number;position_before:string|null;registered:boolean};
type Request={id:string;store:string;request:string;lines:Line[];confirmed:true};
type Result={status:string;request?:string;rows?:number;skus?:number;qty?:number;references?:string[]};
type Snapshot={rows:Lt1Row[];places:Place[];pending_prices:boolean};
const rowKey=(r:Lt1Row)=>r.variant+":"+r.source;
const natural=(s:string)=>/^\d{1,9}$/.test(s)?Number(s):NaN;
const whole=(s:string)=>/^\d{1,10}$/.test(s)?Number(s):NaN;
const suggested=(row:Lt1Row,discount:number)=>String(Math.max(1,Math.floor(row.master*(100-discount)/100+.5)));
const msg=(e:unknown)=>e instanceof Error?e.message:"Permintaan belum berhasil";
export function allocationStatus(p:Pick,latest:Lt1Row|undefined,places:Place[],pendingPrices:boolean){
 if(!latest)return "Saldo asal habis atau rak tidak aktif";
 const r=p.row;
 if(latest.qty!==r.qty||latest.master!==r.master||latest.display_qty!==r.display_qty||latest.position!==r.position||latest.registered!==r.registered||latest.approved_price!==r.approved_price)return "Saldo/harga/tiang berubah";
 if(latest.blocked)return latest.blocked;
 if(!Number.isInteger(natural(p.qty))||natural(p.qty)<=0||natural(p.qty)>latest.qty)return "Saldo kurang / qty invalid";
 if(!p.position||!places.some(l=>l.id===p.position)||r.position&&r.position!==p.position)return "Pilih lokasi Event";
 if(!Number.isSafeInteger(whole(p.price))||whole(p.price)<=0||whole(p.price)>1000000000|| (r.registered?whole(p.price)!==r.approved_price:whole(p.price)>=r.master))return "Harga Event tidak valid";
 if(!r.registered&&pendingPrices)return "Harga susulan lain menunggu";
 return "";
}
export function buildLines(picks:Pick[]):Line[]{return picks.map(p=>({variant:p.row.variant,source:p.row.source,position:p.position,qty:natural(p.qty),expected:p.row.qty,master:p.row.master,price:whole(p.price),display_qty:p.row.display_qty,position_before:p.row.position,registered:p.row.registered})).sort((a,b)=>a.variant.localeCompare(b.variant)||a.source.localeCompare(b.source));}
export default function EventLt1Batch({id,store,owner,actor,onApproved}:{id:string;store:string;owner:boolean;actor:string;onApproved:()=>Promise<void>}){
 const db=useMemo(()=>createClient(),[]);const storage="event-lt1-batch-v1:"+store+":"+id+(owner?"":":admin:"+actor);
 const [data,setData]=useState<Snapshot|null>(null),[draft,setDraft]=useState<Index>({}),[unmatched,setUnmatched]=useState<string[]>([]),[pending,setPending]=useState<Request|null>(null),[loaded,setLoaded]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState(""),[note,setNote]=useState(""),[result,setResult]=useState<Result|null>(null),[source,setSource]=useState(""),[target,setTarget]=useState(""),[discount,setDiscount]=useState("30"),[query,setQuery]=useState(""),[filter,setFilter]=useState<"all"|"selected"|"ready"|"held">("all"),[confirmed,setConfirmed]=useState(false),[camera,setCamera]=useState(false),[page,setPage]=useState(0),[notFound,setNotFound]=useState(false);
 const file=useRef<HTMLInputElement>(null),scan=useRef<HTMLInputElement>(null),gate=useRef(false);
 const latest=useMemo(()=>new Map((data?.rows||[]).map(r=>[rowKey(r),r])),[data]);
 const picks=useMemo(()=>Object.values(draft),[draft]);
 const statuses=useMemo(()=>{
  const map:Record<string,string>={};const groups=new Map<string,Pick[]>();
  picks.forEach(p=>{map[rowKey(p.row)]=allocationStatus(p,latest.get(rowKey(p.row)),data?.places??[],!!data?.pending_prices);const g=groups.get(p.row.variant)||[];g.push(p);groups.set(p.row.variant,g)});
  groups.forEach(g=>{if(new Set(g.map(x=>x.position+"|"+x.price+"|"+x.row.master+"|"+x.row.display_qty+"|"+x.row.position+"|"+x.row.registered)).size>1)g.forEach(x=>map[rowKey(x.row)]="Samakan tiang dan harga untuk SKU ini")});
  return map;
 },[data,latest,picks]);
 const ready=picks.filter(p=>!statuses[rowKey(p.row)]),held=picks.filter(p=>!!statuses[rowKey(p.row)]),readyQty=ready.reduce((a,p)=>a+natural(p.qty),0);
 const allRows=useMemo(()=>{const combined=new Map(latest);picks.forEach(p=>{if(!combined.has(rowKey(p.row)))combined.set(rowKey(p.row),p.row)});return [...combined.values()]},[latest,picks]);
 const rows=allRows.filter(r=>(!source||r.source===source)&&(!query.trim()||[r.sku,r.barcode,r.product].some(x=>skuCodeContains(x,query)))&&
  (filter==="all"||filter==="selected"&&!!draft[rowKey(r)]||filter==="ready"&&!!draft[rowKey(r)]&&!statuses[rowKey(r)]||filter==="held"&&!!draft[rowKey(r)]&&!!statuses[rowKey(r)]));
 const visible=rows.slice(page*30,(page+1)*30);
 const locked=!loaded||busy||!!pending;
 async function call(op:string,more:object={}){
  const r=await db.rpc("wms_event_lt1_batch_v1",{op,p:{id,store,...more}});if(r.error)throw Error(r.error.message);return r.data;
 }
 function persist(d:Index,p:Request|null,errors:string[]){localStorage.setItem(storage,JSON.stringify({draft:d,pending:p,unmatched:errors}));}
 function change(d:Index,errors=unmatched){try{persist(d,pending,errors);setDraft(d);setUnmatched(errors);setConfirmed(false)}catch{setError("Draf gagal disimpan. Jangan posting.");setLoaded(false)}}
 useEffect(()=>{
  let alive=true;try{const saved=localStorage.getItem(storage);if(saved){const s=JSON.parse(saved);if(s.pending&&(s.pending.id!==id||s.pending.store!==store))throw Error("Draf berbeda Event");setDraft(s.draft||{});setPending(s.pending||null);setUnmatched(s.unmatched||[])}setLoaded(true)}catch(e){setError(msg(e));setLoaded(false)}
  void call("list").then((d:Snapshot)=>{if(!alive)return;if(!Array.isArray(d.rows)||!Array.isArray(d.places))throw Error("Saldo belum lengkap");setData(d)}).catch(e=>{if(alive)setError(msg(e))});
  return()=>{alive=false};
 // Storage and snapshot are scoped to this event.
 // eslint-disable-next-line react-hooks/exhaustive-deps
 },[storage]);
 useEffect(()=>{setPage(0)},[source,query,filter]);
 async function refresh(rebase=false){if(gate.current||pending)return;gate.current=true;setBusy(true);setError("");setConfirmed(false);
  try{const d=await call("list") as Snapshot;if(!Array.isArray(d.rows)||!Array.isArray(d.places))throw Error("Saldo belum lengkap");setData(d);
   if(rebase){const map=new Map(d.rows.map(r=>[rowKey(r),r])),next:Index={};for(const p of picks){const fresh=map.get(rowKey(p.row));next[rowKey(p.row)]=fresh?{...p,row:fresh,position:fresh.position||p.position,price:fresh.registered?String(fresh.approved_price??""):p.price}:p}change(next);}
   setNote(rebase?"Saldo draf diperbarui. Cek fisik dan konfirmasi ulang.":"Saldo terbaru dimuat. Perbedaan pada draf ditahan.");
  }catch(e){setError(msg(e))}finally{gate.current=false;setBusy(false)}}
 function make(r:Lt1Row,amount="1",pos=target,price?:string):Pick{
  const existing=picks.find(p=>p.row.variant===r.variant);
  return {row:r,qty:amount,position:r.position||existing?.position||pos,price:r.registered?String(r.approved_price??""):price||existing?.price||suggested(r,Math.min(99,Math.max(1,Number(discount)||30)))};
 }
 function select(r:Lt1Row){if(locked)return;const k=rowKey(r),next={...draft};if(next[k])delete next[k];else{if(picks.length>=100){setError("Maksimal 100 baris per batch");return;}next[k]=make(r)}change(next);}
 function chooseAll(){if(locked)return;const next={...draft};for(const r of rows){if(!next[rowKey(r)]){if(Object.keys(next).length>=100){setError("Batas 100 baris; pilih tiang atau filter yang lebih sempit.");return;}next[rowKey(r)]=make(r)}}change(next);setFilter("selected")}
 function edit(r:Lt1Row,field:"qty"|"position"|"price",value:string){const k=rowKey(r);if(!draft[k]||locked)return;
  const next={...draft};if(field==="qty")next[k]={...draft[k],qty:value.slice(0,12)};
  else for(const [key,p] of Object.entries(next))if(p.row.variant===r.variant&&!(field==="price"&&p.row.registered)&&!(field==="position"&&p.row.position))next[key]={...p,[field]:field==="price"?value.slice(0,30):value};change(next);
 }
 function applyDefault(pos:string){setTarget(pos);const next={...draft};for(const [key,p] of Object.entries(next))if(!p.row.position)next[key]={...p,position:pos};change(next)}
 function applyPricing(){const rate=Number(discount);if(!Number.isFinite(rate)||rate<=0||rate>=100){setError("Diskon harus lebih dari 0 dan kurang dari 100%");return;}const next={...draft};for(const [key,p] of Object.entries(next))if(!p.row.registered)next[key]={...p,price:suggested(p.row,rate)};change(next);setNote("Saran harga SKU baru diterapkan. Harga Event yang sudah disetujui tetap.")}
 async function find(raw:string){if(!validSkuInput(raw))throw Error("Kode SKU/barcode tidak valid");
  let hits=(data?.rows||[]).filter(r=>sameSkuCode(r.sku,raw)||sameSkuCode(r.barcode,raw));
  if(!hits.length){const x=await call("resolve",{code:raw});if(x.status!=="match")throw Error(x.status==="ambiguous"?"Kode ambigu":"SKU tidak dikenal");hits=(data?.rows||[]).filter(r=>r.variant===x.variant);}
  return hits;
 }
 async function scanCode(raw:string){if(locked||gate.current)return;gate.current=true;setBusy(true);setError("");try{
  const all=await find(raw),hits=all.filter(r=>!source||r.source===source);
  if(!hits.length)throw Error("Tidak ada saldo Normal di Display Reguler pada pilihan tiang ini");
  if(hits.length!==1){setQuery(hits[0].sku);setFilter("all");setNote("SKU ada di beberapa tiang. Pilih rak asal yang sesuai fisik.");return;}
  const r=hits[0],k=rowKey(r),next={...draft};if(!next[k]&&picks.length>=100)throw Error("Maksimal 100 baris per batch");next[k]=next[k]?{...next[k],qty:String((natural(next[k].qty)||0)+1)}:make(r);change(next);setQuery("");setFilter("selected");setNote(r.sku+" · qty ditambahkan");
 }catch(e){setError(msg(e))}finally{gate.current=false;setBusy(false);scan.current?.focus()}}
 async function template(){try{const Excel=await import("exceljs"),book=new Excel.Workbook(),sh=book.addWorksheet("Alokasi");sh.addRow(["SKU","QTY","TIANG_ASAL","TIANG_EVENT","HARGA_EVENT"]);sh.getColumn(1).numFmt="@";sh.getColumn(3).numFmt="@";sh.getColumn(4).numFmt="@";exportPosFile(new Blob([await book.xlsx.writeBuffer() as ArrayBuffer]),"Template_Alokasi_Display_Lt1.xlsx")}catch(e){setError(msg(e))}}
 function placeFrom(raw:string){const norm=raw.trim().toUpperCase();if(!norm)return "";const exact=data?.places.filter(p=>p.code.toUpperCase()===norm||p.code.toUpperCase()===("D1-"+norm))||[];return exact.length===1?exact[0].id:""}
 async function importFile(f:File){if(locked||gate.current)return;gate.current=true;setBusy(true);setError("");setConfirmed(false);try{
  if(!data)throw Error("Muat saldo dahulu");if(f.size>5*1024*1024)throw Error("File maksimal 5 MB");
  const Excel=await import("exceljs"),book=new Excel.Workbook();await book.xlsx.load(await f.arrayBuffer() as Parameters<typeof book.xlsx.load>[0]);
  const sh=book.getWorksheet("Alokasi")||book.worksheets[0];if(!sh||sh.rowCount<2||sh.rowCount>101)throw Error("Gunakan template, maksimal 100 baris");
  const header=["SKU","QTY","TIANG_ASAL","TIANG_EVENT","HARGA_EVENT"];if(header.some((h,i)=>sh.getRow(1).getCell(i+1).text.trim().toUpperCase()!==h))throw Error("Kolom harus SKU, QTY, TIANG_ASAL, TIANG_EVENT, HARGA_EVENT");
  const next={...draft},issues:string[]=[];const seen=new Set<string>();
  for(let i=2;i<=sh.rowCount;i++){const rr=sh.getRow(i),[sku,qty,from,to,price]=[1,2,3,4,5].map(n=>rr.getCell(n).text.trim());if(![sku,qty,from,to,price].some(Boolean))continue;
   try{if(!Number.isSafeInteger(natural(qty))||natural(qty)<=0)throw Error("Qty invalid");
    const hits=await find(sku),src=from?placeFrom(from):source;if(from&&!src)throw Error("Tiang asal tidak valid");const candidates=hits.filter(r=>!src||r.source===src);
    if(candidates.length!==1)throw Error(candidates.length?"SKU di beberapa tiang; isi TIANG_ASAL":"Tidak ada saldo di tiang asal");
    const r=candidates[0],k=rowKey(r);if(seen.has(k)||next[k])throw Error("SKU × tiang sudah ada di draf; edit qty tanpa duplikasi");if(Object.keys(next).length>=100)throw Error("Batas 100 baris");
    const dst=to?placeFrom(to):target;if(to&&!dst)throw Error("Tiang Event tidak valid");if(r.position&&dst&&r.position!==dst)throw Error("SKU sudah punya tiang Event lain");if(price&&(!Number.isSafeInteger(whole(price))||whole(price)<=0))throw Error("Gunakan harga akhir berupa rupiah bulat");if(price&&r.registered&&whole(price)!==r.approved_price)throw Error("Harga Event existing harus tetap");
    next[k]=make(r,qty,dst,price);seen.add(k);
   }catch(e){issues.push("Baris "+i+" · "+sku+" · "+msg(e))}
  }
  change(next,[...unmatched,...issues]);setFilter("selected");setNote((Object.keys(next).length-Object.keys(draft).length)+" baris dimasukkan; "+issues.length+" baris perlu diperiksa.");
 }catch(e){setError(msg(e))}finally{setBusy(false);gate.current=false;if(file.current)file.current.value=""}}
 async function finish(r:Result,p:Request){if(r.status!=="posted")throw Error("Status belum pasti; cek status sebelum mengulang");const next={...draft};p.lines.forEach(x=>delete next[x.variant+":"+x.source]);persist(next,null,unmatched);setDraft(next);setPending(null);setResult(r);setNotFound(false);setConfirmed(false);setNote((r.skus??r.rows)+" SKU · "+r.qty+" pcs siap jual.");setFilter("selected");try{setData(await call("list"));await onApproved()}catch{setError("Posting sudah berhasil. Muat ulang saldo jika diperlukan.")}}
 async function submit(p:Request){if(gate.current)return;gate.current=true;setBusy(true);setError("");setNotFound(false);try{
  persist(draft,p,unmatched);setPending(p);const r=await call("post",p) as Result;await finish(r,p);
 }catch(e){setError(msg(e)+" · Cek status sebelum mengulang.")}finally{setBusy(false);gate.current=false}}
 function post(){if(locked||!confirmed||!ready.length)return;const p:Request={id,store,request:crypto.randomUUID(),lines:buildLines(ready),confirmed:true};
  if(window.confirm("Posting "+ready.length+" baris ("+readyQty+" pcs), hanya barang fisik yang sudah pindah? "+held.length+" baris tertahan tetap di draf."))void submit(p);}
 async function status(cancel=false){if(!pending||gate.current)return;gate.current=true;setBusy(true);setError("");try{const r=await call(cancel?"cancel":"status",{request:pending.request}) as Result;if(r.status==="posted")await finish(r,pending);else if(r.status==="cancelled"){persist(draft,null,unmatched);setPending(null);setNotFound(false);setConfirmed(false);setNote("Permintaan ditutup tanpa posting. Draf tetap ada.")}else if(r.status==="not_found"){setNotFound(true);setNote("Belum terposting. Ulangi nomor yang sama atau tutup permintaan untuk memperbarui saldo.")}}
 catch(e){setError(msg(e))}finally{setBusy(false);gate.current=false}}
 const heldCount=held.length+unmatched.length;
 return <section className="lt1alloc" aria-label="Alokasi Batch Display Lt.1">
  <div className="lt1-head"><div><h3>Alokasi Batch Display Lt.1</h3><p>Normal Reguler → Event, langsung siap jual setelah posting.</p></div><span className="lt1-good">{owner?"Owner":"Admin"}</span></div>
  <div className="lt1-flow"><div><Package size={24}/><span><b>Display Reguler Lt.1</b><small>Normal · stok asal</small></span></div><ArrowRight className="lt1-arrow"/><div><Package size={24}/><span><b>Display Event Lt.1</b><small>Normal · siap jual</small></span></div></div>
  {result&&<div className="lt1-notice" role="status"><CheckCircle2 size={18}/><span><b>{result.skus??result.rows} SKU / {result.qty} pcs berhasil</b><small>{result.references?.join(", ")}</small></span></div>}
  {note&&<p className="lt1-notice" role="status">{note}</p>}{error&&<p className="lt1-warn" role="alert">{error}</p>}
  {pending&&<div className="lt1-warn"><b>Permintaan perlu dikonfirmasi</b><p>Jangan posting ulang dengan nomor baru.</p><div className="lt1-buttons"><button disabled={busy} onClick={()=>void status()}>Cek status</button><button disabled={busy||!notFound} onClick={()=>void submit(pending)}>Ulangi permintaan sama</button><button disabled={busy||!notFound} onClick={()=>{if(confirm("Tutup permintaan tanpa posting? Draf tetap tersimpan."))void status(true)}}>Tutup permintaan</button></div></div>}
  {camera&&<CameraScanner onClose={()=>setCamera(false)} onScan={code=>{setCamera(false);void scanCode(code)}}/>}
  <fieldset disabled={locked} className="lt1-form">
   <div className="lt1-controls"><label>1. Lokasi asal Reguler<select value={source} onChange={e=>{setSource(e.target.value);setFilter("all")}}><option value="">Semua lokasi display aktif</option>{data?.places.map(p=><option key={p.id} value={p.id}>{p.code}</option>)}</select></label>
   <label>2. Lokasi Event tujuan default<select value={target} onChange={e=>applyDefault(e.target.value)}><option value="">Pilih lokasi Event</option>{data?.places.map(p=><option key={p.id} value={p.id}>{p.code}</option>)}</select></label>
   <label>3. Harga SKU baru (diskon %)<div className="lt1-inline"><input inputMode="decimal" type="number" min="1" max="99" value={discount} onChange={e=>setDiscount(e.target.value)}/><button onClick={applyPricing}>Terapkan</button></div></label></div>
   <div className="lt1-buttons"><WmsSearchField ref={scan} className="w-full" value={query} placeholder="Cari / scan SKU atau barcode…" onChange={e=>{setQuery(e.target.value);setFilter("all")}} onClear={()=>setQuery("")} onKeyDown={e=>{if(e.key==="Enter"){e.preventDefault();void scanCode(query)}}}/><button onClick={()=>setCamera(true)}><Camera size={17}/>Scan</button><button onClick={()=>file.current?.click()}><Upload size={16}/>Impor Excel</button><input type="file" ref={file} accept=".xlsx" hidden onChange={e=>{if(e.target.files?.[0])void importFile(e.target.files[0])}}/><button onClick={()=>void template()}><Download size={16}/>Template</button><button onClick={chooseAll}>Pilih semua ({rows.length})</button><button onClick={()=>void refresh(false)} title="Muat saldo terbaru tanpa mengubah draf"><RefreshCw size={16}/>Muat ulang</button></div>
  </fieldset>
  <div className="lt1-stats"><div><b>{new Set(picks.map(p=>p.row.variant)).size}</b><small>SKU dipilih · {picks.length} baris</small></div><div><b>{new Set(ready.map(p=>p.row.variant)).size} · {readyQty} pcs</b><small>Siap setelah cek fisik</small></div><div className={heldCount?"lt1-stat-warn":""}><b>{heldCount}</b><small>Perlu diperiksa</small></div></div>
  {unmatched.length>0&&<div className="lt1-warn"><b>Impor perlu diperiksa</b><ul>{unmatched.map((x,i)=><li key={i}>{x} <button disabled={locked} onClick={()=>change(draft,unmatched.filter((_,k)=>i!==k))}>Hapus pesan</button></li>)}</ul><small>Baris ini belum diseleksi. Perbaiki Excel atau pilih SKU dan qty secara manual.</small></div>}
  <div className="lt1-tablecard"><div className="lt1-tablehead"><b>Daftar SKU alokasi</b><div className="lt1-buttons">{([["all","Semua saldo"],["selected","Dipilih "+picks.length],["ready","Siap "+ready.length],["held","Perlu cek "+held.length]] as const).map(([v,l])=><button key={v} aria-pressed={filter===v} onClick={()=>setFilter(v)}>{l}</button>)}</div></div>
  {!data?<p className="lt1-empty">Memuat saldo Reguler…</p>:visible.length===0?<p className="lt1-empty">Tidak ada SKU pada filter ini.</p>:<div className="lt1-scroll"><table className="lt1-table"><thead><tr><th>Pilih</th><th>SKU</th><th>Asal</th><th>Saldo</th><th>Qty pindah</th><th>Lokasi Event</th><th>Harga master</th><th>Harga Event</th><th>Status</th></tr></thead><tbody>{visible.map(r=>{const k=rowKey(r),p=draft[k],why=p?statuses[k]:r.blocked;return <tr key={k} className={why?"lt1-held":""}><td><input aria-label={"Pilih "+r.sku+" "+r.source_code} type="checkbox" checked={!!p} disabled={locked} onChange={()=>select(r)}/></td><td data-label="SKU"><b>{r.sku}</b><small>{r.product}</small></td><td data-label="Asal">{r.source_code}</td><td data-label="Saldo">{r.qty} pcs</td><td data-label="Qty pindah"><div className="lt1-qty"><button aria-label={"Kurangi "+r.sku} disabled={locked||!p} onClick={()=>edit(r,"qty",String(Math.max(1,(natural(p.qty)||1)-1)))}>−</button><input aria-label={"Qty "+r.sku+" "+r.source_code} inputMode="numeric" disabled={locked||!p} value={p?.qty||""} placeholder="—" onChange={e=>edit(r,"qty",e.target.value)}/><button aria-label={"Tambah "+r.sku} disabled={locked||!p} onClick={()=>edit(r,"qty",String((natural(p.qty)||0)+1))}>+</button></div></td><td data-label="Lokasi Event"><select aria-label={"Lokasi Event "+r.sku} disabled={locked||!p||!!p?.row.position} value={p?.position||r.position||""} onChange={e=>edit(r,"position",e.target.value)}><option value="">Pilih</option>{data.places.map(l=><option key={l.id} value={l.id}>{l.code}</option>)}</select></td><td data-label="Harga master">{money(r.master)}</td><td data-label="Harga Event"><RupiahInput aria-label={"Harga Event "+r.sku} disabled={locked||!p||r.registered} value={p?.price??(r.registered?String(r.approved_price??""):"")} placeholder="Rp" onValue={v=>edit(r,"price",v)}/>{r.registered&&<small>Harga disetujui</small>}</td><td data-label="Status"><span className={why?"lt1-bad":"lt1-good"}>{why||(!p?"Tersedia":"Siap")}</span></td></tr>})}</tbody></table></div>}
  <div className="lt1-pagination"><span>{rows.length?String(page*30+1)+"–"+Math.min(rows.length,(page+1)*30)+" dari "+rows.length:"0 baris"}</span><div><button disabled={page===0} onClick={()=>setPage(p=>p-1)}>‹</button> <button disabled={(page+1)*30>=rows.length} onClick={()=>setPage(p=>p+1)}>›</button></div></div></div>
  <div className="lt1-confirm"><label><input type="checkbox" disabled={locked||!ready.length} checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/><span><b>Barang fisik sudah dipindahkan ke lokasi Event yang dipilih.</b><small>Qty dan sisa di tiang asal sudah dicek. {heldCount} baris perlu diperiksa tidak ikut posting.</small></span></label><div className="lt1-buttons"><button disabled={locked} onClick={()=>void refresh(true)}>Perbarui saldo draf</button><button disabled={locked} onClick={()=>{change(draft);setNote("Draf tersimpan.")}}>Simpan draf</button><button className="lt1-primary" disabled={locked||!confirmed||!ready.length} onClick={post}>Posting {ready.length} baris · {readyQty} pcs</button></div></div>
 </section>
}
