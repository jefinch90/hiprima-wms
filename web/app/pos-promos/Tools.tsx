"use client";
import {skuCodeContains} from "@/utils/sku-search";

import {exportPosFile} from "../pos/exportFile";
import EventAdmin from "./EventAdmin";
import EventLt1Batch from "./EventLt1Batch";
import CameraScanner from "../pos/CameraScanner";
import ClearanceCandidates from "./ClearanceCandidates";
import type {Row} from 'exceljs';
import {Calculator,ClipboardCheck,Upload,Download,X,CheckCircle2,ChevronRight,CalendarDays,Plus,RefreshCw,FileSpreadsheet,Pencil,ShieldCheck,Clock3,ArrowRight,AlertTriangle,ScanLine,Minus} from 'lucide-react';
import {useState,useEffect,useMemo,useRef} from 'react';
import {createClient} from '@/utils/supabase/client';
import {key,format,money,validate,type Product,type Line} from './pricing';
import RupiahInput from '@/components/RupiahInput';
import {wholeRupiahInput} from '@/utils/rupiah';
import {WmsSearchField,WmsActionIcon} from "@/components/wms/SearchControls";


const primary="rounded-lg bg-emerald-900 text-white px-4 py-3 disabled:opacity-50";
const secondary="rounded-lg border px-3 py-2 disabled:opacity-50";
const input="rounded-lg border p-2 w-full";
type Pick={id:string;label:string};
type Batch={id:string;name:string;starts:string;ends:string;state:string;mine:boolean;size:number};
type Props={approval:boolean;visible:boolean;store:string;actor:string;boss:boolean;owner:boolean;catalog:Product[];dedicated?:boolean;onPrices?:()=>void;onOverview?:()=>void};
export function Bulk({catalog,matchIds,choices,apply,amount,special}:{catalog:Product[];matchIds:string[];choices:Pick[];apply:(x:Pick[])=>void;amount:string;special:boolean}){
 const [text,set]=useState(''),[msg,say]=useState('');
 const regular=useMemo(()=>catalog.filter(x=>x.regular),[catalog]);
 const groups=useMemo(()=>{
  const models=new Set(matchIds);
  const result=new Map<string,Product[]>();
  for(const x of regular)if(models.has(x.model)){if(!result.has(x.model))result.set(x.model,[]);result.get(x.model)!.push(x)}
  return [...result.values()]
 },[regular,matchIds]);
 function add(items:Product[]){
  const all=new Map(choices.map(x=>[x.id,x]));
  items.forEach(x=>all.set(x.id,{id:x.id,label:x.sku}));
  if(all.size>100)return say('Batas reguler 100 SKU. Gunakan Harga Event untuk daftar besar.');
  apply([...all.values()]);set('');say('');
 }
 function paste(){
  const items:Product[]=[];
  for(const s of new Set(text.split(/[\t\n,;]+/).map(key).filter(Boolean))){
   const matches=regular.filter(x=>key(x.sku)===s);
   if(matches.length!==1)return say('Periksa SKU '+s+' — belum ada perubahan.');
   items.push(matches[0]);
  }
  if(items.length)add(items)
 }
 if(!regular.length)return <p className="sm:col-span-2 text-sm text-slate-600">Belum ada SKU yang memenuhi cakupan promo Reguler. Periksa pilihan produk.</p>;
 return <div className="sm:col-span-2 text-sm">
 {groups.length>0&&<div className="max-h-36 overflow-auto">{groups.map(g=><button key={g[0].model} type="button" className={secondary} onClick={()=>add(g)}>+ Semua varian {g[0].name} · {g.length}</button>)}</div>}
 <details><summary>Tempel daftar SKU · {choices.length}/100</summary><textarea aria-label="Daftar SKU" value={text} onChange={e=>set(e.target.value)} className={input}/><button type="button" className={secondary} onClick={paste}>Tambahkan SKU</button></details>
 {msg&&<p role="alert">{msg}</p>}
 {choices.length>0&&<div className="max-h-36 overflow-auto">{choices.map(c=>{
 const p=regular.find(x=>x.id===c.id);
 return <div key={c.id} className="flex justify-between border-b py-1"><span>{c.label}</span>{p&&<span>{money(p.master)} {special&&Number(amount)>0&&' → '+money(Number(amount))}</span>}</div>
 })}</div>}
 </div>
}
const headers=['SKU','QC','HARGA_EVENT','LAYAK_JUAL'];
const guideName='Panduan Pengisian';
async function template(){
 const Excel=await import('exceljs');const book=new Excel.Workbook();
 const guide=book.addWorksheet(guideName),sheet=book.addWorksheet('Harga');
 const shade=(row:Row,section=false)=>{
  row.height=section?28:25;
  // Style only four actual cells, never the entire Excel row.
  for(let col=1;col<=4;col++){
   const cell=row.getCell(col);
   cell.font={name:'Calibri',size:section?12:11,bold:true,color:{argb:'FF263B37'}};
   cell.fill={type:'pattern',pattern:'solid',fgColor:{argb:section?'FFD9E9E2':'FFEAF2EE'}};
   cell.alignment={vertical:'middle',horizontal:section||col===1?'left':'center',indent:section||col===1?1:0,wrapText:true};
   cell.border={bottom:{style:'thin',color:{argb:'FFB9CCC3'}},...(section?{}:{right:{style:'thin',color:{argb:'FFD4E0DA'}}})};
  }
 };
 guide.columns=[{width:24},{width:18},{width:20},{width:28}];guide.views=[{showGridLines:false}];
 function info(title:string,body:string,height=42){
  const row=guide.addRow([title,body]);guide.mergeCells(row.number,2,row.number,4);
  row.height=height;
  row.getCell(1).font={name:'Calibri',bold:true,color:{argb:'FF263B37'}};
  row.getCell(1).fill={type:'pattern',pattern:'solid',fgColor:{argb:'FFF4F7F5'}};
  for(let col=1;col<=4;col++){
   const cell=row.getCell(col);cell.alignment={vertical:'middle',wrapText:true,indent:1};
   cell.border={bottom:{style:'thin',color:{argb:'FFE2E8E4'}}};
  }
 }
 function band(title:string){const row=guide.addRow([title]);guide.mergeCells(row.number,1,row.number,4);shade(row,true);}
 band('HI.PRIMA | Panduan Pengisian Harga Event');
 info('Mulai di tab Harga','Isi data mulai baris 2. Satu baris untuk satu SKU dan satu kondisi. Jangan mengubah header.',42);
 info('SKU','Salin SKU varian persis dari WMS (warna dan ukuran). Jangan memakai nama produk atau kode model saja.',42);
 info('QC','Isi NORMAL untuk slow moving atau DEFECT untuk barang yang telah diperiksa dan layak dijual. REJECT tidak dijual.',48);
 info('HARGA_EVENT','Harga jual akhir per pcs, bukan nominal potongan. Isi angka bulat positif tanpa Rp atau rumus, contoh 100000. Harus lebih rendah dari harga master.',58);
 info('LAYAK_JUAL','Isi YA untuk barang yang sudah diperiksa dan boleh dijual. Jangan masukkan barang yang tidak layak jual.',42);
 info('SKU & QC','SKU yang sama boleh muncul dua kali jika QC berbeda. Jangan gandakan kombinasi SKU dan QC.',42);
 info('Jumlah barang','Tidak perlu diisi di file harga. Jumlah dan lokasi stok dicatat melalui Smart Transfer.',42);
 band('CONTOH SAJA — JANGAN SALIN TANPA MEMERIKSA SKU DAN HARGA');
 shade(guide.addRow(headers));
 for(const row of guide.addRows([['CONTOH-SKU-01','NORMAL',100000,'YA'],['CONTOH-SKU-01','DEFECT',75000,'YA']])){
  row.height=22;
  for(let col=1;col<=4;col++){const cell=row.getCell(col);cell.alignment={vertical:'middle',horizontal:col===1?'left':col===3?'right':'center',indent:col===1?1:0};cell.border={bottom:{style:'thin',color:{argb:'FFE2E8E4'}},right:{style:'thin',color:{argb:'FFE2E8E4'}}};}
 }
 band('CARA IMPOR');
 info('1. Simpan','Simpan workbook sebagai .xlsx. Pertahankan kedua tab. Jangan menambah kolom atau sheet.',42);
 info('2. Impor','WMS → Manajemen Promo → Harga Event → Impor Excel. Pilih file ini. Tab panduan otomatis diabaikan.',42);
 info('3. Periksa','Validasi daftar, pastikan SKU, QC dan harga benar, lalu ajukan harga untuk persetujuan. Aktivasi event terpisah.',48);
 sheet.addRow(headers);sheet.columns=[{width:28},{width:18},{width:20},{width:20}];sheet.properties.defaultRowHeight=19;sheet.getColumn(1).numFmt='@';shade(sheet.getRow(1));sheet.views=[{state:'frozen',ySplit:1}];
 exportPosFile(new Blob([await book.xlsx.writeBuffer() as ArrayBuffer]),"Harga_Event.xlsx")
}
async function readBook(file:File){
 if(file.name.startsWith('~$'))throw Error('Ini file sementara Excel. Pilih file XLSX asli, bukan file yang diawali ~$');
 if(!/\.xlsx$/i.test(file.name)||file.size>5000000)throw Error('Gunakan XLSX maksimal 5 MB');
 const Excel=await import('exceljs'),book=new Excel.Workbook();await book.xlsx.load(await file.arrayBuffer() as Parameters<typeof book.xlsx.load>[0]);
 const sheets=book.worksheets;
 // One-sheet legacy templates remain supported. For the new workbook, import only Harga.
 const sheet=sheets.length===1?sheets[0]:sheets.length===2&&book.getWorksheet(guideName)?book.getWorksheet('Harga'):undefined;
 if(!sheet||sheet.name===guideName||sheet.rowCount>20001||sheet.columnCount!==4)throw Error('Gunakan tab Harga sesuai template (tab Panduan Pengisian boleh disertakan).');
 const table=Array.from({length:sheet.rowCount},(_,i)=>headers.map((_,j)=>{
  const v=sheet.getCell(i+1,j+1).value;
  if(v==null)return '';
  if(typeof v!=='string'&&typeof v!=='number')throw Error('Baris '+(i+1)+' harus berisi nilai biasa, tanpa rumus.');
  return String(v)
 }));
 if(!table.length||table.shift()!.map(key).join('|')!==headers.join('|'))throw Error('Header tidak sesuai template');
 return table.map(row=>row.join('\t')).join('\n')
}
// PostgreSQL to_char in Asia/Jakarta, e.g. 25 Dec 2026 08:00.
function wib(value:string){
 const m=/^(\d{2}) ([A-Za-z]{3}) (\d{4}) (\d{2}):(\d{2})$/.exec(value);
 if(!m)return NaN;
 const month="Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ").indexOf(m[2]);
 return month<0?NaN:Date.UTC(+m[3],month,+m[1],+m[4]-7,+m[5]);
}
function phase(b:Batch,now:number){
 if(b.state==="rejected")return "Ditolak";
 if(b.state==="inactive")return "Nonaktif";
 if(b.state==="submitted")return "Menunggu persetujuan";
 const start=wib(b.starts),end=wib(b.ends);
 if(b.state!=="approved"||!now||!(end>start))return "Periksa jadwal";
 return now<start?"Terjadwal":now>=end?"Kedaluwarsa":"Jadwal aktif";
}
function Preview({rows,status="Draf",searchable=false,catalog=[]}:{rows:Line[];status?:string;searchable?:boolean;catalog?:Product[]}){
 const [page,go]=useState(0),[query,setQuery]=useState(""),[qc,setQc]=useState("");
 const names=useMemo(()=>new Map(catalog.map(x=>[x.id,x.name])),[catalog]);
 const filtered=useMemo(()=>rows.filter(r=>(!qc||r.qc===qc)&&(!query.trim()||(skuCodeContains(r.sku,query)||[r.sku,names.get(r.id)??""].some(t=>t.toLowerCase().includes(query.trim().toLowerCase()))))),[rows,query,qc,names]);
 const n=Math.max(1,Math.ceil(filtered.length/40)),at=Math.min(page,n-1);
 if(!rows.length)return null;
 return <section className="cePriceList text-sm">
 {searchable&&<div className="cePriceListHead"><div><b>Daftar harga disetujui</b><p>{filtered.length} dari {rows.length} harga · {new Set(rows.map(r=>r.sku)).size} SKU unik</p></div><div className="cePriceFilters"><WmsSearchField aria-label="Cari daftar harga Event" placeholder="Cari SKU atau produk" value={query} onChange={e=>{setQuery(e.target.value);go(0)}} onClear={()=>{setQuery("");go(0)}}/><select aria-label="Kondisi barang" value={qc} onChange={e=>{setQc(e.target.value);go(0)}}><option value="">Semua kondisi</option>{Array.from(new Set(rows.map(r=>r.qc))).map(q=><option key={q} value={q}>{q==="NORMAL"?"Normal":q==="DEFECT"?"Defect":q}</option>)}</select></div></div>}
 {!searchable&&<b>{rows.length} harga · {rows.filter(r=>r.qc!=='NORMAL').length} non-Normal</b>}
 <div className="overflow-x-auto"><table className="w-full text-left"><thead><tr>{['SKU / Produk','Kondisi','Harga normal','Harga akhir / pcs','Hemat','Status harga'].map(x=><th key={x}>{x}</th>)}</tr></thead><tbody>
 {filtered.slice(at*40,at*40+40).map(r=><tr className="border-t" key={r.id+r.qc}><td><b>{r.sku}</b>{searchable&&names.get(r.id)&&<small className="block text-slate-500">{names.get(r.id)}</small>}</td><td><span className={r.qc==="NORMAL"?"ceQcNormal":r.qc==="DEFECT"?"ceQcDefect":"text-red-700"}>{r.qc==="NORMAL"?"Normal":r.qc==="DEFECT"?"Defect":r.qc}</span></td><td>{money(r.master)}</td><td className="font-semibold">{money(r.price)}</td><td>{money(r.master-r.price)}</td><td className="whitespace-nowrap">{status}</td></tr>)}</tbody></table></div>
 {!filtered.length&&<p role="status" className="p-3 text-slate-600">Tidak ada harga yang sesuai pencarian.</p>}
 {n>1&&<div className="mt-3 flex items-center justify-between gap-2"><button className={secondary} disabled={!at} onClick={()=>go(at-1)}>Sebelumnya</button> <span>{at+1}/{n}</span> <button className={secondary} disabled={at===n-1} onClick={()=>go(at+1)}>Berikutnya</button></div>}</section>
}
function EventPriceCorrection({store,id,lines,onSaved}:{store:string;id:string;lines:Line[];onSaved:()=>Promise<void>}){
 const db=useMemo(()=>createClient(),[]),gate=useRef(false);
 const [q,setQ]=useState(''),[qc,setQc]=useState(''),[picked,choose]=useState<Record<string,Line>>({}),[amount,setAmount]=useState(''),[reason,setReason]=useState(''),[busy,setBusy]=useState(false),[notice,say]=useState('');
 const keyOf=(x:Line)=>x.id+'|'+x.qc;
 const searchKey=compactEventSku(q);
 const matches=useMemo(()=>searchKey.length>=2?lines.filter(x=>(!qc||x.qc===qc)&&compactEventSku(x.sku).includes(searchKey)).sort((a,b)=>Number(compactEventSku(b.sku)===searchKey)-Number(compactEventSku(a.sku)===searchKey)||a.sku.localeCompare(b.sku)||a.qc.localeCompare(b.qc)):[],[searchKey,qc,lines]);
 const selected=Object.values(picked),selectedCount=selected.length;
 const unselected=matches.filter(x=>!picked[keyOf(x)]),allPicked=!!matches.length&&!unselected.length;
 const price=Number(wholeRupiahInput(amount)??'NaN'),priceOK=Number.isSafeInteger(price)&&price>0&&price<=1000000000;
 const active=new Map(lines.map(x=>[keyOf(x),x]));
 const check=(x:Line)=>{const now=active.get(keyOf(x));if(!now||now.price!==x.price||now.master!==x.master)return 'Harga berubah · pilih ulang';if(!priceOK)return '';if(price>=x.master)return 'Harus di bawah harga master';if(price===x.price)return 'Sudah sama';return '';};
 const invalid=selected.filter(x=>check(x)&&check(x)!=='Sudah sama'),unchanged=selected.filter(x=>check(x)==='Sudah sama');
 const changed=selected.filter(x=>!check(x)),ready=priceOK&&changed.length>0&&!invalid.length&&reason.trim().length>=3&&reason.trim().length<=200;
 const range=selected.length?(Math.min(...selected.map(x=>x.price))===Math.max(...selected.map(x=>x.price))?money(selected[0].price):money(Math.min(...selected.map(x=>x.price)))+' – '+money(Math.max(...selected.map(x=>x.price)))):'—';
 useEffect(()=>{choose({});setQ('');setQc('');setAmount('');setReason('');say('');},[id,store]);
 function toggle(x:Line){choose(old=>{const next={...old},k=keyOf(x);if(next[k])delete next[k];else if(Object.keys(next).length<100)next[k]=x;return next;});}
 function toggleAll(){if(!matches.length||(!allPicked&&selectedCount+unselected.length>100))return;choose(old=>{const next={...old};matches.forEach(x=>{const k=keyOf(x);if(allPicked)delete next[k];else if(!next[k])next[k]=x;});return next;});}
 async function save(){
  if(!ready||gate.current||!confirm('Ubah '+changed.length+' harga Event menjadi '+money(price)+' per pcs? '+(unchanged.length?unchanged.length+' harga sudah sama, dilewati. ':'')+'Hanya SKU × QC terpilih berubah. Perbarui tag fisik sebelum dijual.'))return;
  gate.current=true;setBusy(true);say('');
  try{
   const r=await db.rpc('wms_clearance_batch_reprice_v1',{p:{id,store,price,reason:reason.trim(),rows:changed.map(x=>({variant:x.id,qc:x.qc,previous:x.price}))}});
   if(r.error)throw Error(r.error.message);
   if(r.data?.count!==changed.length||r.data?.price!==price)throw Error('Status simpan belum terverifikasi. Muat ulang daftar sebelum mencoba lagi.');
   say(changed.length+' harga Event berhasil disimpan. '+(unchanged.length?unchanged.length+' harga sama dilewati. ':'')+'Cocokkan tag fisik sebelum dijual.');
   choose({});setAmount('');setReason('');
   await onSaved();
  }catch(e){say(e instanceof Error?e.message:'Status simpan belum terverifikasi. Muat ulang daftar sebelum mencoba lagi.');}
  finally{gate.current=false;setBusy(false);}
 }
 return <div className="ceManageGrid">
  <section className="ceManageCard">
   <h3>1. Pilih SKU dan kondisi</h3>
   <div className="mt-3 flex flex-wrap gap-2 items-end"><label className="ceManageLabel flex-1 min-w-[180px]">Cari SKU<WmsSearchField aria-label="Cari SKU koreksi harga" disabled={busy} value={q} placeholder="Contoh: T298 atau T298Black" onChange={e=>setQ(e.target.value)} onClear={()=>setQ('')}/></label><label className="ceManageLabel">Kondisi<select aria-label="Filter kondisi koreksi harga" className={input} disabled={busy} value={qc} onChange={e=>setQc(e.target.value)}><option value="">Semua kondisi</option><option value="NORMAL">Normal</option><option value="DEFECT">Defect</option></select></label></div>
   <p className="ceManageSub" role="status">{searchKey.length<2?'Ketik minimal 2 karakter untuk mencari harga yang telah disetujui.':matches.length?matches.length+' harga ditemukan · pilih beberapa atau semua hasil.':'Tidak ada SKU dalam daftar harga Event. Cek kode atau Tambah SKU Susulan.'}</p>
   <div className="mt-3 flex flex-wrap justify-between items-center gap-2">
     <button type="button" className={secondary} disabled={busy||!matches.length||(!allPicked&&selectedCount+unselected.length>100)} onClick={toggleAll}><CheckCircle2 className="inline mr-1" size={16}/>{allPicked?'Lepas semua hasil':'Pilih semua '+matches.length+' hasil'}</button>
     <span className="font-semibold text-teal-800">{selectedCount}/100 dipilih</span>
     <button type="button" disabled={busy||!selectedCount} className={secondary} onClick={()=>choose({})}>Kosongkan pilihan</button>
   </div>
   {!allPicked&&selectedCount+unselected.length>100&&<p className="ceManageWarn">Maksimal 100 harga per batch. Persempit pencarian atau kurangi pilihan.</p>}
   {matches.length>0&&<div className="ceManageResults" aria-label="Hasil pencarian harga">{matches.map(x=>{const k=keyOf(x);return <label key={k} className={'ceManageResult cursor-pointer '+(picked[k]?'chosen':'')}><span className="flex flex-wrap items-center gap-2"><input type="checkbox" aria-label={'Pilih '+x.sku+' '+x.qc} checked={!!picked[k]} disabled={busy||(!picked[k]&&selectedCount>=100)} onChange={()=>toggle(x)}/><b>{x.sku}</b><QcBadge qc={x.qc}/></span><span>{money(x.price)}</span></label>})}</div>}
   {selectedCount>0&&<><h3 className="mt-4">2. Atur harga baru</h3>
    <label className="ceManageLabel">Harga akhir baru untuk semua pilihan<RupiahInput className={input} aria-label="Harga akhir baru" value={amount} disabled={busy} onValue={setAmount}/></label>
    <label className="ceManageLabel">Alasan koreksi<input className={input} disabled={busy} value={reason} maxLength={200} onChange={e=>setReason(e.target.value)} placeholder="Alasan perubahan harga"/></label>
    <h3 className="mt-4">3. Periksa pilihan ({selectedCount})</h3>
    <div className="ceManageScroll" style={{maxHeight:230}}><table className="w-full text-sm text-left"><thead className="sticky top-0 bg-white"><tr>{['SKU × QC','Lama','Baru','Status',''].map((t,i)=><th key={i}>{t}</th>)}</tr></thead><tbody>{selected.map(x=><tr key={keyOf(x)}><td><b>{x.sku}</b><br/><QcBadge qc={x.qc}/></td><td>{money(x.price)}</td><td>{priceOK?money(price):'—'}</td><td className={check(x)&&check(x)!=='Sudah sama'?'text-red-700':'text-teal-800'}>{check(x)||(priceOK?'Siap':'Isi harga')}</td><td><button className="text-slate-600" type="button" aria-label={'Hapus pilihan '+x.sku+' '+x.qc} disabled={busy} onClick={()=>toggle(x)}><X size={16}/></button></td></tr>)}</tbody></table></div>
    <p className="ceManageWarn"><ShieldCheck size={17}/> Perbarui tag fisik sebelum barang dijual. Struk lama tidak ikut berubah.</p></>}
   {notice&&<p className="ceManageNotice" role="status">{notice}</p>}
  </section>
  <section className="ceManageCard ceManageSummary"><h3>Ringkasan perubahan</h3><div className="ceManageHero"><small>Harga akhir baru per pcs</small><strong>{priceOK&&selectedCount?money(price):'—'}</strong><small>{selectedCount} SKU × QC dipilih</small></div>
   <div className="ceManageDiff"><span>Harga sebelumnya</span><b>{range}</b><span>Normal</span><b>{selected.filter(x=>x.qc==='NORMAL').length}</b><span>Defect</span><b>{selected.filter(x=>x.qc==='DEFECT').length}</b><span>Siap diubah</span><b>{priceOK?changed.length:0}</b><span>Sudah sama · dilewati</span><b>{unchanged.length}</b><span>Perlu diperiksa</span><b className={invalid.length?'text-red-700':''}>{invalid.length}</b></div>
   <div className="ceManageRules"><p><ShieldCheck size={16}/>Harga master tetap</p><p><CheckCircle2 size={16}/>Hanya SKU × QC terpilih</p><p><CheckCircle2 size={16}/>Satu batch: semua valid atau tidak ada perubahan</p><p><CheckCircle2 size={16}/>Histori masing-masing SKU tersimpan</p></div>
  </section>
  {selectedCount>0&&<div className="ceManageFooter"><div><b>{invalid.length?'Periksa '+invalid.length+' harga bermasalah':priceOK&&changed.length?changed.length+' harga akan dikoreksi':'Periksa harga baru dan alasan'}</b><small>Pilihan tetap tersimpan saat pencarian berubah.</small></div><button type="button" className={primary+' ceManageAction'} disabled={!ready||busy} onClick={()=>void save()}><CheckCircle2 size={18}/>{busy?'Memeriksa…':'Simpan '+(priceOK?changed.length:selectedCount)+' koreksi harga'}</button></div>}
 </div>;
}
function QcBadge({qc}:{qc:string}){return <span className={'ceManageQC '+(qc==='NORMAL'?'normal':'defect')}>{qc}</span>}
function SupplementTable({rows,pending=false}:{rows:Line[];pending?:boolean}){
 const [query,setQuery]=useState(''),[page,setPage]=useState(0);
 const filtered=rows.filter(x=>!query.trim()||compactEventSku(x.sku).includes(compactEventSku(query))||x.qc.toLowerCase().includes(query.trim().toLowerCase()));
 const n=Math.max(1,Math.ceil(filtered.length/10)),at=Math.min(page,n-1),visible=filtered.slice(at*10,at*10+10);
 return <section className="ceManageCard ceManageTable"><div className="ceManageTableHead"><div><h3>{pending?'Daftar menunggu persetujuan':'2. Periksa daftar harga'}</h3><small>{rows.length} harga tambahan</small></div><WmsSearchField aria-label="Cari SKU susulan" placeholder="Cari SKU" value={query} onChange={e=>{setQuery(e.target.value);setPage(0)}} onClear={()=>{setQuery('');setPage(0)}}/></div>
 <div className="ceManageScroll"><table className="w-full text-sm text-left"><thead><tr>{['SKU','Kondisi','Harga akhir / pcs','Status'].map(v=><th key={v}>{v}</th>)}</tr></thead><tbody>{visible.map(x=><tr key={x.id+'|'+x.qc}><td><b>{x.sku}</b></td><td><QcBadge qc={x.qc}/></td><td>{money(x.price)}</td><td><span className={pending?'ceManagePending':'ceManageValid'}>{pending?<Clock3 size={14}/>:<CheckCircle2 size={14}/>} {pending?'Menunggu':'Valid'}</span></td></tr>)}</tbody></table></div>
 {!visible.length&&<p className="p-4 text-sm text-slate-600">{rows.length?'Tidak ada hasil pencarian.':'Belum ada SKU tambahan.'}</p>}
 {filtered.length>0&&<div className="ceManagePaging"><small>{at*10+1}–{Math.min(filtered.length,(at+1)*10)} dari {filtered.length} harga</small><div className="flex items-center gap-2"><button type="button" className={secondary} disabled={!at} onClick={()=>setPage(at-1)} aria-label="Halaman susulan sebelumnya">‹</button><small>{at+1}/{n}</small><button type="button" className={secondary} disabled={at+1>=n} onClick={()=>setPage(at+1)} aria-label="Halaman susulan berikutnya">›</button></div></div>}
 </section>;
}
const compactEventSku=(value:string)=>key(value).replace(/[^A-Z0-9]/g,'');
function matchEventCatalog(catalog:Product[],value:string){
 const q=compactEventSku(value);
 if(q.length<2)return [];
 return catalog.flatMap(product=>{
  const sku=compactEventSku(product.sku),name=compactEventSku(product.name);
  const rank=sku===q?0:sku.startsWith(q)?1:name.startsWith(q)?2:sku.includes(q)?3:name.includes(q)?4:5;
  return rank===5?[]:[{product,rank}];
 }).sort((a,b)=>a.rank-b.rank||a.product.sku.localeCompare(b.product.sku)).slice(0,30).map(x=>x.product);
}
function ManualEventSku({catalog,existing,onAdd}:{catalog:Product[];existing:Line[];onAdd:(row:string)=>void}){
 const [query,search]=useState(''),[selected,select]=useState<Product|null>(null),[qc,setQc]=useState('NORMAL'),[amount,setAmount]=useState(''),[eligible,setEligible]=useState(false),[notice,say]=useState('');
 const results=useMemo(()=>matchEventCatalog(catalog,query),[catalog,query]);
 const duplicate=selected&&existing.some(x=>x.id===selected.id&&x.qc===qc);
 const check=useMemo(()=>selected&&amount?validate([[selected.sku,qc,amount,eligible||qc==='NORMAL'?'YA':'']],catalog):null,[selected,qc,amount,eligible,catalog]);
 const canAdd=!!check?.rows.length&&!check.errors.length&&!duplicate;
 function add(){
  if(!selected||!canAdd)return;
  const row=check!.rows[0];
  onAdd([row.sku,row.qc,row.price,'YA'].join('\t'));
  say(row.sku+' · '+row.qc+' ditambahkan · '+money(row.price));
  search('');select(null);setAmount('');setEligible(false);
 }
 return <section className="rounded-xl border border-teal-200 p-3 space-y-2">
  <h3 className="font-semibold">Tambah SKU manual</h3>
  <p className="text-sm text-slate-600">Pilih varian, tentukan kondisi, lalu isi harga final per pcs. Menambah ke daftar tidak langsung mengajukan harga.</p>
  <label className="block">Cari SKU atau nama produk<WmsSearchField className={input} placeholder="Contoh: R19 atau R19-CREAM" value={query} onChange={e=>{search(e.target.value);select(null);setAmount('');setEligible(false);say('')}} onClear={()=>{search("");select(null);setAmount('');setEligible(false);say('')}}/></label>
  {!selected&&compactEventSku(query).length>=2&&(results.length?<ul className="max-h-48 overflow-auto rounded-lg border">{results.map(x=><li key={x.id}><button type="button" className="w-full text-left px-3 py-2 border-b hover:bg-emerald-50" onClick={()=>{select(x);search(x.sku);setQc('NORMAL');setAmount('');setEligible(false);say('')}}><b>{x.sku}</b><span className="block text-sm">{x.name} · {money(x.master)}</span></button></li>)}</ul>:<p role="status">{catalog.length?'SKU tidak ditemukan. Coba kode model atau nama yang lain.':'Katalog Event belum tersedia.'}</p>)}
  {selected&&<div className="space-y-2">
   <p><b>{selected.sku}</b> · Harga reguler {money(selected.master)}</p>
   <div className="grid gap-2 sm:grid-cols-2">
    <label>Kondisi barang<select className={input} value={qc} onChange={e=>{setQc(e.target.value);setEligible(false)}}><option value="NORMAL">Normal</option><option value="DEFECT">Defect</option></select></label>
    <label>Harga akhir per pcs<RupiahInput aria-label="Harga akhir per pcs" className={input} value={amount} onValue={setAmount}/></label>
   </div>
   {qc==='DEFECT'&&<label className="flex items-start gap-2"><input type="checkbox" checked={eligible} onChange={e=>setEligible(e.target.checked)}/>Barang sudah dicek dan layak dijual</label>}
   {duplicate?<p role="alert">SKU dan kondisi ini sudah ada. Harga lama tidak diubah.</p>:amount&&!!check?.errors.length?<p role="alert">{check.errors[0]}</p>:null}
   <button type="button" className={primary} disabled={!canAdd} onClick={add}><WmsActionIcon name="add"/>Tambah ke daftar</button>
  </div>}
  {notice&&<p role="status" className="text-emerald-800">{notice}</p>}
 </section>
}
type Supplement={id:string;state:'submitted'|'approved'|'rejected';mine:boolean;lines:Line[]};
function SupplementPanel({id,store,owner,catalog,existing,onApproved,active,onPending}:{id:string;store:string;owner:boolean;catalog:Product[];existing:Line[];onApproved:()=>Promise<void>;active:boolean;onPending?:(n:number)=>void}){
 const db=useMemo(()=>createClient(),[]);
 const [list,setList]=useState<Supplement[]>([]),[text,setText]=useState(''),[message,setMessage]=useState(''),[busy,setBusy]=useState(false),[ready,setReady]=useState(false),[method,setMethod]=useState<'manual'|'excel'>('excel'),[filename,setFilename]=useState('');
 const fileRef=useRef<HTMLInputElement>(null),attempted=useRef(false);
 const guard=useRef(false);
 const parsed=useMemo(()=>{if(!text.trim())return {rows:[],errors:[]};const result=validate(text.split(/\r?\n/).map(s=>s.split('\t')),catalog);const keys=new Set(existing.map(x=>x.id+'|'+x.qc));const duplicates=result.rows.filter(x=>keys.has(x.id+'|'+x.qc));return {rows:result.rows.filter(x=>!keys.has(x.id+'|'+x.qc)),errors:[...result.errors,...duplicates.map(x=>x.sku+' · '+x.qc+' sudah disetujui; gunakan Koreksi Harga Event jika ingin mengubah harga.')]};},[text,catalog,existing]);
 async function call(op:string,data:object={}){
  const r=await db.rpc('wms_clearance_supplement_v1',{op,p:{id,store,...data}});
  if(r.error)throw Error(r.error.message);
  return r.data;
 }
 async function run(job:()=>Promise<void>){
  if(guard.current)return;guard.current=true;setBusy(true);setMessage('');
  try{await job();}catch(e){setMessage(e instanceof Error?e.message:'SKU susulan gagal diproses.');}finally{guard.current=false;setBusy(false);}
 }
 const pending=list.find(x=>x.state==='submitted');
 useEffect(()=>{if(ready)onPending?.(pending?.lines.length??0)},[ready,pending?.lines.length,onPending]);
 const reload=async()=>{setList(await call('list') as Supplement[]);setReady(true);};
 useEffect(()=>{if(active&&!attempted.current){attempted.current=true;void run(reload)}},[active]);
 function review(batch:Supplement,op:'approve'|'reject'){
  if(!confirm((op==='approve'?'Setujui ':'Tolak ')+batch.lines.length+' harga susulan? Daftar lama tetap utuh.'))return;
  void run(async()=>{await call(op,{batch:batch.id});await reload();setMessage(op==='approve'?'SKU susulan disetujui. Barang baru hanya bisa dijual dari rak jual Event.':'Pengajuan susulan ditolak.');if(op==='approve')await onApproved();});
 }
 const rows=pending?.lines??parsed.rows,problems=pending?0:parsed.errors.length;
 const normal=rows.filter(x=>x.qc==='NORMAL').length;
 return <div className="ceManageGrid">
  <div className="min-w-0 space-y-3">
   <section className="ceManageCard">
    <div className="ceManageTop"><h3>{pending?'Menunggu persetujuan':'1. Tambah produk'}</h3><button type="button" className={secondary+' ceManageAction'} disabled={busy} onClick={()=>void run(reload)}><RefreshCw size={16}/>Muat ulang</button></div>
    {!ready?<p className="ceManageSub">{busy?'Memeriksa status pengajuan…':'Status belum dimuat. Klik Muat ulang.'}</p>:pending?<p className="ceManageWarn"><Clock3 size={17}/>{pending.lines.length} harga menunggu persetujuan. Harga lama tetap utuh.</p>:<>
     <div className="ceManageTop mt-3"><p className="ceManageSub">Hanya tambahkan SKU × QC baru.</p><button type="button" className={secondary+' ceManageAction'} disabled={busy} onClick={()=>void run(template)}><Download size={16}/>Template Excel</button></div>
     <div className="ceManageSwitch"><button type="button" aria-pressed={method==='manual'} disabled={busy} onClick={()=>setMethod('manual')}><Plus size={17}/>Tambah manual</button><button type="button" aria-pressed={method==='excel'} disabled={busy} onClick={()=>setMethod('excel')}><Upload size={17}/>Impor Excel</button></div>
     <fieldset disabled={busy} hidden={method!=='manual'} className="mt-3"><ManualEventSku catalog={catalog} existing={[...existing,...parsed.rows]} onAdd={row=>setText(old=>[old,row].filter(Boolean).join('\n'))}/></fieldset>
     <div hidden={method!=='excel'} className="ceManageUpload"><FileSpreadsheet size={28}/><div className="min-w-0 flex-1"><b className="block break-all">{filename||'Pilih file Excel susulan'}</b><small>{filename?'File sudah dibaca. Data digabung ke draf.':'XLSX · maksimal 5 MB · isi hanya SKU × QC baru'}</small></div><input ref={fileRef} className="sr-only" aria-label="Excel susulan" type="file" accept=".xlsx" disabled={busy} onChange={e=>{const file=e.currentTarget.files?.[0];e.currentTarget.value='';if(file)void run(async()=>{const content=await readBook(file);setText(old=>[old,content].filter(Boolean).join('\n'));setFilename(file.name);});}}/><button type="button" className={secondary+' ceManageAction'} disabled={busy} onClick={()=>fileRef.current?.click()}><Upload size={16}/>Pilih file</button></div>
     {text&&<div className="ceManageTop mt-3"><small>Manual dan Excel masuk ke draf yang sama.</small><button type="button" className={secondary+' ceManageAction'} disabled={busy} onClick={()=>{if(confirm('Kosongkan draf susulan ini? Harga yang telah disetujui tidak berubah.')){setText('');setFilename('');setMessage('Draf dikosongkan.');}}}><X size={15}/>Reset draf</button></div>}
    </>}
    {message&&<p role="status" className="ceManageNotice">{message}</p>}
   </section>
   {ready&&<SupplementTable rows={rows} pending={!!pending}/>}
   {!pending&&problems>0&&<section className="ceManageCard ceManageErrors" role="alert"><h3><AlertTriangle size={17}/> {problems} masalah perlu diperbaiki</h3><p>Periksa file atau reset draf, lalu impor ulang hanya baris yang benar. Belum ada harga berubah.</p><ul>{parsed.errors.map((v,i)=><li key={i}>{v}</li>)}</ul></section>}
  </div>
  <section className="ceManageCard ceManageSummary"><h3>Ringkasan susulan</h3><div className="ceManageHero"><small>{pending?'Menunggu persetujuan':problems?'Harga valid · perbaiki masalah':'Siap diajukan'}</small><strong>{rows.length}</strong><small>{problems?problems+' masalah data':pending?'Harga susulan':'Harga valid'}</small></div><div className="ceManageMetrics"><div><small>Normal</small><b>{normal}</b></div><div><small>Defect</small><b>{rows.length-normal}</b></div></div><div className="ceManageRules"><p>{problems?<AlertTriangle size={16}/>:<CheckCircle2 size={16}/>} {problems+' masalah data'}</p><p><ShieldCheck size={16}/>Harga lama tidak ditimpa</p><p><Clock3 size={16}/>Perlu persetujuan sebelum dapat dijual</p></div>
  {list.some(x=>x.state!=='submitted')&&<p className="ceManageSub">Riwayat: {list.filter(x=>x.state==='approved').length} disetujui · {list.filter(x=>x.state==='rejected').length} ditolak</p>}
  </section>
  {ready&&(pending||text)&&<div className="ceManageFooter"><div><b>{pending?pending.lines.length+' harga menunggu persetujuan':rows.length+' harga '+(problems?'valid · perbaiki masalah':'siap diajukan')}</b><small>{pending?.mine?(owner?'Persetujuan Owner dicatat atas nama Anda.':'Persetujuan Admin dicatat atas nama Anda.'):'Stok belum berpindah · data lama tetap utuh'}</small></div>
   {pending?<div className="flex flex-wrap gap-2"><button type="button" className={primary+' ceManageAction'} disabled={busy} onClick={()=>review(pending,'approve')}><CheckCircle2 size={18}/>Setujui semua susulan</button>{!pending.mine&&<button type="button" className={secondary+' ceManageAction'} disabled={busy} onClick={()=>review(pending,'reject')}><X size={16}/>Tolak susulan</button>}</div>:<button type="button" className={primary+' ceManageAction'} disabled={busy||!rows.length||!!problems} onClick={()=>void run(async()=>{await call('submit',{lines:parsed.rows});setText('');setFilename('');await reload();setMessage('Susulan dikirim untuk persetujuan.');})}><CheckCircle2 size={18}/>Ajukan harga susulan<ArrowRight size={16}/></button>}
  </div>}
 </div>;
}
type SkuSource={id:string;code:string;qty:number;kind:'main'|'reserve'|'store'};
type SkuInspect={sku:string;master:number;sources:SkuSource[];places:{id:string;code:string}[];found:boolean;approvedPrice?:number|null;displayQty?:number;position?:string|null};
type SkuDisplayResult={status:string;request?:string;sku?:string;qc?:string;qty?:number;price?:number;correction?:{transferNo?:string;adjustmentRef?:string}};
type SkuPayload={id:string;store:string;request:string;variant:string;qc:string;master:number;price:number;qty:number;position:string;sourceKind:string;source:string|null;sourceExpected:number;sourcePhysical:number;reason:string;confirmed:boolean;allChecked:boolean;expectedDisplay?:number};
type StoreSourceQc='NORMAL'|'DEFECT';
function EventSkuDisplay({id,store,catalog,existing,onApproved,storeQc,owner,actor}:{id:string;store:string;catalog:Product[];existing:Line[];onApproved:()=>Promise<void>;storeQc?:StoreSourceQc;owner:boolean;actor:string}){
 const db=useMemo(()=>createClient(),[]),storage='wms-event-sku-display:'+id+(owner?'':':admin:'+actor),gate=useRef(false),scanRef=useRef<HTMLInputElement>(null);
 const [query,setQuery]=useState(''),[picked,setPicked]=useState<Product|null>(null),[qc,setQc]=useState<StoreSourceQc>(storeQc??'NORMAL'),[amount,setAmount]=useState(''),[qtyText,setQtyText]=useState('1'),[physicalText,setPhysicalText]=useState(''),[position,setPosition]=useState(''),[source,setSource]=useState(''),[reason,setReason]=useState('SKU susulan Clearance'),[checked,setChecked]=useState(false),[allChecked,setAllChecked]=useState(false),[camera,setCamera]=useState(false);
 const [info,setInfo]=useState<SkuInspect|null>(null),[loading,setLoading]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState(''),[hint,setHint]=useState(''),[pending,setPending]=useState<SkuPayload|null>(null),[result,setResult]=useState<SkuDisplayResult|null>(null),[storageReady,setStorageReady]=useState(false);
 const matches=useMemo(()=>matchEventCatalog(catalog,query),[catalog,query]);
 const registered=picked&&existing.find(x=>x.id===picked.id&&x.qc===qc),duplicate=!!registered&&qc!=='NORMAL'&&storeQc!=='DEFECT';
 const num=(v:string)=>/^\d{1,9}$/.test(v)?Number(v):NaN;
 const qty=num(qtyText),sourcePhysical=num(physicalText),price=Number(wholeRupiahInput(amount)||0),chosen=info?.sources.find(x=>x.id===source),isFound=source==='found',target=info?.places.find(x=>x.id===position);
 const valid=!!picked&&!!info&&!duplicate&&info.master===picked.master&&Number.isSafeInteger(price)&&price>0&&(registered?chosen?.kind==='store'&&price===info.approvedPrice:price<info.master)&&Number.isSafeInteger(qty)&&qty>0&&!!target&&checked&&reason.trim().length>=5&&reason.trim().length<=500
 &&(isFound?info.found&&allChecked&&reason.trim()!=='SKU susulan Clearance':!!chosen&&qty<=chosen.qty&&sourcePhysical===chosen.qty-qty);
 const locked=busy||!!pending||!storageReady;
 async function call(op:string,more:object={}){const r=await db.rpc('wms_event_supplement_display_v1',{op,p:{id,store,...more}});if(r.error)throw Error(r.error.message);return r.data;}
 useEffect(()=>{try{const s=localStorage.getItem(storage);if(s){const x=JSON.parse(s) as SkuPayload;if(x.id!==id||x.store!==store||typeof x.request!=='string')throw Error('Nomor permintaan tidak valid. Hubungi PIC.');setPending(x);}setStorageReady(true);}catch{setError('Penyimpanan permintaan tidak tersedia. Jangan posting sebelum diperiksa.');}},[storage,id,store]);
 useEffect(()=>{let alive=true;setInfo(null);setSource('');setPhysicalText('');setChecked(false);setAllChecked(false);
 if(!picked||duplicate||pending){setLoading(false);return;}
 setLoading(true);void call('inspect',{variant:picked.id,qc}).then((d:SkuInspect)=>{if(!alive)return;if(!Array.isArray(d.sources)||!Array.isArray(d.places))throw Error('Data stok belum lengkap.');if(storeQc){d={...d,sources:d.sources.filter(x=>x.kind==='store'),found:false};}else if(qc==='DEFECT'){d={...d,sources:d.sources.filter(x=>x.kind!=='store')};}setInfo(d);setPosition(old=>d.position??(d.places.some(p=>p.id===old)?old:''));if(d.approvedPrice!=null)setAmount(String(d.approvedPrice));else if(qc==='NORMAL'&&d.sources.some(x=>x.kind==='store'))setAmount(old=>old||String(Math.round(d.master*0.7)));if(d.sources.length===1){setSource(d.sources[0].id);if(d.sources[0].kind==='store')setReason(qc==='DEFECT'?'Defect minor · Clearance':'Slow moving · Clearance');}else if(!d.sources.length&&d.found)setSource('found');}).catch(e=>{if(alive)setError(e.message||'Saldo belum tersedia.');}).finally(()=>{if(alive)setLoading(false)});return()=>{alive=false;};},[picked?.id,qc,duplicate,!!pending,storeQc]);
 function select(p:Product){setPicked(p);setQuery(p.sku);setAmount('');setQtyText('1');setPhysicalText('');setChecked(false);setAllChecked(false);setReason('SKU susulan Clearance');setResult(null);setNotice('');setHint('');setError('');setQc(storeQc??'NORMAL');}
 function clear(){setPicked(null);setQuery('');setAmount('');setInfo(null);setError('');setHint('');setNotice('');setResult(null);setChecked(false);scanRef.current?.focus();}
 async function resolve(raw:string){if(gate.current||locked||!raw.trim())return;gate.current=true;setBusy(true);setError('');setHint('');try{const x=await call('resolve',{code:raw});const p=catalog.find(y=>y.id===x.variant);if(x.status!=='match'||!p){setQuery(raw);setPicked(null);const alternatives=matchEventCatalog(catalog,raw);
 if(x.status==='ambiguous')setError('Barcode cocok ke beberapa SKU. Periksa label lalu pilih varian yang benar.');
 else if(alternatives.length)setHint('Ada '+alternatives.length+' hasil yang mirip. Klik Pilih SKU pada varian yang sesuai label fisik.');
 else setError('Produk belum ditemukan. Cari SKU atau nama produk.');return;}select(p);}catch(e){setError(e instanceof Error?e.message:'Pencarian belum berhasil.');}finally{gate.current=false;setBusy(false);}}
 function resetStock(){setChecked(false);setAllChecked(false);setPhysicalText('');}
 async function finish(r:SkuDisplayResult){if(r.status!=='posted')throw Error('Status belum pasti. Cek permintaan sebelum mengulang.');localStorage.removeItem(storage);setPending(null);setResult(r);setNotice((r.sku??'SKU')+' · '+r.qc+' · '+r.qty+' pcs siap jual.');setPicked(null);setQuery('');setAmount('');setInfo(null);setChecked(false);setAllChecked(false);setPhysicalText('');try{await onApproved();}catch{setNotice('SKU sudah diposting. Muat ulang daftar harga jika belum tampil.');}}
 async function post(payload:SkuPayload){if(gate.current)return;gate.current=true;setBusy(true);setError('');try{localStorage.setItem(storage,JSON.stringify(payload));setPending(payload);const r=await call('post',payload);await finish(r);}catch(e){setError((e instanceof Error?e.message:'Status belum pasti.')+' · Cek status sebelum mengulang.');}finally{gate.current=false;setBusy(false);}}
 async function checkStatus(){if(!pending||gate.current)return;gate.current=true;setBusy(true);setError('');try{const r=await call('status',{request:pending.request});if(r.status==='posted')await finish(r);else if(r.status==='cancelled'){localStorage.removeItem(storage);setPending(null);clear();}else if(r.status==='not_found'){setError('Belum terposting. Coba ulang permintaan yang sama atau batalkan draf untuk cek fisik ulang.');}else throw Error('Status belum pasti.');}catch(e){setError(e instanceof Error?e.message:'Status belum pasti.');}finally{gate.current=false;setBusy(false);}}
 const [allowReset,setAllowReset]=useState(false);
 async function cancelDraft(){if(!pending||gate.current||!allowReset)return;gate.current=true;setBusy(true);try{const r=await call('cancel',{request:pending.request});if(r.status==='posted'){await finish(r);return;}if(r.status!=='cancelled')throw Error('Status belum pasti.');localStorage.removeItem(storage);setPending(null);setAllowReset(false);clear();}catch(e){setError(e instanceof Error?e.message:'Tidak dapat memastikan status.');}finally{gate.current=false;setBusy(false);}}
 function submit(){if(!valid||locked||!picked||!info||!target||gate.current)return;setAllowReset(false);
 const payload:SkuPayload={id,store,request:crypto.randomUUID(),variant:picked.id,qc,master:info.master,price,qty,position:target.id,sourceKind:isFound?'found':chosen!.kind,source:isFound?null:chosen!.id,sourceExpected:isFound?0:chosen!.qty,sourcePhysical:isFound?0:sourcePhysical,reason:reason.trim(),confirmed:true,allChecked:isFound&&allChecked,...(chosen?.kind==='store'?{expectedDisplay:info.displayQty??0}:{})};
 if(!confirm('Setujui harga '+money(price)+' dan posting '+qty+' pcs '+picked.sku+' / '+qc+' ke '+target.code+'? Jalankan hanya setelah barang fisik berada di tiang.'))return;void post(payload);}
 const card='rounded-xl border border-slate-200 bg-white p-4 space-y-3',label='block text-sm font-semibold text-slate-700',f='mt-1 w-full rounded-lg border border-slate-200 bg-white p-3 text-sm';
 return <section aria-label="Tambah SKU dan Display" className="space-y-3">
 {result&&<div role="status" className="rounded-lg bg-teal-50 p-3 font-semibold text-teal-900"><CheckCircle2 size={18} className="inline mr-2"/>{notice}{result.correction?.transferNo?' · '+result.correction.transferNo:''}{result.correction?.adjustmentRef?' · '+result.correction.adjustmentRef:''}</div>}
 {error&&<div role="alert" className="rounded-lg bg-amber-50 p-3 text-amber-950">{error}</div>}
 {pending&&<section className={card}><b>Permintaan perlu dikonfirmasi</b><p>Jangan buat SKU ulang. Cek status atau ulangi nomor permintaan yang sama.</p><div className="flex flex-wrap gap-2"><button type="button" className={secondary} disabled={busy} onClick={()=>{setAllowReset(true);void checkStatus()}}>Cek status</button><button type="button" className={primary} disabled={busy} onClick={()=>void post(pending)}>Coba ulang permintaan</button><button type="button" className={secondary} disabled={busy||!allowReset} onClick={()=>void cancelDraft()}>Batalkan draf setelah cek</button></div></section>}
 {camera&&<CameraScanner onClose={()=>setCamera(false)} onScan={v=>{setCamera(false);void resolve(v)}}/>}
 <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_320px]"><fieldset disabled={locked} className="min-w-0 space-y-3">
 <div className={card}><h3 className="font-bold text-teal-900">1. Produk &amp; harga Event</h3><label className={label}>Scan barcode / cari SKU</label><div className="flex items-center gap-2"><WmsSearchField ref={scanRef} className={f} value={query} placeholder="Barcode, SKU atau nama produk" onChange={e=>{setQuery(e.target.value);setPicked(null);setAmount('');setResult(null);setError('');setHint('')}} onKeyDown={e=>{if(e.key==='Enter'){e.preventDefault();void resolve(query)}}} onClear={clear}/><button type="button" className={secondary+" flex shrink-0 whitespace-nowrap items-center gap-2"} onClick={()=>setCamera(true)}><ScanLine size={18}/>Scan</button></div>
 {hint&&<p role="status" className="rounded-lg bg-teal-50 p-2 text-sm text-teal-900">{hint}</p>}{!picked&&query.trim().length>=2&&<div className="max-h-44 overflow-auto rounded-lg border">{matches.length?matches.map(x=><button type="button" className="flex w-full items-center justify-between gap-3 border-b p-3 text-left hover:bg-teal-50" key={x.id} onClick={()=>select(x)}><span><b>{x.sku}</b> · {x.name} · {money(x.master)}</span><span className="shrink-0 rounded-md bg-teal-800 px-2 py-1 text-xs font-semibold text-white">Pilih SKU</span></button>):<p className="p-2 text-sm text-slate-500">Belum ditemukan. Enter untuk membaca barcode lengkap.</p>}</div>}
 {picked&&<div className="rounded-lg bg-teal-50 p-3"><CheckCircle2 size={18} className="inline mr-2 text-teal-700"/><b>{picked.sku}</b> · {picked.name}<p className="text-xs">SKU terpilih · Harga reguler {money(picked.master)}</p></div>}
 <div className="grid gap-3 sm:grid-cols-2"><div><span className={label}>Kondisi fisik</span><div className="mt-1 flex gap-2">{(['NORMAL','DEFECT'] as const).map(q=><button type="button" key={q} disabled={!picked||!!storeQc} className={'flex-1 rounded-lg border p-3 '+(qc===q?(q==='DEFECT'?'border-amber-500 bg-amber-50 text-amber-900':'border-teal-600 bg-teal-50 text-teal-900'):'')} aria-pressed={qc===q} onClick={()=>{if(q!==qc){setAmount('');setQc(q);resetStock()}}}>{q==='NORMAL'?'Normal':'Defect'}</button>)}</div></div><label className={label}>Harga jual Event / pcs<RupiahInput disabled={!picked||!!registered} value={amount} onValue={v=>{setAmount(v);setChecked(false)}} className={f}/></label></div>
 {duplicate&&<p role="alert" className="text-amber-900">SKU dan kondisi sudah terdaftar. Gunakan Refill Event.</p>}{registered&&!duplicate&&<p className="text-teal-800 text-sm">Harga Event sudah disetujui dan tetap. Tambahkan stok langsung dari Store Lt.2.</p>}{!registered&&qc==='NORMAL'&&info?.sources.some(x=>x.kind==='store')&&<p className="text-teal-800 text-sm">Saran harga Normal −30% dari harga master, bisa disesuaikan.</p>}{loading&&<p>Memeriksa saldo…</p>}
 </div>
 <div className={card}><h3 className="font-bold text-teal-900">2. Stok &amp; lokasi display</h3><p role="status" className="text-sm text-slate-500">{!picked?"Pilih SKU di bagian 1 terlebih dahulu.":loading?"Memuat saldo berdasarkan kondisi…":"Pilih asal sesuai saldo dan barang fisik."}</p>
 <label className={label}>Asal stok<select className={f} value={source} disabled={!info} onChange={e=>{setSource(e.target.value);resetStock();setReason(e.target.value==='found'?'':info?.sources.find(x=>x.id===e.target.value)?.kind==='store'?(qc==='DEFECT'?'Defect minor · Clearance':'Slow moving · Clearance'):'SKU susulan Clearance')}}><option value="">Pilih asal stok</option>{info?.sources.map(s=><option key={s.id} value={s.id}>{s.kind==='main'?'Gudang Utama · ':''}{s.code} ({s.qty} pcs)</option>)}{info?.found&&<option value="found">Barang ditemukan (tidak ada saldo di WMS)</option>}</select></label>
 {info&&!info.sources.length&&!info.found&&<p className="text-sm text-amber-900">{storeQc?'Tidak ada saldo tersedia pada rak Store Lt.2 '+(storeQc==='DEFECT'?'Defect':'Normal')+' yang terverifikasi.':'Stok tercatat di lokasi/QC lain atau dalam perjalanan. Periksa asal dahulu.'}</p>}
 <div className="grid gap-3 sm:grid-cols-2"><div><label className={label}>Qty yang akan didisplay</label><div className="mt-1 flex gap-1"><button type="button" className={secondary} onClick={()=>{setQtyText(String(Math.max(1,(qty||1)-1)));resetStock()}}><Minus size={16}/></button><input aria-label="Qty display" type="text" inputMode="numeric" className="min-w-0 flex-1 rounded-lg border p-2 text-center" value={qtyText} onChange={e=>{setQtyText(e.target.value.replace(/[^0-9]/g,'').slice(0,9));resetStock()}}/><button type="button" className={secondary} onClick={()=>{setQtyText(String(Math.min(chosen?.qty??999999999,(qty||0)+1)));resetStock()}}><Plus size={16}/></button></div></div>
 <label className={label}>Lokasi display Lt. 1<select className={f} disabled={!info||loading||!!info.position} value={position} onChange={e=>{setPosition(e.target.value);setChecked(false)}}><option value="">Pilih lokasi display</option>{info?.places.map(x=><option key={x.id} value={x.id}>{x.code}</option>)}</select></label>
 {!isFound&&<label className={label}>Fisik sisa di asal<input value={physicalText} onChange={e=>{setPhysicalText(e.target.value.replace(/[^0-9]/g,'').slice(0,9));setChecked(false)}} inputMode="numeric" className={f} placeholder={chosen&&qty>0?'Cek fisik: '+Math.max(0,chosen.qty-qty)+' pcs':''}/></label>}
 <label className={label}>Alasan<input maxLength={500} className={f} value={reason} onChange={e=>{setReason(e.target.value);setChecked(false)}} placeholder="Jelaskan hasil cek fisik"/></label></div>
 {isFound&&<label className="flex gap-2 rounded-lg bg-amber-50 p-3 text-sm"><input type="checkbox" checked={allChecked} onChange={e=>{setAllChecked(e.target.checked);setChecked(false)}}/>Seluruh lokasi dan QC sudah diperiksa; tidak ada saldo tercatat atau kiriman tertunda.</label>}
 <label className="flex gap-2 rounded-lg bg-teal-50 p-3 text-sm"><input type="checkbox" checked={checked} onChange={e=>setChecked(e.target.checked)}/><span><b>Fisik sesuai dan layak dijual.</b><br/>Barang sudah di tiang tujuan; qty aktual dan sisa sumber telah diperiksa.</span></label>
 </div></fieldset><aside className={card+' self-start sticky top-3'}><div className="text-xs font-bold tracking-wide text-teal-700">{owner?"RINGKASAN OWNER":"RINGKASAN ADMIN"}</div><h3 className="font-bold">{valid?"Siap diposting":!picked?"Pilih SKU dulu":"Lengkapi data"}</h3><dl className="space-y-2 text-sm"><div className="flex justify-between"><dt>SKU</dt><dd className="font-semibold">{picked?.sku??'—'}</dd></div><div className="flex justify-between"><dt>Kondisi</dt><dd>{qc}</dd></div><div className="flex justify-between"><dt>Harga Event</dt><dd className="font-semibold">{price>0?money(price):'—'}</dd></div></dl><div className="rounded-xl bg-teal-50 p-3 space-y-2 text-sm"><div className="flex justify-between"><b>{isFound?'Barang ditemukan':chosen?.code??'Asal stok'}</b><b>{chosen&&qty>0?chosen.qty+' → '+(chosen.qty-qty):'—'}</b></div><div className="text-teal-700">↓ {qty>0?qty:0} pcs</div><div className="flex justify-between"><b>{target?.code??'Tiang display'}</b><b>{chosen?.kind==='store'?(info?.displayQty??0):0} → {(chosen?.kind==='store'?(info?.displayQty??0):0)+(qty>0?qty:0)}</b></div></div><div className="border-t pt-3 text-sm">Stok siap jual<div className="text-3xl font-bold text-teal-800">{valid?qty:0} <span className="text-sm">pcs</span></div></div><button type="button" disabled={!valid||locked||loading} className={primary+' w-full flex justify-center items-center gap-2'} onClick={submit}><CheckCircle2 size={18}/>{busy?'Memproses…':chosen?.kind==='store'?'Setujui & Pindahkan Stok':'Setujui & Posting Display'}</button><p className="text-xs text-slate-500">Harga dan saldo diperiksa lagi. Untuk sumber Store Lt.2, stok asal berkurang dan stok Event bertambah dalam kondisi QC yang sama. Jika gagal, seluruh proses dibatalkan.</p></aside></div>
 </section>;
}

