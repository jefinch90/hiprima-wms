"use client";
import {useEffect,useMemo,useRef,useState} from "react";
import {createClient} from "@/utils/supabase/client";

export type ReturnKind="display"|"reserve"|"stage";
export type ReturnRow={sku:string;variant:string;source:string;qc:string;qty:number;kind:ReturnKind};
type Line={variant:string;qty:number;physical:number};
export type ReturnPayload={request:string;source:string;qc:string;kind:ReturnKind;confirmed:true;lines:Line[]};
type Pending={payload:ReturnPayload;label:string;sku:Record<string,string>};
type BatchResult={request_id:string;status:"IN_TRANSIT"|"NO_MATCH"|"NOT_FOUND";sent?:{variant:string;qty:number}[];skipped?:{variant:string;qty:number;reason:string;current_qty:number}[];transfer?:{transfer_no:string;status:string}|null};
const MAX=100, PAGE=30;
const ctl="rounded-lg border bg-white px-3 py-2 text-sm min-h-[44px]";
const btn="rounded-lg border px-3 py-2 text-sm font-semibold min-h-[44px] disabled:opacity-50";
const primary=btn+" bg-teal-800 text-white border-teal-800";
const kindLabel:Record<ReturnKind,string>={display:"Display Lt. 1",reserve:"Cadangan Lt. 3",stage:"Rak penerimaan Event"};
const norm=(s:string)=>s.trim().toUpperCase();
const key=(r:ReturnRow)=>r.source+":"+r.variant;
const number=(s:string|undefined):number|null=>s!=null&&/^\d{1,9}$/.test(s.trim())?Number(s.trim()):null;
const fmt=(n:number)=>Number(n).toLocaleString("id-ID");

/** Parse C:G from the physical-count worksheet, or two adjacent SKU / FISIK columns.
 *  Applies only the source group explicitly selected by the operator. No unentered count is inferred.
 *  Duplicate, blank, invalid, stale and foreign-condition rows never become selected.
 */
