"use client";
import {createContext,useContext,useEffect,useMemo,useState,useRef,type ReactNode} from 'react';
import {createClient} from '@/utils/supabase/client';
import {Badge,Button,Card,Drawer,Field,QualityBadge,Rp,Segmented,StateBlock} from '@/components/hiprima/components/primitives';
import {Donut} from '@/components/hiprima/components/charts';
import {Icon} from '@/components/hiprima/components/Icon';
import {prefersReducedMotion} from '@/components/hiprima/lib/motion';

type Detail={n:number;name:string;kind:'individual'|'group'|'auto_total'|'auto_detail';product_id:string|null;status:string;spend:number;gmv:number;direct_gmv:number|null;conv:number;direct_conv:number|null;units:number;direct_units:number|null;impressions?:number;clicks?:number;impressions_display?:string;clicks_display?:string;ctr?:number;cart?:number|null;action?:string;recommendation?:string;why?:string;steps?:string[];evaluation?:string;target?:number;budget?:number;budget_unlimited?:boolean;settings_recent?:boolean;execution?:string};
type Row={from:string;to:string;attributed_sales:number;spend:number;checked_at:string;native_csv_state:'verified'|'prepared'|'not_confirmed'|'ui_snapshot';source_file?:string;traffic_approx?:boolean;rolling?:boolean;range_snapshot?:boolean;composite?:boolean;orders?:number;seller_omzet:number|null;payout_covered_days:number;direct_sales?:number;impressions?:number;clicks?:number;conv?:number;direct_conv?:number;units?:number;direct_units?:number;campaigns?:Detail[];auto_details?:Detail[]};
type Campaign={report_date:string;row_no:number;name:string;ad_type:string;product_id:string|null;impressions:number;clicks:number;attributed_sales:number;direct_sales:number;spend:number};
type Finance={month_start:string;shopee_note:number|null;tiktok_note:number|null;cpas_note:number|null;source_modified_at:string};
type Snapshot={source:string;shop:string;timezone:string;status:'verified_or_snapshot';rows:Row[];weekly_rows?:Row[];daily_rows?:Row[];rolling_rows?:Row[];range_rows?:Row[];native_rows?:Row[];campaign_archive?:Campaign[];finance_notes?:Finance[]};
const money=(v:number|null|undefined)=>v==null?'—':'Rp'+new Intl.NumberFormat('id-ID',{maximumFractionDigits:0}).format(v);
const num=(v:number|null|undefined,k=2)=>v==null?'—':new Intl.NumberFormat('id-ID',{minimumFractionDigits:k,maximumFractionDigits:k}).format(v);
const roas=(g:number|null|undefined,b:number)=>g==null||b<=0?'—':num(g/b)+'×';
const day=(s:string)=>new Intl.DateTimeFormat('id-ID',{dateStyle:'medium',timeZone:'UTC'}).format(new Date(s+'T00:00:00Z'));
const month=(s:string)=>new Intl.DateTimeFormat('id-ID',{month:'long',year:'numeric',timeZone:'UTC'}).format(new Date(s+'T00:00:00Z'));
const mshort=(s:string)=>new Intl.DateTimeFormat('id-ID',{month:'short',timeZone:'UTC'}).format(new Date(s+'T00:00:00Z'));
const shortWeek=(r:Row)=>r.from.slice(5,7)===r.to.slice(5,7)?r.from.slice(8)+'–'+r.to.slice(8)+' '+mshort(r.to):r.from.slice(8)+' '+mshort(r.from)+'–'+r.to.slice(8)+' '+mshort(r.to);
const updated=(s:string)=>new Intl.DateTimeFormat('id-ID',{dateStyle:'medium',timeStyle:'short',timeZone:'Asia/Jakarta'}).format(new Date(s))+' WIB';
const periodLabel=(r:Row,weekly:boolean)=>r.from===r.to?day(r.from):weekly?day(r.from)+' – '+day(r.to):month(r.from);
const settingsKey=(r:Detail)=>JSON.stringify([r.kind,r.product_id??null,r.name.trim()]);
const label=(k:Detail['kind'])=>({individual:'Individual',group:'Grup',auto_total:'Otomatis · agregat',auto_detail:'Produk otomatis'}[k]);
// Count-up KPI: berjalan saat kelompok KPI benar-benar dilihat (sebagian besar terlihat dan gulir sudah berhenti), dan saat periode berubah ketika terlihat.
// Bila periode berubah saat kelompok di luar layar, animasi ditunda sampai terlihat. Nilai akhir sama; null tetap —.
const SeenCtx=createContext(true);
function Seen({className,children}:{className:string;children:ReactNode}){
 // Mulai hanya bila sebagian besar kelompok terlihat (≥60% kelompok, atau ≥60% tinggi layar untuk kelompok tinggi)
 // dan pengguna sudah berhenti menggulir ±180 ms. Bila tergulir lewat sebelum berhenti, animasi tidak dimulai.
 const ref=useRef<HTMLDivElement>(null),[seen,setSeen]=useState(false);
 useEffect(()=>{const el=ref.current;if(!el)return;
  if(typeof IntersectionObserver==='undefined'){const t=setTimeout(()=>setSeen(true),0);return()=>clearTimeout(t)}
  let inView=false,timer:ReturnType<typeof setTimeout>|undefined;
  const settle=()=>{clearTimeout(timer);if(inView)timer=setTimeout(()=>{if(inView)setSeen(true)},180)};
  const io=new IntersectionObserver(es=>es.forEach(e=>{const vh=window.innerHeight||1;inView=e.isIntersecting&&(e.intersectionRatio>=.6||e.intersectionRect.height>=vh*.6);if(inView)settle();else{clearTimeout(timer);setSeen(false)}}),{threshold:[0,.2,.4,.6,.8,1]});
  io.observe(el);window.addEventListener('scroll',settle,{passive:true,capture:true});
  return()=>{io.disconnect();clearTimeout(timer);window.removeEventListener('scroll',settle,{capture:true})}
 },[]);
 return <div ref={ref} className={className}><SeenCtx.Provider value={seen}>{children}</SeenCtx.Provider></div>;
}
function useSeenCountUp(target:number|null|undefined,duration=900){
 // Nilai yang tampil selalu berakhir di target terakhir, termasuk saat animasi terpotong (periode berganti, tergulir keluar, null, reduced motion).
 const active=useContext(SeenCtx),reduce=prefersReducedMotion();
 const [done,setDone]=useState<number|null>(null),[anim,setAnim]=useState<{v:number;to:number}|null>(null);
 const cur=useRef<number|null>(null);
 const valid=target!=null&&Number.isFinite(target);
 useEffect(()=>{
  if(!active||reduce||!valid||target===done||typeof requestAnimationFrame==='undefined')return;
  const start=cur.current??0;let raf=0,t0=0;
  const tick=(t:number)=>{if(!t0)t0=t;const p=Math.min(1,(t-t0)/duration),e=1-Math.pow(1-p,3),v=start+(target-start)*e;cur.current=v;
   if(p<1){setAnim({v,to:target});raf=requestAnimationFrame(tick)}else{cur.current=target;setAnim(null);setDone(target)}};
  raf=requestAnimationFrame(tick);return()=>cancelAnimationFrame(raf);
 },[active,reduce,valid,target,done,duration]);
 // Sisa animasi yang terpotong menuju target lama dibersihkan bila target kembali ke nilai yang sudah selesai.
 const stale=anim!=null&&anim.to!==target&&target===done;
 useEffect(()=>{if(!stale||typeof requestAnimationFrame==='undefined')return;const raf=requestAnimationFrame(()=>{cur.current=done;setAnim(null)});return()=>cancelAnimationFrame(raf)},[stale,done]);
 if(!valid||reduce||!active)return target;
 if(anim&&anim.to===target)return anim.v;
 if(target===done)return target;
 return anim?.v??done??0;
}
function CountNum({v,k=2,suffix=''}:{v:number|null|undefined;k?:number;suffix?:string}){const shown=useSeenCountUp(v);return <>{v==null||!Number.isFinite(v)?'—':num(shown??v,k)+suffix}</>}
function RpUp({v}:{v:number|null|undefined}){const shown=useSeenCountUp(v);return <Rp v={v==null||!Number.isFinite(v)?v:shown}/>}
const ratio=(g:number|null|undefined,b:number)=>g==null||b<=0?null:g/b;
const actionTone=(a:string):'good'|'bad'|'warn'=>a.includes('Scale')?'good':a.includes('Optimasi')||a.includes('nol')?'bad':'warn';

