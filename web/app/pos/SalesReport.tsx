"use client";
import {ActionLabel} from "./ActionLabel";
import {exportPosFile} from "./exportFile";
import {useState} from "react";
import {WmsSearchField} from "@/components/wms/SearchControls";


type Line={at_time:string;shift_id:string|null;method:string;cashier:string;receipt:string;entry:string;qc?:string;sku:string;product:string;qty:number;gross:number;net:number};
type Totals={row_count:number;receipts:number;corrections:number;gross:number;discounts:number;returns:number;replacements:number;net:number;units_sold:number;units_returned:number;units_replaced:number};
type Result={snapshot:string;totals:Totals;ledger_difference:number|null;methods:Record<string,number>;conditions?:Record<string,{net:number;units_sold:number;units_returned:number}>;rows:Line[]};
type Fields={from:string;to:string;cashier:string;shift:string;method:string;sku:string};
const fmt=new Intl.NumberFormat("id-ID");
const rp=(v:number)=>"Rp"+fmt.format(v);
const clock=new Intl.DateTimeFormat("id-ID",{timeZone:"Asia/Jakarta",dateStyle:"short",timeStyle:"short"});
const today=()=>new Intl.DateTimeFormat("sv-SE",{timeZone:"Asia/Jakarta",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date());
const PAGE=200;
const csv=(value:string|number|null)=>{
 const s=String(value??"");
 return '"'+(typeof value==="string"&&/^[\s]*[=+@-]|^[\t\r\n]/.test(s)?"'":"")+s.replaceAll('"','""')+'"';
};
export default function SalesReport({rpc}:{rpc:(fields:object)=>Promise<unknown>}){
 const [f,fields]=useState<Fields>(()=>({from:today(),to:today(),cashier:"",shift:"",method:"",sku:""}));
 const [applied,setApplied]=useState<Fields|null>(null),[report,setReport]=useState<Result|null>(null);
 const [offset,setOffset]=useState(0),[busy,setBusy]=useState(false),[error,setError]=useState("");
 const set=(k:keyof Fields,v:string)=>fields(prev=>({...prev,[k]:v}));
 const ask=(values:Fields,page:number,snapshot?:string)=>rpc({...values,offset:page,snapshot}) as Promise<Result>;
 async function load(values:Fields,page:number,snapshot?:string){
  setBusy(true);setError("");
  if(!snapshot){setReport(null);setApplied(null);setOffset(0);}
  try{
   const r=await ask(values,page,snapshot);
   if(!r||!Array.isArray(r.rows)||!Number.isFinite(r.totals?.row_count)||!r.snapshot)throw Error();
   setReport(r);setApplied(values);setOffset(page);
  }catch{setError("Laporan belum bisa dibuka. Cek akses STORE, tanggal (maksimal 31 hari), dan ID shift.");}
  finally{setBusy(false);}
 }
 async function download(){
  if(!report||!applied||busy)return;
  if(report.totals.row_count>20000){setError("Detail melebihi 20.000 baris. Perpendek periode ekspor.");return;}
  if(report.ledger_difference){setError("Ekspor ditahan: total detail dan buku kas tidak cocok.");return;}
  setBusy(true);setError("");
  try{
   const rows:Line[]=[];
   for(let p=0;p<report.totals.row_count;p+=PAGE){
    const r=p===offset?report:await ask(applied,p,report.snapshot);
    if(r.snapshot!==report.snapshot||r.totals.row_count!==report.totals.row_count||r.ledger_difference)throw Error();
    if(r.rows.length!==Math.min(PAGE,report.totals.row_count-p))throw Error();
    rows.push(...r.rows);
   }
   const cols=["Waktu WIB","Struk asal","Jenis","Kasir","Shift","Pembayaran","SKU","Produk","Qty","Bruto baris (Rp)","Neto bertanda (Rp)"];
   const data=rows.map(x=>[clock.format(new Date(x.at_time)),x.receipt,x.entry+(x.qc==='DEFECT'?' · IMPF':''),x.cashier,x.shift_id,x.method,x.sku,x.product,x.qty,x.gross,x.net]);
   const blob=new Blob(["\ufeff", ...[cols,...data].map(x=>x.map(csv).join(";")+"\r\n")],{type:"text/csv;charset=utf-8"});
   exportPosFile(blob,"HiPRIMA-POS-STORE-"+applied.from+"-"+applied.to+".csv");
  }catch{setError("Ekspor tidak lengkap. Muat ulang laporan atau pilih periode yang lebih pendek.");}
  finally{setBusy(false);}
 }
 const t=report?.totals;
 const stats=t?[["Omzet bruto",rp(t.gross)],["Diskon",rp(t.discounts)],["Retur / Void / barang kembali",rp(t.returns)],["Barang pengganti (tukar)",rp(t.replacements)],["Omzet bersih",rp(t.net)],...(report?.conditions?[["Normal",rp(report.conditions.NORMAL?.net??0)],["IMPF",rp(report.conditions.DEFECT?.net??0)]]:[]),["Struk penjualan",fmt.format(t.receipts)],["Koreksi selesai",fmt.format(t.corrections)],["Unit jual · kembali · pengganti",[t.units_sold,t.units_returned,t.units_replaced].map(v=>fmt.format(v)).join(" · ")]]:[];
 return <div className="posReport">
  <p>STORE saja · dari struk WMS. Waktu WIB, maksimal 31 hari per laporan. Pengajuan koreksi belum mengubah omzet; koreksi dihitung pada tanggal pelaksanaan.</p>
  <form className="posReportFilters" onSubmit={e=>{e.preventDefault();void load(f,0);}}>
   <label>Dari<input type="date" required max={today()} value={f.from} onChange={e=>set("from",e.target.value)}/></label>
   <label>Sampai<input type="date" required min={f.from} max={today()} value={f.to} onChange={e=>set("to",e.target.value)}/></label>
   <label>Kasir<WmsSearchField value={f.cashier} maxLength={100} onChange={e=>set("cashier",e.target.value)} placeholder="Cari nama kasir" onClear={()=>{set("cashier","");void load({...f,cashier:""},0);}} clearDisabled={busy} forceClear={!!applied?.cashier}/></label>
   <label>ID shift<input value={f.shift} maxLength={36} pattern="[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}" onChange={e=>set("shift",e.target.value)} placeholder="Opsional"/></label>
   <label>Metode bayar<select value={f.method} onChange={e=>set("method",e.target.value)}>{["","Tunai","QRIS","Debit","Kredit","Transfer","Gratis"].map(x=><option key={x} value={x}>{x||"Semua"}</option>)}</select></label>
   <label>SKU persis<WmsSearchField value={f.sku} maxLength={100} onChange={e=>set("sku",e.target.value)} placeholder="Contoh: BZ40-Black" onClear={()=>{set("sku","");void load({...f,sku:""},0);}} clearDisabled={busy} forceClear={!!applied?.sku}/></label>
   <button disabled={busy}><ActionLabel icon="report">{busy?"Memproses…":"Tampilkan laporan"}</ActionLabel></button>
  </form>
  {error&&<p role="alert">{error}</p>}
  {report&&t&&applied&&<>
   <p>Hasil: {applied.from} s.d. {applied.to} · {applied.method||"Semua metode"}{applied.sku&&" · "+applied.sku} · {fmt.format(t.row_count)} baris</p>
   {Boolean(report.ledger_difference)&&<p role="alert">Selisih detail terhadap buku kas: {rp(report.ledger_difference!)}. Periksa sebelum memakai laporan ini untuk rekonsiliasi.</p>}
   <div className="posReportMetrics">{stats.map(([k,v])=><div key={k}><small>{k}</small><b>{v}</b></div>)}</div>
   <p>Omzet bersih = bruto − diskon − nilai barang kembali + nilai pengganti. Angka non-tunai bukan konfirmasi settlement bank.</p>
   <div className="posReportMethods" aria-label="Neto per pembayaran">{Object.entries(report.methods).map(([k,v])=><span key={k}>{k} <b>{rp(v)}</b></span>)}</div>
   <button className="light" type="button" disabled={busy||!t.row_count||Boolean(report.ledger_difference)} onClick={()=>void download()}><ActionLabel icon="download">Unduh CSV detail struk & SKU</ActionLabel></button>
   {report.rows.length?<div className="posReportScroll" tabIndex={0} aria-label="Detail penjualan POS">
   <table><thead><tr>{["Waktu WIB","Struk asal","Jenis","Kasir","Bayar","SKU / Produk","Qty","Neto"].map(x=><th key={x}>{x}</th>)}</tr></thead>
   <tbody>{report.rows.map((x,i)=><tr key={i}><td>{clock.format(new Date(x.at_time))}</td><td>{x.receipt}</td><td>{x.entry}{x.qc==='DEFECT'?' · IMPF':''}</td><td>{x.cashier}</td><td>{x.method}</td><td>{x.sku}<br/><small>{x.product}</small></td><td>{x.qty}</td><td>{rp(x.net)}</td></tr>)}</tbody></table>
   </div>:<p>Tidak ada transaksi untuk filter ini.</p>}
   {t.row_count>PAGE&&<div className="row">
    <button className="light" disabled={busy||offset===0} onClick={()=>void load(applied,offset-PAGE,report.snapshot)}><ActionLabel icon="previous">Sebelumnya</ActionLabel></button>
    <small>{offset+1}–{offset+report.rows.length} dari {t.row_count}</small>
    <button className="light" disabled={busy||offset+PAGE>=t.row_count||offset+PAGE>20000} onClick={()=>void load(applied,offset+PAGE,report.snapshot)}><ActionLabel icon="next">Berikutnya</ActionLabel></button>
   </div>}
  </>}
 </div>;
}

