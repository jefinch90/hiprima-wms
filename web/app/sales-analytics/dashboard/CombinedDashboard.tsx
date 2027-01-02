"use client";
import {useEffect,useMemo,useRef,useState} from "react";
import {useRouter} from "next/navigation";
import Sidebar from "@/components/Sidebar";
import {createClient} from "@/utils/supabase/client";
import "./performance.css";
import "./combined.css";
import "./marketplace-nav.css";
import "./kpi.css";
import "./raya-preorder.css";
import "../growth/growth-entry.css";
import "@/components/hiprima/styles/hiprima.css";
import {Button,Card,Field,Rp,StateBlock} from "@/components/hiprima/components/primitives";
import {Donut,StackedBars} from "@/components/hiprima/components/charts";
import {Icon} from "@/components/hiprima/components/Icon";
import {HpEffects} from "@/components/hiprima/shell/HpEffects";
import {CountMemory,useGrow} from "@/components/hiprima/lib/motion";
import {rpCompact} from "@/components/hiprima/lib/format";
import MonthlyKPITarget,{clearanceKpiPeriod,loadKpiClearanceRegular,kpiActual,kpiClearanceNote} from "./MonthlyKPITarget";

export type Period={from:string;to:string};
type Channel={kind:"marketplace"|"regular"|"event"|"website"|"whatsapp"|"bazar"|"store_history";label:string;amount:number|null;receipts:number|null;units:number|null;mismatch:number|null};
type Point={period:string;marketplace:number|null;pos:number|null;direct:number|null;bazar:number|null;store_history:number|null;days:number;payout_days:number;product_days:number};
export type CombinedReport={from:string;to:string;as_of:string;total:number|null;kpi_clearance_regular?:number|null;channels:Channel[];chart:Point[];
 marketplace:{seller:number|null;settled_seller:number|null;paid:number|null;pending_seller:number|null;pending_rows:number;gap_groups:number;covered:string[];legacy_covered:string[];last_source:string|null};
 product_covered:string[];product_error:string|null;regular_start:string|null;event_start:string|null;excluded:{reason:string;rows:number;amount:number|null}[]};
const nf=new Intl.NumberFormat("id-ID",{maximumFractionDigits:0});
const money=(n:number|null|undefined)=>n==null?"—":"Rp"+nf.format(n);
const fmt=(n:number|null|undefined)=>n==null?"—":nf.format(n);
const pct=(n:number)=>new Intl.NumberFormat("id-ID",{maximumFractionDigits:1}).format(n)+"%";
const fmtDate=(x:string|null)=>x?new Date(x+"T00:00:00+07:00").toLocaleDateString("id-ID",{day:"numeric",month:"short",year:"numeric",timeZone:"Asia/Jakarta"}):"Belum ada";
const stamp=(x:string|null)=>x?new Date(x).toLocaleString("id-ID",{timeZone:"Asia/Jakarta",dateStyle:"medium",timeStyle:"short"})+" WIB":"Belum ada";
const todayWib=()=>new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Jakarta",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date());
const previousDay=(d:string)=>new Date(Date.parse(d)-86400000).toISOString().slice(0,10);
export const defaultPeriod=():Period=>{const to=previousDay(todayWib());return {from:to.slice(0,7)+"-01",to};};
const days=(p:Period)=>1+Math.round((Date.parse(p.to)-Date.parse(p.from))/86400000);
function name(c:Channel){return c.kind==="marketplace"?c.label.replace(/^tiktok/i,"TikTok Shop").replace(/^shopee/i,"Shopee").replace(/^tokopedia/i,"Tokopedia").replace(/^lazada/i,"Lazada"):c.label;}
function badge(c:Channel){return c.kind==="marketplace"?"Seller sebelum fee":c.kind==="bazar"?"POS iSeller":c.kind==="store_history"?"1 Jan–19 Des 2026":c.kind==="regular"||c.kind==="event"?"Ledger POS · mulai 20 Des 2026":"Omzet penjualan";}
function rangeLabel(x:Point){return x.period.length===7?new Date(x.period+"-01T00:00:00+07:00").toLocaleDateString("id-ID",{month:"short",timeZone:"Asia/Jakarta"}):x.period.slice(-2);}

