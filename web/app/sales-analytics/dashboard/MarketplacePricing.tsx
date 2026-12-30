"use client";
import {useEffect,useMemo,useState} from 'react';
import {createClient} from '@/utils/supabase/client';
import {ChevronLeft,ChevronRight,Search,RefreshCw,TrendingUp,TriangleAlert} from 'lucide-react';
import './pricing.css';
import PortfolioPricing from './PortfolioPricing';
import NativeFeeSummary from './NativeFeeSummary';

type V=number|null;
type Row={account:string;sku:string;sku_key?:string;product:string;variant?:string;order_ref?:string;order_date?:string;status?:'complete'|'pending';units?:number;units_settled?:V;matched_units?:V;matched_rows?:number;settled_rows?:number;seller:V;paid:V;fee:V;fee_pct:V;pending?:V;hpp:V;unit_hpp?:V;profit:V;margin:V;admin:V;commission:V;shipping:V;tax:V;residual:V;discount?:V;promo?:V;discount_reported?:V;promo_reported?:V;verified?:boolean;native_order?:{paid:number;release_date:string|null;fees:Record<string,string>;source_kind?:string;source_payment_date?:string|null}|null};
type Summary={source_rows:number;seller_total:V;settled_seller:V;paid:V;deductions:V;pending:V;settled_units:V;settled_rows:number;matched_units:V;matched_rows:number;matched_seller:V;matched_paid:V;matched_hpp:V;matched_profit:V;admin:V;commission:V;shipping:V;tax:V;residual:V;discount_reported:V;promo_reported:V};
type Audit={account:string;checked_at:string;release_from:string;release_to:string;order_year:number;orders_total:number;matched_orders:number;pending_orders:number;missing_orders:number;pending_value:number;missing_value:number};
type Result={native_audit?:Audit[];from:string;to:string;view:'product'|'transaction';account:string;summary:Summary;accounts:string[];payout_days:number;total:number;rows:Row[]};
const nf=new Intl.NumberFormat('id-ID',{maximumFractionDigits:0});
const money=(x:V|undefined)=>x==null?'—':'Rp'+nf.format(x);
const count=(x:V|undefined)=>x==null?'—':nf.format(x);
const ratio=(a:V|undefined,b:V|undefined)=>a!=null&&b!=null&&b>0?a/b*100:null;
const pct=(x:V|undefined)=>x==null?'—':new Intl.NumberFormat('id-ID',{minimumFractionDigits:1,maximumFractionDigits:1}).format(x)+'%';
const key=(r:Row)=>JSON.stringify([r.account,r.order_date??'',r.order_ref??'',r.sku_key??r.sku]);
const day=(v:string|undefined)=>{const d=Date.parse((v??'')+'T00:00:00Z');return Number.isFinite(d)?new Intl.DateTimeFormat('id-ID',{dateStyle:'medium',timeZone:'UTC'}).format(d):'—'};
const label=(r:Row)=>r.product.replace(/^hi\.?\s*prima\s*[-·]?\s*/i,'');
const difference=(a:V,b:V)=>a==null||b==null?null:a-b;
const positiveClass=(m:V,target:number)=>m==null?'neutral':m>=target?'good':m>=target-5?'warn':'bad';
const pageSize=20;
function Badge({row,target}:{row:Row;target:number}){
 const incomplete=row.margin==null&&row.status!=='pending'&&(row.settled_rows??1)>0;
 return <span className={'mp-tag '+positiveClass(row.margin,target)}>{row.margin!=null?pct(row.margin):incomplete?'HPP / data belum lengkap':'Pending'}</span>;
}
function Line({name,value,accent}:{name:string;value:string;accent?:string}){
 return <div className="mp-line"><span>{name}</span><strong className={accent??''}>{value}</strong></div>;
}
function Details({r,target,onClose}:{r:Row;target:number;onClose:()=>void}){
 const tx=r.order_ref!=null, complete=tx?r.status==='complete':(r.settled_rows??0)>0;
 const title=tx?'Rincian transaksi (baris SKU)':'Rincian produk / SKU';
 const u=r.units_settled??0, unitCost=!tx&&r.hpp!=null&&r.hpp>0&&u>0&&r.margin!=null?r.hpp/u:null, ratioFee=r.fee_pct, denom=ratioFee==null?null:1-(ratioFee+target)/100;
 const suggested=unitCost!=null&&ratioFee!=null&&ratioFee>=0&&denom!=null&&denom>0?Math.ceil(unitCost/denom/1000)*1000:null;const currentAvg=!tx&&r.seller!=null&&u>0?r.seller/u:null;
 return <aside className="mp-detail" aria-label={title}>
  <div className="mp-detail-head"><div><small>{title}</small><h3>{label(r)}</h3><p>{r.sku} · {r.account}{tx?' · '+day(r.order_date!):''}</p>{tx&&<p className="mp-ref">Order {r.order_ref}</p>}</div><button className="mp-close" aria-label="Tutup rincian" onClick={onClose}>×</button></div>
  <Line name={tx?'Omzet seller sebelum fee':'Omzet seller (pesanan cair)'} value={money(r.seller)}/>
  {!tx&&<Line name="Omzet seller pending" value={money(r.pending)}/>}
  <Line name="Potongan efektif" value={complete?money(r.fee)+' ('+pct(r.fee_pct)+')':'Menunggu setoran'} accent="mp-fee"/>
  {complete&&<div className="mp-breakdown">
   <Line name="Admin dilaporkan" value={money(r.admin)}/>
   <Line name="Komisi dilaporkan" value={money(r.commission)}/>
   <Line name="Promo pengiriman dilaporkan" value={money(r.shipping)}/>
   <Line name="Pajak dilaporkan" value={money(r.tax)}/>
   <Line name="Selisih belum terurai" value={money(r.residual)} accent="mp-fee"/>
  </div>}
  <details className="mp-promo"><summary>Rincian diskon & promo seller</summary>
   <Line name="Diskon dilaporkan" value={money(tx?r.discount:r.discount_reported)}/>
   <Line name="Promosi dilaporkan" value={money(tx?r.promo:r.promo_reported)}/>
   <p>{tx?'Sudah tercermin dalam omzet seller.':'Seluruh status dalam kelompok SKU. Sudah tercermin dalam omzet seller.'} Jangan dikurangi ulang. Nama program spesifik tidak tersedia dari payout iSeller.</p>
  </details>
  {tx&&<details className="mp-promo"><summary>Program & biaya marketplace terverifikasi · seluruh order</summary>
   {r.native_order?<><p>{r.native_order.source_kind==='tiktok_finance_sheet'?'TikTok · sumber worksheet Finance bertanggal; belum ada tanggal release terkonfirmasi.':'Shopee · setoran dilepas '+day(r.native_order.release_date??undefined)+'.'} Terverifikasi terhadap total setoran order {money(r.native_order.paid)}.</p>
   {Object.keys(r.native_order.fees).length?Object.entries(r.native_order.fees).map(([name,amount])=><Line key={name} name={name} value={money(-Number(amount))}/>):<p>Tidak ada nominal biaya program nonnol yang tercatat.</p>}
   <p>Nominal potongan di atas mencakup seluruh order, bukan satu SKU. Tidak dijumlahkan atau dikurangkan ulang; nominal negatif adalah pembalikan.</p></>:<p>Belum ada laporan native yang cocok. Jenis program tidak diasumsikan.</p>}
  </details>}
  <Line name="Dana setoran aktual" value={money(r.paid)}/>
  <Line name={tx?'HPP historis × '+count(r.units)+' pcs':'HPP total (pesanan cair)'} value={money(r.hpp)}/>
  <div className="mp-profit"><div><small>LABA SEBELUM IKLAN</small><strong>{money(r.profit)}</strong></div><div className={'mp-profit-pct '+positiveClass(r.margin,target)}>{pct(r.margin)}</div></div>
  {!tx&&<section className="mp-strategy"><h4>Simulasi strategi harga</h4><Line name="Harga seller rata-rata / pcs" value={money(currentAvg)}/><Line name="HPP rata-rata terverifikasi / pcs" value={money(unitCost)}/><Line name="Target margin sebelum iklan" value={pct(target)}/><Line name="Estimasi harga seller minimum" value={money(suggested)} accent="mp-strategy-value"/><p>{suggested==null?'Harga minimum belum tersedia karena HPP, fee, atau target tidak valid.':r.margin!=null&&r.margin>=target?'Margin saat ini memenuhi target; tidak perlu otomatis menurunkan harga.':'Tinjau harga, promo seller, fee, dan HPP untuk mencapai target.'} Perkiraan memakai persentase potongan efektif historis seolah tetap, dibulatkan ke atas Rp1.000. Angka adalah harga seller setelah promo, bukan harga coret atau rekomendasi otomatis. Biaya tetap/iklan belum disimulasikan.</p></section>}
  <p className="mp-foot">{r.margin!=null?(r.margin>=target?'Memenuhi':'Di bawah')+' target simulasi '+pct(target)+'. ':complete?'Margin belum tersedia: HPP atau dasar penjualan belum lengkap. ':'Margin aktual menunggu setoran. '}Fee efektif = omzet seller − setoran. Angka 0 adalah nominal terlapor, bukan bukti bebas biaya. Biaya iklan yang tercatat terpisah belum dikurangi. Jika iklan sudah terpotong dari setoran, nilai laba perlu rekonsiliasi.</p>
 </aside>;
}

