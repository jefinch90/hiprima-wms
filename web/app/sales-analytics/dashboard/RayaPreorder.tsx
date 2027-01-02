"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Sidebar from "@/components/Sidebar";
import { createClient } from "@/utils/supabase/client";
import { Badge, Button, Card, Rp, StateBlock } from "@/components/hiprima/components/primitives";
import { Icon } from "@/components/hiprima/components/Icon";
import { CountMemory,useCountUp } from "@/components/hiprima/lib/motion";
import { HpEffects } from "@/components/hiprima/shell/HpEffects";
import "@/components/hiprima/styles/hiprima.css";
import "./raya-preorder.css";

type Sku={sku:string;model:string;product:string;variant:string;qty:number;amount:number;orders:number;mapping:"mapped"|"unmapped"};
type Item={order_number:string;buyer_name:string|null;ordered_at:string;sku:string;model:string;variant:string;qty:number;subtotal_rp:number;payment:"paid"|"pending"|"refunded"|"cancelled";fulfillment:string};
type Report={state:"available"|"unavailable";buyer_access:boolean;captured_at:string;from:string;through:string;compare_through:string;is_stale:boolean;sync_issue?:{attempted_at:string;reason:string}|null;paid_orders:number;paid_units:number;paid_amount:number;pending_orders:number;excluded_orders:number;excluded_units:number;unfulfilled_units:number;skus:Sku[];products:{model:string;qty:number;amount:number;orders:number}[];orders:Item[];reconciliation:{groups:number;mismatches:number;detail_units:number;detail_amount:number;sales_units:number;sales_amount:number}};
const nf=new Intl.NumberFormat("id-ID",{maximumFractionDigits:0});
const num=(n:number)=>nf.format(n);
const date=(x:string)=>new Date(x.length===10?x+"T00:00:00+07:00":x).toLocaleDateString("id-ID",{timeZone:"Asia/Jakarta",day:"numeric",month:"short",year:"numeric"});
const stamp=(x:string)=>new Date(x).toLocaleString("id-ID",{timeZone:"Asia/Jakarta",dateStyle:"medium",timeStyle:"short"})+" WIB";
const label=(x:string)=>x==="TN67"?"Kebaya Abaya":x==="R68"?"Shenna Pleats Silk Skirt":x;
const paymentLabel={paid:"Dibayar",pending:"Belum lunas",refunded:"Refund",cancelled:"Batal"};
function Count({value,id}:{value:number;id:string}){const ref=useRef<HTMLSpanElement>(null);const n=useCountUp(value,ref,850,id);return <span ref={ref}>{num(Math.round(n??0))}</span>}

function ModelMetric({qty,amount,total,id}:{qty:number;amount:number;total:number;id:string}){
 const ref=useRef<HTMLDivElement>(null), animated=useCountUp(qty,ref,850,"raya.model."+id);
 const q=Math.max(0,animated??0);
 return <div ref={ref}><div className="raya-model-value"><strong>{num(Math.round(q))} <em>pcs</em></strong><b><Rp v={amount} animate countKey={"raya.model.rp."+id}/></b></div><div className="raya-share" role="img" aria-label={qty+" dari "+total+" pcs"}><i style={{width:(total?Math.min(100,100*q/total):0)+"%"}}/></div></div>
}

