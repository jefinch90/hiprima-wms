"use client";
import Link from "next/link";
import {ArrowRight,ChartNoAxesCombined,Receipt,Package,Wallet,AlertTriangle} from "lucide-react";
export type SalesAmount={source:"regular"|"event"|null;date:string|null;net:number;notes:number;checkouts:number;voids:number;qty:number|null;hpp:number|null;profit:number|null;margin:number|null;aov:number|null;issues:number;postings:number};
export type SalesSummaryData={total:SalesAmount;sources:SalesAmount[];rows:SalesAmount[];from:string;to:string;as_of:string;mode:"combined"|"regular"|"event";event:string|null};
const fmt=new Intl.NumberFormat("id-ID",{maximumFractionDigits:2});
const n=(x:number|null)=>x===null?"Belum lengkap":fmt.format(x);
const rp=(x:number|null)=>x===null?"Belum lengkap":"Rp"+n(x);
const source=(s:string|null)=>s==="regular"?"Reguler":s==="event"?"Event":"Gabungan";
const day=(s:string|null)=>s?new Date(s+"T00:00:00+07:00").toLocaleDateString("id-ID",{timeZone:"Asia/Jakarta",day:"numeric",month:"short",year:"numeric"}):"Total";
export default function SalesSummary({data,busy,onSource}:{data:SalesSummaryData|null;busy:boolean;onSource:(s:"regular"|"event")=>void}){
 if(!data)return <section className="fw-panel fw-empty">{busy?"Memuat penjualan…":"Pilih periode lalu tekan Tampilkan."}</section>;
 const {total:t,sources}=data;
 const reg=sources.find(s=>s.source==="regular")?.net??0, event=sources.find(s=>s.source==="event")?.net??0;
 const share=reg>=0&&event>=0&&t.net>0;const eventPct=share?100*event/t.net:0;
 return <div className="fw-sales">
  <section className="fw-saleshero"><div><small>OMZET BERSIH {data.mode==="combined"?"GABUNGAN":source(data.mode).toUpperCase()}</small><h2>{rp(t.net)}</h2><p>Setelah diskon dan koreksi selesai · {day(data.from)} – {day(data.to)}</p><span>Historis iSeller tetap terpisah</span></div><ChartNoAxesCombined aria-hidden="true" size={96}/></section>
  {t.issues>0&&<div className="fw-warn" role="status"><AlertTriangle size={18}/>{t.issues} posting perlu dicocokkan dengan Audit Penjualan. Angka omzet mengikuti ledger; tinjau rincian sebelum finalisasi.</div>}
  <section className="fw-salesmetrics">
   <div><Receipt aria-hidden size={20}/><small>Transaksi net</small><b>{n(t.notes)}</b><span>{n(t.checkouts)} nota − {n(t.voids)} void selesai</span></div>
   <div><Package aria-hidden size={20}/><small>Pcs terjual net</small><b>{n(t.qty)}</b><span>Setelah retur, tukar dan void</span></div>
   <div><Wallet aria-hidden size={20}/><small>Rata-rata nota</small><b>{t.aov===null?"—":rp(t.aov)}</b><span>Omzet / transaksi net positif</span></div>
  </section>
  <div className="fw-salesgrid">
   <section className="fw-panel fw-contribution"><h2>Kontribusi penjualan</h2><p>Omzet bersih per sumber</p>
     {data.mode==="combined"&&share&&<div className="fw-sharebar" role="img" aria-label={`Event ${fmt.format(eventPct)} persen, Reguler ${fmt.format(100-eventPct)} persen`}><div style={{width:`${eventPct}%`}}/>{eventPct>=15&&<span className="ev">{Math.round(eventPct)}%</span>}{eventPct<=85&&<span className="reg">{Math.round(100-eventPct)}%</span>}</div>}
     {data.mode==="combined"&&!share&&<p className="fw-note">Persentase tidak ditampilkan jika nilai salah satu sumber negatif atau omzet total tidak positif.</p>}
     {(["event","regular"] as const).filter(s=>data.mode==="combined"||s===data.mode).map(s=><button key={s} className="fw-source" onClick={()=>onSource(s)} disabled={busy||data.mode===s}><span className={`fw-dot ${s}`}/><b>{source(s)}</b><strong>{rp(s==="event"?event:reg)}</strong>{data.mode==="combined"&&<ArrowRight size={16}/>}</button>)}
     {data.mode==="combined"&&<small>Pilih sumber untuk melihat rincian.</small>}
   </section>
   <section className="fw-panel fw-profit"><h2>Profitabilitas</h2><p>Berdasarkan HPP historis struk</p><strong>{rp(t.profit)}</strong><b>Laba kotor · margin {t.margin===null?"—":n(t.margin)+"%"}</b><div><span>HPP historis</span><b>{rp(t.hpp)}</b></div><small>HPP yang tidak tercatat tidak diestimasi dari harga master.</small></section>
  </div>
  <details className="fw-panel fw-salesdetail" open>
   <summary>Rincian harian & sumber <small>{data.rows.length} baris</small></summary>
   <div className="fw-tablewrap"><table className="fw-table"><thead><tr>{["Tanggal WIB","Sumber","Omzet bersih","Transaksi net","Pcs net","HPP","Laba","Margin"].map(x=><th key={x}>{x}</th>)}</tr></thead><tbody>{data.rows.map(r=><tr key={r.date+":"+r.source}><td>{day(r.date)}</td><td>{source(r.source)}</td><td className="num">{rp(r.net)}</td><td className="num">{n(r.notes)}</td><td className="num">{n(r.qty)}</td><td className="num">{rp(r.hpp)}</td><td className="num">{rp(r.profit)}</td><td className="num">{r.margin===null?"—":n(r.margin)+"%"}</td></tr>)}</tbody></table>{!data.rows.length&&<p className="fw-empty">Tidak ada transaksi tercatat pada periode ini.</p>}</div>
   <div className="fw-saleslinks"><Link className="fw-btn" href="/finance/transactions/">Detail struk & SKU <ArrowRight size={16}/></Link><Link className="fw-btn" href="/finance-audit/">Audit pembayaran <ArrowRight size={16}/></Link></div>
   <p>Periode mengikuti tanggal posting transaksi/koreksi WIB, bukan tanggal tutup shift. Void transaksi sebelumnya dapat mengurangi jumlah nota dan omzet periode ini. Pengajuan belum selesai tidak dihitung. Audit shift tetap terpisah.</p>
  </details>
  <p className="fw-note">Data per {new Date(data.as_of).toLocaleString("id-ID",{timeZone:"Asia/Jakarta"})} WIB · baca-saja.</p>
 </div>
}