function ActualMarketplacePricing({from,to,accountFilter,auditOnly=false}:{from:string;to:string;accountFilter?:string;auditOnly?:boolean}){
 const db=useMemo(()=>createClient(),[]);
 const [view,setView]=useState<'product'|'transaction'>('product'),[localAccount,setAccount]=useState(''),[input,setInput]=useState(''),[search,setSearch]=useState(''),[status,setStatus]=useState('all'),[sort,setSort]=useState('seller'),[page,setPage]=useState(0),[target,setTarget]=useState(30),[revision,setRevision]=useState(0);
 const account=accountFilter??localAccount;
 const [data,setData]=useState<Result|null>(null),[accounts,setAccounts]=useState<string[]>([]),[busy,setBusy]=useState(true),[error,setError]=useState(''),[selected,setSelected]=useState<Row|null>(null);
 useEffect(()=>{let live=true;setBusy(true);setError('');setData(null);setSelected(null);
  void (async()=>{try{
   const r=await db.rpc('wms_marketplace_pricing_v1',{lo:from,hi:to,p_account:account,p_view:view,p_search:search,p_status:view==='product'?'all':status,p_sort:sort,p_offset:auditOnly?0:page*pageSize,p_limit:auditOnly?1:pageSize});
   if(!live)return;if(r.error||!r.data||!Array.isArray(r.data.rows)||!r.data.summary||!Array.isArray(r.data.accounts))throw Error(r.error?.message||'Laporan tidak tersedia');
   const next=r.data as Result;if(view!==next.view||from!==next.from||to!==next.to||next.account!==account)throw Error('Respons filter berubah, muat ulang');
   setData(next);setAccounts(next.accounts);
  }catch(e){if(live)setError(e instanceof Error?e.message:String(e));}finally{if(live)setBusy(false)}})();return()=>{live=false};
 },[db,from,to,view,account,search,status,sort,page,revision,auditOnly]);
 useEffect(()=>{if(selected&&window.matchMedia('(max-width:850px)').matches){requestAnimationFrame(()=>document.querySelector('.mp-detail')?.scrollIntoView({behavior:'smooth',block:'start'}))}},[selected]);
 const setMode=(v:'product'|'transaction')=>{setView(v);setInput('');setSearch('');setStatus('all');setPage(0);setSelected(null)};
 const s=data?.summary, coverage=s?ratio(s.matched_units,s.settled_units):null,feePct=s?ratio(s.deductions,s.settled_seller):null, margin=s?ratio(s.matched_profit,s.matched_seller):null,days=1+Math.round((Date.parse(to)-Date.parse(from))/86400000);
 const estimatedTotalProfit=s?.seller_total!=null&&s.seller_total>=0&&margin!=null&&Number.isFinite(margin)?s.seller_total*margin/100:null;
 const marginPrecise=margin==null?'—':new Intl.NumberFormat('id-ID',{minimumFractionDigits:2,maximumFractionDigits:2}).format(margin)+'%';
 const filteredView=data?.view===view&&data.account===account?data.rows:[];
 const productAvg=(r:Row)=>r.units_settled!=null&&r.units_settled>0&&r.seller!=null?r.seller/r.units_settled:null;
 if(auditOnly)return <section className="mp-root" aria-label="Audit rekonsiliasi sumber">{error&&<div role="alert" className="mp-warning">{error}</div>}{busy&&<div role="status" className="mp-panel mp-loading">Memuat audit marketplace…</div>}{data&&<details className="mp-panel mp-audit" open>
    <summary><span><strong>Audit rekonsiliasi sumber</strong><small>Selisih tidak menambah omzet · snapshot seluruh akun, bukan filter periode</small></span><span className="mp-tag warn">Lihat audit →</span></summary>
    <div className="mp-audit-content">
    {(data!.native_audit??[]).length===0?<p>Belum ada snapshot rekonsiliasi marketplace yang tersimpan.</p>:(data!.native_audit??[]).map(a=><article className="mp-audit-card" key={a.account}>
     <div className="mp-detail-head"><div><strong>{a.account}</strong><p>Tanggal cair: {day(a.release_from)} – {day(a.release_to)} · Order tahun {a.order_year}</p></div><span className="mp-tag good">{pct(ratio(a.matched_orders,a.orders_total))} cocok</span></div>
     <div className="mp-audit-bar"><i style={{width:(ratio(a.matched_orders,a.orders_total)??0)+'%'}}/></div>
     <div className="mp-audit-grid"><div><small>Order cocok</small><strong>{count(a.matched_orders)} / {count(a.orders_total)}</strong></div><div><small>Pending di iSeller</small><strong>{count(a.pending_orders)}</strong><small>{money(a.pending_value)}</small></div><div><small>Belum ada di payout iSeller</small><strong>{count(a.missing_orders)}</strong><small>{money(a.missing_value)}</small></div><div><small>Selisih setoran bersih · ditahan</small><strong className="mp-fee">{money(a.pending_value+a.missing_value)}</strong></div></div>
     <p className="mp-foot">Snapshot diperiksa {new Intl.DateTimeFormat('id-ID',{timeZone:'Asia/Jakarta',dateStyle:'medium',timeStyle:'short'}).format(new Date(a.checked_at))} WIB. Termasuk refund dan adjustment; bukan omzet tambahan.</p>
    </article>)}
    <p className="mp-foot">Toko lain: laporan asli belum tersedia atau belum tervalidasi. iSeller tetap menjadi sumber omzet gabungan; biaya asli dipakai untuk detail terverifikasi, tidak dijumlahkan ulang.</p>
    </div>
   </details>}</section>;
 return <section className="mp-root" aria-label="Potongan dan margin marketplace">
  <header className="mp-hero mp-hero-projection"><div className="mp-hero-title"><small>PRICING INTELLIGENCE · MARKETPLACE</small><h2>Margin &amp; Strategi Harga</h2><div className="mp-date">{day(from)} – {day(to)}</div></div>{s&&<div className="mp-projection" aria-label="Proyeksi laba total sebelum iklan"><div className="mp-projection-top"><span>Proyeksi laba total · sebelum iklan</span><span className="mp-projection-status">ESTIMASI</span></div><strong>{money(estimatedTotalProfit)}</strong><p>{estimatedTotalProfit==null?'Belum ada dasar margin terverifikasi yang cukup.':<>Margin terverifikasi {marginPrecise} × omzet seller {money(s.seller_total)}.</>}</p><div className="mp-projection-note">Bukan laba final. Mengasumsikan margin sama pada seluruh omzet periode terpilih.</div></div>}</header>
  {error&&<div role="alert" className="mp-warning"><TriangleAlert size={17}/>{error} <button onClick={()=>setRevision(x=>x+1)}>Coba ulang</button></div>}
  {busy&&<div role="status" className="mp-panel mp-loading">Memuat data pricing…</div>}
  {!!s&&<><div className="mp-cards">
    <article className="mp-card"><small>Omzet seller sebelum fee</small><strong>{money(s.seller_total)}</strong><div className="mp-segment"><i style={{width:Math.max(0,Math.min(100,ratio(s.settled_seller,s.seller_total)??0))+'%'}}/></div><p>Omzet pesanan cair {money(s.settled_seller)} · Pending {money(s.pending)}</p></article>
    <article className="mp-card"><small>Potongan aktual marketplace</small><strong className="mp-fee">{money(s.deductions)}</strong><span className="mp-tag warn">{pct(feePct)} fee efektif</span><p>Dari omzet pesanan cair · Dana setoran aktual <b>{money(s.paid)}</b></p></article>
    <article className="mp-card mp-card-margin"><small>Margin aktual terverifikasi*</small><strong className='mp-margin mp-actual-neutral'>{pct(margin)}</strong><p><b>{money(s.matched_profit)}</b> laba setelah HPP &amp; fee<br/>Dasar omzet {money(s.matched_seller)}<br/>{count(s.matched_units)} / {count(s.settled_units)} unit cair dengan HPP valid</p></article>
   </div>
   <div className="mp-flow-title"><strong>Alur nilai dengan margin terverifikasi*</strong><span>Subset cair · HPP historis valid</span></div>
   <div className="mp-panel mp-flow">{[['Omzet seller',s.matched_seller],['− Fee aktual',difference(s.matched_seller,s.matched_paid)],['= Dana setoran',s.matched_paid],['− HPP',s.matched_hpp],['= Laba sebelum iklan',s.matched_profit]].map(([k,v],i)=><div key={String(k)} className={i===4?'mp-flow-final':''}><small>{k}</small><b>{money(v as V)}</b></div>)}</div>
   <div className="mp-warning"><TriangleAlert size={17}/><span><b>* Cakupan HPP {pct(coverage)} unit cair.</b> {count(Math.max(0,(s.settled_units??0)-(s.matched_units??0)))} unit / {count(s.settled_rows-s.matched_rows)} baris cair belum memenuhi validasi margin. Pending dan HPP tidak valid tidak diasumsikan nol. Cakupan payout {data!.payout_days}/{days} hari. Biaya iklan terpisah belum dikurangi; pemotongan iklan langsung dari setoran perlu rekonsiliasi.</span></div>

  </>}
  <NativeFeeSummary from={from} to={to} account={account}/>
  <section className="mp-panel mp-tablepanel"><div className="mp-detail-head"><div><h3>Rincian profitabilitas</h3><p>Bandingkan SKU per akun; klik baris untuk melihat rincian potongan atau promo.</p></div><div className="mp-tabs" role="tablist" aria-label="Jenis rincian"><button role="tab" aria-selected={view==='product'} onClick={()=>setMode('product')}>Per Produk / SKU</button><button role="tab" aria-selected={view==='transaction'} onClick={()=>setMode('transaction')}>Per Transaksi</button></div></div>
  <div className="mp-toolbar">
   <form onSubmit={e=>{e.preventDefault();setSearch(input.trim());setPage(0)}}><input aria-label="Cari SKU atau produk atau order" maxLength={100} placeholder={view==='product'?'Cari SKU atau produk…':'Cari SKU, produk, nomor order…'} value={input} onChange={e=>setInput(e.target.value)}/><button aria-label="Cari" type="submit"><Search size={16}/></button>{search&&<button type="button" onClick={()=>{setInput('');setSearch('');setPage(0)}} aria-label="Hapus pencarian">×</button>}</form>
   {accountFilter===undefined&&<select aria-label="Akun marketplace" value={account} onChange={e=>{setAccount(e.target.value);setPage(0)}}><option value="">Semua marketplace</option>{accounts.map(a=><option key={a} value={a}>{a}</option>)}</select>}
   {view==='transaction'&&<select aria-label="Status setoran" value={status} onChange={e=>{setStatus(e.target.value);setPage(0)}}><option value="all">Semua status</option><option value="complete">Setoran selesai</option><option value="pending">Pending</option></select>}
   <select aria-label="Urutan pricing" value={sort} onChange={e=>{setSort(e.target.value);setPage(0)}}><option value="seller">Omzet terbesar</option><option value="margin">Margin terendah</option><option value="fee">Fee tertinggi</option></select>
   <label className="mp-target">Target per SKU (simulasi)<input aria-label="Target margin simulasi" type="number" min={0} max={90} value={target} onChange={e=>setTarget(Math.max(0,Math.min(90,Number(e.target.value)||0)))}/>%</label>
   <button aria-label="Muat ulang pricing" onClick={()=>setRevision(x=>x+1)}><RefreshCw size={16}/></button>
  </div>
  {data&&!filteredView.length&&<p className="mp-empty">Tidak ada data sesuai filter.</p>}
  {data&&filteredView.length>0&&<div className={'mp-results '+(selected?'has-detail':'')}>
   <div className="mp-list">
    <div className="mp-tablewrap"><table><thead><tr><th>{view==='product'?'Produk / SKU · akun':'SKU / order · akun'}</th>{view==='product'?<><th>Pcs cair</th><th>Harga seller / pcs</th></>:<th>Omzet seller</th>}<th>Fee aktual</th><th>Setoran</th>{view==='product'&&<th>HPP total</th>}<th>Laba sebelum iklan</th><th>Margin</th></tr></thead><tbody>{filteredView.map(r=><tr key={key(r)} className={selected&&key(selected)===key(r)?'mp-selected':''}>
      <td><button className="mp-link" onClick={()=>setSelected(r)}>{label(r)}</button><small>{r.sku} · {r.account}</small>{view==='product'?<small>Pending {money(r.pending)}</small>:<small className="mp-ref">{day(r.order_date!)} · {r.order_ref}</small>}</td>
      {view==='product'?<><td>{count(r.units_settled)}</td><td>{money(productAvg(r))}</td></>:<td>{money(r.seller)}</td>}
      <td className="mp-fee">{money(r.fee)}<small>{pct(r.fee_pct)}</small></td><td>{money(r.paid)}</td>{view==='product'&&<td>{money(r.hpp)}</td>}<td className="mp-profit-num">{money(r.profit)}</td><td><Badge row={r} target={target}/></td></tr>)}</tbody></table></div>
    <div className="mp-mobile">{filteredView.map(r=><article key={key(r)} className="mp-mobile-card"><div className="mp-detail-head"><div><button className="mp-link" onClick={()=>setSelected(r)}>{label(r)}</button><p>{r.sku} · {r.account}</p>{r.order_ref?<p className="mp-ref">{day(r.order_date!)} · {r.order_ref}</p>:<p>Omzet pending {money(r.pending)}</p>}</div><Badge row={r} target={target}/></div><div className="mp-mobile-grid"><div><small>{view==='product'?'Harga seller / pcs':'Omzet seller'}</small><b>{money(view==='product'?productAvg(r):r.seller)}</b></div><div><small>Fee aktual · {pct(r.fee_pct)}</small><b className="mp-fee">{money(r.fee)}</b></div><div><small>Setoran {view==='product'?'· '+count(r.units_settled)+' pcs':''}</small><b>{money(r.paid)}</b></div><div><small>HPP {view==='product'?'total':''}</small><b>{money(r.hpp)}</b></div><div className="mp-mobile-profit"><span>Laba sebelum iklan</span><b>{money(r.profit)}</b></div></div><button className="mp-more" onClick={()=>setSelected(r)}>Lihat rincian fee &amp; promo →</button></article>)}</div>
    <div className="mp-pagination"><span>{data.total===0?0:page*pageSize+1}–{Math.min((page+1)*pageSize,data.total)} dari {count(data.total)}</span><button disabled={busy||page===0} onClick={()=>setPage(p=>p-1)} aria-label="Halaman sebelumnya"><ChevronLeft size={17}/></button><button disabled={busy||(page+1)*pageSize>=data.total} onClick={()=>setPage(p=>p+1)} aria-label="Halaman berikutnya"><ChevronRight size={17}/></button></div>
   </div>
   {selected&&<Details r={selected} target={target} onClose={()=>setSelected(null)}/>}
  </div>}
  <p className="mp-foot">Per produk = kelompok SKU per akun marketplace, bukan seluruh model digabung; harga rata-rata dari pesanan cair. Margin kelompok hanya tampil bila seluruh baris cair terverifikasi HPP dan dasar penjualan. Per transaksi = baris SKU unik per order. Ringkasan mengikuti periode/akun, bukan pencarian tabel. Program spesifik hanya tampil di rincian transaksi jika laporan asli marketplace cocok dengan seluruh order.</p>
  </section>
 </section>;
}


export default function MarketplacePricing(props:{from:string;to:string;accountFilter?:string;auditOnly?:boolean;mode?:'actual'|'portfolio';onModeChange?:(v:'actual'|'portfolio')=>void}){
 const [local,setLocal]=useState<'actual'|'portfolio'>('actual'),mode=props.mode??local;
 const set=(v:'actual'|'portfolio')=>{setLocal(v);props.onModeChange?.(v)};
 if(props.auditOnly)return <ActualMarketplacePricing {...props}/>;
 return <div className="market-price-workspace"><div className="market-price-tabs" role="tablist" aria-label="Jenis analisis margin"><button role="tab" aria-selected={mode==='actual'} onClick={()=>set('actual')}>Margin aktual</button><button role="tab" aria-selected={mode==='portfolio'} onClick={()=>set('portfolio')}>Strategi portofolio</button></div>{mode==='portfolio'?<PortfolioPricing from={props.from} to={props.to} accountFilter={props.accountFilter??''}/>:<ActualMarketplacePricing {...props}/>}</div>
}