export function RayaPreorderView({report,busy,error,onReload,onBack}:{report:Report|null;busy:boolean;error:string;onReload:()=>void;onBack:()=>void}){
 const [tab,setTab]=useState<"summary"|"buyers">("summary");
 const [model,setModel]=useState("all"),[sort,setSort]=useState<"qty"|"sku">("qty"),[search,setSearch]=useState(""),[status,setStatus]=useState("paid"),[exporting,setExporting]=useState(false),[exportError,setExportError]=useState("");
 const data=report?.state==="available"?report:null;
 const issue=report?.sync_issue;
 const issueText=issue?({source_unavailable:"Sumber iSeller belum bisa diambil",coverage_incomplete:"Ekspor belum mencakup semua pesanan sebelumnya",schema_invalid:"Format ekspor berubah atau data perlu verifikasi",access_required:"Akses iSeller perlu diverifikasi",other:"Pembaruan belum berhasil"} as Record<string,string>)[issue.reason]??"Pembaruan belum berhasil":null;
 const variants=useMemo(()=>[...(data?.skus??[])].filter(x=>model==="all"||x.model===model).sort((a,b)=>sort==="qty"?b.qty-a.qty||a.sku.localeCompare(b.sku):a.sku.localeCompare(b.sku)),[data,model,sort]);
 const grouped=useMemo(()=>{const m=new Map<string,Item[]>();if(!data?.buyer_access)return [];for(const x of data.orders){if(!m.has(x.order_number))m.set(x.order_number,[]);m.get(x.order_number)!.push(x)}const q=search.trim().toLowerCase();return [...m.values()].filter(x=>(status==="all"||x[0].payment===status)&&(!q||x.some(v=>[v.order_number,v.buyer_name??"",v.sku,v.variant].some(y=>y.toLowerCase().includes(q)))));},[data,status,search]);
 async function exportVariants(){if(!data)return;setExporting(true);setExportError("");try{const {Workbook}=await import("exceljs");const w=new Workbook();const s=w.addWorksheet("Kebutuhan Raya");s.addRows([["SKU sumber","Produk","Varian","Qty dibayar","Subtotal produk","Pemetaan SKU WMS"],...variants.map(x=>[x.sku,label(x.model),x.variant,x.qty,x.amount,x.mapping==="mapped"?"Cocok":"Belum dipetakan"]),["Snapshot",stamp(data.captured_at)],["Catatan","Permintaan pelanggan dari Website, bukan tambahan PO/stok/omzet. Tidak berisi data pemesan."]]);s.columns=[{width:25},{width:28},{width:24},{width:18},{width:22},{width:25}];s.getRow(1).font={bold:true};s.views=[{state:"frozen",ySplit:1}];const blob=new Blob([new Uint8Array(await w.xlsx.writeBuffer())],{type:"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"}),url=URL.createObjectURL(blob),a=document.createElement("a");a.href=url;a.download="HiPRIMA-PreOrder-Raya-SKU.xlsx";a.click();setTimeout(()=>URL.revokeObjectURL(url),1000)}catch{setExportError("Excel belum berhasil diunduh. Coba lagi.")}finally{setExporting(false)}}
 return <div className="hp-root raya-root min-h-full"><div className="hp-app"><CountMemory><HpEffects/><div className="hp-screen">
  <header className="hp-band"><div className="hp-band__inner">
    <div className="hp-band__title"><p className="hp-eyebrow">Sales intelligence · Website</p><h1>Pre-Order Raya</h1><p className="hp-band__lead">Kebaya Abaya &amp; Shenna Pleats Silk Skirt</p></div>
    <div className="hp-band__controls"><Button variant="onDark" icon="back" ariaLabel="Performa Penjualan" title="Kembali ke Performa Penjualan" onClick={onBack}>Performa Penjualan</Button><Button variant="onDark" icon="refresh" ariaLabel="Muat ulang" title="Muat ulang snapshot" disabled={busy} onClick={onReload}>Muat ulang</Button></div>
   </div></header>
   <div className="hp-body">
   {!data&&busy?<StateBlock state="loading"/>:!data&&error?<StateBlock state="error" title="Data belum tersedia" message={error}/>:!data?<Card><StateBlock compact state="empty" title="Belum ada snapshot Website" message={issueText?issueText+". Data belum tersedia, bukan berarti tidak ada pesanan.":"Angka belum tersedia, bukan berarti tidak ada pesanan. Tunggu pengambilan data iSeller berikutnya."}/></Card>:<>
    {error&&<div className="hp-alert" role="alert"><Icon name="alert" size={18}/><div><b>Gagal memuat data terbaru</b><span>{error}</span></div></div>}
    <section className="raya-source"><div><Badge tone={data.is_stale||issue?"warn":"good"} icon={data.is_stale||issue?"clock":"check"}>{issue?"Pembaruan tertunda":data.is_stale?"Perlu pembaruan":"CSV resmi iSeller"}</Badge><h2>Pesanan website terverifikasi</h2><p>{date(data.from)} – {date(data.through)} · snapshot {stamp(data.captured_at)} · hari berjalan belum final</p></div><div><strong>{data.excluded_orders} pesanan batal/refund dikecualikan</strong><small>{data.pending_orders} belum lunas · tidak masuk angka dibayar</small></div></section>
    {issue&&<div className="raya-warning" role="status"><Icon name="alert" size={17}/><span><b>{issueText}.</b> Data terakhir tetap dipertahankan. Percobaan terakhir {stamp(issue.attempted_at)}.</span></div>}
    <div className="raya-kpis">
     <Card className="hp-tilt"><span className="raya-kpi-label"><Icon name="check" size={16}/> Pesanan dibayar</span><strong><Count value={data.paid_orders} id="raya.orders"/></strong><small>Pesanan unik</small></Card>
     <Card className="hp-tilt"><span className="raya-kpi-label"><Icon name="box" size={16}/> Total unit dibayar</span><strong><Count value={data.paid_units} id="raya.units"/> <em>pcs</em></strong><small>Tanpa batal/refund</small></Card>
     <Card className="hp-tilt raya-amount"><span className="raya-kpi-label"><Icon name="wallet" size={16}/> Subtotal produk</span><strong><Rp v={data.paid_amount} animate countKey="raya.amount"/></strong><small>Bukan omzet tambahan</small></Card>
     <Card className="hp-tilt"><span className="raya-kpi-label"><Icon name="clock" size={16}/> Belum dipenuhi</span><strong><Count value={data.unfulfilled_units} id="raya.unfulfilled"/> <em>pcs</em></strong><small>Status iSeller: belum dipenuhi</small></Card>
    </div>
    <div className={data.reconciliation.groups>0&&data.reconciliation.mismatches===0?"hp-alert is-ok":"hp-alert"} role="status"><Icon name={data.reconciliation.groups>0&&data.reconciliation.mismatches===0?"check":"alert"} size={18}/><div><b>{data.reconciliation.groups===0?"Belum ada kelompok penjualan pembanding":data.reconciliation.mismatches===0?"Cocok dengan penjualan Website WMS": "Ada selisih dengan penjualan Website WMS"}</b><span>{data.reconciliation.groups} kelompok tanggal/SKU, {data.reconciliation.mismatches} berbeda sampai {date(data.compare_through)} (H-1). Snapshot detail ini hanya untuk pantau pesanan, tidak dijumlahkan ulang ke omzet.</span></div></div>
    <div className="raya-tabs" aria-label="Tampilan pre-order"><Button variant={tab==="summary"?"primary":"ghost"} ariaPressed={tab==="summary"} icon="grid" onClick={()=>setTab("summary")}>Ringkasan &amp; kebutuhan produksi</Button>{data.buyer_access&&<Button variant={tab==="buyers"?"primary":"ghost"} ariaPressed={tab==="buyers"} icon="user" onClick={()=>setTab("buyers")}>Daftar pemesan</Button>}</div>
    {tab==="summary"||!data.buyer_access?<>
     <div className="raya-models">{(["TN67","R68"] as const).map(id=>{const row=data.products.find(p=>p.model===id);const q=row?.qty??0;return <Card key={id} title={label(id)} icon="tag" sub={id}><ModelMetric qty={q} amount={row?.amount??0} total={data.paid_units} id={id}/><small>{row?.orders??0} pesanan mengandung produk ini</small></Card>})}</div>
     <Card title="Kebutuhan per varian" icon="box" sub="Unit dibayar menurut SKU iSeller. Bukan kuantitas PO atau stok fisik." actions={<Button icon="download" disabled={exporting||variants.length===0} onClick={()=>void exportVariants()}>Excel SKU</Button>}>
      {!!data.skus.filter(x=>x.mapping!=="mapped").length&&<div className="raya-warning"><Icon name="alert" size={17}/><span><b>{data.skus.filter(x=>x.mapping!=="mapped").length} SKU belum dipetakan ke master WMS.</b> Jumlah pesanan tetap ditampilkan; tidak menambah stok atau membuat PO.</span></div>}
      {exportError&&<p role="alert">{exportError}</p>}
      <div className="raya-filters"><label>Produk<select aria-label="Produk" value={model} onChange={e=>setModel(e.target.value)}><option value="all">Semua produk</option><option value="TN67">Kebaya Abaya</option><option value="R68">Shenna Pleats Silk Skirt</option></select></label><label>Urutkan<select aria-label="Urutkan" value={sort} onChange={e=>setSort(e.target.value==="sku"?"sku":"qty")}><option value="qty">Qty terbesar</option><option value="sku">Kode SKU</option></select></label></div>
      <div className="raya-table"><table><thead><tr><th>SKU / Varian</th><th>Produk</th><th>Qty dibayar</th><th>Subtotal</th><th>Master WMS</th></tr></thead><tbody>{variants.map(x=><tr key={x.sku}><td data-label="SKU / Varian"><b>{x.sku}</b><small>{x.variant}</small></td><td data-label="Produk">{label(x.model)}</td><td data-label="Qty dibayar"><b>{num(x.qty)} pcs</b></td><td data-label="Subtotal"><Rp v={x.amount}/></td><td data-label="Master WMS"><Badge tone={x.mapping==="mapped"?"good":"warn"}>{x.mapping==="mapped"?"Cocok":"Belum dipetakan"}</Badge></td></tr>)}</tbody></table>{variants.length===0&&<StateBlock state="empty" compact title="Belum ada pesanan dibayar untuk produk ini"/>}</div>
     </Card>
    </>:<Card title="Daftar pemesan" icon="user" sub="Akses terbatas Owner dan Admin. Nama untuk pemenuhan pesanan, bukan persetujuan pemasaran.">
      <div className="raya-filters"><label>Cari pemesan / pesanan / SKU<input aria-label="Cari pemesan / pesanan / SKU" type="search" value={search} placeholder="Ketik kata kunci" onChange={e=>setSearch(e.target.value)}/></label><label>Status pembayaran<select aria-label="Status pembayaran" value={status} onChange={e=>setStatus(e.target.value)}><option value="paid">Dibayar</option><option value="pending">Belum lunas</option><option value="refunded">Refund</option><option value="cancelled">Batal</option><option value="all">Semua</option></select></label></div>
      <div className="raya-orders">{grouped.map(items=>{const a=items[0];return <article key={a.order_number}><div className="raya-order-head"><div><b>{a.order_number}</b><small>{stamp(a.ordered_at)}</small><strong>{a.buyer_name||"Nama tidak tersedia"}</strong></div><Badge tone={a.payment==="paid"?"good":a.payment==="pending"?"warn":"neutral"}>{paymentLabel[a.payment]}</Badge></div><ul>{items.map(x=><li key={x.sku}><span><b>{label(x.model)}</b><small>{x.sku} · {x.variant} · {x.fulfillment==="none"?"Belum dipenuhi":x.fulfillment}</small></span><b>{x.qty} pcs</b><Rp v={x.subtotal_rp}/></li>)}</ul></article>})}{grouped.length===0&&<StateBlock state="empty" compact title="Tidak ada pesanan yang cocok"/>}</div>
     </Card>}
    <footer className="hp-source">Sumber: iSeller Pesanan Website · Main Outlet · Ekspor Pesanan dengan Detail Pesanan · hanya TN67 dan R68. Tidak ada perubahan transaksi, PO, stok, atau pengiriman.</footer>
   </>}
  </div></div></CountMemory></div></div>
}
export default function RayaPreorder({onBack}:{onBack:()=>void}){
 const db=useMemo(()=>createClient(),[]),[report,setReport]=useState<Report|null>(null),[busy,setBusy]=useState(true),[error,setError]=useState("");
 const request=useRef(0);
 const load=useCallback(async()=>{const n=++request.current;setBusy(true);setError("");try{const r=await db.rpc("wms_raya_preorder_report_v1");if(n!==request.current)return;if(r.error||!["available","unavailable"].includes(r.data?.state))throw new Error("Periksa akses dan snapshot sumber. Coba Muat ulang.");setReport(r.data as Report)}catch(e){if(n===request.current){setReport(null);setError(e instanceof Error?e.message:"Gagal memuat")}}finally{if(n===request.current)setBusy(false)}},[db]);
 const invalidate=useCallback(()=>{request.current++},[]);
 useEffect(()=>{
  const timer=setTimeout(()=>void load(),0);
  let identity:string|null|undefined;
  let authTimer:ReturnType<typeof setTimeout>|undefined;
  const {data:subscription}=db.auth.onAuthStateChange((event,session)=>{
   const next=session?.user.id??null;
   if(event==="SIGNED_OUT"||(identity!==undefined&&identity!==next)){
    invalidate();setReport(null);setError("Sesi berubah. Muat ulang setelah masuk.");setBusy(false);
    if(next)authTimer=setTimeout(()=>void load(),0);
   }
   identity=next;
  });
  return()=>{clearTimeout(timer);clearTimeout(authTimer);subscription.subscription.unsubscribe();invalidate()};
 },[db,load,invalidate]);
 return <div className="flex min-h-screen"><Sidebar/><main className="flex-1 min-w-0"><RayaPreorderView report={report} busy={busy} error={error} onReload={()=>void load()} onBack={onBack}/></main></div>
}