export async function exportCombinedSales(data:SalesSummaryData){
 const {Workbook}=await import("exceljs");const b=new Workbook();
 const info=b.addWorksheet("Cakupan");
 for(const r of [["Laporan","Analisis Penjualan POS WMS"],["Sumber",source(data.mode)],["Dari (WIB)",data.from],["Sampai (WIB)",data.to],["Event",data.event||"Semua event (sesuai sumber)"],["Snapshot",new Date(data.as_of).toLocaleString("id-ID",{timeZone:"Asia/Jakarta"})],["Periode","Tanggal posting transaksi/koreksi; bukan tanggal tutup shift."],["Koreksi","Void selesai mengurangi nota net; retur/tukar/void selesai mengubah pcs dan ledger. Pending tidak dihitung."],["HPP","Kosong jika biaya historis tidak lengkap, tidak memakai HPP master."],["Cakupan POS","Historis iSeller tidak termasuk. Ringkasan dan Rincian Harian adalah dua tampilan data yang sama, jangan ditotal bersama."]])info.addRow(r);
 info.columns=[{width:24},{width:112}];info.getColumn(2).alignment={wrapText:true,vertical:"top"};
 const headers=["Tanggal WIB","Sumber","Omzet bersih (Rp)","Transaksi net","Nota checkout","Void selesai","Pcs net","HPP historis (Rp)","Laba kotor (Rp)","Margin (%)","Rata-rata nota (Rp)","Posting perlu audit"];
 const addSheet=(name:string,rows:SalesAmount[])=>{const s=b.addWorksheet(name);s.addRow(headers);for(const r of rows)s.addRow([r.date??"",source(r.source),r.net,r.notes,r.checkouts,r.voids,r.qty,r.hpp,r.profit,r.margin,r.aov,r.issues]);s.views=[{state:"frozen",ySplit:1}];s.getRow(1).font={bold:true,color:{argb:"FFFFFFFF"}};s.getRow(1).fill={type:"pattern",pattern:"solid",fgColor:{argb:"FF126B62"}};s.columns=headers.map(x=>({width:Math.max(18,x.length+3)}));s.autoFilter={from:{row:1,column:1},to:{row:1,column:headers.length}};for(const col of [3,8,9,11])s.getColumn(col).numFmt='#,##0.##';};
 addSheet("Total",[data.total]);addSheet("Per Sumber",data.sources);addSheet("Rincian Harian",data.rows);
 const bytes=await b.xlsx.writeBuffer();const url=URL.createObjectURL(new Blob([new Uint8Array(bytes)],{type:"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"}));const a=document.createElement("a");a.href=url;a.download=`HiPRIMA-Penjualan-${data.mode}-${data.from}-${data.to}.xlsx`;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
}