export function parseReturnCounts(raw:string,rows:ReturnRow[],qc:string){
 const bySku=new Map<string,ReturnRow[]>();
 rows.forEach(r=>{const s=norm(r.sku);bySku.set(s,[...(bySku.get(s)??[]),r]);});
 const counts:Record<string,string>={},seen=new Set<string>(),touched=new Set<string>();
 const stats={read:0,match:0,mismatch:0,blank:0,other:0,unknown:0,duplicate:0,stale:0,invalid:0};
 for(const rawLine of raw.replace(/\r/g,"").split("\n")){
  if(!rawLine.trim())continue;
  const cells=rawLine.split("\t").map(x=>x.trim());
  if(norm(cells[0]??"")==="SKU")continue;
  if(cells.length!==2&&cells.length!==5){for(const row of bySku.get(norm(cells[0]??""))??[]){const k=key(row);touched.add(k);seen.add(k);delete counts[k];}stats.invalid++;continue;}
  if(cells.length===5&&norm(cells[2])!==norm(qc)){stats.other++;continue;}
  const sku=norm(cells[0]??""),matched=bySku.get(sku);
  if(!matched){stats.unknown++;continue;}
  if(matched.length!==1){for(const row of matched){const k=key(row);touched.add(k);seen.add(k);delete counts[k];}stats.duplicate++;continue;}
  const row=matched[0],k=key(row);touched.add(k);
  if(seen.has(k)){delete counts[k];stats.duplicate++;continue;}
  seen.add(k);
  if(cells.length===5&&number(cells[3])!==row.qty){stats.stale++;continue;}
  const input=cells[cells.length-1];
  if(!input){stats.blank++;continue;}
  const count=number(input);
  if(count===null){stats.invalid++;continue;}
  counts[k]=String(count);
 }
 for(const row of rows){if(counts[key(row)]===undefined)continue;stats.read++;if(number(counts[key(row)])===row.qty)stats.match++;else stats.mismatch++;}
 return {counts,stats,touched:[...touched]};
}
function resultValid(res:BatchResult,p:ReturnPayload){
 if(!res||res.request_id!==p.request||!Array.isArray(res.sent)||!Array.isArray(res.skipped)||res.sent.length+res.skipped.length!==p.lines.length)return false;
 if(res.status==="IN_TRANSIT"&&(!res.sent.length||!res.transfer?.transfer_no||res.transfer.status!=="IN_TRANSIT"))return false;
 if(res.status==="NO_MATCH"&&(res.sent.length!==0||res.transfer!=null))return false;
 if(!["IN_TRANSIT","NO_MATCH"].includes(res.status))return false;
 const all=[...res.sent,...res.skipped];
 return new Set(all.map(x=>x.variant)).size===all.length&&p.lines.every(l=>all.some(x=>x.variant===l.variant&&x.qty===l.qty));
}
export default function EventReturnBatch({id,store,rows,busy,blocked,onBatch,onPending}:{id:string;store:string;rows:ReturnRow[];busy:boolean;blocked:boolean;onBatch:(payload:ReturnPayload|{request:string;check_only:true})=>Promise<BatchResult>;onPending:(blocked:boolean)=>void}){
 const db=useMemo(()=>createClient(),[]),guard=useRef(false);
 const [storageKey,setStorageKey]=useState(""),[pending,setPending]=useState<Pending|null>(null),[storageIssue,setStorageIssue]=useState(false),[notFound,setNotFound]=useState(false);
 const [countsReady,setCountsReady]=useState(false),[draftIssue,setDraftIssue]=useState(false);
 const [source,setSource]=useState(""),[qty,setQty]=useState<Record<string,string>>({}),[expected,setExpected]=useState<Record<string,number>>({}),[selected,setSelected]=useState<Set<string>>(new Set()),[paste,setPaste]=useState(""),[search,setSearch]=useState(""),[page,setPage]=useState(1),[statusFilter,setStatusFilter]=useState<"all"|"match"|"mismatch"|"blank"|"selected">("all"),[confirmed,setConfirmed]=useState(false),[acting,setActing]=useState(false),[notice,setNotice]=useState(""),[err,setErr]=useState(false),[last,setLast]=useState<BatchResult|null>(null),[lastSku,setLastSku]=useState<Record<string,string>>({});
 useEffect(()=>{let live=true;void (async()=>{
  try{
   const r=await db.auth.getUser();if(r.error||!r.data.user)throw Error("Sesi belum tersedia");
   const k="wms:event-batch-return:"+id+":"+store+":"+r.data.user.id;
   const saved=localStorage.getItem(k);
   if(!live)return;
   if(saved){const draft=JSON.parse(saved) as Pending;
    if(!draft.payload?.request||!Array.isArray(draft.payload.lines)||!draft.payload.lines.length)throw Error("Draf batch tidak valid");
    setPending(draft);
   }
   setStorageKey(k);
  }catch{if(live){setStorageIssue(true);setNotice("Penyimpanan draf batch tidak tersedia. Gunakan perangkat dengan sesi aktif atau alur kirim per baris.");setErr(true);}}
 })();return()=>{live=false};},[db,id,store]);
 useEffect(()=>{onPending(!!pending);return()=>onPending(false);},[pending,onPending]);
 // Physical count draft is scoped to authenticated actor + event + store; source is part of every row key.
 // Reload preserves typed values and last counted WMS balance, never the final confirmation.
 const rowsRef=useRef(rows);rowsRef.current=rows;
 useEffect(()=>{
  if(!storageKey){if(storageIssue)setCountsReady(true);return;}
  try{
   const raw=localStorage.getItem(storageKey+":counts");
   if(raw){
    const saved=JSON.parse(raw) as {source?:string;rows?:Record<string,{actual:string;expected:number}>;selected?:string[]};
    const nextQty:Record<string,string>={},nextExpected:Record<string,number>={},nextSelected=new Set<string>();
    const oldSelected=new Set(Array.isArray(saved.selected)?saved.selected:[]);
    for(const r of rowsRef.current){
     const k=key(r),v=saved.rows?.[k];
     if(!v||typeof v.actual!=="string"||v.actual.length>20||!Number.isInteger(v.expected)||v.expected<1)continue;
     nextQty[k]=v.actual;nextExpected[k]=v.expected;
     if(v.expected===r.qty&&number(v.actual)===r.qty&&oldSelected.has(k))nextSelected.add(k);
    }
    setQty(nextQty);setExpected(nextExpected);setSelected(nextSelected);
    if(typeof saved.source==="string")setSource(saved.source);
   }
  }catch{setDraftIssue(true);}
  setConfirmed(false);setCountsReady(true);
 },[storageKey,storageIssue]);
 const groups=useMemo(()=>{
  const g=new Map<string,{source:string;kind:ReturnKind;qc:string;rows:ReturnRow[]}>();
  rows.filter(r=>r.qty>0&&["NORMAL","DEFECT"].includes(r.qc)).forEach(r=>{let group=g.get(r.source);if(!group){group={source:r.source,kind:r.kind,qc:r.qc,rows:[]};g.set(r.source,group);}group.rows.push(r);});
  const order:Record<ReturnKind,number>={display:0,reserve:1,stage:2};
  return [...g.values()].sort((a,b)=>order[a.kind]-order[b.kind]||Number(b.qc==="NORMAL")-Number(a.qc==="NORMAL"))
   .map(g=>({...g,rows:g.rows.sort((a,b)=>a.sku.localeCompare(b.sku))}));
 },[rows]);
 const group=groups.find(g=>g.source===source)??groups[0];
 const match=(row:ReturnRow)=>expected[key(row)]===row.qty&&number(qty[key(row)])===row.qty;
 const matches=group?.rows.filter(match)??[];
 const checked=matches.filter(r=>selected.has(key(r))).slice(0,MAX),pickedQty=checked.reduce((n,r)=>n+r.qty,0);
 const filtered=group?.rows.filter(r=>(!search.trim()||norm(r.sku).includes(norm(search)))&&(statusFilter==="all"||statusFilter==="match"&&match(r)||statusFilter==="mismatch"&&number(qty[key(r)])!==null&&!match(r)||statusFilter==="blank"&&number(qty[key(r)])===null||statusFilter==="selected"&&match(r)&&selected.has(key(r))))??[];
 const pages=Math.max(1,Math.ceil(filtered.length/PAGE)),visiblePage=Math.min(page,pages),slice=filtered.slice((visiblePage-1)*PAGE,visiblePage*PAGE);
 // A changed or removed row must also lose its selection and final confirmation in this session.
 useEffect(()=>{
  if(!selected.size)return;
  const allowed=new Set(rows.filter(r=>expected[key(r)]===r.qty&&number(qty[key(r)])===r.qty).map(key));
  if([...selected].some(k=>!allowed.has(k))){setSelected(new Set([...selected].filter(k=>allowed.has(k))));setConfirmed(false);}
 },[rows,qty,expected,selected]);
 // Do not rewrite the expected balance after refresh: if stock changed, recount is mandatory.
 useEffect(()=>{
  if(!countsReady||!storageKey)return;
  try{
   const savedRows:Record<string,{actual:string;expected:number}>={};
   for(const r of rows){const k=key(r);if(typeof qty[k]==="string"&&qty[k].length<=20&&Number.isInteger(expected[k]))savedRows[k]={actual:qty[k],expected:expected[k]};}
   const validSelected=rows.filter(r=>selected.has(key(r))&&expected[key(r)]===r.qty&&number(qty[key(r)])===r.qty).map(key);
   localStorage.setItem(storageKey+":counts",JSON.stringify({source:group?.source??source,rows:savedRows,selected:validSelected}));
   setDraftIssue(false);
  }catch{setDraftIssue(true);}
 },[countsReady,storageKey,rows,qty,expected,selected,source,group?.source]);
 const disabled=busy||acting||blocked||!!pending||!countsReady;
 function changeSource(s:string){setSource(s);setSelected(new Set());setConfirmed(false);setSearch("");setPage(1);setStatusFilter("all");setPaste("");setNotice("");}
 function applyPaste(){
  if(!group||disabled)return;
  const result=parseReturnCounts(paste,group.rows,group.qc);
  const touched=new Set(result.touched);
  setQty(old=>{const next={...old};for(const k of touched)delete next[k];return {...next,...result.counts};});
  setExpected(old=>{const next={...old};group.rows.forEach(r=>{const k=key(r);if(touched.has(k)){delete next[k];if(result.counts[k]!==undefined)next[k]=r.qty;}});return next;});
  setSelected(old=>new Set([...old].filter(k=>!touched.has(k))));setConfirmed(false);
  const t=result.stats;
  setNotice(fmt(t.match)+" cocok · "+fmt(t.mismatch)+" selisih · "+fmt(t.blank)+" kosong · "+fmt(t.stale)+" saldo WMS berbeda · "+fmt(t.unknown)+" SKU tidak ditemukan · "+fmt(t.duplicate)+" duplikat · "+fmt(t.invalid)+" format salah · "+fmt(t.other)+" kondisi lain dilewati. Pilih yang cocok untuk dikirim.");
  setErr(t.invalid+t.duplicate+t.stale>0);
 }
 function count(r:ReturnRow,v:string){v=v.slice(0,20);setQty(old=>({...old,[key(r)]:v}));setExpected(old=>({...old,[key(r)]:r.qty}));setSelected(old=>{const next=new Set(old);next.delete(key(r));return next;});setConfirmed(false);}
 function toggle(r:ReturnRow,on:boolean){if(!match(r))return;setSelected(old=>{const next=new Set(old);if(on&&checked.length<MAX)next.add(key(r));else if(!on)next.delete(key(r));return next;});setConfirmed(false);}
 function chooseStatus(v:typeof statusFilter){setStatusFilter(old=>old===v?"all":v);setPage(1);}
 function selectMatches(){setSelected(new Set(matches.slice(0,MAX).map(key)));setConfirmed(false);}
 function clearDraft(){if(!storageKey)return;localStorage.removeItem(storageKey);setPending(null);setNotFound(false);setConfirmed(false);setSelected(new Set());}
 async function execute(draft:Pending,checkOnly=false){
  if(guard.current||busy||!storageKey)return;
  guard.current=true;setActing(true);setNotice("");setErr(false);setNotFound(false);
  try{
   const res=await onBatch(checkOnly?{request:draft.payload.request,check_only:true}:draft.payload);
   if(checkOnly&&res?.request_id===draft.payload.request&&res.status==="NOT_FOUND"){
    setNotFound(true);setNotice("Permintaan belum tercatat di server. Coba ulang permintaan yang sama atau hapus draf dan hitung ulang.");return;
   }
   if(!resultValid(res,draft.payload))throw Error("Status hasil batch belum pasti");
   setLast(res);setLastSku(draft.sku);
   clearDraft();
   setQty(old=>{const next={...old};for(const line of (res.sent??[]))delete next[draft.payload.source+":"+line.variant];return next;});
   setExpected(old=>{const next={...old};for(const line of (res.sent??[]))delete next[draft.payload.source+":"+line.variant];return next;});
   const total=(res.sent??[]).reduce((n,r)=>n+r.qty,0);
   setNotice(res.status==="IN_TRANSIT"?fmt(total)+" pcs dari "+(res.sent?.length??0)+" baris dikirim · "+res.transfer?.transfer_no+". Tunggu penerimaan Gudang Utama.":"Tidak ada baris dikirim; cek alasan yang dilewati.");
  }catch(e){setErr(true);setNotice((e instanceof Error?e.message:"Status batch belum pasti")+". Jangan kirim ulang dengan nomor baru. Gunakan Cek status atau Coba ulang.");}
  finally{guard.current=false;setActing(false);}
 }
 function prepare(){
  if(!group||disabled||!storageKey||!confirmed||!checked.length||guard.current)return;
  if(!confirm("Konfirmasi fisik "+fmt(checked.length)+" SKU · "+fmt(pickedQty)+" pcs "+kindLabel[group.kind]+" · "+group.qc+" siap dikirim ke Gudang Utama?"))return;
  const payload:ReturnPayload={request:crypto.randomUUID(),source:group.source,qc:group.qc,kind:group.kind,confirmed:true,lines:checked.map(r=>({variant:r.variant,qty:r.qty,physical:number(qty[key(r)])!}))};
  const draft:Pending={payload,label:kindLabel[group.kind]+" · "+group.qc,sku:Object.fromEntries(checked.map(r=>[r.variant,r.sku]))};
  try{localStorage.setItem(storageKey,JSON.stringify(draft));setPending(draft);}catch{setErr(true);setNotice("Draf tidak dapat disimpan. Tidak ada pengiriman dilakukan.");return;}
  void execute(draft);
 }
 return <section className="rounded-xl border border-teal-200 bg-teal-50/50 p-3 md:p-4 space-y-3">
  <div><h3 className="font-bold text-teal-900 text-lg">Kirim sisa sekaligus (maks. 100 baris)</h3><p className="text-sm">Satu batch membuat satu surat transfer. Hitung fisik per SKU dahulu dan pilih hanya yang cocok. Selisih tidak dikoreksi otomatis.</p></div>
  {pending?<div className="rounded-lg border border-amber-300 bg-amber-50 p-3 space-y-2"><b>Permintaan tersimpan · {pending.label}</b><p>{pending.payload.lines.length} baris · {fmt(pending.payload.lines.reduce((n,r)=>n+r.qty,0))} pcs. Jangan membuat permintaan baru sebelum status pasti.</p><div className="flex flex-wrap gap-2"><button type="button" className={btn} style={{minHeight:44}} disabled={busy||acting} onClick={()=>void execute(pending,true)}>Cek status</button><button type="button" className={primary} style={{minHeight:44}} disabled={busy||acting} onClick={()=>void execute(pending)}>Coba ulang permintaan sama</button>{notFound&&<button type="button" className={btn} style={{minHeight:44}} disabled={busy||acting} onClick={()=>{if(confirm("Server belum mencatat permintaan. Hapus draf dan periksa fisik ulang?")){try{clearDraft();setNotice("Draf dibatalkan; hitung ulang sebelum kirim.");}catch{setErr(true);setNotice("Penyimpanan draf tidak dapat dihapus.");}}}}>Hapus draf & hitung ulang</button>}</div></div>:
   !group?<p>Semua rak Event sudah kosong atau tidak ada saldo positif.</p>:<>
   <label className="block font-semibold text-sm">Lokasi & kondisi<select className={ctl+" w-full mt-1"} style={{minHeight:44}} disabled={disabled} value={group.source} onChange={e=>changeSource(e.target.value)}>{groups.map(g=><option key={g.source} value={g.source}>{kindLabel[g.kind]} · {g.qc} — {g.rows.length} SKU · {fmt(g.rows.reduce((n,r)=>n+r.qty,0))} pcs</option>)}</select></label>
   <details className="bg-white rounded-lg border p-3"><summary className="font-semibold cursor-pointer min-h-[44px] flex items-center" style={{minHeight:44}}>Tempel hitungan dari Excel</summary><p className="text-sm mb-2">Pilih tab sumber yang sesuai di Excel. Salin kolom C:G (<b>SKU, Produk, QC, WMS, FISIK</b>), atau dua kolom SKU dan FISIK. Isi fisik terlebih dahulu. Hanya kondisi terpilih yang diproses; WMS berbeda, data kosong, duplikat atau SKU asing dilewati.</p><textarea aria-label="Tempel hitung fisik" className={ctl+" w-full"} rows={4} maxLength={200000} placeholder={"SKU\tProduk\tQC\tWMS\tFISIK\nContohSKU\tProduk\t"+group.qc+"\t3\t3"} value={paste} disabled={disabled} onChange={e=>setPaste(e.target.value)}/><button type="button" className={btn+" mt-2"} style={{minHeight:44}} disabled={disabled||!paste.trim()} onClick={applyPaste}>Baca hitungan</button><p className="text-xs mt-1">Tempelan memperbarui hanya SKU yang disalin. Baris salah/kosong/duplikat dihapus dari draf; hitungan SKU lain tetap tersimpan.</p></details>
   <div className="grid grid-cols-1 sm:grid-cols-[minmax(0,1fr)_auto_auto] gap-2 items-center"><input aria-label="Cari SKU pengembalian batch" className={ctl+" w-full min-w-0"} style={{minHeight:44}} placeholder="Cari SKU..." disabled={disabled} value={search} onChange={e=>{setSearch(e.target.value);setPage(1);}}/><button type="button" className={primary} style={{minHeight:44}} disabled={disabled||!matches.length} onClick={selectMatches}>Pilih yang cocok (maks. 100)</button><button type="button" className={btn} style={{minHeight:44}} disabled={disabled||!checked.length} onClick={()=>{setSelected(new Set());setConfirmed(false);}}>Kosongkan pilihan</button></div>
   <div className="flex items-center justify-between gap-2 text-sm"><span>Filter status · {fmt(filtered.length)} baris</span><button type="button" className={btn} style={{minHeight:44}} onClick={()=>chooseStatus("all")} disabled={statusFilter==="all"}>Semua</button></div><div className="grid grid-cols-2 md:grid-cols-4 gap-2 text-sm">{([{id:"match",label:"Cocok",value:fmt(matches.length)},{id:"mismatch",label:"Selisih",value:fmt(group.rows.filter(r=>number(qty[key(r)])!==null&&!match(r)).length)},{id:"blank",label:"Belum dihitung",value:fmt(group.rows.filter(r=>number(qty[key(r)])===null).length)},{id:"selected",label:"Dipilih",value:fmt(checked.length)+" SKU · "+fmt(pickedQty)+" pcs"}] as const).map(x=><button key={x.id} type="button" aria-pressed={statusFilter===x.id} onClick={()=>chooseStatus(x.id)} className={"rounded-lg border p-2 text-left "+(x.id==="selected"?"bg-teal-900 text-white":"bg-white")} style={{minHeight:60,outline:statusFilter===x.id?"2px solid #0d9488":undefined,outlineOffset:1}}>{x.label}<br/><b>{x.value}</b></button>)}</div>
   <div className="bg-white rounded-lg border overflow-hidden">{slice.map(r=>{const val=qty[key(r)]??"",stale=val!==""&&expected[key(r)]!==undefined&&expected[key(r)]!==r.qty,good=match(r),ch=selected.has(key(r))&&good;return <div key={key(r)} className="flex flex-wrap items-center gap-2 border-b last:border-b-0 px-3 py-2"><div className="flex-1 min-w-[140px]"><b>{r.sku}</b><p className="text-xs">WMS: {fmt(r.qty)} · {r.qc}</p></div><label className="flex items-center gap-1 text-sm">Fisik<input className={ctl+" w-24"} style={{minHeight:44}} aria-label={"Qty fisik "+r.sku} inputMode="numeric" value={val} disabled={disabled} onChange={e=>count(r,e.target.value)}/></label><label className="flex items-center gap-2 min-h-[44px] px-1" style={{minHeight:44,minWidth:44}}><input type="checkbox" checked={ch} disabled={disabled||!good||!ch&&checked.length>=MAX} aria-label={"Pilih "+r.sku} onChange={e=>toggle(r,e.target.checked)}/><span className={good?"text-teal-800 font-semibold":val===""?"text-slate-500":"text-amber-800"}>{good?"Cocok":stale?"Saldo berubah":val===""?"Belum":"Selisih"}</span></label></div>;})}{!slice.length&&<p className="p-3">SKU tidak ditemukan.</p>}</div>
   <div className="flex items-center justify-between text-sm"><button type="button" className={btn} style={{minHeight:44}} disabled={visiblePage<=1||disabled} onClick={()=>setPage(visiblePage-1)}>Sebelumnya</button><span>{visiblePage}/{pages}</span><button type="button" className={btn} style={{minHeight:44}} disabled={visiblePage>=pages||disabled} onClick={()=>setPage(visiblePage+1)}>Berikutnya</button></div>
   <label className="flex items-start gap-2 p-3 bg-white border rounded-lg min-h-[44px]"><input type="checkbox" checked={confirmed} disabled={disabled||!checked.length} onChange={e=>setConfirmed(e.target.checked)} className="mt-1"/><span className="text-sm">Saya sudah memeriksa SKU, kondisi dan fisik seluruh baris terpilih dan barang siap dikirim ke Gudang Utama. Penerimaan akan dilakukan terpisah.</span></label>
   <button type="button" className={primary+" w-full"} style={{minHeight:44}} disabled={disabled||!storageKey||storageIssue||!checked.length||!confirmed} onClick={prepare}>Kirim {fmt(checked.length)} SKU · {fmt(pickedQty)} pcs ke Gudang Utama</button>
   {blocked&&<p className="text-amber-800 text-sm">Selesaikan shift, pembayaran, atau void tertunda dulu.</p>}
   </>}
  {draftIssue&&<p role="status" className="text-amber-800 text-sm">Draf hitungan tidak dapat disimpan atau dipulihkan di perangkat ini. Periksa ulang sebelum kirim.</p>}{!draftIssue&&storageKey&&countsReady&&<p className="text-xs text-slate-600">Hitungan tersimpan di perangkat ini. Jika saldo berubah, hitung ulang. Konfirmasi fisik tidak disimpan.</p>}
  {notice&&<p role="status" className={err?"text-red-700 font-semibold text-sm":"text-teal-900 font-semibold text-sm"}>{notice}</p>}
  {last&&<div className="bg-white rounded-lg border p-3 space-y-1"><b>Hasil batch terakhir</b><p>{last.transfer?.transfer_no??"Tidak ada dokumen"} · {last.sent?.length??0} baris, {fmt((last.sent??[]).reduce((n,r)=>n+r.qty,0))} pcs, {last.skipped?.length??0} dilewati.</p>{(last.skipped??[]).map(x=><p className="text-amber-800 text-sm" key={x.variant}>{lastSku[x.variant]??x.variant} · {x.reason} (saldo {x.current_qty} pcs)</p>)}</div>}
 </section>;
}

