"use client";
import { useRef, useState } from "react";
import { Upload } from "lucide-react";
import { loadQtyWorkbook } from "./qtyRefreshWorkbookV473";
import manifest from "./qtyRefreshManifestV473.json";
type InputRow = { warehouse_key:string; rack:string; sku:string; non_sale:boolean; baseline_qty:number; qty:number };
type Preview = { token:string; old_qty:number; new_qty:number; changed:number; regular_qty:number; sample_qty:number; increase:number; decrease:number; keys:number };
const key=(w:string,r:string,s:string)=>JSON.stringify([w,r,s]);
const keys=new Map(manifest.map(r=>[key(String(r[0]),String(r[1]),String(r[2])),r]));
const fmt=(n:number)=>n.toLocaleString("id-ID");
const field="rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm";
export default function QtyRefreshV473({owner,phase,rpc,refresh}:{owner:boolean;phase:string;rpc:(name:string,params?:Record<string,unknown>)=>Promise<unknown>;refresh:()=>Promise<void>}) {
 const [rows,setRows]=useState<InputRow[]>([]),[name,setName]=useState(""),[error,setError]=useState(""),[busy,setBusy]=useState(false),[remote,setRemote]=useState<Preview|null>(null),[confirm,setConfirm]=useState(""),[message,setMessage]=useState("");
 const lock=useRef(false);
 const picker=useRef<HTMLInputElement>(null);
 const [dragging,setDragging]=useState(false);
 const changed=rows.filter(r=>r.qty!==r.baseline_qty);
 async function run(fn:()=>Promise<void>){if(lock.current)return;lock.current=true;setBusy(true);setError("");try{await fn()}catch(e){setError(e instanceof Error?e.message:String(e))}finally{lock.current=false;setBusy(false)}}
 async function load(file:File){if(lock.current||!owner||phase!=="PREPARATION")return;setRows([]);setRemote(null);setConfirm("");setMessage("");setName(file.name);await run(async()=>{
  if(!file.name.toLowerCase().endsWith(".xlsx")||file.size>10*1024*1024)throw Error("Pilih file Excel (.xlsx) maksimal 10 MB.");
  const wb=await loadQtyWorkbook(await file.arrayBuffer());
  const ws=wb.getWorksheet("Qty Refresh");if(!ws)throw Error("Lembar Qty Refresh tidak ditemukan.");
  const zero=wb.getWorksheet("Zero Tanpa Rak");if(!zero||zero.rowCount!==464)throw Error("Lembar Zero Tanpa Rak tidak lengkap.");
  for(let i=2;i<=zero.rowCount;i++){if(zero.getCell(i,4).value!==0)throw Error("SKU tanpa rak harus tetap nol; konfirmasi posisi dahulu.");}
  const header=["Gudang","Rak","SKU","Non-Sale","Qty Baseline","Qty Terbaru","Selisih"];
  header.forEach((h,i)=>{if(ws.getCell(1,i+1).value!==h)throw Error("Judul kolom berubah: "+h)});
  if(ws.rowCount>2000)throw Error("Terlalu banyak baris.");
  const seen=new Set<string>(),next:InputRow[]=[];
  for(let i=2;i<=ws.rowCount;i++){
   const v=Array.from({length:6},(_,j)=>ws.getCell(i,j+1).value);
   if(v.every(x=>x===null||x===""))continue;
   const [w,r,s,n,b,q]=v;
   if(typeof w!=="string"||typeof r!=="string"||typeof s!=="string")throw Error("Identitas harus teks pada baris "+i);
   const k=key(w,r,s),m=keys.get(k);
   if(!m||seen.has(k))throw Error("Posisi tidak dikenal atau duplikat pada baris "+i+": "+s);
   if(n!==m[3]||b!==m[4])throw Error("Status Sample atau jumlah awal diubah pada baris "+i);
   if(typeof q!=="number"||!Number.isSafeInteger(q)||q<0||q>2147483647)throw Error("Jumlah terbaru harus bilangan bulat minimal 0 pada baris "+i);
   seen.add(k);next.push({warehouse_key:w,rack:r,sku:s,non_sale:n==="YES",baseline_qty:Number(b),qty:q});
  }
  if(seen.size!==keys.size)throw Error("Posisi belum lengkap: "+seen.size+" / "+keys.size);
  setRows(next);setMessage("File Excel valid. Stok belum berubah. Lanjutkan ke pemeriksaan database.");
 })}
 async function preview(){setRemote(null);setConfirm("");await run(async()=>{const p=await rpc("wms_v473_refresh_preview",{p_rows:rows}) as Preview;if(!p?.token||p.keys!==keys.size)throw Error("Hasil pemeriksaan database tidak valid.");setRemote(p);setMessage("Pemeriksaan database berhasil. Belum ada perubahan stok.")})}
 async function apply(){if(!owner||phase!=="PREPARATION"||!remote||confirm!=="PERBARUI STOK")return;if(!window.confirm("Simpan jumlah stok Normal terbaru secara permanen? Go Live tetap terkunci."))return;await run(async()=>{const p=await rpc("wms_v473_refresh_apply",{p_rows:rows,p_token:remote.token,p_confirmation:"APPLY QTY"});setRemote(null);setConfirm("");setMessage("Hasil simpan: "+JSON.stringify(p)+". Periksa Database lagi, lalu konfirmasi fisik dengan file yang sama.");await refresh()})}
 async function confirmPhysical(){if(!owner||phase!=="PREPARATION"||!remote||remote.changed!==0||confirm!=="STOK FISIK NORMAL SUDAH SESUAI")return;if(!window.confirm("Saya menyatakan file ini berasal dari penghitungan fisik aktual kedua gudang, termasuk Sample Non-Sale. Defect dan Reject tidak termasuk. Simpan bukti verifikasi?"))return;await run(async()=>{const p=await rpc("wms_v474_confirm_normal",{p_rows:rows,p_token:remote.token,p_confirmation:confirm}) as {result?:string;confirmation_id?:string};if(p?.result!=="PASS - NORMAL VERIFIED"||!p.confirmation_id)throw Error("Bukti verifikasi belum terkonfirmasi oleh server.");setRemote(null);setConfirm("");setRows([]);setMessage("Verifikasi fisik Normal & Sample tercatat. Go Live masih terkunci sampai kesiapan teknis disetujui.");await refresh()})}
 return <section className="min-w-0 space-y-5 rounded-2xl border border-slate-200 bg-white p-4 md:p-6">
 <div><p className="text-xs font-semibold uppercase tracking-wide text-wms-teal">Persiapan operasional · V4.7.4D</p><h2 className="mt-1 text-xl font-bold">Pembaruan Stok Akhir</h2><p className="mt-2 text-sm text-slate-600">Perbarui jumlah fisik terbaru tanpa mengubah SKU, gudang, rak, atau status Sample. Stok Defect dan Reject tidak disentuh.</p></div>
 <div className="rounded-xl border border-wms-teal/20 bg-wms-mint/20 p-4 text-sm text-wms-ocean"><b>Petunjuk:</b> Ubah hanya kolom <b>Qty Terbaru</b> pada lembar Qty Refresh. Semua 1.546 posisi wajib lengkap, termasuk 307 posisi dengan jumlah awal nol. Jangan menambahkan SKU tanpa rak.</div>
 {!owner||phase!=="PREPARATION"?<p className="rounded-xl bg-amber-50 p-4 text-sm text-amber-900">Pembaruan stok hanya dapat dilakukan oleh Owner saat status PREPARATION. Hubungi Owner untuk mengirim data hasil hitung fisik.</p>:<>
 <div className={"rounded-2xl border-2 border-dashed p-5 text-center transition-colors sm:p-8 "+(dragging?"border-wms-teal bg-wms-mint/35":"border-wms-teal/40 bg-wms-mint/15")} onDragOver={e=>{e.preventDefault();if(!busy)setDragging(true)}} onDragLeave={()=>setDragging(false)} onDrop={e=>{e.preventDefault();setDragging(false);if(!busy&&e.dataTransfer.files.length===1)void load(e.dataTransfer.files[0]);else if(!busy)setError("Unggah satu file Excel saja.")}}>
 <Upload aria-hidden="true" strokeWidth={1.7} className="mx-auto mb-3 h-12 w-12 text-wms-teal" />
 <h3 className="text-lg font-bold text-wms-ocean">1. Unggah File Excel</h3><p className="mt-1 text-sm text-slate-600">Klik tombol di bawah atau seret file ke area ini.</p>
 <input ref={picker} type="file" accept=".xlsx" disabled={busy} className="sr-only" aria-label="Pilih file Excel pembaruan stok" onChange={e=>{const file=e.target.files?.[0];e.target.value="";if(file)void load(file)}}/>
 <button type="button" disabled={busy} onClick={()=>picker.current?.click()} className="mt-4 inline-flex min-h-12 items-center justify-center rounded-xl bg-wms-teal px-6 py-3 text-sm font-bold !text-white shadow-sm hover:bg-wms-ocean focus-visible:ring-2 focus-visible:ring-wms-teal disabled:opacity-50">{busy?"Sedang memproses...":name?"Ganti File Excel":"Pilih File Excel"}</button>
 <p className="mt-3 text-xs text-slate-500">Format .xlsx · Maksimal 10 MB · Satu file</p>
 {name&&<p className="mt-3 break-all rounded-xl border border-wms-teal/20 bg-white p-3 text-sm font-medium text-slate-800">File dipilih: {name}</p>}
 </div>
 {error&&<div role="alert" className="break-words rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-800"><b>File atau proses belum berhasil</b><p className="mt-1">{error}</p></div>}
 {message&&<div role="status" className="break-words rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-800">{message}</div>}
 {rows.length>0&&<><div><h3 className="text-base font-bold">2. Periksa Ringkasan File</h3><p className="mt-1 text-xs text-slate-500">Perbandingan lokal menggunakan jumlah awal pada template, bukan saldo database terkini.</p></div>
 <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">{[["Posisi SKU–rak",rows.length],["Jumlah terbaru",rows.reduce((s,r)=>s+r.qty,0)],["Posisi berubah",changed.length],["Stok siap jual",rows.filter(r=>!r.non_sale).reduce((s,r)=>s+r.qty,0)],["Sample Non-Sale",rows.filter(r=>r.non_sale).reduce((s,r)=>s+r.qty,0)]].map(([l,n])=><div key={l} className="min-w-0 rounded-xl border border-slate-100 bg-slate-50 p-3"><p className="text-xs text-slate-600">{l}</p><b className="mt-1 block break-words text-xl">{fmt(Number(n))}</b></div>)}</div>
 {changed.length===0?<p className="text-sm text-slate-600">Tidak ada perubahan dari jumlah awal pada template.</p>:<><div className="max-h-72 overflow-auto rounded-xl border"><table className="w-full min-w-[480px] text-left text-xs"><thead className="sticky top-0 bg-slate-100"><tr>{["Gudang","Rak","SKU","Jumlah awal","Jumlah terbaru"].map(h=><th key={h} className="p-2">{h}</th>)}</tr></thead><tbody>{changed.slice(0,100).map(r=><tr key={key(r.warehouse_key,r.rack,r.sku)} className="border-t"><td className="p-2">{r.warehouse_key}</td><td className="p-2">{r.rack}</td><td className="p-2">{r.sku}</td><td className="p-2">{r.baseline_qty}</td><td className="p-2">{r.qty}</td></tr>)}</tbody></table></div><p className="text-xs text-slate-500">Maksimal 100 perubahan ditampilkan. Seluruh posisi tetap diperiksa.</p></>}
 <button type="button" className="rounded-xl bg-wms-teal px-5 py-3 text-sm font-bold !text-white hover:bg-wms-ocean disabled:opacity-40" disabled={busy} onClick={()=>void preview()}>3. Periksa Database</button>
 {remote&&<div className="space-y-3 rounded-xl border border-emerald-200 p-4"><h3 className="font-bold text-emerald-800">Hasil Pemeriksaan Database</h3><div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4">{[["Saldo aktual",remote.old_qty],["Jumlah terbaru",remote.new_qty],["Stok siap jual",remote.regular_qty],["Sample Non-Sale",remote.sample_qty],["Posisi berubah",remote.changed],["Bertambah",remote.increase],["Berkurang",remote.decrease],["Selisih bersih",remote.new_qty-remote.old_qty]].map(([l,n])=><div key={l} className="rounded-lg bg-slate-50 p-3"><p className="text-xs text-slate-600">{l}</p><b>{fmt(Number(n))}</b></div>)}</div>
 {remote.changed===0?<div className="space-y-3 rounded-xl border border-wms-teal/30 bg-wms-mint/15 p-4"><p className="text-sm font-medium text-emerald-800">Saldo sistem cocok dengan file. Tidak perlu mengubah stok.</p><p className="text-sm text-slate-700">4. Konfirmasi hanya jika file ini merupakan hasil hitung fisik final kedua gudang, bukan template contoh atau saldo sistem yang disalin.</p><label className="block text-sm" htmlFor="v474-physical">Ketik STOK FISIK NORMAL SUDAH SESUAI</label><input id="v474-physical" className={field+" w-full min-w-0"} value={confirm} disabled={busy} onChange={e=>setConfirm(e.target.value)}/><button type="button" className="rounded-xl bg-wms-teal px-4 py-3 text-sm font-bold !text-white disabled:opacity-40" disabled={busy||confirm!=="STOK FISIK NORMAL SUDAH SESUAI"} onClick={()=>void confirmPhysical()}>Konfirmasi Hasil Hitung Fisik</button></div>:<div className="space-y-2 rounded-xl border border-amber-200 bg-amber-50 p-4"><p className="text-sm font-semibold text-amber-900">4. Simpan stok hanya setelah jumlah fisik disetujui.</p><label className="block text-sm" htmlFor="v473-confirm">Ketik PERBARUI STOK untuk konfirmasi</label><div className="flex flex-wrap gap-2"><input id="v473-confirm" className={field+" min-w-0 max-w-full"} placeholder="PERBARUI STOK" value={confirm} disabled={busy} onChange={e=>setConfirm(e.target.value)}/><button type="button" className="rounded-xl bg-slate-900 px-4 py-2 text-sm font-semibold !text-white disabled:opacity-40" disabled={busy||confirm!=="PERBARUI STOK"} onClick={()=>void apply()}>Simpan Stok Terbaru</button></div></div>}
 </div>}
 </>}
 </>}
 <p className="text-xs text-slate-500">Pemeriksaan file dan database tidak mengubah stok. Penyimpanan dan verifikasi fisik membutuhkan konfirmasi Owner terpisah. Go Live tetap terkunci.</p></section>
}
