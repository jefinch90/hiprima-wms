"use client";
import {useEffect,useMemo,useRef,useState} from 'react';
import {createClient} from '@/utils/supabase/client';
import {Badge,Button,Card,Drawer,Field,Kpi,Pager,QualityBadge,Rp,Segmented,StateBlock} from '@/components/hiprima/components/primitives';
import {Icon} from '@/components/hiprima/components/Icon';
import {useGrow} from '@/components/hiprima/lib/motion';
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
function MarginTag({row,target}:{row:Row;target:number}){
 const incomplete=row.margin==null&&row.status!=='pending'&&(row.settled_rows??1)>0;
 return row.margin!=null?<b className={'hp-mtag is-'+positiveClass(row.margin,target)} title={row.margin>=target?`Memenuhi target ${target}%`:`Di bawah target ${target}%`}>{pct(row.margin)}</b>:incomplete?<Badge tone="warn">HPP / data belum lengkap</Badge>:<Badge>Pending</Badge>;
}
function Line({name,value,accent}:{name:string;value:string;accent?:string}){
 return <div className="hp-dline"><span>{name}</span><strong className={accent??''}>{value}</strong></div>;
}
function Details({r,target,onClose}:{r:Row|null;target:number;onClose:()=>void}){
 const tx=r?.order_ref!=null, complete=r?(tx?r.status==='complete':(r.settled_rows??0)>0):false;
 const title=tx?'Rincian transaksi (baris SKU)':'Rincian produk / SKU';
 const u=r?.units_settled??0, unitCost=r&&!tx&&r.hpp!=null&&r.hpp>0&&u>0&&r.margin!=null?r.hpp/u:null, ratioFee=r?.fee_pct??null, denom=ratioFee==null?null:1-(ratioFee+target)/100;
 const suggested=unitCost!=null&&ratioFee!=null&&ratioFee>=0&&denom!=null&&denom>0?Math.ceil(unitCost/denom/1000)*1000:null;const currentAvg=r&&!tx&&r.seller!=null&&u>0?r.seller/u:null;
 return <Drawer open={!!r} onClose={onClose} title={r?label(r):title} sub={r?<>{title} · {r.sku} · {r.account}{tx?' · '+day(r.order_date!):''}{tx&&<span className="hp-sku">Order {r.order_ref}</span>}</>:null}>
  {r&&<div className="hp-detail mp-detail">
  <Line name={tx?'Omzet seller sebelum fee':'Omzet seller (pesanan cair)'} value={money(r.seller)}/>
  {!tx&&<Line name="Omzet seller pending" value={money(r.pending)}/>}
  <Line name="Potongan efektif" value={complete?money(r.fee)+' ('+pct(r.fee_pct)+')':'Menunggu setoran'} accent="is-fee"/>
  {complete&&<div className="hp-dline-group">
   <Line name="Admin dilaporkan" value={money(r.admin)}/>
   <Line name="Komisi dilaporkan" value={money(r.commission)}/>
   <Line name="Promo pengiriman dilaporkan" value={money(r.shipping)}/>
   <Line name="Pajak dilaporkan" value={money(r.tax)}/>
   <Line name="Selisih belum terurai" value={money(r.residual)} accent="is-fee"/>
  </div>}
  <details className="hp-collapse hp-collapse--sm"><summary><Icon name="tag" size={15}/><b>Rincian diskon &amp; promo seller</b><Icon name="down" size={15} className="hp-collapse__caret"/></summary><div className="hp-collapse__body">
   <Line name="Diskon dilaporkan" value={money(tx?r.discount:r.discount_reported)}/>
   <Line name="Promosi dilaporkan" value={money(tx?r.promo:r.promo_reported)}/>
   <p className="hp-help">{tx?'Sudah tercermin dalam omzet seller.':'Seluruh status dalam kelompok SKU. Sudah tercermin dalam omzet seller.'} Jangan dikurangi ulang. Nama program spesifik tidak tersedia dari payout iSeller.</p>
  </div></details>
  {tx&&<details className="hp-collapse hp-collapse--sm"><summary><Icon name="shield" size={15}/><b>Program &amp; biaya marketplace terverifikasi · seluruh order</b><Icon name="down" size={15} className="hp-collapse__caret"/></summary><div className="hp-collapse__body">
   {r.native_order?<><p className="hp-help">{r.native_order.source_kind==='tiktok_finance_sheet'?'TikTok · sumber worksheet Finance bertanggal; belum ada tanggal release terkonfirmasi.':'Shopee · setoran dilepas '+day(r.native_order.release_date??undefined)+'.'} Terverifikasi terhadap total setoran order {money(r.native_order.paid)}.</p>
   {Object.keys(r.native_order.fees).length?Object.entries(r.native_order.fees).map(([name,amount])=><Line key={name} name={name} value={money(-Number(amount))}/>):<p className="hp-help">Tidak ada nominal biaya program nonnol yang tercatat.</p>}
   <p className="hp-help">Nominal potongan di atas mencakup seluruh order, bukan satu SKU. Tidak dijumlahkan atau dikurangkan ulang; nominal negatif adalah pembalikan.</p></>:<p className="hp-help">Belum ada laporan native yang cocok. Jenis program tidak diasumsikan.</p>}
  </div></details>}
  <Line name="Dana setoran aktual" value={money(r.paid)}/>
  <Line name={tx?'HPP historis × '+count(r.units)+' pcs':'HPP total (pesanan cair)'} value={money(r.hpp)}/>
  <div className={'hp-dprofit is-'+positiveClass(r.margin,target)}><div><small>Laba sebelum iklan</small><strong>{money(r.profit)}</strong></div><b>{pct(r.margin)}</b></div>
  {!tx&&<section className="hp-dstrategy"><h4>Simulasi strategi harga</h4><Line name="Harga seller rata-rata / pcs" value={money(currentAvg)}/><Line name="HPP rata-rata terverifikasi / pcs" value={money(unitCost)}/><Line name="Target margin sebelum iklan" value={pct(target)}/><Line name="Estimasi harga seller minimum" value={money(suggested)} accent="is-key"/><p className="hp-help">{suggested==null?'Harga minimum belum tersedia karena HPP, fee, atau target tidak valid.':r.margin!=null&&r.margin>=target?'Margin saat ini memenuhi target; tidak perlu otomatis menurunkan harga.':'Tinjau harga, promo seller, fee, dan HPP untuk mencapai target.'} Perkiraan memakai persentase potongan efektif historis seolah tetap, dibulatkan ke atas Rp1.000. Angka adalah harga seller setelah promo, bukan harga coret atau rekomendasi otomatis. Biaya tetap/iklan belum disimulasikan.</p></section>}
  <p className="hp-help">{r.margin!=null?(r.margin>=target?'Memenuhi':'Di bawah')+' target simulasi '+pct(target)+'. ':complete?'Margin belum tersedia: HPP atau dasar penjualan belum lengkap. ':'Margin aktual menunggu setoran. '}Fee efektif = omzet seller − setoran. Angka 0 adalah nominal terlapor, bukan bukti bebas biaya. Biaya iklan yang tercatat terpisah belum dikurangi. Jika iklan sudah terpotong dari setoran, nilai laba perlu rekonsiliasi.</p>
  </div>}
 </Drawer>;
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
 // Bar % cocok (audit) dan bar porsi omzet seller selesai tumbuh sekali per isi data saat terlihat.
 const growKey=from+"~"+to+"~"+(data?.account??"")+"#"+(data?.summary?.seller_total??""),auditRef=useRef<HTMLDivElement>(null),sellerRef=useRef<HTMLDivElement>(null),auditGrow=useGrow(auditRef,growKey),sellerGrow=useGrow(sellerRef,growKey);
 if(auditOnly)return <section className="hp-stack" aria-label="Audit rekonsiliasi sumber">{error&&<div role="alert" className="hp-alert hp-alert--error"><Icon name="alert" size={18}/><div><b>{error}</b></div></div>}{busy&&<StateBlock state="loading" compact/>}{data&&<details className="hp-collapse hp-recon-wrap" open>
    <summary><Icon name="shield" size={16}/><b>Audit rekonsiliasi sumber<small>Selisih tidak menambah omzet · snapshot seluruh akun, bukan filter periode</small></b><Badge tone="warn">Lihat audit</Badge><Icon name="down" size={16} className="hp-collapse__caret"/></summary>
    <div className="hp-collapse__body hp-stack" ref={auditRef} data-grow={auditGrow}>
    {(data!.native_audit??[]).length===0?<StateBlock state="unavailable" compact title="Belum ada snapshot rekonsiliasi" message="Belum ada snapshot rekonsiliasi marketplace yang tersimpan."/>:(data!.native_audit??[]).map(a=>{const match=ratio(a.matched_orders,a.orders_total);return <div className="hp-recon" key={a.account}>
     <div className="hp-recon__head"><div><b>{a.account}</b><small>Tanggal cair: {day(a.release_from)} – {day(a.release_to)} · Order tahun {a.order_year}</small></div><Badge tone="good">{pct(match)} cocok</Badge></div>
     <div className="hp-meter hp-meter--light" aria-hidden="true"><i style={{width:(match??0)+'%'}}/></div>
     <dl className="hp-recon__grid"><div><dt>Order cocok</dt><dd>{count(a.matched_orders)} / {count(a.orders_total)}</dd></div><div><dt>Pending di iSeller</dt><dd>{count(a.pending_orders)}</dd><small><Rp v={a.pending_value}/></small></div><div><dt>Belum ada di payout iSeller</dt><dd>{count(a.missing_orders)}</dd><small><Rp v={a.missing_value}/></small></div><div className="is-warn"><dt>Selisih setoran bersih · ditahan</dt><dd><Rp v={a.pending_value+a.missing_value}/></dd></div></dl>
     <p className="hp-help">Snapshot diperiksa {new Intl.DateTimeFormat('id-ID',{timeZone:'Asia/Jakarta',dateStyle:'medium',timeStyle:'short'}).format(new Date(a.checked_at))} WIB. Termasuk refund dan adjustment; bukan omzet tambahan.</p>
    </div>})}
    <p className="hp-help">Toko lain: laporan asli belum tersedia atau belum tervalidasi. iSeller tetap menjadi sumber omzet gabungan; biaya asli dipakai untuk detail terverifikasi, tidak dijumlahkan ulang.</p>
    </div>
   </details>}</section>;
 return <section className="hp-stack" aria-label="Potongan dan margin marketplace">
  <section className="hp-profit hp-profit--live hp-tilt" aria-labelledby="pf-t">
   <div className="hp-profit__intro"><p className="hp-eyebrow">Pricing intelligence · marketplace</p><h2 className="hp-profit__h">Margin &amp; Strategi Harga</h2><span className="hp-profit__period"><Icon name="calendar" size={14}/>{day(from)} – {day(to)}</span></div>
   {s&&<div className="hp-profit__card" aria-label="Proyeksi laba total sebelum iklan">
    <div className="hp-profit__label"><h3 id="pf-t">Proyeksi laba total · sebelum iklan</h3><QualityBadge q="estimated" label="Estimasi"/></div>
    <p className="hp-profit__value"><Rp animate v={estimatedTotalProfit}/></p>
    <p className="hp-profit__note">{estimatedTotalProfit==null?'Belum ada dasar margin terverifikasi yang cukup.':<>Margin terverifikasi {marginPrecise} × omzet seller <Rp v={s.seller_total}/>.</>}</p>
    <p className="hp-profit__warn">Bukan laba final. Mengasumsikan margin sama pada seluruh omzet periode terpilih.</p>
   </div>}
  </section>
  {error&&<div role="alert" className="hp-alert hp-alert--error"><Icon name="alert" size={18}/><div><b>{error}</b></div><Button variant="link" icon="refresh" onClick={()=>setRevision(x=>x+1)}>Coba ulang</Button></div>}
  {busy&&<StateBlock state="loading" compact/>}
  {!!s&&<><div className="hp-kpis hp-kpis--3col">
    <div className="hp-kpi"><div className="hp-kpi__label"><span>Omzet seller sebelum fee</span></div><div className="hp-kpi__value"><Rp animate v={s.seller_total}/></div><div className="hp-meter hp-meter--light" aria-hidden="true" ref={sellerRef} data-grow={sellerGrow}><i style={{width:Math.max(0,Math.min(100,ratio(s.settled_seller,s.seller_total)??0))+'%'}}/></div><div className="hp-kpi__hint">Omzet pesanan cair <Rp v={s.settled_seller}/> · Pending <Rp v={s.pending}/></div></div>
    <Kpi tone="warn" label="Potongan aktual marketplace" value={<Rp animate v={s.deductions}/>} badge={<Badge tone="warn">{pct(feePct)} fee efektif</Badge>} hint={<>Dari omzet pesanan cair · Dana setoran aktual <Rp v={s.paid}/></>}/>
    <Kpi label="Margin aktual terverifikasi*" value={pct(margin)} hint={<><Rp v={s.matched_profit}/> laba setelah HPP &amp; fee · dasar omzet <Rp v={s.matched_seller}/> · {count(s.matched_units)} / {count(s.settled_units)} unit cair dengan HPP valid</>}/>
   </div>
   <section className="hp-flow" aria-label="Alur nilai dengan margin terverifikasi">
    <p className="hp-flow__t"><b>Alur nilai dengan margin terverifikasi*</b><span>Subset cair · HPP historis valid</span></p>
    <ol className="hp-flow__steps">{([['Omzet seller',s.matched_seller],['− Fee aktual',difference(s.matched_seller,s.matched_paid)],['= Dana setoran',s.matched_paid],['− HPP',s.matched_hpp],['= Laba sebelum iklan',s.matched_profit]] as [string,V][]).map(([k,v],i)=><li key={k} className={i===4?'is-key':undefined}><span className="hp-lbl">{k}</span><b><Rp v={v}/></b></li>)}</ol>
   </section>
   <p className="hp-note"><Icon name="info" size={15}/><span><b>* Cakupan HPP {pct(coverage)} unit cair.</b> {count(Math.max(0,(s.settled_units??0)-(s.matched_units??0)))} unit / {count(s.settled_rows-s.matched_rows)} baris cair belum memenuhi validasi margin. Pending dan HPP tidak valid tidak diasumsikan nol. Cakupan payout {data!.payout_days}/{days} hari. Biaya iklan terpisah belum dikurangi; pemotongan iklan langsung dari setoran perlu rekonsiliasi.</span></p>
  </>}
  <NativeFeeSummary from={from} to={to} account={account}/>
  <Card title="Rincian profitabilitas" icon="layers" id="det" sub="Bandingkan SKU per akun; klik baris untuk melihat rincian potongan atau promo."
   actions={<Segmented label="Jenis rincian" value={view} onChange={setMode} options={[{id:'product',label:'Per Produk / SKU'},{id:'transaction',label:'Per Transaksi'}]}/>}>
  <div className="hp-toolbar">
   <form className="hp-field" onSubmit={e=>{e.preventDefault();setSearch(input.trim());setPage(0)}}><span className="hp-field__label">Cari</span><div className="hp-search hp-search--btn"><Icon name="search" size={16}/><input type="search" aria-label="Cari SKU atau produk atau order" maxLength={100} placeholder={view==='product'?'Cari SKU atau produk…':'Cari SKU, produk, nomor order…'} value={input} onChange={e=>setInput(e.target.value)}/><button type="submit" className="hp-btn hp-btn--ghost" aria-label="Cari"><span>Cari</span></button>{search&&<button type="button" className="hp-btn hp-btn--quiet" onClick={()=>{setInput('');setSearch('');setPage(0)}} aria-label="Hapus pencarian"><Icon name="close" size={14}/></button>}</div></form>
   {accountFilter===undefined&&<Field label="Akun marketplace">{id=><select id={id} aria-label="Akun marketplace" value={account} onChange={e=>{setAccount(e.target.value);setPage(0)}}><option value="">Semua marketplace</option>{accounts.map(a=><option key={a} value={a}>{a}</option>)}</select>}</Field>}
   {view==='transaction'&&<Field label="Status setoran">{id=><select id={id} aria-label="Status setoran" value={status} onChange={e=>{setStatus(e.target.value);setPage(0)}}><option value="all">Semua status</option><option value="complete">Setoran selesai</option><option value="pending">Pending</option></select>}</Field>}
   <Field label="Urutan">{id=><select id={id} aria-label="Urutan pricing" value={sort} onChange={e=>{setSort(e.target.value);setPage(0)}}><option value="seller">Omzet terbesar</option><option value="margin">Margin terendah</option><option value="fee">Fee tertinggi</option></select>}</Field>
   <Field label="Target per SKU (simulasi)">{id=><div className="hp-pctinput"><input id={id} aria-label="Target margin simulasi" type="number" min={0} max={90} value={target} onChange={e=>setTarget(Math.max(0,Math.min(90,Number(e.target.value)||0)))}/><span>%</span></div>}</Field>
   <Button className="hp-magnetic" icon="refresh" onClick={()=>setRevision(x=>x+1)} title="Muat ulang pricing">Muat ulang pricing</Button>
  </div>
  {data&&!filteredView.length&&<StateBlock compact state="empty" message="Tidak ada data sesuai filter."/>}
  {data&&filteredView.length>0&&<>
   <div className="hp-scroll"><table className="hp-table hp-table--stack hp-table--dense"><thead><tr><th>{view==='product'?'Produk / SKU · akun':'SKU / order · akun'}</th>{view==='product'?<><th className="r">Pcs cair</th><th className="r">Harga seller / pcs</th></>:<th className="r">Omzet seller</th>}<th className="r">Fee aktual</th><th className="r">Setoran</th>{view==='product'&&<th className="r">HPP total</th>}<th className="r">Laba sebelum iklan</th><th className="r">Margin</th></tr></thead><tbody>{filteredView.map(r=><tr key={key(r)} className={selected&&key(selected)===key(r)?'is-selected':''}>
      <td className="name" data-l="Produk"><button type="button" className="hp-rowlink" onClick={()=>setSelected(r)}>{label(r)}</button><small className="hp-sku">{r.sku} · {r.account}</small>{view==='product'?<small className="hp-sku">Pending {money(r.pending)}</small>:<small className="hp-sku">{day(r.order_date!)} · {r.order_ref}</small>}</td>
      {view==='product'?<><td className="r hp-num" data-l="Pcs cair">{count(r.units_settled)}</td><td className="r" data-l="Harga/pcs"><Rp v={productAvg(r)}/></td></>:<td className="r" data-l="Omzet seller"><Rp v={r.seller}/></td>}
      <td className="r" data-l="Fee aktual"><span className="is-fee"><Rp v={r.fee}/></span> <small className="is-muted">{pct(r.fee_pct)}</small></td><td className="r" data-l="Setoran"><Rp v={r.paid}/></td>{view==='product'&&<td className="r" data-l="HPP total"><Rp v={r.hpp}/></td>}<td className="r" data-l="Laba sblm iklan"><b><Rp v={r.profit}/></b></td><td className="r" data-l="Margin"><MarginTag row={r} target={target}/></td></tr>)}</tbody></table></div>
   <Pager page={page+1} pages={Math.max(1,Math.ceil(data.total/pageSize))} total={data.total} disabled={busy} onPage={p=>setPage(p-1)} label="profitabilitas"/>
  </>}
  <p className="hp-help">Per produk = kelompok SKU per akun marketplace, bukan seluruh model digabung; harga rata-rata dari pesanan cair. Margin kelompok hanya tampil bila seluruh baris cair terverifikasi HPP dan dasar penjualan. Per transaksi = baris SKU unik per order. Ringkasan mengikuti periode/akun, bukan pencarian tabel. Program spesifik hanya tampil di rincian transaksi jika laporan asli marketplace cocok dengan seluruh order. Margin di bawah target simulasi ditandai merah.</p>
  </Card>
  <Details r={selected} target={target} onClose={()=>setSelected(null)}/>
 </section>;
}


export default function MarketplacePricing(props:{from:string;to:string;accountFilter?:string;auditOnly?:boolean;mode?:'actual'|'portfolio';onModeChange?:(v:'actual'|'portfolio')=>void}){
 const [local,setLocal]=useState<'actual'|'portfolio'>('actual'),mode=props.mode??local;
 const set=(v:'actual'|'portfolio')=>{setLocal(v);props.onModeChange?.(v)};
 if(props.auditOnly)return <ActualMarketplacePricing {...props}/>;
 return <div className="hp-stack"><div className="hp-submode"><Segmented label="Jenis analisis margin" value={mode} onChange={set} options={[{id:'actual',label:'Margin aktual'},{id:'portfolio',label:'Strategi portofolio'}]}/></div>{mode==='portfolio'?<PortfolioPricing from={props.from} to={props.to} accountFilter={props.accountFilter??''}/>:<ActualMarketplacePricing {...props}/>}</div>
}
