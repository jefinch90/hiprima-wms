"use client";
import {useState,useMemo,useEffect,useRef} from "react";
import {ListFilter,Download,X,RefreshCw} from "lucide-react";
import {createClient} from "@/utils/supabase/client";
import {money} from "./pricing";
type Candidate={id:string;sku:string;color:string|null;size:string|null;name:string;qc:"NORMAL"|"DEFECT";qty:number;racks:{rack:string;qty:number}[];master:number;hpp:number|null;first_in:string|null;last_in:string|null;max_stock:number|null;sold30:number|null;sold60:number|null;sold90:number|null;potential_units:number|null;priority:string;reason:string};
type Result={warehouse:"UTAMA";as_of:string;coverage:{days30:number;days60:number;days90:number;end:string;fresh:boolean;unmapped_rows:number};fast_threshold:number;excluded_reject:number;excluded_other:number;rows:Candidate[]};
const btn="rounded-lg border px-3 py-2 disabled:opacity-50";
const k=(r:Candidate)=>r.id+"|"+r.qc;
const val=(n:number|null)=>n==null?"—":String(n);
function validate(raw:unknown):Result{
 const x=raw as Result;
 if(!x||x.warehouse!=="UTAMA"||!x.as_of||!x.coverage||!Array.isArray(x.rows)||x.rows.length>12000)throw Error("Data kandidat tidak lengkap.");
 const seen=new Set<string>();for(const r of x.rows){
  if(!r.id||!r.sku||!["NORMAL","DEFECT"].includes(r.qc)||!Number.isSafeInteger(r.qty)||r.qty<1||!Number.isSafeInteger(r.master)||r.master<2||!Array.isArray(r.racks)||r.racks.some(l=>!l.rack||!Number.isSafeInteger(l.qty)||l.qty<=0)||r.racks.reduce((a,l)=>a+l.qty,0)!==r.qty||seen.has(k(r)))throw Error("Data kandidat tidak valid.");
  seen.add(k(r));
 }return x;
}
async function workbook(rows:Candidate[],x:Result){
 const Excel=await import("exceljs"),book=new Excel.Workbook();
 const plan=book.addWorksheet("Panduan Pengisian"),price=book.addWorksheet("Harga");
 plan.addRows([
  ["HI.PRIMA · KANDIDAT CLEARANCE · GUDANG UTAMA"],
  ["Snapshot",new Date(x.as_of).toLocaleString("id-ID",{timeZone:"Asia/Jakarta"})+" WIB"],
  ["Petunjuk","Isi QTY_EVENT dan hasil pemeriksaan fisik di tab ini; harga akhir dan LAYAK_JUAL di tab Harga. Hapus baris Harga untuk SKU/QC yang tidak dipilih atau tidak layak. Hanya tab Harga dibaca saat impor; belum ada transfer."],
  ["Sumber","Penjualan iSeller yang terpetakan, sampai "+x.coverage.end+". Hari tercakup 30/60/90: "+x.coverage.days30+"/"+x.coverage.days60+"/"+x.coverage.days90+". Jika histori terbaru lebih dari 7 hari, rekomendasi berdasarkan demand ditahan. Skor potensi bukan prediksi. Tidak mencakup penjualan POS WMS setelah cutover; tanggal master bukan umur lot FIFO."],
  ["DEFECT","Prioritas D1: fast moving iSeller minimal "+x.fast_threshold+" unit tercatat 30 hari dan defect ≥5. D1/D2/D3 untuk urutan pemeriksaan, bukan izin jual. Isi YA hanya setelah dinyatakan layak jual. REJECT tidak disertakan."],
  ["SKU","QC","Prioritas","STOK_UTAMA","QTY_EVENT","HASIL_CEK_QC","Rak & saldo","Produk","Warna","Size","Harga normal","HPP (jika berwenang)","Jual 30h","Jual 60h","Jual 90h","Masuk pertama (master)","Masuk terakhir (master)","Max stock","Alasan","Skor potensi (pcs)"]
 ]);
 plan.mergeCells("A1:F1");for(const n of [3,4,5])plan.mergeCells(n,2,n,7);
 // A title already spans all columns: avoid merging overlapping regions.
 plan.getRow(3).height=48;plan.getRow(4).height=40;plan.getRow(5).height=34;
 const widths=[26,14,13,16,16,24,38,32,18,12,18,18,14,14,14,23,23,15,60,23];
 plan.columns=widths.map(width=>({width}));plan.getColumn(1).numFmt="@";
 for(const r of rows)plan.addRow([r.sku,r.qc,r.priority,r.qty,null,null,r.racks.map(i=>i.rack+" ("+i.qty+")").join(", "),r.name,r.color,r.size,r.master,r.hpp,r.sold30,r.sold60,r.sold90,r.first_in,r.last_in,r.max_stock,r.reason,r.potential_units]);
 price.addRow(["SKU","QC","HARGA_EVENT","LAYAK_JUAL"]);price.columns=[{width:28},{width:18},{width:20},{width:20}];price.getColumn(1).numFmt="@";price.views=[{state:"frozen",ySplit:1}];
 for(const r of rows)price.addRow([r.sku,r.qc,null,null]);
 for(const [sh,n,end] of [[plan,6,20],[price,1,4]] as const){const row=sh.getRow(n);row.height=27;for(let i=1;i<=end;i++){const c=row.getCell(i);c.fill={type:"pattern",pattern:"solid",fgColor:{argb:"FFEAF2EE"}};c.font={bold:true,color:{argb:"FF263B37"}};c.alignment={vertical:"middle",wrapText:true};c.border={bottom:{style:"thin",color:{argb:"FFB9CCC3"}}};}}
 for(const n of [3,4,5])plan.getCell("B"+n).alignment={vertical:"middle",wrapText:true};
 plan.views=[{state:"frozen",ySplit:6}];
 const data=await book.xlsx.writeBuffer();const a=document.createElement("a");a.href=URL.createObjectURL(new Blob([data as ArrayBuffer]));a.download="Kandidat_Clearance.xlsx";a.click();setTimeout(()=>URL.revokeObjectURL(a.href),5000);
}
export default function ClearanceCandidates({visible}:{visible:boolean}){
 const db=useMemo(()=>createClient(),[]),[open,setOpen]=useState(false),[data,setData]=useState<Result|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState(""),[qc,setQC]=useState("ALL"),[priority,setPriority]=useState("ALL"),[q,setQ]=useState(""),[page,setPage]=useState(0),[selected,setSelected]=useState<Set<string>>(new Set());
 const serial=useRef(0);
 useEffect(()=>{if(!visible){serial.current++;setOpen(false);setBusy(false);setData(null);setSelected(new Set());}},[visible]);
 async function load(){const id=++serial.current;setBusy(true);setError("");setData(null);setSelected(new Set());setPage(0);
  try{const res=await db.rpc("wms_clearance_candidates_v1");if(res.error)throw Error("Gagal membaca kandidat. Periksa akses event atau coba lagi.");const x=validate(res.data);if(id===serial.current)setData(x);}
  catch(e){if(id===serial.current)setError(e instanceof Error?e.message:"Gagal membaca kandidat.");}
  finally{if(id===serial.current)setBusy(false);}
 }
 function close(){serial.current++;setOpen(false);setData(null);setBusy(false);setSelected(new Set());}
 const rows=data?.rows??[],filtered=rows.filter(r=>(qc==="ALL"||r.qc===qc)&&(priority==="ALL"||r.priority===priority)&&(!q.trim()||[r.sku,r.name,r.color,r.size].some(s=>(s??"").toLowerCase().includes(q.trim().toLowerCase()))));
 const picked=rows.filter(r=>selected.has(k(r))),pages=Math.max(1,Math.ceil(filtered.length/40)),at=Math.min(page,pages-1),current=filtered.slice(at*40,at*40+40);
 function toggle(r:Candidate){setSelected(old=>{const next=new Set(old);next.has(k(r))?next.delete(k(r)):next.add(k(r));return next;});}
 const counts=useMemo(()=>{const c:Record<string,number>={};for(const r of rows)c[r.priority]=(c[r.priority]??0)+1;return c},[rows]);
 return <>
 <button type="button" className={btn} onClick={()=>{setOpen(true);void load();}}><ListFilter size={16} className="inline mr-2"/>Kandidat Clearance</button>
 {open&&<div className="fixed inset-0 z-[60] bg-slate-900/50 p-3 overflow-auto"><section role="dialog" aria-modal="true" aria-label="Kandidat Clearance" className="mx-auto my-4 w-full max-w-6xl rounded-xl bg-white p-4 space-y-3 min-w-0">
 <div className="flex justify-between gap-3 items-start"><div><h2 className="text-xl font-bold">Kandidat Clearance · Gudang Utama</h2><p className="text-sm text-slate-600">Rekomendasi saja. Tidak mengubah stok atau harga.</p></div><button type="button" className={btn} aria-label="Tutup kandidat" onClick={close}><X size={20}/></button></div>
 {busy&&<p role="status">Membaca persediaan dan histori iSeller…</p>}{error&&<p role="alert" className="text-red-800">{error}</p>}
 {!data&&!busy&&<button type="button" className={btn} onClick={()=>void load()}>Coba lagi</button>}
 {data&&<>
 <div className="rounded-lg bg-emerald-50 p-3 text-sm"><b>{rows.length} kandidat SKU × QC</b> · REJECT dilewati {data.excluded_reject} pcs · lainnya ditahan {data.excluded_other} pcs.<br/>iSeller: {data.coverage.days30}/30, {data.coverage.days60}/60, {data.coverage.days90}/90 hari sampai {data.coverage.end}{!data.coverage.fresh?" (histori terlalu lama)":""}; angka kosong = histori belum cukup/terpetakan. Bukan omzet seluruh kanal terkini. Tanggal masuk master bukan umur lot FIFO; QC harus diperiksa fisik.</div>
 <div className="grid gap-2 sm:grid-cols-3"><input aria-label="Cari kandidat" placeholder="Cari SKU atau produk" className="rounded-lg border p-2 w-full" value={q} onChange={e=>{setQ(e.target.value);setPage(0)}}/><select aria-label="QC kandidat" className="rounded-lg border p-2" value={qc} onChange={e=>{setQC(e.target.value);setPriority("ALL");setPage(0)}}><option value="ALL">Semua QC</option><option>NORMAL</option><option>DEFECT</option></select><select aria-label="Prioritas kandidat" className="rounded-lg border p-2" value={priority} onChange={e=>{setPriority(e.target.value);setPage(0)}}><option value="ALL">Semua prioritas</option>{(qc==="DEFECT"?["D1","D2","D3"]:qc==="NORMAL"?["P1","P2","P3","REVIEW"]:["D1","D2","D3","P1","P2","P3","REVIEW"]).map(x=><option key={x} value={x}>{x} · {counts[x]??0}</option>)}</select></div>
 <details className="text-sm"><summary className="cursor-pointer">Arti prioritas</summary>D1: fast moving iSeller (25% teratas, minimal {data.fast_threshold} unit tercatat 30 hari) dan defect ≥5 pcs. D2: ada penjualan atau stok defect ≥5 pcs. D3: sisanya. DEFECT diurutkan per prioritas menurut skor MIN(saldo DEFECT, penjualan 30 hari), lalu saldo. Skor bukan prediksi. P1–P3: NORMAL dengan histori/indikasi stok berlebih; REVIEW: tinjau manual. Jangan pilih produk baru atau best seller tanpa keputusan tim.</details>
 <div className="flex flex-wrap gap-2 items-center"><strong>{picked.length} dipilih · {picked.reduce((a,r)=>a+r.qty,0)} pcs saldo tersedia</strong><button type="button" className={btn} disabled={!current.length} onClick={()=>setSelected(old=>new Set([...old,...current.map(k)]))}>Pilih halaman</button><button type="button" className={btn} onClick={()=>setSelected(new Set())}>Kosongkan pilihan</button><button type="button" className={btn} disabled={busy} onClick={()=>{if(!selected.size||confirm("Muat ulang akan mengosongkan pilihan. Lanjut?"))void load()}}><RefreshCw size={16} className="inline"/> Muat ulang</button><button type="button" className="rounded-lg bg-emerald-900 text-white px-4 py-2 disabled:opacity-50" disabled={!picked.length||busy} onClick={async()=>{setBusy(true);try{await workbook(picked,data)}catch{setError("Gagal membuat Excel. Coba lagi.")}finally{setBusy(false)}}}><Download size={16} className="inline mr-1"/>Unduh kandidat Excel</button></div>
 <div className="overflow-auto max-h-[58vh]"><table className="w-full text-left text-sm min-w-[740px]"><thead className="sticky top-0 bg-emerald-50"><tr>{["Pilih","Produk / SKU","QC","Prioritas","Stok · rak","Jual 30/60/90 hari","Harga normal","Alasan"].map(h=><th className="p-2 border-b" key={h}>{h}</th>)}</tr></thead><tbody>{current.map(r=><tr key={k(r)} className="border-b"><td className="p-2"><input type="checkbox" aria-label={"Pilih "+r.sku+" "+r.qc} checked={selected.has(k(r))} onChange={()=>toggle(r)}/></td><td className="p-2"><strong>{r.sku}</strong><br/><small>{r.name} · {r.color??""} {r.size??""}</small></td><td className="p-2">{r.qc}</td><td className="p-2 font-bold">{r.priority}{r.potential_units!=null&&<small className="block font-normal">Skor {r.potential_units} pcs</small>}</td><td className="p-2">{r.qty} pcs<br/><small>{r.racks.map(i=>i.rack+" ("+i.qty+")").join(", ")}</small></td><td className="p-2">{val(r.sold30)} / {val(r.sold60)} / {val(r.sold90)}</td><td className="p-2 whitespace-nowrap">{money(r.master)}</td><td className="p-2">{r.reason}</td></tr>)}</tbody></table></div>
 {!current.length&&<p>Tidak ada kandidat sesuai filter.</p>}
 <div className="flex gap-2 items-center"><button className={btn} type="button" disabled={!at} onClick={()=>setPage(at-1)}>Sebelumnya</button><span>{at+1}/{pages} · {filtered.length} kandidat</span><button className={btn} type="button" disabled={at>=pages-1} onClick={()=>setPage(at+1)}>Berikutnya</button></div>
 </>}</section></div>}</>;
}