function RoasChart({rows,focus,onSelect,weekly=false}:{rows:Row[];focus?:Row;onSelect:(v:string)=>void;weekly?:boolean}){
 const vals=rows.map(r=>({r,total:r.spend>0?r.attributed_sales/r.spend:null,direct:r.spend>0&&r.direct_sales!=null?r.direct_sales/r.spend:null}));
 const numbers=vals.flatMap(v=>[v.total,v.direct]).filter((x):x is number=>x!=null&&Number.isFinite(x));
 const wrap=useRef<HTMLDivElement>(null),[w,setW]=useState(620),[hover,setHover]=useState<number|null>(null);
 useEffect(()=>{const el=wrap.current;if(!el)return;const ro=new ResizeObserver(()=>setW(el.clientWidth||620));ro.observe(el);return()=>ro.disconnect()},[]);
 const maxV=numbers.length?Math.max(...numbers):4,stepRaw=maxV/4,mag=Math.pow(10,Math.floor(Math.log10(stepRaw||1))),step=[1,2,2.5,5,10].map(k=>k*mag).find(k=>k*4>=maxV*1.08)??10*mag,upper=step*4;
 const ticks=[0,1,2,3,4].map(i=>i*step);
 const H=300,L=46,R=12,T=26,B=34,minSlot=weekly?72:56,plotH=H-T-B;
 const W=Math.max(w,L+R+rows.length*minSlot),slot=(W-L-R)/Math.max(rows.length,1);
 const X=(i:number)=>L+slot*(i+.5),Y=(v:number)=>T+plotH-(v/upper)*plotH;
 const bw=Math.max(8,Math.min(40,(slot*.56-6)/2));
 const current=vals.findIndex(v=>v.r.from===focus?.from);
 // Geser seperlunya agar batang terpilih terlihat di area setelah sumbu tetap (mis. dipilih lewat dropdown); tidak mereset ke ujung saat resize.
 useEffect(()=>{const el=wrap.current;if(!el||current<0)return;const cx=L+slot*(current+.5),left=el.scrollLeft+L,right=el.scrollLeft+el.clientWidth;if(cx-slot/2<left||cx+slot/2>right)el.scrollLeft=Math.max(0,Math.min(el.scrollWidth-el.clientWidth,cx-(L+el.clientWidth)/2))},[current,slot,W]);
 const lab=(r:Row)=>r.from===r.to?r.from.slice(8)+' '+mshort(r.from):weekly?shortWeek(r):mshort(r.from)+(r.to.slice(8)!==String(new Date(Number(r.from.slice(0,4)),Number(r.from.slice(5,7)),0).getDate()).padStart(2,'0')?'*':'');
 const tip=hover,tipX=tip!=null?X(tip):0,tipSide=tip==null?'':tipX>W*.62?'is-right':tipX<W*.38?'is-left':'';
 const showVal=slot>=52;
 return <div className="hp-roas-box"><div className="hp-roas" ref={wrap}><div className="hp-roas__inner" style={{width:W}}>
  <svg width={W} height={H} role="group" aria-label={"Grafik tren ROAS dan ROAS langsung "+(weekly?"mingguan":"bulanan")} onMouseLeave={()=>setHover(null)}>
   {ticks.map(t=><g key={t}><line x1={L} x2={W-R} y1={Y(t)} y2={Y(t)} className="hp-chart__grid"/><text x={L-8} y={Y(t)+4} textAnchor="end" className="hp-chart__axis">{num(t,t%1===0?0:1)}×</text></g>)}
   {vals.map((v,i)=>{const selected=i===current,on=selected||hover===i;return <g key={v.r.from} className={`hp-chart__barg ${on?'is-on':''} ${selected?'is-sel':''}`}>
    <rect x={X(i)-slot*.42} y={T-18} width={slot*.84} height={plotH+18} rx={14} className="hp-chart__slot"/>
    {([['total',v.total,X(i)-bw/2-3,'s-teal'],['direct',v.direct,X(i)+bw/2+3,'s-shopee']] as const).map(([k,n,cx,cls])=>n==null?null:n>0?<rect key={k} x={cx-bw/2} y={T+plotH-Math.max(T+plotH-Y(n),3)} width={bw} height={Math.max(T+plotH-Y(n),3)} rx={bw/2} className={`hp-chart__bar ${cls}`} style={{['--i' as string]:i}}/>:<text key={k} x={cx} y={T+plotH-5} textAnchor="middle" className={`hp-roas__zero ${cls}`}>0×</text>)}
    {v.total!=null&&v.total>0&&(showVal||selected)&&<text x={X(i)-bw/2-3} y={Y(v.total)-6} textAnchor="middle" className={`hp-roas__val ${selected?'is-sel':''}`}>{num(v.total,v.total>=10?1:2)}</text>}
    <text x={X(i)} y={H-10} textAnchor="middle" className={selected?'hp-chart__axis hp-roas__lab is-sel':'hp-chart__axis hp-roas__lab'}>{lab(v.r)}</text>
    <rect x={X(i)-slot/2} y={0} width={slot} height={H} fill="transparent" role="button" tabIndex={0} className="hp-chart__hit" aria-pressed={selected}
     aria-label={'Pilih '+periodLabel(v.r,weekly)+'; ROAS '+roas(v.r.attributed_sales,v.r.spend)+', langsung '+roas(v.r.direct_sales,v.r.spend)}
     onClick={()=>onSelect(v.r.from)} onKeyDown={e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();onSelect(v.r.from)}}}
     onMouseEnter={()=>setHover(i)} onFocus={()=>setHover(i)} onBlur={()=>setHover(null)}/>
   </g>})}
  </svg>
  {tip!=null&&vals[tip]&&<div className={`hp-chart__tip ${tipSide}`} style={{left:tipX}} role="presentation">
   <strong>{periodLabel(vals[tip].r,weekly)}{tip===current?' · terpilih':''}</strong>
   <span className="s-teal"><i className="hp-dot"/>ROAS: <b>{roas(vals[tip].r.attributed_sales,vals[tip].r.spend)}</b></span>
   <span className="s-shopee"><i className="hp-dot"/>ROAS langsung: <b>{roas(vals[tip].r.direct_sales,vals[tip].r.spend)}</b></span>
   <em>Biaya {money(vals[tip].r.spend)} · GMV {money(vals[tip].r.attributed_sales)}</em>
  </div>}
 </div></div>
 {W>w&&<svg className="hp-roas__axis" width={L} height={H} aria-hidden="true">{ticks.map(t=><text key={t} x={L-8} y={Y(t)+4} textAnchor="end" className="hp-chart__axis">{num(t,t%1===0?0:1)}×</text>)}</svg>}
 {(()=>{const k=hover??(current>=0?current:null);const v=k!=null?vals[k]:null;return v?<p className="hp-roas__readout" aria-live="polite"><b>{periodLabel(v.r,weekly)}{k===current?' · terpilih':''}</b><span className="s-teal"><i className="hp-dot"/>ROAS {roas(v.r.attributed_sales,v.r.spend)}</span><span className="s-shopee"><i className="hp-dot"/>Langsung {roas(v.r.direct_sales,v.r.spend)}</span><span>Biaya {money(v.r.spend)}</span></p>:null})()}
 </div>
}