function EventManage({id,store,owner,boss,actor,catalog,lines,onApproved,onSaved,visible}:{id:string;store:string;owner:boolean;boss:boolean;actor:string;catalog:Product[];lines:Line[];onApproved:()=>Promise<void>;onSaved:()=>Promise<void>;visible:boolean}){
 const [tab,setTab]=useState<'none'|'display'|'supplement'|'correction'|'lt1batch'|'storeNormal'|'storeDefect'>('none'),[addOpen,setAddOpen]=useState(false);
 const [pendingCount,setPendingCount]=useState(0);
 return <section className="ceManage" aria-label="Kelola Harga Event"><div className="ceManageTop"><div><h2>Kelola Harga Event</h2><p className="ceManageSub">Tambahkan SKU susulan atau koreksi harga tanpa mengulang persetujuan lama.</p>{pendingCount>0&&<button type="button" className="ceManageWarn text-left cursor-pointer" onClick={()=>{setAddOpen(true);setTab('supplement')}} aria-label={pendingCount+' harga susulan menunggu persetujuan; buka daftar'}>{pendingCount} harga susulan menunggu persetujuan. <b className="underline">Lihat &amp; setujui →</b></button>}</div></div><div className="ceManageTabs"><button type="button" aria-expanded={addOpen} aria-pressed={addOpen} onClick={()=>{setAddOpen(!addOpen);if(addOpen||tab==='correction')setTab('none')}}><Plus size={18}/>Tambah SKU Event</button><button type="button" aria-pressed={tab==='correction'} onClick={()=>{setAddOpen(false);setTab(tab==='correction'?'none':'correction')}}><Pencil size={17}/>Koreksi Harga Event</button></div>{addOpen&&<div className="rounded-xl border bg-white p-4 my-3"><label className="block text-sm font-semibold text-slate-800" htmlFor="event-add-source">Sumber barang / kebutuhan</label><select id="event-add-source" className="mt-2 w-full rounded-lg border border-slate-300 bg-white p-3 text-sm sm:max-w-xl" value={tab==='display'||tab==='lt1batch'||tab==='supplement'||tab==='storeNormal'||tab==='storeDefect'?tab:''} onChange={e=>{const v=e.target.value;if(v==='lt1batch'||v==='supplement'||(boss&&(v==='display'||v==='storeNormal'||v==='storeDefect')))setTab(v);else setTab('none')}}><option value="">Pilih sumber barang…</option><option value="lt1batch">Display Reguler Lt.1 (satu / banyak SKU)</option>{boss&&<><option value="storeNormal">Gudang Store Lt.2 — Normal (per SKU)</option><option value="storeDefect">Gudang Store Lt.2 — Defect (per SKU)</option></>}{boss&&<option value="display">Gudang / cadangan / stok ditemukan (per SKU)</option>}<option value="supplement">Daftarkan SKU &amp; harga saja</option></select><p className="mt-2 text-xs text-slate-500">{tab==='lt1batch'?'Scan, pilih banyak atau impor Excel; langsung ke tiang Event.':tab==='storeNormal'||tab==='storeDefect'?'Pilih rak Store Lt.2 dengan kondisi sesuai, qty, harga dan tiang tujuan.':tab==='display'?'Pilih sumber stok, qty, harga dan tiang tujuan.':tab==='supplement'?'Daftarkan harga tanpa memindahkan stok.':'Form otomatis menyesuaikan pilihan sumber.'}</p></div>}{tab==='lt1batch'&&<EventLt1Batch id={id} store={store} owner={owner} actor={actor} onApproved={onApproved}/>} {(boss&&(tab==='display'||tab==='storeNormal'||tab==='storeDefect'))&&<EventSkuDisplay key={tab} id={id} store={store} owner={owner} actor={actor} catalog={catalog} existing={lines} onApproved={onApproved} storeQc={tab==='storeNormal'?'NORMAL':tab==='storeDefect'?'DEFECT':undefined}/>}<div hidden={tab!=='supplement'}><SupplementPanel id={id} store={store} owner={owner} catalog={catalog} existing={lines} onApproved={onApproved} active={visible} onPending={setPendingCount}/></div><div hidden={tab!=='correction'}><EventPriceCorrection id={id} store={store} lines={lines} onSaved={onSaved}/></div></section>;
}
export function EventPrices({store,actor,boss,owner,catalog,approval,visible,dedicated=false,onPrices,onOverview}:Props){
 const db=useMemo(()=>createClient(),[]),cache='promo-event:final-v3:'+actor+':'+store;
 const [form,set]=useState({name:'',starts:'',ends:'',text:''}),[ready,init]=useState(false),[list,update]=useState<Batch[]>([]),[msg,say]=useState(''),[busy,lock]=useState(false),[view,show]=useState<{batch:Batch;lines:Line[]}|null>(null),[issue,warn]=useState('');
 const [revision,bump]=useState(0);
 const [createOpen,setCreateOpen]=useState(false);
 const selectionKey=cache+':selected';
 const autoOpened=useRef(false);
 const afterApproval=useRef(false), approvedPanel=useRef<HTMLDivElement>(null);
 useEffect(()=>{
  if(afterApproval.current&&view?.batch.state==='approved'&&!busy){
   afterApproval.current=false;approvedPanel.current?.scrollIntoView({behavior:'auto',block:'start'});
  }
 },[view?.batch.state,busy]);
 async function openBatch(b:Batch){const lines=await rpc('detail',{id:b.id}) as Line[];show({batch:b,lines});autoOpened.current=true;try{sessionStorage.setItem(selectionKey,b.id)}catch{}}
 const gate=useRef(false),refreshTicket=useRef(0);
 const [importOpen,setImportOpen]=useState(false);
 const fileInput=useRef<HTMLInputElement>(null);
 const [importInfo,setImportInfo]=useState<{name:string;state:'reading'|'read'|'error';count?:number;message?:string}|null>(null);
 function importWorkbook(file:File){
  if(gate.current)return;
  setImportInfo({name:file.name,state:'reading'});
  void run(async()=>{
   try{
    const text=await readBook(file);
    const count=text.split(/\r?\n/).filter(line=>line.split('\t').some(v=>v.trim())).length;
    if(!count)throw Error('Tab Harga masih kosong. Isi SKU, QC, HARGA_EVENT dan LAYAK_JUAL dahulu.');
    set(old=>({...old,text:[old.text,text].filter(Boolean).join('\n')}));
    setImportInfo({name:file.name,state:'read',count});
   }catch(e){setImportInfo({name:file.name,state:'error',message:e instanceof Error?e.message:'File tidak bisa dibaca. Gunakan template XLSX terbaru.'});}
  });
 }
 useEffect(()=>{if(approval||!visible)setImportOpen(false)},[approval,visible]);
 useEffect(()=>{try{const d=JSON.parse(sessionStorage.getItem(cache)||'null');if(d&&Date.now()-d.time<43200000)set(d.form)}catch{warn('Draf tidak terbaca')}init(true)},[cache]);
 useEffect(()=>{if(ready)try{sessionStorage.setItem(cache,JSON.stringify({time:Date.now(),form}))}catch{warn('Draf lokal gagal disimpan')}},[ready,cache,form]);
 const parsed=useMemo(()=>validate(form.text.split(/\r?\n/).map(s=>s.split('\t')),catalog),[form.text,catalog]);
 async function rpc(op:string,fields:object={}){
  const {data,error}=await db.rpc('wms_event_p0',{op,p:{store,actor,...fields}});
  if(error)throw Error('Periksa akses, jadwal bentrok, QC, status pengajuan atau harga master terbaru.');
  return data;
 }
 async function run(job:()=>Promise<void>){
  if(gate.current)return;refreshTicket.current++;gate.current=true;lock(true);say('');
  try{await job()}catch(e){say(e instanceof Error?e.message:'Gagal memproses')}finally{gate.current=false;lock(false)}
 }
 const [now,tick]=useState(0);
 const clock=useRef({time:0,base:0});
 async function refresh(quiet=false){
  const ticket=++refreshTicket.current,before=performance.now();
  try{
   const [batches,res]=await Promise.all([rpc('list') as Promise<Batch[]>,fetch(location.pathname+"?wib="+crypto.randomUUID(),{cache:"no-store",mode:"same-origin"})]);
   void res.body?.cancel();
   if(quiet&&(ticket!==refreshTicket.current||gate.current))return;
   const time=Date.parse(res.headers.get("date")||"")+Number(res.headers.get("age")||0)*1000;
   const valid=res.ok&&Number.isFinite(time)&&performance.now()-before<15000;
   clock.current={time:valid?time:0,base:performance.now()};tick(clock.current.time);
   update(batches);
   show(prev=>{const b=batches.find(x=>x.id===prev?.batch.id);return prev&&b?{...prev,batch:b}:null});
   // On reload, restore only the saved authorized batch, or the single approved Event.
   if((approval||dedicated)&&!autoOpened.current){
    let saved='';try{saved=sessionStorage.getItem(selectionKey)||''}catch{}
    const approved=batches.filter(b=>b.state==='approved');
    const requested=dedicated?new URLSearchParams(window.location.search).get("event"):null;
    const next=requested?batches.find(b=>b.id===requested):batches.find(b=>b.id===saved)||(approved.length===1?approved[0]:batches.length===1?batches[0]:undefined);
    if(requested&&!next){say("Event tujuan tidak tersedia. Pilih Event yang tepat dari daftar.");autoOpened.current=true;}
    if(next)await openBatch(next);
   }
  }catch(err){if(quiet)return;clock.current.time=0;tick(0);update([]);show(null);autoOpened.current=false;throw err}
 }
 useEffect(()=>{
  if(!visible)return;
  let refreshing=false;const sync=()=>{if(document.hidden||gate.current||refreshing)return;if(dedicated&&!approval&&autoOpened.current){refreshing=true;void refresh(true).finally(()=>{refreshing=false});}else void run(refresh)};
  sync();const timer=setInterval(sync,60000);
  const pulse=setInterval(()=>{const {time,base}=clock.current,elapsed=performance.now()-base;tick(time&&elapsed<75000?time+elapsed:0)},1000);
  document.addEventListener("visibilitychange",sync);
  return ()=>{clearInterval(timer);clearInterval(pulse);document.removeEventListener("visibilitychange",sync)}
 },[visible,approval,actor,store]);
 const summary=useMemo(()=>{
   const prices=parsed.rows.map(x=>x.price);
   return {sku:new Set(parsed.rows.map(x=>x.id)).size,normal:parsed.rows.filter(x=>x.qc==="NORMAL").length,
     range:prices.length?money(Math.min(...prices))+" – "+money(Math.max(...prices)):"—"};
 },[parsed]);
 async function submit(){
  if(parsed.errors.length||!form.name.trim()||!form.starts||form.ends<=form.starts)return say('Periksa data dan periode.');
  await rpc('submit',{name:form.name.trim(),starts:form.starts,ends:form.ends,lines:parsed.rows});
  set({name:'',starts:'',ends:'',text:''});setImportInfo(null);setCreateOpen(false);show(null);say('Daftar terkirim untuk persetujuan.');await refresh()
 }
 const draft=(k:'name'|'starts'|'ends',label:string)=><label>{label}<input className={input} maxLength={80} type={k==='name'?'text':'datetime-local'} value={form[k]} onChange={e=>set({...form,[k]:e.target.value})}/></label>;
 return <section className="mb-4">
 {dedicated&&!approval&&list.length>0&&<div className="ceCreateBar"><div><b>{form.name||form.text?"Draf harga baru":"Harga event yang sudah ada"}</b><p>{form.name||form.text?"Lanjutkan draf tanpa membuka ulang harga lama.":"Gunakan Tambah SKU Event pada event yang dipilih."}</p></div><button type="button" className={secondary} onClick={()=>setCreateOpen(v=>!v)}><Plus size={16} className="inline mr-1"/>{createOpen?"Tutup form":form.name||form.text?"Lanjutkan draf":"Buat Event Baru"}</button></div>}
 <div hidden={approval||(dedicated&&list.length>0&&!createOpen)}><div className="eventGrid grid gap-4 lg:grid-cols-[minmax(0,7fr)_minmax(0,3fr)] items-start">
 <div className="rounded-xl bg-white p-4 min-w-0">
 <h2 className="font-bold">Siapkan Harga Event</h2>
 <fieldset disabled={busy||!ready} className="space-y-3 mt-3">
 <p className="text-sm">Masukkan harga akhir per SKU dan kondisi barang. Penjualan belum aktif hingga Event diaktifkan.</p>
 {draft('name','Nama event')}<div className="grid gap-3 sm:grid-cols-2">{draft('starts','Tanggal & jam mulai (WIB)')}{draft('ends','Tanggal & jam berakhir (WIB)')}</div>
 <ManualEventSku catalog={catalog} existing={parsed.rows} onAdd={row=>set(old=>({...old,text:[old.text,row].filter(Boolean).join('\n')}))}/>
 <div className="flex flex-wrap gap-2 items-center">
 <ClearanceCandidates visible={visible&&!approval} financial={boss}/>
 <button type="button" className={secondary} onClick={()=>run(template)}><Download size={16} className="inline mr-2"/>Unduh Template Excel</button>
 <button type="button" className={secondary} onClick={()=>setImportOpen(true)}><Upload size={16} className="inline mr-2"/>Impor Excel</button>
 </div>
 <p className="text-sm text-slate-600">Unduh dan baca tab Panduan Pengisian. Isi tab Harga, simpan sebagai XLSX, lalu impor. Jangan ubah header.</p>
 <div hidden={!importOpen} className="fixed inset-0 z-50 bg-slate-900/50 p-4 overflow-auto"><section role="dialog" aria-label="Import harga event" className="mx-auto mt-16 max-w-xl rounded-xl bg-white p-5 space-y-3"><div className="flex justify-between"><b>Import harga event</b><button aria-label="Tutup" onClick={()=>setImportOpen(false)}><X size={20}/></button></div><button className={secondary} onClick={()=>run(template)}><Download size={16} className="inline mr-2"/>Unduh template Excel</button>
 <div className="flex flex-wrap gap-2 items-center"><button type="button" className={secondary} disabled={busy} onClick={()=>fileInput.current?.click()}><Upload size={16} className="inline mr-2"/>Pilih file Excel</button><input ref={fileInput} className="sr-only" aria-label="Pilih file XLSX" type="file" accept=".xlsx" onChange={e=>{const file=e.target.files?.[0];e.target.value='';if(file)importWorkbook(file)}}/><span className="text-sm text-slate-600 break-all">{importInfo?.name||'Belum ada file dipilih'}</span></div>
 {importInfo&&<div role={importInfo.state==='error'||(importInfo.state==='read'&&parsed.errors.length)?'alert':'status'} className={'rounded-lg border p-3 text-sm break-words '+(importInfo.state==='error'||(importInfo.state==='read'&&parsed.errors.length)?'bg-red-50 text-red-900 border-red-200':importInfo.state==='reading'?'bg-slate-50 text-slate-700 border-slate-200':'bg-emerald-50 text-emerald-900 border-emerald-200')}>
 {importInfo.state==='reading'?<b>Sedang membaca Excel…</b>:importInfo.state==='error'?<><b>Gagal membaca file</b><p>{importInfo.message}</p><small>Daftar sebelumnya tidak diubah.</small></>:<><b>{parsed.errors.length?'File terbaca; perlu perbaikan data':'Berhasil impor Excel'}</b><p>{importInfo.count} baris dimuat · {parsed.rows.length} harga valid{parsed.errors.length?' · '+parsed.errors.length+' masalah':''}.</p>{parsed.errors.length>0&&<small>Perbaiki daftar di bawah atau kosongkan untuk mengimpor ulang.</small>}</>}
 </div>}

 <p className="text-sm">File baru berisi tab Panduan Pengisian dan Harga. Hanya tab Harga yang dibaca. Tempel 4 kolom dari Excel tanpa header. NORMAL khusus slow moving. Untuk DEFECT, isi YA hanya setelah barang diperiksa dan layak jual.</p>
 <textarea className={input+' font-mono text-sm'} aria-label="Daftar harga" rows={5} placeholder="SKU    QC    HARGA_EVENT    LAYAK_JUAL" value={form.text} onChange={e=>{set({...form,text:e.target.value});if(importInfo?.state==='error')setImportInfo(null)}}/>
 {form.text&&parsed.errors.length>0&&<p role="alert" className="text-red-800">{parsed.errors.length} masalah · {parsed.errors.slice(0,5).join(' / ')}</p>}
 <div className="flex flex-wrap items-center gap-2"><button type="button" className={primary} disabled={busy||parsed.errors.length>0||!parsed.rows.length} onClick={()=>{if(!parsed.errors.length&&parsed.rows.length)setImportOpen(false)}}>Validasi &amp; tutup</button>{form.text&&<button type="button" className={secondary} disabled={busy} onClick={()=>{if(confirm('Kosongkan seluruh daftar harga dalam draf ini?')){set(old=>({...old,text:''}));setImportInfo(null);}}}>Kosongkan daftar</button>}</div></section></div>
 <Preview rows={parsed.rows}/>
 <button disabled={!parsed.rows.length||!!parsed.errors.length||!form.name.trim()||!form.starts||form.ends<=form.starts} className={primary} onClick={()=>run(submit)}>Ajukan {parsed.rows.length} harga</button>
 </fieldset></div>
 <aside className="bg-white rounded-xl p-4 lg:sticky lg:top-4">
 <h2 className="font-bold"><Calculator size={18} className="inline mr-2"/>Ringkasan Event</h2>
 <p className="text-sm my-2">Draf · {form.name||"Tanpa nama"}</p>
 <strong className="text-2xl">{summary.sku} SKU</strong> · {parsed.rows.length} harga
 <p className="my-2"><span className="text-emerald-700">NORMAL {summary.normal}</span> · <span className="text-amber-700">DEFECT {parsed.rows.length-summary.normal}</span></p>
 <small>Harga akhir per unit</small><p className="font-bold">{summary.range}</p>
 {form.starts&&<p className="text-sm my-2">{form.starts.replace("T"," ")} – {form.ends.replace("T"," ")||"…"} WIB</p>}
 {form.text&&parsed.errors.length>0&&<p role="alert">{parsed.errors[0]}</p>}
 <small>Tanpa promo tambahan · Aktivasi terpisah</small>
 </aside></div></div>
 <fieldset className="rounded-xl bg-white p-4 mt-3 min-w-0 space-y-2" disabled={busy}>
 <div className="ceEventSelect"><div><b><CalendarDays size={18} className="inline mr-2"/>Pilih Event</b><p className="text-sm text-slate-500">Jadwal harga berbeda dengan status penjualan Event.</p></div><div className="ceEventSelectControls"><select aria-label="Pilih Event" value={view?.batch.id??""} onChange={e=>{const b=list.find(x=>x.id===e.target.value);if(b)void run(async()=>{await openBatch(b)})}}><option value="">Pilih event</option>{list.map(b=><option key={b.id} value={b.id}>{b.name} · {b.size} harga · {phase(b,now)}</option>)}</select><button className={secondary} onClick={()=>run(refresh)}><WmsActionIcon name="refresh"/>Muat ulang</button></div></div>
 {!list.length&&<p>Belum ada Event. <button type="button" className={secondary} onClick={()=>{setCreateOpen(true);onPrices?.()}}>Buat Event Baru</button></p>}
 {view&&<div className="space-y-3">
 {view.batch.state==='approved'&&<div ref={approvedPanel} className="ceEventHero scroll-mt-24 flex flex-wrap items-center justify-between gap-3">
  <div className="min-w-0"><div className="flex items-center gap-2 font-semibold text-teal-100"><CheckCircle2 size={20}/> Harga disetujui</div><h2 className="mt-1 text-xl font-bold">{view.batch.name}</h2>
   <p className="text-sm"><CalendarDays size={15} className="inline mr-1"/>{view.batch.starts} – {view.batch.ends} WIB</p></div>
  <div className="text-right"><b className="text-2xl">{view.lines.length}</b><p className="text-sm">harga disetujui · {view.lines.filter(x=>x.qc==='NORMAL').length} Normal · {view.lines.filter(x=>x.qc==='DEFECT').length} Defect</p></div>
 </div>}
 {['approved','inactive'].includes(view.batch.state)&&boss&&<div hidden={dedicated&&!approval}><EventAdmin key={view.batch.id+':'+revision} store={store} id={view.batch.id} name={view.batch.name} schedule={phase(view.batch,now)} starts={view.batch.starts} ends={view.batch.ends} onPrices={onPrices}/></div>}
 {view.batch.state==='approved'&&boss&&<div hidden={dedicated&&approval}><EventManage key={'manage:'+view.batch.id} id={view.batch.id} store={store} owner={owner} boss={boss} actor={actor} catalog={catalog} lines={view.lines} visible={visible&&(!dedicated||!approval)} onApproved={async()=>{const b=view.batch;await refresh();const lines=await rpc('detail',{id:b.id});show(s=>s?.batch.id===b.id?{batch:s.batch,lines}:s);bump(x=>x+1);}} onSaved={async()=>{const b=view.batch;const lines=await rpc('detail',{id:b.id});show(s=>s?.batch.id===b.id?{batch:s.batch,lines}:s);bump(x=>x+1);}}/></div>}
 {view.batch.state==='approved'?<>{approval&&boss?<button className={secondary} type="button" onClick={()=>onPrices?.()}><ChevronRight size={17} className="inline mr-1"/>Lihat daftar harga ({view.lines.length})</button>:<><div className="cePriceListHead"><div><h2 className="font-bold">Harga &amp; SKU Event</h2><p>Harga akhir per unit, bukan nilai diskon.</p></div><button type="button" className={secondary} onClick={()=>run(async()=>{const Excel=await import('exceljs'),b=new Excel.Workbook(),sh=b.addWorksheet('Harga');sh.addRow(['SKU','QC','HARGA_EVENT','LAYAK_JUAL']);sh.getColumn(1).numFmt='@';for(const l of view.lines)sh.addRow([l.sku,l.qc,l.price,l.eligible?'YA':'TIDAK']);exportPosFile(new Blob([await b.xlsx.writeBuffer() as ArrayBuffer]),'Daftar_Harga_Event.xlsx')})}><Download size={17} className="inline mr-1"/>Unduh daftar harga</button></div><Preview key={view.batch.id} rows={view.lines} status="Disetujui" searchable catalog={catalog}/></>}</>:<><b>{view.batch.name} · {view.batch.starts} – {view.batch.ends} WIB</b><Preview key={view.batch.id} rows={view.lines} status={phase(view.batch,now)}/></>}
 {!approval&&boss&&view.batch.state==='submitted'&&<button className={primary} type="button" onClick={()=>onOverview?.()}>Buka persetujuan harga</button>}
 {approval&&boss&&view.batch.state==='submitted'&&(!view.batch.mine||owner)&&(view.batch.mine?['approve']:['approve','reject']).map(op=><button className={op==='approve'?primary:secondary} key={op} onClick={()=>run(async()=>{if(!confirm((op==='approve'?'Setujui':'Tolak')+' seluruh '+view.lines.length+' harga '+view.batch.name+' termasuk kondisi yang ditandai layak jual?'))return;await rpc(op,{id:view.batch.id});if(op==='approve')afterApproval.current=true;if(op==='reject'){show(null);autoOpened.current=true}await refresh();say(op==='approve'?'Harga disetujui. Lanjutkan persiapan Event di atas.':'Pengajuan ditolak.')})}>{op==='approve'?'Setujui semua':'Tolak semua'}</button>)}
 {approval&&boss&&view.batch.state==='submitted'&&view.batch.mine&&<p className="text-sm text-slate-600 mt-2">{owner?'Anda dapat menyetujui sebagai Owner. Persetujuan dicatat atas nama Anda.':'Perlu persetujuan Owner/Admin lain.'}</p>}


 {view.batch.state==='approved'&&boss&&approval&&<details className="rounded-lg border p-3"><summary className="font-semibold">Pengaturan lainnya</summary><button className={secondary} onClick={()=>run(async()=>{if(confirm('Nonaktifkan daftar ini?')){await rpc('stop',{id:view.batch.id});show(null);await refresh()}})}>Nonaktifkan</button></details>}</div>}
 </fieldset><p role="status">{msg} {issue}</p></section>
}