export function CombinedSummary({data,onSeller,onOperations,onHistorical}:{data:CombinedReport;onSeller:()=>void;onOperations:()=>void;onHistorical:()=>void}){
 const [audit,setAudit]=useState(false);const mp=data.marketplace,periodDays=days(data),excluded=data.excluded.reduce((n,x)=>n+x.rows,0);
 // Bar cakupan dan porsi channel tumbuh sekali per periode saat terlihat (useGrow, sama dengan count-up).
 const growKey=data.from+"~"+data.to+"#"+data.total,covRef=useRef<HTMLDListElement>(null),mixRef=useRef<HTMLUListElement>(null),covGrow=useGrow(covRef,growKey),mixGrow=useGrow(mixRef,growKey);
 const historicalGap=data.from<"2026-01-01";
 const partial=mp.covered.length!==periodDays||mp.legacy_covered.length!==periodDays||data.product_covered.length!==periodDays||mp.gap_groups>0||excluded>0||historicalGap||(data.to>="2026-12-20"&&!data.regular_start)||!!data.product_error;
 const negative=data.chart.some(d=>[d.marketplace,d.pos,d.direct,d.bazar,d.store_history].some(n=>(n??0)<0));
 const fee=mp.settled_seller!=null&&mp.paid!=null?mp.settled_seller-mp.paid:null;
 const pctFee=fee!=null&&mp.settled_seller!=null&&mp.settled_seller>0?new Intl.NumberFormat("id-ID",{maximumFractionDigits:2}).format(fee/mp.settled_seller*100)+"%":"—";
 const incomplete=(d:Point)=>d.product_days<d.days||d.payout_days<d.days;
 const sorted=[...data.channels].sort((a,b)=>(b.amount??0)-(a.amount??0));
 // Donut hanya bila porsi bisa direkonsiliasi ke omzet tercatat: tanpa koreksi negatif dan jumlah sektor = total.
 const slices=sorted.map((c,i)=>({c,i})).filter(({c})=>c.amount!=null&&c.amount>0);
 const sliceSum=slices.reduce((n,{c})=>n+(c.amount??0),0),hasNegative=data.channels.some(c=>c.amount!=null&&c.amount<0);
 const donutOk=!hasNegative&&data.total!=null&&data.total>0&&Math.abs(sliceSum-data.total)<1;
 return <div className="hp-body">
  <section className="hp-combined hp-tilt" aria-labelledby="cmb-t">
   <div className="hp-combined__main">
    <div className="hp-combined__label"><h2 id="cmb-t">Omzet gabungan tercatat</h2>{partial?<span className="hp-badge hp-badge--snapshot">Belum final</span>:<span className="hp-badge hp-badge--verified">Cakupan terisi</span>}</div>
    <p className="hp-combined__value"><Rp v={data.total} animate countKey="performa.hero.total"/></p>
    <p className="hp-combined__note">Marketplace sebelum fee + POS Reguler &amp; Event + histori Store iSeller + Bazar + Website &amp; WhatsApp.</p>
    <p className="hp-combined__period">{fmtDate(data.from)} – {fmtDate(data.to)} · bukan laba atau saldo bank.</p>
   </div>
   <dl className="hp-combined__cov" ref={covRef} data-grow={covGrow}>
    <div><dt>Hari payout tersedia</dt><dd>{mp.covered.length}/{periodDays}</dd><span className="hp-meter" aria-hidden="true"><i style={{width:`${mp.covered.length/periodDays*100}%`}}/></span></div>
    <div><dt>Hari laporan produk</dt><dd>{data.product_covered.length}/{periodDays}</dd><span className="hp-meter" aria-hidden="true"><i style={{width:`${data.product_covered.length/periodDays*100}%`}}/></span></div>
   </dl>
  </section>
  <div className={`hp-alert ${partial?"":"is-ok"}`} role="status">
   <Icon name={partial?"alert":"check"} size={18}/>
   <div><b>{partial?"Angka tercatat, belum rekonsiliasi penuh":"Cakupan sumber terisi, bukan audit transaksi final"}</b><span>{fmt(mp.gap_groups)} selisih SKU × tanggal × akun · {fmt(excluded)} baris sumber dikecualikan untuk mencegah duplikasi. Cutoff Store: iSeller hingga 19 Des, WMS mulai 20 Des 2026.{historicalGap?" Histori sebelum 2026 belum divalidasi.":""}</span></div>
   <button type="button" className="hp-btn hp-btn--link" onClick={()=>setAudit(!audit)} aria-expanded={audit}><span>{audit?"Tutup audit":"Lihat audit"}</span><Icon name="arrowRight" size={14}/></button>
  </div>
  {audit&&<Card title="Validasi sumber" icon="shield" id="audit" sub="Marketplace menggunakan payout sebelum fee, bukan Penjualan Bersih iSeller. Data yang belum pasti tidak dimasukkan ke total.">
   <dl className="hp-deflist hp-deflist--grid">
    <div><dt>POS Reguler pertama tercatat</dt><dd>{fmtDate(data.regular_start)}</dd></div>
    <div><dt>POS Event pertama tercatat</dt><dd>{fmtDate(data.event_start)}</dd></div>
    <div><dt>Payout terakhir</dt><dd>{stamp(mp.last_source)}</dd></div>
    <div><dt>Selisih cakupan payout</dt><dd>{fmt(mp.gap_groups)} kelompok</dd></div>
   </dl>
   {data.product_error&&<p className="hp-help hp-help--bad" role="alert">{data.product_error}</p>}
   {data.excluded.length>0&&<div className="hp-excluded"><h4>Histori / transaksi perlu review (tidak dijumlahkan)</h4><ul>{data.excluded.map(x=><li key={x.reason}><span>{x.reason} · {fmt(x.rows)} baris</span><b className="hp-num">{money(x.amount)}</b></li>)}</ul><p className="hp-help">Histori Store iSeller 1 Jan–19 Des 2026 telah digabung. POS WMS mulai 20 Des 2026; data sebelum cutoff tidak dihapus, tetapi tidak dihitung. Bazar iSeller mencakup kasir Yogi, histori POS Zulfikar tahun 2026, dan produk bertanda BAZAR dari POS iSeller. Tidak dihitung ulang sebagai Store; baris ambigu tetap dipisahkan.</p></div>}
   <div className="hp-linkrow"><Button icon="history" onClick={onHistorical}>Histori &amp; audit iSeller</Button><Button icon="arrowRight" onClick={onSeller}>Periksa selisih payout</Button></div>
  </Card>}
  <div className="hp-grid hp-grid--3-2">
   <Card title="Kontribusi per channel" icon="chart" id="mix" sub="Pilih dasar yang konsisten: satu sumber per channel.">
    <div className="hp-mixwrap">
     {donutOk?<Donut ariaLabel="Porsi omzet per channel" center={<Rp v={data.total} animate countKey="performa.donut.total"/>} sub={partial?"Tercatat · belum final":"Omzet tercatat"} segments={slices.map(({c,i})=>({key:c.kind+"/"+c.label,label:name(c),value:c.amount,className:`s-c${(i%8)+1}`}))}/>
      :<div className="hp-mix__nochart" role="note"><Icon name="alert" size={20}/><b>Grafik porsi tidak digambar</b><span>{hasNegative?"Ada koreksi bernilai negatif.":"Jumlah channel belum sama dengan omzet tercatat."} Daftar nominal per channel tetap lengkap.</span></div>}
     <div>
      <div className="hp-mix__head" aria-hidden="true"><span>Channel</span><span>Omzet tercatat</span><span>Porsi</span></div>
      <ul className="hp-mix" ref={mixRef} data-grow={mixGrow}>{sorted.map((c,i)=>{const share=c.amount!=null&&data.total!=null&&data.total>0?c.amount/data.total*100:null;return <li key={c.kind+"/"+c.label} className={`s-c${(i%8)+1}`}>
       <span className="hp-mix__name"><i className="hp-dot"/>{name(c)}<small>{badge(c)}{c.amount==null?" · data belum ada":""}</small></span>
       <span className="hp-mix__rev"><Rp v={c.amount}/></span>
       <span className="hp-mix__share"><b className="hp-num">{share==null?"—":pct(share)}</b><span className="hp-mix__track"><span style={{width:`${Math.min(100,Math.max(0,share??0))}%`}}/></span></span>
      </li>})}</ul>
     </div>
    </div>
   </Card>
   <Card className="hp-set-card" title="Setoran marketplace" icon="wallet" id="set" sub="Hanya cohort pesanan marketplace dalam periode.">
    <div className="hp-settle">
     <div className="hp-settle__key"><span className="hp-lbl">Dana setoran selesai</span><b><Rp v={mp.paid} animate countKey="performa.settle.paid"/></b></div>
     <div><span className="hp-lbl">Omzet menunggu setoran</span><b><Rp v={mp.pending_seller}/></b><small>{fmt(mp.pending_rows)} baris pending · belum menjadi setoran pasti</small></div>
     <div><span className="hp-lbl">Pengurang efektif settlement</span><b><Rp v={fee}/></b><small>{pctFee} dari omzet yang sudah settlement</small></div>
    </div>
    <Button className="hp-magnetic" variant="primary" icon="arrowRight" onClick={onSeller}>Analisis Marketplace</Button>
    <p className="hp-help">Detail fee, SKU, dan impor. Setoran tidak dijumlahkan kembali ke omzet.</p>
   </Card>
  </div>
  <MonthlyKPITarget data={data}/>
  <Card title={`Tren ${periodDays<=31?"harian":"bulanan"}`} icon="chart" id="trend" sub="Komposisi omzet tercatat sepanjang periode.">
   {negative?<p className="hp-help hp-help--bad" role="alert">Ada koreksi bernilai negatif; gunakan Excel untuk angka tren lengkap.</p>:data.chart.length===0?<StateBlock state="empty" compact/>:
    <StackedBars ariaLabel={`Komposisi omzet ${periodDays<=31?"harian":"bulanan"} per sumber`} format={rpCompact} fullFormat={money} partial={data.chart.map(incomplete)} labels={data.chart.map(d=>rangeLabel(d)+(incomplete(d)?"*":""))}
     series={([["marketplace","Marketplace","s-teal"],["pos","POS WMS","s-shopee"],["direct","Website/WA","s-mint"],["bazar","Bazar iSeller","s-amber"],["store_history","Histori Store","s-slate"]] as const).map(([key,label,cls])=>({key,label,className:cls,values:data.chart.map(d=>d[key])}))}/>}
   <div className="hp-card__foot">
    <p className="hp-help">{data.chart.some(incomplete)?"* Cakupan sumber belum lengkap, bukan dianggap nol.":"Tren menunjukkan omzet tercatat, bukan angka audit."}<span className="hp-show-sm"> Geser untuk tanggal lainnya.</span></p>
    <Button variant="link" onClick={onOperations}>Detail operasional &amp; target<Icon name="arrowRight" size={14}/></Button>
   </div>
  </Card>
  <footer className="hp-source hp-source--row">
   <span>Sumber: payout iSeller, ledger POS WMS, laporan produk Bazar, histori Store iSeller hingga 19 Des 2026, Website/WhatsApp. Snapshot {stamp(data.as_of)}. Ketuk angka bergaris titik untuk melihat nominal lengkap.</span>
   <span className="hp-source__links"><button type="button" className="hp-chip-btn is-light" onClick={onHistorical}><Icon name="history" size={13}/>Histori iSeller</button></span>
  </footer>
 </div>
}