function CampaignDetail({row,period,onClose,weekly=false}:{row:Detail|null;period?:Row;onClose:()=>void;weekly?:boolean}){
 const r=row;
 return <Drawer open={!!r} onClose={onClose} title={r?.name??''}
  sub={r&&<><span>{label(r.kind)} · {r.status}{r.product_id?' · ID '+r.product_id:''}</span>{r.action&&<Badge tone={actionTone(r.action)}>{r.action}</Badge>}</>}
  footer={<p className="hp-dfoot">Acuan: <a href="https://iklan.shopee.co.id/learn/faq/550/2031" target="_blank" rel="noreferrer">FAQ GMV Max Shopee</a> (penyesuaian ±20%, evaluasi 7–14 hari). HI.PRIMA memakai uji awal 10%, 1 variabel dan batas evaluasi internal. Rekomendasi bukan perubahan otomatis.</p>}>
  {r&&<>
   <section className="hp-dsec"><h3 className="hp-h3">Performa iklan{period?' · '+periodLabel(period,weekly):''}</h3>
    <div className="hp-kpis hp-kpis--tight hp-kpis--detail">
     <div className="hp-mini"><span className="hp-lbl">Biaya iklan</span><strong className="hp-num"><Rp v={r.spend} animate/></strong></div>
     <div className="hp-mini"><span className="hp-lbl">GMV iklan</span><strong className="hp-num"><Rp v={r.gmv} animate/></strong></div>
     <div className="hp-mini"><span className="hp-lbl">ROAS aktual</span><strong className="hp-num"><CountNum v={ratio(r.gmv,r.spend)} suffix="×"/></strong><small>Target {r.target==null?'—':num(r.target,1)+'×'}</small></div>
     <div className="hp-mini"><span className="hp-lbl">ROAS langsung</span><strong className="hp-num"><CountNum v={ratio(r.direct_gmv,r.spend)} suffix="×"/></strong><small>GMV <Rp v={r.direct_gmv}/></small></div>
    </div>
    <p className="hp-dsetting"><Icon name="wallet" size={14}/>Budget/hari <b>{r.budget_unlimited?'Tidak terbatas':money(r.budget)}</b><span>{r.settings_recent?'Setting terakhir tercatat, bukan histori periode':'Pengaturan saat laporan diambil'}</span></p>
   </section>
   <section className="hp-dsec"><h3 className="hp-h3">Trafik &amp; konversi</h3>
    <dl className="hp-deflist hp-deflist--grid hp-deflist--camp">
     <div><dt>Impressions</dt><dd>{r.impressions_display??num(r.impressions,0)}</dd></div>
     <div><dt>Klik</dt><dd>{r.clicks_display??num(r.clicks,0)}</dd></div>
     <div><dt>CTR</dt><dd>{r.ctr!=null?num(r.ctr)+'%':r.impressions&&r.clicks!=null?num(r.clicks/r.impressions*100)+'%':'—'}</dd></div>
     <div><dt>CVR</dt><dd>{r.clicks?num(r.conv/r.clicks*100)+'%':'—'}</dd></div>
     <div><dt>Konversi</dt><dd>{num(r.conv,0)}<small>{num(r.direct_conv,0)} langsung</small></dd></div>
     <div><dt>CPA</dt><dd>{money(r.conv?r.spend/r.conv:null)}<small>Langsung {money(r.direct_conv?r.spend/r.direct_conv:null)}</small></dd></div>
     <div><dt>ACOS</dt><dd>{r.gmv?num(r.spend/r.gmv*100)+'%':'—'}</dd></div>
     <div><dt>Keranjang</dt><dd>{num(r.cart,0)}</dd></div>
     <div><dt>Produk terjual</dt><dd>{num(r.units,0)}<small>{num(r.direct_units,0)} langsung</small></dd></div>
    </dl>
   </section>
   {r.why?<section className="hp-plan"><h3 className="hp-h3">Rencana tindakan</h3>
    {r.execution&&<div className="hp-plan__exec"><span>Keputusan tim</span><b>{r.execution}</b></div>}
    <div className="hp-plan__why"><span><Icon name="info" size={13}/>Alasan berdasarkan data</span><p>{r.why}</p></div>
    <h4>Langkah tim</h4><ol className="hp-steps">{r.steps?.map((step,i)=><li key={i}>{step}</li>)}</ol>
    <div className="hp-plan__eval"><span><Icon name="target" size={13}/>Target evaluasi</span><p>{r.evaluation}</p></div>
   </section>:r.recommendation?<section className="hp-plan"><h3 className="hp-h3">Saran</h3><p>{r.recommendation}</p></section>:<p className="hp-note">Belum ada saran tindakan untuk periode ini.</p>}
  </>}
 </Drawer>
}

