"use client";
import {skuCodeContains} from "@/utils/sku-search";

import {exportPosFile} from "../pos/exportFile";
import {useState,useMemo,useEffect,useRef} from "react";
import {ListFilter,Download,X,RefreshCw,Tag,ListChecks} from "lucide-react";
import {createClient} from "@/utils/supabase/client";
import {money} from "./pricing";
import {rankRows,coverLabel,hppValue,hppSummary,sortCandidates,type Candidate,type Result,type Ranked,type Group,type CandidateSort} from "./candidate-ranking";
import {WmsSearchField} from "@/components/wms/SearchControls";

const btn="rounded-lg border px-3 py-2 disabled:opacity-50";
const k=(r:Candidate)=>r.id+"|"+r.qc;
const brandAlias=(brand:string|null|undefined)=>{const value=brand?.trim()??"";return ["prima hijab outfit","primahijab outfit"].includes(value.toLocaleLowerCase("id-ID").replace(/\s+/g," "))?"Primahijab Outfit":value};
const brandKey=(brand:string|null|undefined)=>{const value=brandAlias(brand);return value?"brand:"+value.toLocaleLowerCase("id-ID"):"unassigned"};
const brandLabel=(brand:string|null|undefined)=>brandAlias(brand)||"Brand belum diisi";
const val=(n:number|null)=>n==null?"—":String(n);
const hppMoney=(n:number)=>"Rp"+n.toLocaleString("id-ID",{minimumFractionDigits:0,maximumFractionDigits:2});
function summaryText(rows:Candidate[]){
 const z=hppSummary(rows);
 return (z.value==null?"HPP belum tersedia":(z.missingQty?"HPP diketahui ":"Nilai HPP ")+hppMoney(z.value))+(z.missingQty?" · "+z.missingQty+" pcs tanpa HPP":"");
}
function validate(raw:unknown):Result{
 const x=raw as Result;
 if(!x||x.warehouse!=="UTAMA"||!x.as_of||!x.coverage||!Array.isArray(x.rows)||x.rows.length>12000)throw Error("Data kandidat tidak lengkap.");
 const seen=new Set<string>();for(const r of x.rows){
  if(!r.id||!r.sku||!["NORMAL","DEFECT"].includes(r.qc)||!Number.isSafeInteger(r.qty)||r.qty<1||!Number.isSafeInteger(r.master)||r.master<2||!Array.isArray(r.racks)||r.racks.some(l=>!l.rack||!Number.isSafeInteger(l.qty)||l.qty<=0)||r.racks.reduce((a,l)=>a+l.qty,0)!==r.qty||seen.has(k(r)))throw Error("Data kandidat tidak valid.");
  seen.add(k(r));
 }return x;
}
async function workbook(rows:Ranked[],x:Result,financial:boolean,scope:"Pilihan"|"DEFECT"|"NORMAL",brandScope:string){
 const Excel=await import("exceljs"),book=new Excel.Workbook();
 const plan=book.addWorksheet("Panduan Pengisian"),price=book.addWorksheet("Harga");
 plan.addRows([
  ["HI.PRIMA · KANDIDAT CLEARANCE · GUDANG UTAMA"],
  ["Snapshot",new Date(x.as_of).toLocaleString("id-ID",{timeZone:"Asia/Jakarta"})+" WIB · "+rows.length+" SKU × QC · "+(scope==="Pilihan"?"Pilihan":"Semua "+scope)+" · "+brandScope+(financial?" · "+summaryText(rows):"")],
  ["Petunjuk","Isi QTY_EVENT dan hasil pemeriksaan fisik di tab ini; harga akhir dan LAYAK_JUAL di tab Harga. Hapus baris Harga untuk SKU/QC yang tidak dipilih atau tidak layak. Hanya tab Harga dibaca saat impor; belum ada transfer."],
  ["Sumber","Penjualan iSeller yang terpetakan, sampai "+x.coverage.end+". Hari tercakup 30/60/90: "+x.coverage.days30+"/"+x.coverage.days60+"/"+x.coverage.days90+". Jika histori terbaru lebih dari 7 hari, rekomendasi berdasarkan permintaan ditahan. Skor potensi bukan jaminan penjualan. Tidak mencakup penjualan POS WMS setelah WMS mulai beroperasi; tanggal master bukan umur lot FIFO."],
  ["DEFECT","DEFECT utama: minimal "+x.fast_threshold+" unit terjual 30 hari dan defect ≥5. NORMAL utama: saldo ≥5, 0 jual 60 hari atau stok cukup ≥3 bulan; cadangan 1,5–<3 bulan. Produk baru/histori kurang harus ditinjau. Isi YA hanya setelah cek fisik. REJECT tidak disertakan."],
  ["SKU","QC","Prioritas","STOK_UTAMA","QTY_EVENT","HASIL_CEK_QC","Rak & saldo","Produk","Warna","Size","Harga normal","HPP (jika berwenang)","Jual 30h","Jual 60h","Jual 90h","Masuk pertama (master)","Masuk terakhir (master)","Max stock","Alasan","Potensi DEFECT (pcs) / Stok NORMAL cukup","Nilai HPP saldo (jika berwenang)","Brand"]
 ]);
 plan.mergeCells("A1:F1");for(const n of [3,4,5])plan.mergeCells(n,2,n,7);
 // A title already spans all columns: avoid merging overlapping regions.
 plan.getRow(3).height=48;plan.getRow(4).height=40;plan.getRow(5).height=34;
 const widths=[26,14,13,16,16,24,38,32,18,12,18,18,14,14,14,23,23,15,60,30,25,26];
 plan.columns=widths.map(width=>({width}));plan.getColumn(1).numFmt="@";
 for(const r of rows)plan.addRow([r.sku,r.qc,r.rankLabel,r.qty,null,null,r.racks.map(i=>i.rack+" ("+i.qty+")").join(", "),r.name,r.color,r.size,r.master,financial?r.hpp:null,r.sold30,r.sold60,r.sold90,r.first_in,r.last_in,r.max_stock,r.rankReason,coverLabel(r),financial?hppValue(r):null,brandLabel(r.brand)]);
 price.addRow(["SKU","QC","HARGA_EVENT","LAYAK_JUAL"]);price.columns=[{width:28},{width:18},{width:20},{width:20}];price.getColumn(1).numFmt="@";price.views=[{state:"frozen",ySplit:1}];
 for(const r of rows)price.addRow([r.sku,r.qc,null,null]);
 for(const [sh,n,end] of [[plan,6,22],[price,1,4]] as const){const row=sh.getRow(n);row.height=27;for(let i=1;i<=end;i++){const c=row.getCell(i);c.fill={type:"pattern",pattern:"solid",fgColor:{argb:"FFEAF2EE"}};c.font={bold:true,color:{argb:"FF263B37"}};c.alignment={vertical:"middle",wrapText:true};c.border={bottom:{style:"thin",color:{argb:"FFB9CCC3"}}};}}
 plan.mergeCells("B2:G2");plan.getRow(2).height=27;for(const n of [2,3,4,5])plan.getCell("B"+n).alignment={vertical:"middle",wrapText:true};
 plan.views=[{state:"frozen",ySplit:6}];
 const data=await book.xlsx.writeBuffer();exportPosFile(new Blob([data as ArrayBuffer]),scope==="Pilihan"?"Kandidat_Clearance.xlsx":"Kandidat_Clearance_Semua_"+scope+".xlsx");
}
export default function ClearanceCandidates({visible,financial}:{visible:boolean;financial:boolean}){
 const db=useMemo(()=>createClient(),[]),[open,setOpen]=useState(false),[data,setData]=useState<Result|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState(""),[qc,setQC]=useState<"DEFECT"|"NORMAL">("DEFECT"),[group,setGroup]=useState<Group|"all">("main"),[brand,setBrand]=useState("all"),[sort,setSort]=useState<CandidateSort>("recommendation"),[q,setQ]=useState(""),[page,setPage]=useState(0),[details,setDetails]=useState(false),[selected,setSelected]=useState<Set<string>>(new Set());
 const serial=useRef(0),exporting=useRef(false);
 useEffect(()=>{if(!visible){serial.current++;setOpen(false);setBusy(false);setData(null);setSelected(new Set());}},[visible]);
 async function load(){const id=++serial.current;setBusy(true);setError("");setData(null);setSelected(new Set());setPage(0);
  try{const res=await db.rpc("wms_clearance_candidates_brand_v1");if(res.error)throw Error("Gagal membaca kandidat. Periksa akses event atau coba lagi.");const x=validate(res.data);if(id===serial.current){setData(x);setBrand(old=>old==="all"||x.rows.some(r=>brandKey(r.brand)===old)?old:"all");}}
  catch(e){if(id===serial.current)setError(e instanceof Error?e.message:"Gagal membaca kandidat.");}
  finally{if(id===serial.current)setBusy(false);}
 }
 function close(){serial.current++;setOpen(false);setData(null);setBusy(false);setSelected(new Set());}
 function tab(v:"DEFECT"|"NORMAL"){setQC(v);setGroup("main");setQ("");setPage(0);}
 const rows=useMemo(()=>data?rankRows(data):[],[data]);
 const brands=useMemo(()=>Array.from(new Map(rows.map(r=>[brandKey(r.brand),brandLabel(r.brand)])).entries()).sort((a,b)=>a[1].localeCompare(b[1],"id-ID")),[rows]);
 const brandScope=brand==="all"?"Semua brand":brands.find(b=>b[0]===brand)?.[1]??"Brand belum diisi";
 const brandRows=rows.filter(r=>brand==="all"||brandKey(r.brand)===brand);
 const scoped=brandRows.filter(r=>r.qc===qc);
 function changeBrand(next:string){if(next===brand)return;if(selected.size&&!confirm("Ganti brand dan kosongkan pilihan sebelumnya?"))return;setBrand(next);setSelected(new Set());setPage(0);}
 const searching=scoped.filter(r=>!q.trim()||(skuCodeContains(r.sku,q)||[r.sku,r.name,r.color,r.size].some(s=>(s??"").toLowerCase().includes(q.trim().toLowerCase()))));
 const filtered=sortCandidates(searching.filter(r=>group==="all"||r.group===group),sort==="hpp"&&!financial?"recommendation":sort);
 const picked=brandRows.filter(r=>selected.has(k(r))),pages=Math.max(1,Math.ceil(filtered.length/40)),at=Math.min(page,pages-1),current=filtered.slice(at*40,at*40+40);
 async function download(scope:"Pilihan"|"DEFECT"|"NORMAL"){
  if(!data||busy||exporting.current)return;
  const list=scope==="Pilihan"?picked:sortCandidates(scoped,sort==="hpp"&&!financial?"recommendation":sort);
  if(!list.length)return;
  const id=serial.current;
  exporting.current=true;setBusy(true);setError("");
  try{await workbook(list,data,financial,scope,brandScope);}
  catch{if(id===serial.current)setError("Gagal membuat Excel. Coba lagi.");}
  finally{exporting.current=false;if(id===serial.current)setBusy(false);}
 }
 function toggle(r:Candidate){setSelected(old=>{const next=new Set(old);next.has(k(r))?next.delete(k(r)):next.add(k(r));return next;});}
 const cards: {key:Group;title:string;sub:string}[]=[
  {key:"main",title:"Rekomendasi Utama",sub:qc==="DEFECT"?"Fast moving + defect ≥5 pcs":"Stok ≥5; 0 jual 60 hari / cukup ≥3 bulan"},
  {key:"reserve",title:"Cadangan",sub:qc==="DEFECT"?"Demand atau stok signifikan":"Stok cukup 1,5–<3 bulan / 0 jual 30 hari"},
  {key:"review",title:qc==="DEFECT"?"Prioritas akhir":"Perlu Review",sub:qc==="DEFECT"?"Stok sedikit / demand rendah":"Produk baru, data kurang, atau stok relatif cepat"}];
 const label=qc==="DEFECT"?"Potensi unit":"Stok cukup";
 const mini=(r:Ranked)=><><strong className="block text-base break-words">{r.sku}</strong><small className="block text-slate-600 break-words">{r.name} · {r.color??""} {r.size??""}</small><small className="block text-slate-600">{brandLabel(r.brand)}</small></>;
 const sale=(r:Ranked)=><><strong>{val(r.sold30)}</strong>{details&&<small className="block text-slate-600">60h {val(r.sold60)} · 90h {val(r.sold90)}</small>}</>;
 const stock=(r:Ranked)=><><strong>{r.qty} pcs</strong><small className="block text-slate-600 break-words">{r.racks.map(i=>i.rack+" ("+i.qty+")").join(", ")}</small></>;
 const priceInfo=(r:Ranked)=><><small className="block text-slate-600">Harga {money(r.master)}</small>{financial&&<><strong className="block text-emerald-800">{hppValue(r)==null?"HPP belum ada":hppMoney(hppValue(r)!)}</strong><small className="block text-slate-600" style={{whiteSpace:"normal",overflowWrap:"anywhere"}}>{hppValue(r)!=null?"Nilai HPP saldo":r.qty+" pcs belum bernilai HPP"}</small>{hppValue(r)!=null&&<small className="block text-slate-600" style={{whiteSpace:"normal",overflowWrap:"anywhere"}}>HPP/pcs {hppMoney(r.hpp!)}</small>}</>}</>;
 const check=(r:Ranked)=><input type="checkbox" className="h-5 w-5 accent-emerald-700" aria-label={"Pilih "+r.sku+" "+r.qc} checked={selected.has(k(r))} onChange={()=>toggle(r)}/>;
 return <>
 <button type="button" className={btn} onClick={()=>{tab("DEFECT");setBrand("all");setSort("recommendation");setDetails(false);setOpen(true);void load();}}><ListFilter size={16} className="inline mr-2"/>Kandidat Clearance</button>
 {open&&<div className="fixed inset-0 z-[60] bg-slate-900/50 p-2 sm:p-4 overflow-auto"><section role="dialog" aria-modal="true" aria-label="Kandidat Clearance" className="mx-auto my-3 w-full max-w-7xl rounded-xl bg-white p-3 sm:p-5 space-y-4 min-w-0">
 <div className="flex justify-between gap-3 items-start"><div><h2 className="text-xl font-bold">Rekomendasi Clearance</h2><p className="text-sm text-slate-600">Gudang Utama · Pilih produk untuk diperiksa tim. Tidak mengubah stok atau harga.</p></div><button type="button" className={btn} aria-label="Tutup kandidat" onClick={()=>{if(!selected.size||confirm("Tutup dan kosongkan pilihan kandidat?"))close()}}><X size={20}/></button></div>
 {busy&&<p role="status">Memproses kandidat…</p>}{error&&<p role="alert" className="text-red-800">{error}</p>}
 {!data&&!busy&&<button type="button" className={btn} onClick={()=>void load()}>Coba lagi</button>}
 {data&&<>
 <div className="flex items-center gap-3 flex-wrap rounded-xl border border-teal-200 bg-teal-50/40 px-3 py-2"><Tag size={18} className="text-teal-700"/><label className="flex items-center gap-3 flex-wrap min-w-0"><span className="font-semibold text-sm">Brand</span><select aria-label="Filter brand kandidat" className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm min-w-[180px]" value={brand} onChange={e=>changeBrand(e.target.value)}><option value="all">Semua brand</option>{brands.map(([key,label])=><option key={key} value={key}>{label}</option>)}</select></label><span className="text-xs text-slate-600">{brandRows.length} SKU × QC · {brandRows.reduce((a,r)=>a+r.qty,0)} pcs · Ringkasan mengikuti brand</span>{brand!=="all"&&<button type="button" className="text-sm text-teal-800 underline ml-auto" onClick={()=>changeBrand("all")}>Reset brand</button>}</div>
 <div className="grid grid-cols-1 sm:grid-cols-2 gap-2" role="group" aria-label="Kondisi stok">
 {(["DEFECT","NORMAL"] as const).map(v=><button type="button" key={v} aria-pressed={qc===v} className={"rounded-lg border text-left p-3 "+(qc===v?"bg-emerald-50 border-emerald-700":"bg-white border-slate-200")} onClick={()=>tab(v)}><strong>{v==="DEFECT"?"DEFECT · Cepat Laku":"NORMAL · Slow Moving"}</strong><small className="block text-slate-600">{v==="DEFECT"?"Prioritaskan demand dan saldo DEFECT":"Prioritaskan stok berlebih dan penjualan rendah"}</small>{financial&&<b className="block mt-1 text-sm text-emerald-800">{summaryText(brandRows.filter(r=>r.qc===v))}</b>}</button>)}
 </div>
 <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
 {cards.map(c=>{const n=scoped.filter(r=>r.group===c.key);return <button type="button" key={c.key} aria-pressed={group===c.key} className={"rounded-lg border p-3 text-left "+(group===c.key?"bg-emerald-50 border-emerald-700":"bg-white border-slate-200")} onClick={()=>{setGroup(c.key);setPage(0)}}><span className="font-semibold text-sm">{c.title}</span><strong className="text-2xl block">{n.length} SKU</strong><small className="text-slate-600 block">{n.reduce((sum,r)=>sum+r.qty,0)} pcs · {c.sub}</small>{financial&&<b className="block mt-1 text-sm text-emerald-800">{summaryText(n)}</b>}</button>})}
 </div>
 <div className="rounded-lg bg-slate-50 border border-slate-200 p-3 text-sm text-slate-800"><strong>Cara menentukan rekomendasi</strong><p className="mt-1">{qc==="DEFECT"?<>Utama: fast moving (≥{data.fast_threshold} unit tercatat 30 hari) dan DEFECT ≥5 pcs. Skor potensi = MIN(saldo DEFECT, penjualan 30 hari); bukan prediksi. Semua DEFECT tetap wajib cek fisik.</>:<>Utama: stok ≥5 dan 0 penjualan tercatat 60 hari atau perkiraan stok cukup ≥3 bulan. Stok cukup = saldo NORMAL ÷ penjualan 30 hari (bukan umur stok). Produk baru atau histori kurang perlu review.</>}</p><small className="text-slate-600 block mt-1">iSeller sampai {data.coverage.end} · cakupan {data.coverage.days30}/30, {data.coverage.days60}/60, {data.coverage.days90}/90 hari{!data.coverage.fresh?" · histori terlalu lama":""} · angka kosong bukan nol. Tidak termasuk penjualan POS WMS setelah WMS mulai beroperasi. REJECT dilewati {data.excluded_reject} pcs; lainnya ditahan {data.excluded_other} pcs.</small>{financial&&<small className="block mt-1 text-slate-600">Nilai HPP = saldo kandidat × HPP master, bukan qty final atau omzet. Nilai yang belum tersedia tidak dianggap nol.</small>}</div>
 <div className="flex flex-wrap gap-2 items-center">
 <WmsSearchField aria-label="Cari kandidat" placeholder="Cari SKU atau produk" className="rounded-lg border p-2 w-full sm:flex-1 min-w-0" value={q} onChange={e=>{setQ(e.target.value);setPage(0)}} onClear={()=>{setQ("");setPage(0)}}/>
 <select aria-label="Urutkan kandidat" value={sort==="hpp"&&!financial?"recommendation":sort} onChange={e=>{setSort(e.target.value as CandidateSort);setPage(0)}} className="rounded-lg border p-2 min-w-0"><option value="recommendation">Urut: Rekomendasi</option><option value="qty">Qty terbanyak</option>{financial&&<option value="hpp">Total HPP terbesar</option>}</select>
 <button type="button" aria-pressed={group==="all"} className={btn+(group==="all"?" bg-emerald-50":"")} onClick={()=>{setGroup("all");setPage(0)}}>Semua prioritas</button>
 <button type="button" className="rounded-lg bg-emerald-800 text-white px-4 py-2 disabled:opacity-50" disabled={!filtered.length||busy} title="Pilih semua hasil pada brand, kondisi, prioritas dan pencarian saat ini, termasuk halaman berikutnya" onClick={()=>setSelected(old=>new Set([...old,...filtered.map(k)]))}><ListChecks size={16} className="inline mr-1" aria-hidden="true"/>Pilih {filtered.length} {group==="main"?"rekomendasi utama":group==="reserve"?"cadangan":group==="review"?(qc==="DEFECT"?"prioritas akhir":"perlu review"):"kandidat"}</button>
 <button type="button" className={btn} disabled={busy} onClick={()=>{if(!selected.size||confirm("Muat ulang akan mengosongkan pilihan. Lanjut?"))void load()}} aria-label="Muat ulang kandidat"><RefreshCw size={16} className="inline"/> Muat ulang</button>
 </div>
 <div className="hidden md:block overflow-auto max-h-[48vh] rounded-lg border border-slate-200"><table className="w-full table-fixed text-left text-sm"><colgroup><col style={{width:"5%"}}/><col style={{width:"24%"}}/><col style={{width:"12%"}}/><col style={{width:"10%"}}/><col style={{width:"12%"}}/><col style={{width:"20%"}}/><col style={{width:"17%"}}/></colgroup><thead className="sticky top-0 bg-slate-100 z-10"><tr>{["Pilih","SKU / Produk","Stok","Jual 30h",label,"Alasan",financial?"Harga / Nilai HPP":"Harga normal"].map(h=><th className="p-3 break-words" key={h}>{h}</th>)}</tr></thead><tbody>{current.map(r=><tr key={k(r)} className="border-t border-slate-200 odd:bg-white even:bg-slate-50"><td className="p-3">{check(r)}</td><td className="p-3">{mini(r)}</td><td className="p-3">{stock(r)}</td><td className="p-3">{sale(r)}</td><td className="p-3 text-emerald-800 font-bold">{coverLabel(r)}</td><td className="p-3 break-words" style={{whiteSpace:"normal",overflowWrap:"anywhere"}}><span className="inline-block rounded bg-emerald-50 px-2 py-1 font-semibold text-emerald-800 text-xs">{r.rankLabel}</span><small className="block mt-1 text-slate-600" style={{whiteSpace:"normal",overflowWrap:"anywhere"}}>{r.rankReason}</small></td><td className="p-3 font-semibold break-words" style={{whiteSpace:"normal",overflowWrap:"anywhere"}}>{financial?priceInfo(r):money(r.master)}</td></tr>)}</tbody></table></div>
 <div className="md:hidden space-y-2">{current.map(r=><div key={k(r)} className="rounded-lg border border-slate-200 p-3 space-y-2"><div className="flex gap-3 items-start">{check(r)}<div className="min-w-0 flex-1">{mini(r)}</div><strong className="text-sm whitespace-nowrap">{money(r.master)}</strong></div><div className="grid grid-cols-3 gap-2 text-sm"><div><small className="block text-slate-600">Stok</small>{stock(r)}</div><div><small className="block text-slate-600">Jual 30h</small><div>{sale(r)}</div></div><div><small className="block text-slate-600">{label}</small><strong className="block text-emerald-800">{coverLabel(r)}</strong></div></div><p className="text-sm"><b>{r.rankLabel}</b> · {r.rankReason}</p>{financial&&<div className="rounded bg-slate-50 p-2">{priceInfo(r)}</div>}</div>)}</div>
 {!current.length&&<p className="rounded-lg bg-slate-50 p-4 text-sm">Tidak ada kandidat di kelompok ini. Lihat Cadangan atau {qc==="DEFECT"?"Prioritas akhir":"Perlu Review"}; data yang kurang tidak dianggap nol.</p>}
 <div className="flex flex-wrap justify-between items-center gap-2"><div className="flex gap-2 items-center"><button className={btn} type="button" disabled={!at} onClick={()=>setPage(at-1)}>Sebelumnya</button><span className="text-sm">{at+1}/{pages} · {filtered.length} SKU</span><button className={btn} type="button" disabled={at>=pages-1} onClick={()=>setPage(at+1)}>Berikutnya</button></div><button type="button" className="text-sm underline text-emerald-800" onClick={()=>setDetails(!details)}>{details?"Sembunyikan detail 60/90 hari":"Lihat detail 60/90 hari"}</button></div>
 <div className="bg-white border-t border-slate-200 p-2 sm:p-3 flex flex-wrap items-center gap-2 justify-between"><div><strong aria-live="polite">{picked.length} SKU × QC dipilih · {picked.reduce((a,r)=>a+r.qty,0)} pcs saldo</strong><small className="block text-slate-600">NORMAL {picked.filter(r=>r.qc==="NORMAL").length} · DEFECT {picked.filter(r=>r.qc==="DEFECT").length} · qty final belum ditentukan.</small>{financial&&<b className="block text-sm text-emerald-800">{summaryText(picked)} · saldo pilihan</b>}</div>
 <div className="space-y-1">
 <div className="flex gap-2 flex-wrap">
 <button type="button" className={btn} disabled={!picked.length||busy} onClick={()=>setSelected(new Set())}>Kosongkan pilihan</button>
 <button type="button" className={btn} disabled={!picked.length||busy} onClick={()=>void download("Pilihan")}><Download size={16} className="inline mr-1"/>Unduh yang dipilih ({picked.length})</button>
 <button type="button" className="rounded-lg bg-emerald-900 text-white px-4 py-2 disabled:opacity-50" disabled={!scoped.length||busy} onClick={()=>void download(qc)}><Download size={16} className="inline mr-1"/>Unduh semua {qc} ({scoped.length})</button>
 </div>
 <small className="block text-slate-600">Unduh semua mencakup semua prioritas {qc} untuk {brandScope}, tanpa mengikuti pencarian atau centang. Kandidat tetap wajib dicek fisik.</small>
 </div></div>
 </>}</section></div>}</>;
}