export default function CombinedDashboard({initialPeriod,onPeriodChange,onSeller,onPreorder,onOperations,onHistorical}:{initialPeriod:Period;onPeriodChange:(p:Period)=>void;onSeller:()=>void;onPreorder?:()=>void;onOperations:()=>void;onHistorical:()=>void}){
 const router=useRouter(),db=useMemo(()=>createClient(),[]);const [period,setPeriod]=useState(initialPeriod),[data,setData]=useState<CombinedReport|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState("");const seq=useRef(0),yesterday=previousDay(todayWib());
 async function load(p=period){const n=++seq.current;setBusy(true);setError("");setData(null);try{if(!p.from||!p.to||p.to>yesterday||days(p)<1||days(p)>366)throw Error("Pilih periode lampau maksimal 366 hari.");const r=await db.rpc("wms_combined_sales_report_v3",{lo:p.from,hi:p.to});if(n!==seq.current)return;if(r.error||!Array.isArray(r.data?.channels))throw Error(r.error?.message||"Laporan gabungan belum tersedia");const report=r.data as CombinedReport;
  // Extra read only for this event KPI; failure does not hide company omzet.
  if(clearanceKpiPeriod(report)){
   const moved=await loadKpiClearanceRegular(db,report);if(n!==seq.current)return;
   setData({...report,kpi_clearance_regular:moved});
  }else setData(report);
  onPeriodChange(p)}catch(e){if(n===seq.current)setError(e instanceof Error?e.message:String(e))}finally{if(n===seq.current)setBusy(false)}}
 useEffect(()=>{void load(initialPeriod);return()=>{seq.current++}},[]);
 function quick(p:Period){setPeriod(p);void load(p)}
 async function exportReport(){if(!data)return;const {Workbook}=await import("exceljs");const w=new Workbook(),s=w.addWorksheet("Omzet Gabungan"),c=w.addWorksheet("Kontribusi"),t=w.addWorksheet("Tren"),a=w.addWorksheet("Audit");s.addRows([["Periode",data.from,data.to],["Omzet gabungan tercatat",data.total],["Setoran selesai (bukan omzet)",data.marketplace.paid],["Omzet pending",data.marketplace.pending_seller],["Marketplace seller selesai",data.marketplace.settled_seller],["Payout tersedia",data.marketplace.covered.length,days(data)],["Hari produk tersedia",data.product_covered.length,days(data)],["Selisih cakupan",data.marketplace.gap_groups],["Catatan","Marketplace sebelum fee + ledger POS + Bazar iSeller + histori Store iSeller 1 Jan–19 Des 2026 + Website/WhatsApp. POS WMS mulai 20 Des; histori di luar cutoff dan baris POS ambigu dikecualikan. Data tercatat, belum audit final."]]);c.addRow(["Channel","Basis","Omzet tercatat"]);data.channels.forEach(x=>c.addRow([name(x),badge(x),x.amount]));t.addRow(["Periode","Marketplace","POS WMS","Website/WA","Bazar iSeller","Histori Store","Hari payout","Hari produk"]);data.chart.forEach(x=>t.addRow([x.period,x.marketplace,x.pos,x.direct,x.bazar,x.store_history,x.payout_days,x.product_days]));a.addRows([["POS Reguler pertama",data.regular_start],["POS Event pertama",data.event_start],["Alasan dikecualikan","Baris","Nilai tidak dijumlahkan"]]);data.excluded.forEach(x=>a.addRow([x.reason,x.rows,x.amount]));if(data.from.endsWith("-01")&&data.from.slice(0,7)===data.to.slice(0,7)){const k=w.addWorksheet("Target KPI");k.addRow(["Channel","Aktual tercatat","Target bulanan","Pencapaian sementara"]);const x=await db.rpc("wms_sales_kpi_monthly_target_v1",{p_month:data.from,p_op:"get"});const actual=kpiActual(data),tar=x.data?.targets;const list=[["shopee","Shopee"],["tiktok","TikTok Shop"],["store","Offline Reguler"],["whatsapp","WhatsApp"],["website","Website"],["clearance","Clearance Offline"]] as const;for(const [key,label] of list){const av=actual[key],tv=tar?.[key]??null;k.addRow([label,av,tv,av!=null&&tv>0?av/tv:null]);k.getCell("D"+k.rowCount).numFmt="0.0%"}k.addRow(["Bazar tidak masuk KPI",data.channels.find(c=>c.kind==="bazar")?.amount??null]);k.addRow(["Catatan",x.error?"Target belum tersedia; periksa dashboard.":"Pencapaian sementara, belum finalisasi insentif."]);const clearanceNote=kpiClearanceNote(data);if(clearanceNote)k.addRow(["Alokasi Clearance Sale 2026",clearanceNote])}w.worksheets.forEach(sh=>{sh.columns=[{width:44},{width:38},{width:23},{width:24},{width:18},{width:18},{width:18},{width:18}];sh.getRow(1).font={bold:true};sh.views=[{state:"frozen",ySplit:1}]});const b=new Blob([new Uint8Array(await w.xlsx.writeBuffer())],{type:"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"}),u=URL.createObjectURL(b),link=document.createElement("a");link.href=u;link.download=`HiPRIMA-Omzet-Gabungan-${data.from}-${data.to}.xlsx`;link.click();setTimeout(()=>URL.revokeObjectURL(u),1000)}
 const isMonth=period.from===defaultPeriod().from&&period.to===defaultPeriod().to,isYear=period.from===yesterday.slice(0,4)+"-01-01"&&period.to===yesterday;
 return <div className="flex min-h-screen"><Sidebar/><main className="flex-1 min-w-0"><div className="hp-root min-h-full"><div className="hp-app"><CountMemory><HpEffects/><div className="hp-screen">
  <header className="hp-band"><div className="hp-band__inner">
   <div className="hp-band__title"><p className="hp-eyebrow">Sales intelligence</p><h1>Performa Penjualan</h1><p className="hp-band__lead">Satu acuan omzet lintas channel untuk evaluasi perusahaan.</p></div>
   <div className="hp-band__controls"><Button className="hp-magnetic" variant="onDark" icon="download" title="Unduh Excel" disabled={!data||busy} onClick={()=>void exportReport().catch(e=>setError(String(e)))}>Excel</Button></div>
  </div></header>
  <nav className="hp-viewnav growth-entry-nav" aria-label="Tampilan penjualan">
   <div className="hp-viewnav__item is-current" aria-current="page"><span className="hp-viewnav__ic"><Icon name="layers" size={18}/></span><span><b>Ringkasan Penjualan</b><small>Semua channel · satu omzet perusahaan</small></span></div>
   <button type="button" className="hp-viewnav__item hp-magnetic" onClick={onSeller}><span className="hp-viewnav__ic"><Icon name="store" size={18}/></span><span><b>Analisis Marketplace</b><small>Margin produk, strategi harga, Ads &amp; audit</small></span><Icon name="arrowRight" size={18}/></button>
   {onPreorder&&<button type="button" className="hp-viewnav__item hp-magnetic" onClick={onPreorder}><span className="hp-viewnav__ic"><Icon name="tag" size={18}/></span><span><b>Pre-Order Raya</b><small>Website · pesanan dan kebutuhan per SKU</small></span><Icon name="arrowRight" size={18}/></button>}
   <button type="button" className="hp-viewnav__item hp-magnetic" onClick={()=>{router.push("/sales-analytics/growth/")}}><span className="hp-viewnav__ic"><Icon name="chart" size={18}/></span><span><b>Pertumbuhan &amp; Rencana</b><small>Evaluasi tahunan dan target 2027</small></span><Icon name="arrowRight" size={18}/></button>
  </nav>
  <form className="hp-period" onSubmit={e=>{e.preventDefault();void load()}}>
   <span className="hp-period__label"><Icon name="calendar" size={16}/>Periode</span>
   <div className="hp-quick" role="group" aria-label="Periode cepat">
    <button type="button" className={`hp-qbtn ${isMonth?"is-on":""}`} aria-pressed={isMonth} disabled={busy} onClick={()=>quick(defaultPeriod())}>Bulan ini</button>
    <button type="button" className={`hp-qbtn ${isYear?"is-on":""}`} aria-pressed={isYear} disabled={busy} onClick={()=>quick({from:yesterday.slice(0,4)+"-01-01",to:yesterday})}>Tahun ini</button>
   </div>
   <Field label="Dari">{id=><input id={id} type="date" value={period.from} max={yesterday} onChange={e=>{seq.current++;setData(null);setBusy(false);setPeriod({...period,from:e.target.value})}}/>}</Field>
   <Field label="Sampai">{id=><input id={id} type="date" max={yesterday} value={period.to} onChange={e=>{seq.current++;setData(null);setBusy(false);setPeriod({...period,to:e.target.value})}}/>}</Field>
   <Button className="hp-magnetic" variant="primary" type="submit" icon="refresh" disabled={busy||!period.from||!period.to}>Tampilkan</Button>
  </form>
  {error&&<div className="hp-alert hp-alert--error" role="alert"><Icon name="alert" size={18}/><div><b>{error}</b></div></div>}
  {data?<CombinedSummary data={data} onSeller={onSeller} onOperations={onOperations} onHistorical={onHistorical}/>:<div className="hp-body">{busy?<StateBlock state="loading"/>:<Card><StateBlock state="empty" compact title="Pilih periode dan tampilkan." message="Omzet gabungan muncul setelah periode ditampilkan."/><div className="hp-linkrow"><Button icon="store" onClick={onSeller}>Analisis Marketplace</Button><Button icon="target" onClick={onOperations}>Detail operasional &amp; target</Button><Button icon="history" onClick={onHistorical}>Histori iSeller</Button></div></Card>}</div>}
 </div></CountMemory></div></div></main></div>
}