export default function AdsSnapshot(){
 const [data,setData]=useState<Snapshot|null>(null),[error,setError]=useState(''),[period,setPeriod]=useState('latest'),[retry,setRetry]=useState(0),[query,setQuery]=useState(''),[kind,setKind]=useState('manual'),[sort,setSort]=useState('spend'),[detail,setDetail]=useState<Detail|null>(null);
 const db=useMemo(()=>createClient(),[]);
 useEffect(()=>{let cancel=false;setError('');setData(null);void(async()=>{try{let r=await db.rpc('wms_product_ads_snapshot_import_v1',{});if(r.error?.code==='PGRST202')r=await db.rpc('wms_product_ads_snapshot_ranges_v1',{});if(r.error?.code==='PGRST202')r=await db.rpc('wms_product_ads_snapshot_rolling_v1',{});if(r.error?.code==='PGRST202')r=await db.rpc('wms_product_ads_snapshot_daily_v1',{});if(r.error?.code==='PGRST202')r=await db.rpc('wms_product_ads_snapshot_v3',{});if(cancel)return;if(r.error)throw new Error(r.error.message);if(!r.data||r.data.status!=='verified_or_snapshot'||!Array.isArray(r.data.rows))throw new Error('Data Ads tidak valid');setData(r.data as Snapshot);}catch(e){if(!cancel)setError(e instanceof Error?e.message:'Gagal memuat data');}})();return()=>{cancel=true};},[db,retry]);

 const nativeMonths=data?.rows??[],rangeRows=data?.range_rows??[],officialWeeks=data?.weekly_rows??[],rollingRows=data?.rolling_rows??[],baseDaily=data?.daily_rows??[],baseAll=[...nativeMonths,...officialWeeks,...rollingRows,...rangeRows,...baseDaily];
 // Official CSV overlays only the exact covered period; older snapshots retain their own values.
 const span=(r:Row)=>Math.round((Date.parse(r.to)-Date.parse(r.from))/86400000),isMonth=(r:Row)=>r.from.slice(8)==='01'&&r.from.slice(0,7)===r.to.slice(0,7);
 const nativeRows=(data?.native_rows??[]).map(r=>{
  const old=baseAll.filter(b=>b.from===r.from&&b.to===r.to).sort((a,b)=>b.checked_at.localeCompare(a.checked_at))[0];
  if(!old)return r;
  const campaigns=(r.campaigns??[]).map(c=>{const same=(old.campaigns??[]).filter(x=>settingsKey(x)===settingsKey(c));const a=same.length===1?same[0]:null;return a?{...c,target:a.target,budget:a.budget,budget_unlimited:a.budget_unlimited,settings_recent:a.settings_recent}:c;});
  const a=campaigns.find(c=>c.kind==='auto_total'),b=old.campaigns?.find(c=>c.kind==='auto_total'),details=old.auto_details??[];
  const poolMatches=a&&b&&a.gmv===b.gmv&&a.direct_gmv===b.direct_gmv&&Math.abs(a.spend-b.spend)<=Math.ceil((details.length+1)/2);
  return {...r,campaigns,auto_details:poolMatches?details:[],orders:old.orders};
 });
 const byExact=(a:Row[])=>Array.from(new Map(a.map(r=>[r.from+':'+r.to,r])).values()).sort((a,b)=>a.to.localeCompare(b.to));
 const monthBase=[...rangeRows.filter(isMonth),...nativeMonths].sort((a,b)=>a.to.localeCompare(b.to)||(a.native_csv_state==='verified'?1:0)-(b.native_csv_state==='verified'?1:0));
 const months=Array.from(new Map([...byExact([...monthBase,...nativeRows.filter(isMonth)])].map(r=>[r.from,r])).values()).sort((a,b)=>a.from.localeCompare(b.from)),r30=byExact([...rangeRows.filter(r=>span(r)===29),...nativeMonths.filter(r=>span(r)===29),...nativeRows.filter(r=>span(r)===29)]),weeks=byExact([...rollingRows,...officialWeeks,...nativeRows.filter(r=>span(r)===6)]),dailyRows=byExact([...baseDaily,...nativeRows.filter(r=>span(r)===0)]),latestMonth=months[months.length-1],long30=period==='r30-latest'||period.startsWith('r30:'),weekly=period==='week-latest'||period.startsWith('week:'),daily=period==='day-latest'||period.startsWith('day:');

 const rows=daily?dailyRows.slice(-14):weekly?weeks:long30?r30:months,latest=rows[rows.length-1],focus=period==='latest'||period==='week-latest'||period==='day-latest'||period==='r30-latest'?latest:(daily?dailyRows:rows).find(r=>r.from===(daily?period.slice(4):weekly?period.slice(5):long30?period.slice(4):period))??latest,selected=period==='all'?months:focus?[focus]:[];
 const rolling=weekly&&!!focus?.rolling||long30&&!!focus?.range_snapshot,rangeSnapshot=!!focus?.range_snapshot,latestDaily=dailyRows.at(-1),latestRolling=rollingRows.at(-1);
 const settingRows=(monthBase.at(-1)?.campaigns??latestMonth?.campaigns??[]);
 const settings=new Map(settingRows.filter(r=>settingRows.filter(x=>settingsKey(x)===settingsKey(r)).length===1).map(r=>[settingsKey(r),r]));
 const autoSetting=(rollingRows.at(-1)??weeks.at(-1))?.campaigns?.find(r=>r.kind==='auto_total'&&r.settings_recent);
 const wrapSettings=(r:Detail):Detail=>{if(daily||rolling||rangeSnapshot)return r;if(!weekly)return r.kind==='auto_total'&&autoSetting?{...r,target:autoSetting.target,budget_unlimited:autoSetting.budget_unlimited,settings_recent:true}:r;const cfg=settings.get(settingsKey(r));return cfg?{...r,target:cfg.target??r.target,budget:cfg.budget??r.budget,budget_unlimited:cfg.budget_unlimited??r.budget_unlimited,settings_recent:true}:r;};
 const previous=focus?rows[rows.findIndex(r=>r.from===focus.from)-1]:undefined;
 const prev=long30&&focus?r30.find(r=>Date.parse(focus.from)-Date.parse(r.to)===86400000):weekly&&focus?weeks.find(r=>Date.parse(focus.from)-Date.parse(r.to)===86400000):previous&&(!daily||Date.parse(focus!.from)-Date.parse(previous.to)===86400000)?previous:undefined;
 const prevRows=prev?.campaigns??[];
 const previousCampaigns=new Map(prevRows.filter(r=>prevRows.filter(x=>settingsKey(x)===settingsKey(r)).length===1).map(r=>[settingsKey(r),r]));
 const elapsed=(r:Row)=>Math.round((Date.parse(r.to+'T00:00:00Z')-Date.parse(r.from+'T00:00:00Z'))/86400000)+1;
 const currentWindow=focus?.from===latest?.from;
 const pct=(v:number)=>num(v,1)+'%';
 const stepBudget=(v:number)=>v+Math.floor(v*0.1/1000)*1000;
  const addTechnicalRecommendation=(r:Detail):Detail=>{
  const item=wrapSettings(r);
  if(!focus)return item;if(rangeSnapshot&&focus.composite)return {...item,action:'Evaluasi tren',recommendation:'Rekap sementara; gunakan evaluasi rolling 7 hari untuk keputusan budget/target, dan validasi margin serta stok.'};if(daily)return {...item,action:'Pantau harian',recommendation:'Gunakan evaluasi mingguan untuk keputusan budget/target; data harian dapat berubah karena atribusi.'};
  const days=elapsed(focus),old=previousCampaigns.get(settingsKey(item)),roasNow=item.spend>0?item.gmv/item.spend:null,prior=old&&old.spend>0?old.gmv/old.spend:null;
  const actual=item.spend/days,ratio=item.budget&&item.budget>0?actual/item.budget:null,direct=item.direct_gmv!=null&&item.spend>0?item.direct_gmv/item.spend:null,dcpa=item.direct_conv&&item.direct_conv>0?item.spend/item.direct_conv:null;
  const baseline=roasNow!=null?'ROAS '+(prior!=null?num(prior)+'× → ':'')+num(roasNow)+'×; '+item.conv+' konversi.':'Tidak ada biaya iklan pada periode ini.';
  const settings=item.target!=null?'Target tercatat '+num(item.target,1)+'×. ':'';
  const usage=ratio!=null?'Rata-rata biaya '+money(actual)+'/hari ('+pct(ratio*100)+' dari budget tercatat '+money(item.budget)+'). Ini bukan bukti budget habis per hari.':'';
  const why=baseline+' '+settings+usage;
  const guard='Sebelum eksekusi: cek setting masih sama, stok varian, dan margin setelah fee. Jika fase pembelajaran <7 hari, tunggu; pastikan ada batas CPA dari Finance.';
  const watch=(direct!=null&&dcpa!=null)?'Evaluasi 7 hari penuh (hingga 14 hari bila fluktuatif). ROAS langsung minimal '+num(direct*.90)+'×, CPA langsung maksimal '+money(dcpa*1.10)+' atau batas Finance yang lebih ketat; laba setelah iklan tidak boleh memburuk. Hentikan tes dan kembali ke setting lama jika melewati batas secara konsisten atau margin negatif.':'Evaluasi 7 hari (hingga 14 hari bila fluktuatif). Tetapkan batas CPA dan laba setelah iklan dari data seller/HPP/fee; jika belum tersedia, jangan scale. Jangan menilai laba dari GMV atribusi.';
  const holdSettings=item.budget!=null?'Budget tetap '+money(item.budget)+'/hari. ':item.budget_unlimited?'Budget keseluruhan saat ini tidak terbatas. ':'';
  if(!currentWindow)return {...item,action:'Histori · evaluasi',execution:'Hanya untuk evaluasi, bukan eksekusi',why:baseline,steps:['Gunakan angka ini hanya sebagai pembanding periode.','Pilih periode terbaru untuk rekomendasi eksekusi; jangan menerapkan setting lama pada iklan aktif.'],evaluation:'Bandingkan hasil dengan periode terbaru, termasuk perubahan harga, promo, stok dan pengaturan iklan.'};
  if(item.kind==='auto_detail'){
   if(item.spend<=0)return {...item,action:'Pantau otomatis',execution:'Tidak ada perubahan setting',why:baseline,steps:['Tidak ada belanja pada produk ini; jangan tambah modal terpisah.','Cek ketersediaan stok dan kualitas listing.'],evaluation:'Evaluasi daftar produk otomatis pada 7 hari berikutnya.'};
   const weak=item.conv===0||roasNow!=null&&roasNow<10;
   return {...item,action:weak?'Review otomatis':'Pertahankan otomatis',execution:weak?'Review produk, jangan ubah budget pool':'Pertahankan produk pada pool',why:baseline+' Budget dan target berlaku pada pool Iklan Produk Otomatis, bukan per produk.',steps:weak?['Cek stok, harga/promosi, rating, foto dan variasi produk.','Jika setelah 7–14 hari tetap tidak efisien, evaluasi keanggotaan produk pada pool bersama admin Ads; jangan ubah budget seluruh pool karena satu produk.']:['Pertahankan produk pada pool sambil pastikan stok dan margin.','Jika ingin menambah budget, evaluasi total pool; jangan menambah modal terpisah dari data ini.'],evaluation:'Bandingkan CPA dan ROAS atribusi 7–14 hari. GMV Ads bukan laba; evaluasi bersama HPP dan fee seller.'};
  }
  if(item.status!=='Berjalan')return {...item,action:'Arsip / jangan reaktifkan',execution:'Jangan aktifkan atau ubah setting',why:why+' Status '+item.status+' pada snapshot sumber.',steps:['Jangan ubah budget atau target kampanye yang dijeda/berakhir.','Jika ingin mengaktifkan kembali, cek alasan jeda, produk masih layak, dan persetujuan pemilik.'],evaluation:'Tidak ada perubahan tanpa evaluasi tertulis dan cek margin.'};
  if(item.kind==='auto_total'){
   return {...item,action:'Kontrol pool otomatis',execution:'Tentukan plafon pool dengan Finance dahulu',why:why+(item.budget_unlimited?' Modal tercatat tidak terbatas; potensi pengeluaran perlu dibatasi.':''),steps:[guard,'Pilih batas modal harian sesuai plafon Ads yang disetujui; jangan menebak angka anggaran jika budget tidak terbatas.', 'Review produk tanpa konversi dan produk biaya tinggi. Ubah hanya satu pengaturan pool jika memang perlu; perubahan pertama maksimal 10% dari budget terbatas yang terverifikasi.'],evaluation:watch};
  }
  if(!item.spend||item.conv<2)return {...item,action:'Review · data minim',execution:'Jangan ubah budget atau target',why:why,steps:['Jangan naik budget atau turunkan target saat data terlalu sedikit.',guard,'Periksa listing, promo, stok dan trafik; tunggu data 7 hari berikutnya.'],evaluation:watch};
  if(!item.target||!item.budget||ratio==null)return {...item,action:'Verifikasi setting',execution:'Verifikasi setting, jangan menebak',why:why,steps:['Cek target ROAS, mode bidding, budget dan tanggal perubahan di Shopee terlebih dahulu.',guard,'Jangan menebak setelan baru sebelum setting dan data terbaru tervalidasi.'],evaluation:watch};
  const lowTarget=roasNow!=null&&roasNow/item.target<0.8;
  const falling=prior!=null&&roasNow!=null&&roasNow<prior*.85;
  if(falling||item.conv<5){
   return {...item,action:'Optimasi konversi',execution:'Budget '+money(item.budget)+'/hari · target '+num(item.target,1)+'× tetap',why:why,steps:[holdSettings+'Target tetap '+num(item.target,1)+'×. Jangan ubah dua variabel.',guard,'Periksa CTR/CVR, harga/promo, foto/video, ukuran dan stok. Perbaiki satu faktor yang terbukti, lalu ukur hasilnya.'],evaluation:watch};
  }
  if(lowTarget&&ratio<0.70){
   return {...item,action:'Optimasi target · uji 10%',execution:'Jika syarat lolos: target '+num(item.target,1)+'× → '+num(item.target*.9,1)+'×; budget tetap '+money(item.budget)+'/hari',why:why+' Penyerapan rata-rata rendah dan ROAS aktual di bawah 80% target tercatat.',steps:[holdSettings+'Jangan naikkan modal dulu. Cek lewat laporan harian bahwa trafik rendah dan budget tidak habis.',guard,'Jika trafik rendah dan margin tetap aman, uji target '+num(item.target,1)+'× → '+num(item.target*.9,1)+'× (-10%). Bila tidak, pertahankan setting.'],evaluation:watch};
  }
  if(ratio>=.80&&roasNow!=null&&roasNow>=item.target*.8&&item.conv>=5){
   return {...item,action:'Scale bersyarat · +10%',execution:'Jika syarat lolos: budget '+money(item.budget)+' → '+money(stepBudget(item.budget))+'/hari; target tetap '+num(item.target,1)+'×',why:why+' Rata-rata biaya relatif tinggi; perlu konfirmasi limit harian.',steps:[guard,'Pastikan setidaknya 3 dari 7 hari terakhir biaya mencapai ≥90% budget dan trafik terhenti karena modal. Jika belum terbukti, jangan naikkan.', 'Jika lolos, budget '+money(item.budget)+'/hari → '+money(stepBudget(item.budget))+'/hari (+10% atau lebih kecil setelah pembulatan). Target tetap '+num(item.target,1)+'×.'],evaluation:watch};
  }
  return {...item,action:'Pertahankan',execution:'Pertahankan '+money(item.budget)+'/hari dan '+num(item.target,1)+'×',why:why+' Belum ada bukti kuat bahwa budget membatasi trafik.',steps:[holdSettings+'Target tetap '+num(item.target,1)+'×.',guard,'Periksa rincian harian: jika modal mencapai ≥90% pada ≥3 dari 7 hari, ROAS langsung dan margin sehat, uji budget '+money(item.budget)+' → '+money(stepBudget(item.budget))+'/hari. Jika tidak, pertahankan.'],evaluation:watch};
 };
 const spend=selected.reduce((n,r)=>n+r.spend,0),sales=selected.reduce((n,r)=>n+r.attributed_sales,0),seller=selected.length&&selected.every(r=>r.seller_omzet!=null)?selected.reduce((n,r)=>n+(r.seller_omzet??0),0):null;
 const verified=selected.length>0&&selected.every(r=>r.native_csv_state==='verified');
 const readable=selected.length>0&&selected.every(r=>r.native_csv_state==='verified'||r.native_csv_state==='ui_snapshot'); const direct=readable?selected.reduce((n,r)=>n+(r.direct_sales??0),0):null;
 const directConv=readable?selected.reduce((n,r)=>n+(r.direct_conv??0),0):null,conv=readable?selected.reduce((n,r)=>n+(r.conv??0),0):null,clicks=readable?selected.reduce((n,r)=>n+(r.clicks??0),0):null,impressions=readable?selected.reduce((n,r)=>n+(r.impressions??0),0):null;
 const campaignRows=(focus?.campaigns??[]).map(addTechnicalRecommendation),manual=campaignRows.filter(r=>r.kind!=='auto_total'),auto=(focus?.auto_details??[]).map(addTechnicalRecommendation),agg=campaignRows.find(r=>r.kind==='auto_total');
 const pool=kind==='auto'?(auto.length?auto:agg?[agg]:[]):kind==='group'?manual.filter(r=>r.kind==='group'):manual;
 const filtered=pool.filter(r=>!query||(r.name+' '+(r.product_id??'')).toLowerCase().includes(query.toLowerCase())).sort((a,b)=>sort==='roas'?(b.spend?b.gmv/b.spend:0)-(a.spend?a.gmv/a.spend:0):sort==='direct'?(b.spend&&b.direct_gmv!=null?b.direct_gmv/b.spend:-1)-(a.spend&&a.direct_gmv!=null?a.direct_gmv/a.spend:-1):sort==='conv'?b.conv-a.conv:b.spend-a.spend);


 const days=(r:Row)=>Math.round((Date.parse(r.to+'T00:00:00Z')-Date.parse(r.from+'T00:00:00Z'))/86400000)+1;
 const change=(v:number|null|undefined,o:number|null|undefined)=>v!=null&&o!=null&&o>0?(v/o-1)*100:null;
 const signed=(v:number|null)=>v==null?'—':(v>0?'+':'')+num(v,1)+'%';
 const roasChange=focus&&prev?change(focus.spend?focus.attributed_sales/focus.spend:null,prev.spend?prev.attributed_sales/prev.spend:null):null;
 const dailySellerChange=focus&&prev?change(focus.seller_omzet==null?null:focus.seller_omzet/days(focus),prev.seller_omzet==null?null:prev.seller_omzet/days(prev)):null;
 const dailySpendChange=focus&&prev?change(focus.spend/days(focus),prev.spend/days(prev)):null;
 const dailyGmvChange=focus&&prev?change(focus.attributed_sales/days(focus),prev.attributed_sales/days(prev)):null;
 const manualSpend=manual.reduce((n,x)=>n+x.spend,0),manualGmv=manual.reduce((n,x)=>n+x.gmv,0);
 // Donut hanya digambar bila rincian cocok dengan total biaya; sisa positif ditampilkan apa adanya, tidak dinormalisasi.
 const isNum=(v:unknown):v is number=>typeof v==='number'&&Number.isFinite(v);
 const distTotal=focus?.spend,distAuto=agg?.spend;
 const distValid=isNum(distTotal)&&distTotal>0&&isNum(distAuto)&&distAuto>=0&&manual.every(x=>isNum(x.spend)&&x.spend>=0);
 const distTol=isNum(distTotal)?Math.max(1,distTotal*0.001):1;
 const distRest=distValid?distTotal-manualSpend-distAuto:null;
 const distState=distRest==null?'invalid':distRest< -distTol?'over':distRest>distTol?'rest':'ok';
 const distPct=(v:number)=>focus?.spend?num(v/focus.spend*100,1)+'%':'—';
 const winners=manual.filter(x=>x.action?.includes('Scale')).sort((a,b)=>b.gmv-a.gmv).slice(0,2);
 const improve=manual.filter(x=>x.action?.includes('Optimasi')).sort((a,b)=>b.spend-a.spend).slice(0,2);
 const lowAuto=auto.filter(x=>x.spend>0&&x.gmv/x.spend<10),lowAutoSpend=lowAuto.reduce((n,x)=>n+x.spend,0),lowAutoGmv=lowAuto.reduce((n,x)=>n+x.gmv,0),zeroAuto=lowAuto.filter(x=>x.conv===0);
 const gotoDetail=(k:string,q='')=>{setKind(k);setQuery(q);if(q){const target=manual.find(r=>r.name===q);if(target){setDetail(target);return;}}setTimeout(()=>document.getElementById('ads-campaign-details')?.scrollIntoView({behavior:'smooth',block:'start'}),0)};
 const archive=data?.campaign_archive??[],finance=data?.finance_notes??[];
 const select=(v:string)=>{setPeriod(v);setQuery('');setKind('manual');setDetail(null)};
 const periodSeg=daily?'day':weekly?'week':long30?'r30':period==='all'?'all':'month';
 const vsLabel=(p:Row)=>daily?day(p.from):weekly?shortWeek(p):mshort(p.from);
 const shopeeMark=<svg aria-hidden="true" className="hp-ads-mark" width="24" height="24" viewBox="0 0 32 32"><rect x="3" y="8" width="26" height="22" rx="4" fill="#EE4D2D"/><path d="M10 10V8a6 6 0 0 1 12 0v2" fill="none" stroke="#EE4D2D" strokeWidth="2.5" strokeLinecap="round"/><path d="M21 14c-1.2-2-7-2.3-8.5.2-2.1 3.6 8.3 2.4 7.6 6.9-.5 3-6.3 3.6-9.1 1" fill="none" stroke="white" strokeWidth="2" strokeLinecap="round"/></svg>;
 return <section className="hp-stack hp-ads" aria-label="Analisis Iklan Produk Shopee">
  <section className="hp-adshead" aria-labelledby="ads-t">
   <div className="hp-adshead__top"><h2 id="ads-t">{shopeeMark}Shopee Ads</h2><span className="hp-adshead__sub">hi.prima · Iklan Produk</span>{verified?<QualityBadge q="verified" label="CSV terverifikasi"/>:<QualityBadge q="snapshot" label={daily||rolling||rangeSnapshot?'Snapshot dashboard · sementara':'Snapshot / belum lengkap'}/>}</div>
   {data&&months.length>0&&<>
    <p className="hp-info hp-info--row"><span>Data periode s.d. <b>{selected.length?day(selected[selected.length-1].to):'—'}</b></span><span>· jadwal update <b>05.00 WIB setiap hari</b></span>{focus?.checked_at&&<span>· diambil <b>{updated(focus.checked_at)}</b></span>}</p>
    <div className="hp-period">
     <Segmented label="Periode iklan" scroll value={periodSeg} onChange={v=>select(v==='day'?'day-latest':v==='week'?'week-latest':v==='r30'?'r30-latest':v==='all'?'all':'latest')}
      options={[{id:'day',label:'Harian',disabled:!dailyRows.length},{id:'week',label:'Mingguan',disabled:!weeks.length},{id:'month',label:'Bulanan'},{id:'r30',label:'30 Hari Terakhir',disabled:!r30.length},{id:'all',label:'Seluruh periode'}]}/>
     <Field label={daily?"Pilih tanggal":weekly?"Pilih minggu":long30?"Pilih periode 30 hari":"Pilih bulan"}>{id=><select id={id} aria-label={daily?"Pilih tanggal Ads":weekly?"Pilih minggu Ads":long30?"Pilih 30 hari Ads":"Pilih bulan Ads"} value={daily?(focus?'day:'+focus.from:''):weekly?(focus?'week:'+focus.from:''):long30?(focus?'r30:'+focus.from:''):period==='all'?'':focus?.from??''} onChange={e=>select(e.target.value||'latest')}><option value="">{daily?"Pilih tanggal":weekly?"Pilih minggu":long30?"Pilih periode 30 hari":"Pilih bulan"}</option>{(daily?dailyRows:rows).slice().reverse().map(r=><option key={r.from} value={daily?'day:'+r.from:weekly?'week:'+r.from:long30?'r30:'+r.from:r.from}>{daily?day(r.from):weekly||long30?periodLabel(r,true):month(r.from)}</option>)}</select>}</Field>
    </div>
   </>}
  </section>
  {error?<div className="hp-alert hp-alert--error" role="alert"><Icon name="alert" size={18}/><div><b>{error}</b></div><Button variant="link" icon="refresh" onClick={()=>setRetry(x=>x+1)}>Coba lagi</Button></div>:!data?<StateBlock state="loading"/>:!months.length?<StateBlock state="empty" title="Belum ada laporan yang disetujui."/>:<>
  <Seen className="hp-adskpi">
   <div className="hp-adskpi__lead"><small>Performa iklan</small><strong>{selected.length?day(selected[0].from)+(daily?'':' – '+day(selected[selected.length-1].to)):'Belum ada data'}</strong><small>WIB · {daily?'H-1 · '+(verified?'CSV resmi':'Snapshot dashboard, sementara'):weekly?(rolling?'7 hari terakhir · Snapshot dashboard':'7 hari kalender · CSV mingguan'):long30?'30 hari terakhir · H-1':rangeSnapshot?'Bulan berjalan · H-1':'periode sumber'}</small>{prev&&roasChange!=null&&<span className="hp-adskpi__ins">{roasChange>=0?"ROAS naik":"ROAS turun"}{dailySellerChange!=null?dailySellerChange<0?", omzet harian turun":", omzet harian naik":""}</span>}</div>
   <div className="hp-adskpi__tile"><span className="hp-lbl">Biaya iklan</span><strong><RpUp v={spend}/></strong>{prev&&<em>{signed(dailySpendChange)} / hari vs {vsLabel(prev)}</em>}</div>
   <div className="hp-adskpi__tile"><span className="hp-lbl">GMV iklan</span><strong><RpUp v={sales}/></strong>{prev&&<em>{signed(dailyGmvChange)} / hari vs {weekly?shortWeek(prev):mshort(prev.from)}</em>}</div>
   <div className="hp-adskpi__tile"><span className="hp-lbl">ROAS</span><strong className="hp-num"><CountNum v={ratio(sales,spend)} suffix="×"/></strong>{prev&&<em>{signed(roasChange)} vs {weekly?shortWeek(prev):mshort(prev.from)}</em>}</div>
   <div className="hp-adskpi__tile"><span className="hp-lbl">ROAS langsung</span><strong className="hp-num"><CountNum v={ratio(direct,spend)} suffix="×"/></strong><em>GMV produk diiklankan ÷ biaya</em></div>
  </Seen>
  <Seen className="hp-kpi2 hp-kpi2--3">
   <div className="hp-mini"><span className="hp-lbl">GMV langsung</span><strong><RpUp v={direct}/></strong><small>{direct!=null&&sales>0?num(direct/sales*100)+'% dari atribusi':'Belum diverifikasi'}</small></div>
   <div className="hp-mini"><span className="hp-lbl">Konversi</span><strong className="hp-num"><CountNum v={conv} k={0}/></strong><small>{num(directConv,0)} langsung{(daily||rolling)&&focus?.orders!=null?' · '+focus.orders+' pesanan':''} · CTR {clicks!=null&&impressions?((daily||rolling||rangeSnapshot)&&focus?.traffic_approx?'≈':'')+num(clicks/impressions*100)+'%':'—'}</small>{(weekly||daily)&&<small>CVR {clicks&&conv!=null?num(conv/clicks*100)+'%':'—'} · CPA {money(conv?spend/conv:null)}</small>}</div>
   <div className="hp-mini"><span className="hp-lbl">Biaya / omzet seller</span><strong className="hp-num"><CountNum v={seller!=null&&seller>0?spend/seller*100:null} suffix="%"/></strong><small>{seller!=null?<><Rp v={seller}/> omzet sebelum fee</>:daily||rolling||rangeSnapshot?'Omzet seller belum dikaitkan':'Payout belum lengkap'}</small>{prev&&dailySellerChange!=null&&<small><span className={dailySellerChange<0?"is-bad":"is-good"}>Omzet harian {signed(dailySellerChange)}</span> vs {weekly?shortWeek(prev):mshort(prev.from)}</small>}</div>
  </Seen>
  <p className="hp-help"><Icon name="info" size={13}/>GMV iklan = penjualan yang dikaitkan dengan iklan, bukan omzet seller aktual atau laba. Biaya hanya Iklan Produk Shopee.</p>
  <div className={focus&&agg?"hp-grid hp-grid--2-1":"hp-stack"}>
   <Card title="Tren ROAS" icon="chart" id="ads-trend" sub={daily?'14 hari terakhir':weekly?'Periode 7 hari · dapat tumpang tindih':long30?'Periode 30 hari · dapat tumpang tindih':'Pilih bulan'}>
    <RoasChart key={daily?'day':weekly?'week':long30?'r30':'month'} rows={rows} focus={focus} onSelect={v=>select(daily?'day:'+v:weekly?'week:'+v:long30?'r30:'+v:v)} weekly={weekly||long30}/>
    <div className="hp-legend"><span className="s-teal"><i className="hp-dot"/>ROAS</span><span className="s-shopee"><i className="hp-dot"/>ROAS langsung</span>{!weekly&&!daily&&!long30&&<span>* Bulan belum tutup</span>}<span>Ketuk batang untuk memilih periode.</span></div>
   </Card>
   {focus&&agg&&<Card title="Distribusi biaya iklan" icon="layers" id="ads-dist">
    <div className="hp-distwrap">
     {distState==='ok'||distState==='rest'?<Donut ariaLabel={distState==='rest'?'Distribusi biaya individual, otomatis dan belum terklasifikasi':'Distribusi biaya individual dan otomatis'} size={156} center={<Rp v={focus.spend} animate/>} sub="Biaya iklan" segments={[{key:'manual',label:'Individual & grup',value:manualSpend,className:'s-teal'},{key:'auto',label:'Otomatis',value:agg.spend,className:'s-shopee'},...(distState==='rest'&&distRest!=null?[{key:'rest',label:'Belum terklasifikasi',value:distRest,className:'s-rest'}]:[])].filter(x=>x.value>0)}/>
      :<div className="hp-mix__nochart" role="note"><Icon name="alert" size={20}/><b>Grafik porsi tidak digambar</b><span>{distState==='over'?<>Rincian campaign ({money(manualSpend+(agg.spend??0))}) melebihi total biaya ({money(focus.spend)}).</>:'Ada nilai biaya negatif atau belum tersedia.'} Nominal per bagian tetap lengkap.</span></div>}
     <div className="hp-dist">
      <div className={`hp-dist__item ${kind==='manual'?'is-on':''}`}><button type="button" className="hp-dist__pick" aria-pressed={kind==='manual'} onClick={()=>gotoDetail('manual')}><span className="hp-lbl"><i className="hp-dot s-teal"/>Individual &amp; grup · {distPct(manualSpend)}</span><b className="hp-num">{roas(manualGmv,manualSpend)}</b><small>{manual.length} campaign · lihat detail</small></button><span className="hp-dist__amt">Biaya <Rp v={manualSpend}/></span></div>
      <div className={`hp-dist__item ${kind==='auto'?'is-on':''}`}><button type="button" className="hp-dist__pick" aria-pressed={kind==='auto'} onClick={()=>gotoDetail('auto')}><span className="hp-lbl"><i className="hp-dot s-shopee"/>Otomatis · {distPct(agg.spend)}</span><b className="hp-num">{roas(agg.gmv,agg.spend)}</b><small>{auto.length||'—'} produk · lihat detail</small></button><span className="hp-dist__amt">Biaya <Rp v={agg.spend}/></span></div>
      {distState==='rest'&&distRest!=null&&<div className="hp-dist__item hp-dist__item--rest"><span className="hp-lbl"><i className="hp-dot s-rest"/>Belum terklasifikasi · {distPct(distRest)}</span><span className="hp-dist__amt">Biaya <Rp v={distRest}/></span><small>Selisih total biaya dengan rincian campaign.</small></div>}
     </div>
    </div>
    {distState==='ok'&&distRest!=null&&Math.abs(distRest)>=1&&<p className="hp-help hp-help--block">Selisih pembulatan {money(distRest)} tidak digambar.</p>}
    <p className="hp-help">Ketuk nama bagian untuk melihat campaign. Ketuk nominal untuk angka lengkap.</p>
   </Card>}
  </div>
  {!daily&&focus&&currentWindow&&(winners.length>0||improve.length>0||lowAuto.length>0)&&<Card title="Prioritas tindakan tim Ads" icon="sparkle" id="ads-act" sub="Saran evaluasi, bukan perubahan iklan otomatis">
   <div className="hp-lanes">
    {winners.length>0&&<div className="hp-lane hp-lane--scale"><div className="hp-lane__head"><Icon name="arrowRight" size={16}/><b>Scale bertahap</b><span className="hp-lane__n">{winners.length}</span></div><p className="hp-lane__hint">Tambah modal hanya bila limit harian terbukti; satu perubahan tiap tes.</p>{winners.map(r=><button type="button" key={r.n} className="hp-lane__item" onClick={()=>gotoDetail('manual',r.name)}><span><b>{r.name} · {roas(r.gmv,r.spend)}</b><small>{num(r.conv,0)} konversi · CPA {money(r.conv?r.spend/r.conv:null)} · GMV {money(r.gmv)}</small></span><Icon name="chevron" size={16}/></button>)}</div>}
    {improve.length>0&&<div className="hp-lane hp-lane--optimize"><div className="hp-lane__head"><Icon name="target" size={16}/><b>Optimasi target / konversi</b><span className="hp-lane__n">{improve.length}</span></div><p className="hp-lane__hint">Buka detail untuk angka uji, batas evaluasi dan syarat eksekusi.</p>{improve.map(r=><button type="button" key={r.n} className="hp-lane__item" onClick={()=>gotoDetail('manual',r.name)}><span><b>{r.name} · {roas(r.gmv,r.spend)}</b><small>{money(r.spend)} biaya · CPA {money(r.conv?r.spend/r.conv:null)}</small></span><Icon name="chevron" size={16}/></button>)}</div>}
    {!weekly&&<div className="hp-lane hp-lane--curate"><div className="hp-lane__head"><Icon name="alert" size={16}/><b>Kurasi iklan otomatis</b><span className="hp-lane__n">{lowAuto.length}</span></div><div className="hp-curation"><button type="button" className="hp-curation__pick" onClick={()=>gotoDetail('auto')}><span>{lowAuto.length} produk ROAS &lt; 10× · lihat produk</span><Icon name="chevron" size={14}/></button><b><Rp v={lowAutoSpend}/></b><small>GMV <Rp v={lowAutoGmv}/> · ROAS {roas(lowAutoGmv,lowAutoSpend)}</small></div><p className="hp-lane__hint">{zeroAuto.length} produk tanpa konversi · biaya {money(zeroAuto.reduce((n,x)=>n+x.spend,0))}. Review sebelum lanjut budget.</p></div>}
   </div>
  </Card>}
  {period==='all'?<Card title="Seluruh periode" icon="chart" id="ads-all"><div className="hp-scroll"><table className="hp-table hp-table--stack"><thead><tr><th>Bulan</th><th className="r">Biaya</th><th className="r">GMV iklan</th><th className="r">GMV langsung</th><th className="r">ROAS</th><th className="r">ROAS langsung</th><th className="r">Biaya / omzet</th></tr></thead><tbody>{selected.map(r=><tr key={r.from}><td className="name" data-l="Bulan"><button type="button" className="hp-rowlink" onClick={()=>select(r.from)}>{month(r.from)}</button></td><td className="r" data-l="Biaya"><Rp v={r.spend}/></td><td className="r" data-l="GMV iklan"><Rp v={r.attributed_sales}/></td><td className="r" data-l="GMV langsung"><Rp v={r.direct_sales}/></td><td className="r hp-num" data-l="ROAS">{roas(r.attributed_sales,r.spend)}</td><td className="r hp-num" data-l="ROAS langsung">{roas(r.direct_sales,r.spend)}</td><td className="r hp-num" data-l="Biaya / omzet">{r.seller_omzet&&r.seller_omzet>0?num(r.spend/r.seller_omzet*100)+'%':'—'}</td></tr>)}</tbody></table></div></Card>
  :focus?.campaigns?<section className="hp-card" id="ads-campaign-details" aria-labelledby="camp-t">
   <header className="hp-card__head"><div className="hp-card__titles"><h3 id="camp-t" className="hp-card__title"><Icon name="filter" size={16}/>Rincian kampanye · {periodLabel(focus,weekly||long30)}</h3><p className="hp-card__sub">{daily||rolling||rangeSnapshot?'Target dan budget saat snapshot, bukan histori pengaturan':weekly?'Setting terakhir tercatat · bukan histori minggu':'Status / target / budget mengikuti snapshot sumber'}</p></div></header>
   <Segmented label="Jenis kampanye" scroll value={kind} onChange={k=>{setKind(k);setQuery('')}} options={[{id:'manual',label:`Individual & grup (${manual.length})`},{id:'group',label:`Grup (${manual.filter(x=>x.kind==='group').length})`},{id:'auto',label:`Otomatis (${auto.length||(agg?1:0)})`}]}/>
   {kind==='auto'&&agg&&<div className="hp-pool"><b>Agregat resmi: {money(agg.spend)} · {roas(agg.gmv,agg.spend)} atribusi · {roas(agg.direct_gmv,agg.spend)} langsung</b><small>{auto.length?(rangeSnapshot&&focus?.composite?'Gabungan CSV dan snapshot harian; direct per produk lama belum tersedia. Agregat pool tidak ditambahkan lagi.':daily||rolling||rangeSnapshot?'Rincian produk snapshot; angka biaya produk dapat dibulatkan. Agregat pool tidak ditambahkan lagi.':'Rincian produk dari tabel Shopee; direct per produk belum tersedia. Agregat tidak ditambahkan lagi.'):'Rincian produk otomatis belum tersedia.'}</small></div>}
   <div className="hp-toolbar">
    <Field label="Cari campaign / ID produk">{id=><div className="hp-search"><Icon name="search" size={16}/><input id={id} type="search" aria-label="Cari campaign atau ID produk" placeholder="Cari campaign / ID produk" value={query} onChange={e=>setQuery(e.target.value)}/></div>}</Field>
    <Field label="Urutkan">{id=><select id={id} aria-label="Urutkan campaign" value={sort} onChange={e=>setSort(e.target.value)}><option value="spend">Biaya terbesar</option><option value="roas">ROAS tertinggi</option><option value="direct">ROAS langsung</option><option value="conv">Konversi terbanyak</option></select>}</Field>
   </div>
   <p className="hp-count-line">{filtered.length} dari {pool.length} baris{kind==='group'?' · Bagian dari individual & grup; tidak dijumlahkan ulang.':''}</p>
   {filtered.length?<div className="hp-scroll"><table className="hp-table hp-table--stack hp-table--camp"><thead><tr><th>Kampanye / produk</th><th className="r">Biaya</th><th className="r">GMV iklan</th><th className="r">ROAS</th><th className="r">ROAS langsung</th><th className="r">Konversi</th><th className="r">CPA</th><th className="r">Target ROAS / Budget</th><th>Detail &amp; saran</th></tr></thead><tbody>{filtered.map(r=><tr key={r.kind+':'+r.n}><td className="name" data-l="Kampanye"><b>{r.name}</b><small className="hp-sku">{label(r.kind)} · {r.status}{r.product_id?' · ID '+r.product_id:''}</small></td><td className="r" data-l="Biaya"><Rp v={r.spend}/></td><td className="r" data-l="GMV iklan"><Rp v={r.gmv}/></td><td className="r hp-num" data-l="ROAS">{roas(r.gmv,r.spend)}</td><td className="r hp-num" data-l="ROAS langsung">{roas(r.direct_gmv,r.spend)}</td><td className="r hp-num" data-l="Konversi">{num(r.conv,0)}{r.direct_conv!=null&&<small className="hp-sku">{num(r.direct_conv,0)} langsung</small>}</td><td className="r" data-l="CPA"><Rp v={r.conv?r.spend/r.conv:null}/></td><td className="r" data-l="Target / Budget"><b className="hp-num">{r.target!=null?num(r.target,1)+'×':'—'}</b><small className="hp-sku">{r.budget_unlimited?'Tidak terbatas':r.budget!=null?money(r.budget)+'/hari':'—'}</small></td><td data-l="Saran"><div className="hp-camp-act">{r.action&&<Badge tone={actionTone(r.action)}>{r.action}</Badge>}<button type="button" className="hp-btn hp-btn--link" onClick={()=>setDetail(r)} aria-label={'Lihat detail '+r.name}><span>Lihat detail</span><Icon name="chevron" size={13}/></button></div></td></tr>)}</tbody></table></div>:<StateBlock compact state="empty" message="Tidak ada hasil dalam filter ini."/>}
  </section>:<StateBlock compact state="unavailable" title="Rincian CSV belum tersedia pada bulan ini."/>}
  <p className="hp-source">Sumber: Shopee Seller Centre · {daily?(verified?'CSV resmi harian; snapshot periode sama tidak dihitung.':'Snapshot H-1; beberapa metrik trafik dibulatkan. GMV dan biaya agregat dicocokkan dengan sumber. Data dapat berubah mengikuti atribusi; tidak dijumlahkan ke rekap bulanan/mingguan resmi.'):weekly?(rolling?'Snapshot 7 hari terakhir sampai H-1; periode bergeser tiap hari dan dapat tumpang tindih. Tidak dijumlahkan ke total bulanan. Beberapa angka dibulatkan.':'CSV mingguan; hanya periode tersedia, tidak dijumlahkan ke rekap bulanan. Setting mengikuti snapshot terakhir yang tercatat.'):long30||rangeSnapshot?(focus?.composite?'Rekap CSV terverifikasi + snapshot harian non-overlap, total cocok dengan Shopee. Bukan closing final.':'Snapshot periode persis; tidak dijumlahkan dengan periode lain.'):'CSV bulanan.'}</p>
  {archive.length>0&&<details className="hp-collapse"><summary><Icon name="history" size={16}/><b>Arsip laporan harian terdahulu</b><span className="hp-badge hp-badge--t-neutral">{archive.length} baris</span><Icon name="down" size={16} className="hp-collapse__caret"/></summary><div className="hp-collapse__body hp-stack"><p className="hp-help">Tanggal {day(archive[0].report_date)} · terpisah dari rekap bulanan.</p><div className="hp-scroll"><table className="hp-table hp-table--stack hp-table--dense"><thead><tr><th>Kampanye</th><th className="r">Biaya</th><th className="r">ROAS langsung</th></tr></thead><tbody>{archive.map(r=><tr key={r.report_date+r.row_no}><td className="name" data-l="Kampanye"><b>{r.name}</b><small className="hp-sku">{r.ad_type} · {r.product_id?'ID '+r.product_id:'Tanpa ID produk'}</small></td><td className="r" data-l="Biaya"><Rp v={r.spend}/></td><td className="r hp-num" data-l="ROAS langsung">{roas(r.direct_sales,r.spend)}</td></tr>)}</tbody></table></div></div></details>}
  {finance.length>0&&<details className="hp-collapse"><summary><Icon name="wallet" size={16}/><b>Catatan biaya / budget Finance 2026</b><span className="hp-badge hp-badge--t-neutral">{finance.length} bulan</span><Icon name="down" size={16} className="hp-collapse__caret"/></summary><div className="hp-collapse__body hp-stack"><p className="hp-help">Catatan Finance terpisah dari spend resmi. Desember belum final; CPAS terpisah.</p><div className="hp-scroll"><table className="hp-table hp-table--stack hp-table--dense"><thead><tr><th>Bulan</th><th className="r">Shopee</th><th className="r">TikTok</th><th className="r">CPAS</th></tr></thead><tbody>{finance.map(r=><tr key={r.month_start}><td className="name" data-l="Bulan"><b>{month(r.month_start)}</b></td><td className="r" data-l="Shopee"><Rp v={r.shopee_note}/></td><td className="r" data-l="TikTok"><Rp v={r.tiktok_note}/></td><td className="r" data-l="CPAS"><Rp v={r.cpas_note}/></td></tr>)}</tbody></table></div></div></details>}
  </>}
  <CampaignDetail row={detail} period={focus} weekly={weekly||long30} onClose={()=>setDetail(null)}/>
 </section>
}
