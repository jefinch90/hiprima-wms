"use client";
import {useEffect,useMemo,useRef,useState} from 'react';
import {createClient} from '@/utils/supabase/client';
import {Badge,Button,Card,Field,Pager,StateBlock} from '@/components/hiprima/components/primitives';
import {Icon} from '@/components/hiprima/components/Icon';
import {useGrow} from '@/components/hiprima/lib/motion';
import {planPortfolio,rate,type PortfolioResult,type Ranked,type Status} from './portfolioMath';
const nf=new Intl.NumberFormat('id-ID',{maximumFractionDigits:0}),pf=new Intl.NumberFormat('id-ID',{minimumFractionDigits:1,maximumFractionDigits:2});
const money=(x:number|null|undefined)=>x==null?'—':'Rp'+nf.format(Math.abs(x)<.5?0:x);
const pct=(x:number|null|undefined)=>x==null?'—':pf.format(x)+'%';
const short=(x:number)=> (x<0?'−':'+')+'Rp'+pf.format(Math.abs(x)/1e6)+' jt';
const rpRange=(nums:number[])=>nums.length?(Math.min(...nums)===Math.max(...nums)?money(nums[0]):money(Math.min(...nums))+'–'+nf.format(Math.max(...nums))):'—';
const account=(v:string)=>v.replace(/^tiktok/i,'TikTok Shop').replace(/^shopee/i,'Shopee');
const title=(g:Ranked['g'])=>{let label=g.product;if(g.code&&label.toLowerCase().startsWith(g.code.toLowerCase()+'-'))label=label.slice(g.code.length+1);return label.replace(/\s+hi\.?\s*prima$/i,'').trim()||g.product};
const statuses:Record<Status,string>={pilot:'Uji terbatas',watch:'Pantau',hold:'Pertahankan',missing:'Data belum lengkap'};
const statusTone:Record<Status,'info'|'warn'|'good'|'neutral'>={pilot:'info',watch:'warn',hold:'good',missing:'neutral'};
function GroupCard({r}:{r:Ranked}){
 const v=r.rows.filter(x=>x.suggested!=null), current=r.rows.map(x=>x.current).filter((x):x is number=>x!=null);
 const values=v.map(x=>x.suggested!);
 return <article className="hp-cand"><header><div><small>{r.g.code??'SKU belum terpetakan'} · {account(r.g.account)}</small><h4>{title(r.g)}</h4></div><Badge tone={statusTone[r.status]}>{statuses[r.status]}</Badge></header>
 {r.status==='pilot'?<div className="hp-cand__price"><div><span className="hp-lbl">Harga seller historis / pcs</span><b className="hp-num">{rpRange(current)}</b></div><Icon name="chevron"/><div className="is-key"><span className="hp-lbl">Usulan seller sebelum fee</span><b className="hp-num">{rpRange(values)}</b></div><Badge tone="good">≤{pct(r.cap)}</Badge></div>:<p className="hp-help">{r.reason}</p>}
 <dl className="hp-cand__facts"><div><dt>Demand 14 hari vs sebelumnya</dt><dd className={r.trend!=null&&r.trend>=0?'hp-above':undefined}>{r.trend!=null&&r.trend>0?'+':''}{pct(r.trend)}<small>{nf.format(r.g.last14)} vs {nf.format(r.g.prev14)} pcs</small></dd></div><div><dt>Margin sebelum iklan</dt><dd>{pct(r.g.margin)}{r.status==='pilot'?' → '+pct(r.projected):''}<small>Porsi omzet terverifikasi {r.g.margin!=null?pct(r.share):'—'}</small></dd></div></dl>
 <details className="hp-collapse hp-collapse--sm"><summary><Icon name="info" size={15}/><b>Alasan &amp; risiko</b><Icon name="down" size={15} className="hp-collapse__caret"/></summary><div className="hp-collapse__body"><p className="hp-help">{r.reason}. Retur 90 hari {pct(r.returnRate)} · {r.g.in_stock_skus}/{r.g.sold_skus} varian cair punya stok fisik normal Gudang Utama. Pending {money(r.g.pending)}. Stok fisik bukan stok siap jual. Harga aktif dan promo harus dicek sebelum uji.</p></div></details>
 <details className="hp-collapse hp-collapse--sm"><summary><Icon name="tag" size={15}/><b>Lihat {r.rows.length} SKU varian</b><Icon name="down" size={15} className="hp-collapse__caret"/></summary><div className="hp-collapse__body"><div className="hp-scroll"><table className="hp-table hp-table--stack hp-table--dense"><thead><tr><th>SKU</th><th className="r">Historis / pcs</th><th className="r">Usulan / pcs</th></tr></thead><tbody>{r.rows.map(x=><tr key={x.v.sku_key}><td className="name" data-l="SKU"><b>{x.v.sku}</b><small className="hp-sku">{x.v.normal_physical} pcs fisik · {x.reason}</small></td><td className="r hp-num" data-l="Historis">{money(x.current)}</td><td className="r hp-num" data-l="Usulan"><b>{x.suggested?money(x.suggested):'Tahan'}</b></td></tr>)}</tbody></table></div></div></details>
 </article>;
}
export default function PortfolioPricing({from,to,accountFilter}:{from:string;to:string;accountFilter:string}){
 const db=useMemo(()=>createClient(),[]),[d,setData]=useState<PortfolioResult|null>(null),[busy,setBusy]=useState(true),[error,setError]=useState(''),[target,setTarget]=useState(37),[filter,setFilter]=useState<Status|'all'>('all'),[q,setQ]=useState(''),[page,setPage]=useState(0),[reload,setReload]=useState(0),[allOpen,setAllOpen]=useState(false);
 useEffect(()=>{let live=true;setBusy(true);setError('');setData(null);void(async()=>{try{const r=await db.rpc('wms_marketplace_portfolio_v1',{lo:from,hi:to,p_account:accountFilter});if(!live)return;const x=r.data as PortfolioResult;if(r.error||!x||!x.summary||!Array.isArray(x.groups)||x.from!==from||x.to!==to||x.account!==accountFilter)throw Error(r.error?.message||'Data strategi tidak valid');setData(x)}catch(e){if(live)setError(e instanceof Error?e.message:String(e))}finally{if(live)setBusy(false)}})();return()=>{live=false}},[db,from,to,accountFilter,reload]);
 const plan=useMemo(()=>d?planPortfolio(d,target):null,[d,target]);
 const filtered=useMemo(()=>plan?.ranked.filter(r=>(filter==='all'||r.status===filter)&&(!q.trim()||[r.g.product,r.g.code,r.g.account,...r.rows.map(v=>v.v.sku)].join(' ').toLowerCase().includes(q.trim().toLowerCase())))??[],[plan,filter,q]);const pages=Math.max(1,Math.ceil(filtered.length/8)),p=Math.min(page,pages-1);
 // Bar margin aktual/proyeksi tumbuh sekali per isi data saat terlihat (bukan saat target diketik).
 const scaleRef=useRef<HTMLDivElement>(null),grow=useGrow(scaleRef,from+'~'+to+'~'+accountFilter+'#'+(plan?.actual??'')+'/'+(plan?.scenario[0]?.margin??''));
 if(busy)return <StateBlock state="loading"/>;
 if(error||!d||!plan)return <div className="hp-alert hp-alert--error" role="alert"><Icon name="alert" size={18}/><div><b>{error||'Data belum tersedia'}</b></div><Button variant="link" icon="refresh" onClick={()=>setReload(x=>x+1)}>Coba ulang</Button></div>;
 const s=d.summary,base=plan.scenario[0],coverage=rate(s.matched_units,s.settled_units), incomplete=(s.pending_seller??0)!==0||s.matched_rows!==s.settled_rows||d.payout_days!==Math.round((Date.parse(to)-Date.parse(from))/86400000)+1||plan.actual==null,total=s.settled_seller==null&&s.pending_seller==null?null:(s.settled_seller??0)+(s.pending_seller??0);
 const scale=Math.max(45,target*1.15,(base.margin??0)*1.1,(plan.actual??0)*1.1),mk=(v:number|null|undefined)=>`${Math.max(0,Math.min(100,(v??0)/scale*100))}%`;
 return <section className="hp-stack" aria-label="Strategi harga portofolio">
  <section className="hp-margin" aria-labelledby="mg-t">
   <div className="hp-margin__head">
    <div><p className="hp-margin__eyebrow">Strategi harga portofolio · sebelum iklan</p><h2 id="mg-t">Prioritaskan produk, bukan kenaikan merata</h2></div>
    <div className="hp-margin__gain"><span>Estimasi tambahan laba (volume tetap)</span><b className="hp-num">{plan.actual==null?'—':short(base.deltaProfit)}</b><span>Gap ke target <b>{plan.actual==null?'—':money(base.gap)}</b></span></div>
   </div>
   <div className="hp-margin__path">
    <div><span><i className="hp-dot s-teal"/>Aktual terverifikasi</span><b>{pct(plan.actual)}</b></div>
    <Icon name="arrowRight"/>
    <div><span><i className="hp-dot s-mint"/>Proyeksi pilot</span><b>{pct(base.margin)}</b></div>
    <Icon name="arrowRight"/>
    <div className="hp-margin__target-in"><label htmlFor="pf-target">Target total</label><span><input id="pf-target" aria-label="Target margin portofolio" type="number" min={0} max={80} value={target} onChange={e=>{const input=e.currentTarget,raw=input.value,clean=raw.replace(/^0+(?=\d)/,'');if(clean!==raw)input.value=clean;setTarget(Math.min(80,Math.max(0,Number(clean)||0)));setPage(0)}} onBlur={e=>{e.currentTarget.value=String(target)}}/>%</span></div>
   </div>
   <div className="hp-margin__scale" aria-hidden="true" ref={scaleRef} data-grow={grow}>
    <div className="hp-margin__bar is-verified" style={{width:mk(plan.actual)}}/>
    <div className="hp-margin__bar is-proj" style={{width:mk(base.margin)}}/>
    <div className="hp-margin__target" style={{left:mk(target)}}><span>Target</span></div>
   </div>
   <p className="hp-help">Dasar margin aktual: {money(s.seller)} omzet terverifikasi · {pct(coverage)} unit cair. Simulasi tidak mengubah harga.</p>
   <details className="hp-info">
    <summary><span>Cakupan data &amp; status closing</span><span className={`hp-badge ${incomplete?'hp-badge--snapshot':'hp-badge--verified'}`}>{incomplete?'Belum final':'Margin lengkap · cek audit'}</span><span className="hp-info__more">Detail</span></summary>
    <div className="hp-info__body">
     <dl className="hp-deflist hp-deflist--grid hp-deflist--4"><div><dt>Omzet seller total</dt><dd>{money(total)}</dd></div><div><dt>Data margin valid</dt><dd>{money(s.seller)}</dd></div><div><dt>Omzet cair, belum valid</dt><dd>{s.seller==null||s.settled_seller==null?'—':money(s.settled_seller-s.seller)}</dd></div><div><dt>Menunggu setoran</dt><dd>{money(s.pending_seller)}</dd></div></dl>
     <p className="hp-help">Payout {d.payout_days} hari · histori demand {d.history_days}/28 hari. Laba aktual {money(s.profit)} dihitung hanya dari omzet valid. Jika margin terverifikasi diasumsikan sama di seluruh omzet, estimasi laba {total!=null&&plan.actual!=null?money(total*plan.actual/100):'—'}. Estimasi bukan laba final; jangan dianggap setoran aktual.</p>
     <button type="button" className="hp-btn hp-btn--link" onClick={()=>{setFilter('missing');setPage(0);setQ('');setAllOpen(true);requestAnimationFrame(()=>document.querySelector('.pf-all-detail')?.scrollIntoView({block:'start',behavior:'smooth'}))}}><span>Lihat SKU dengan data belum lengkap</span><Icon name="arrowRight" size={14}/></button>
    </div>
   </details>
  </section>
  <section className="hp-stack" aria-labelledby="cand-t">
   <div className="hp-sechead"><div><h3 id="cand-t">{plan.chosen} prioritas uji harga</h3><p>{plan.variants} SKU kandidat · omzet seller setelah diskon, sebelum fee.</p></div><Badge tone="warn">Simulasi · cek promo aktif</Badge></div>
   {!plan.chosen?<StateBlock compact state="empty" title="Belum ada kandidat uji" message="Tidak ada kandidat uji harga dengan data dan target ini."/>:<div className="hp-cands">{plan.ranked.filter(x=>x.status==='pilot').map(x=><GroupCard key={x.g.account+x.g.model_key} r={x}/>)}</div>}
  </section>
  <Card title="Jika volume produk uji turun" icon="chart" id="scen">
   <div className="hp-scen" role="group" aria-label="Risiko penurunan volume">{plan.scenario.map(x=><div className="hp-scen__item" key={x.volume}><span>{x.volume===0?'Volume tetap':x.volume+'% volume'}</span><b className={`hp-num ${x.deltaProfit>=0?'hp-above':'hp-below'}`}>{plan.actual==null?'—':short(x.deltaProfit)}</b><small>Perubahan laba</small><small>Omzet {plan.actual==null?'—':short(x.deltaSeller)}</small></div>)}</div>
   <p className="hp-help">Uji 7–14 hari; hentikan jika volume, omzet, atau laba melemah. Fee historis dan HPP/unit diasumsikan tetap; tidak ada jaminan penjualan.</p>
  </Card>
  <details className="hp-collapse pf-all-detail" open={allOpen} onToggle={e=>setAllOpen(e.currentTarget.open)}>
   <summary><Icon name="tag" size={16}/><b>Seluruh produk / SKU periode terpilih</b><span className="hp-badge hp-badge--t-neutral">{plan.skuCount} SKU/akun</span><Icon name="down" size={16} className="hp-collapse__caret"/></summary>
   <div className="hp-collapse__body hp-stack">
    <p className="hp-help">{plan.ranked.length} kelompok · {plan.verifiedGroups} kelompok seluruh margin valid</p>
    <div className="hp-toolbar">
     <Field label="Cari kode, SKU, produk">{id=><div className="hp-search"><Icon name="search" size={16}/><input id={id} type="search" aria-label="Cari semua SKU strategi harga" value={q} placeholder="Cari kode, SKU, produk…" onChange={e=>{setQ(e.target.value);setPage(0)}}/></div>}</Field>
     <Field label="Status">{id=><select id={id} aria-label="Filter rekomendasi harga" value={filter} onChange={e=>{setFilter(e.target.value as Status|'all');setPage(0)}}><option value="all">Semua status</option>{Object.entries(statuses).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select>}</Field>
    </div>
    {filtered.length?<div className="hp-cands">{filtered.slice(p*8,(p+1)*8).map(x=><GroupCard key={x.g.account+x.g.model_key} r={x}/>)}</div>:<StateBlock compact state="empty" message="Tidak ada produk sesuai filter."/>}
    <Pager page={p+1} pages={pages} total={filtered.length} onPage={n=>setPage(n-1)} label="strategi"/>
   </div>
  </details>
  <p className="hp-note"><Icon name="info" size={15}/><span>Harga historis = omzet seller sebelum fee dibagi unit cair, termasuk diskon/promo seller. Bukan harga promo aktif yang pasti. Usulan hanya untuk SKU dengan HPP/fee valid dan stok fisik positif, dibulatkan ke bawah Rp1.000. Verifikasi listing, voucher seller, stok siap jual dan hasil uji sebelum menetapkan harga. Iklan belum dikurangi.</span></p>
 </section>
}
