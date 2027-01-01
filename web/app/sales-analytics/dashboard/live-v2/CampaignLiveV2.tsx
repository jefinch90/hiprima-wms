'use client';
// Campaign Live V2 · one screen (UI only). Receives the V2 view-model from the system selectors and only
// formats and arranges it. No RPC, no decision or pacing logic, no budget writes. See liveV2Types.ts.
import React,{useEffect,useLayoutEffect,useMemo,useRef,useState} from 'react';
import {Button,Card,Drawer,Rp,Segmented} from '@/components/hiprima/components/primitives';
import {Icon} from '@/components/hiprima/components/Icon';
import {CountMemory,useCountUp,useGrow,useReducedMotion,useSeenSettled} from '@/components/hiprima/lib/motion';
import type {CampaignLiveV2View,CampaignV2,LiveV2Controls,ChangeMarker,Funnel,HourPoint,IntervalQuality,Projection,Severity} from './liveV2Types';
import './campaign-live-v2.css';

const n=(v:number|null|undefined,k=0)=>v==null||!Number.isFinite(v)?'—':new Intl.NumberFormat('id-ID',{minimumFractionDigits:k,maximumFractionDigits:k}).format(v);
const money=(v:number|null|undefined)=>v==null?'—':'Rp'+n(v);
const shortMoney=(v:number|null|undefined)=>v==null?'—':v>=1e9?'Rp'+n(v/1e9,1)+' M':v>=1e6?'Rp'+n(v/1e6,v>=1e7?1:2)+' jt':v>=1e3?'Rp'+n(v/1e3,0)+' rb':'Rp'+n(v);
const x=(v:number|null|undefined)=>v==null?'—':n(v,v>=10?1:2)+'×';
const pct=(v:number|null|undefined,k=1)=>v==null?'—':n(v,k)+'%';
const time=(iso:string|null|undefined)=>iso?new Intl.DateTimeFormat('id-ID',{hour:'2-digit',minute:'2-digit',hour12:false,timeZone:'Asia/Jakarta'}).format(new Date(iso)).replace(':','.'):'—';
const dateLabel=(d:string|null|undefined)=>d?new Intl.DateTimeFormat('id-ID',{day:'numeric',month:'short',year:'numeric',timeZone:'UTC'}).format(new Date(d+'T00:00:00Z')):'—';
const hours=(h:number|null)=>h==null?'—':h<1?'±'+n(Math.max(1,Math.round(h*60)))+' menit':'±'+n(h,1)+' jam';
const signed=(v:number|null|undefined)=>v==null?'—':(v>0?'+':'')+money(v);
const need=(v:number|null|undefined)=>v==null?'Belum diketahui':v===0?'Cukup':'+'+money(v);
const kindName=(k:CampaignV2['kind'])=>k==='group'?'Grup':k==='auto_total'?'Otomatis':'Individual';
type Post={normal_budget_rp:number|null;proposed_budget_rp:number|null};
const neutralCopy:Record<Mode,[string,string]>={live:['Belum dapat dievaluasi','Snapshot ini belum memuat campaign aktif dengan biaya, GMV dan target ROAS yang lengkap, dan tidak ada alert aktif.'],partial:['Belum dapat dievaluasi','Cakupan snapshot hari ini sebagian, jadi rencana tindakan belum disusun. Data campaign tetap ada di Per campaign.'],stale:['Menunggu data terbaru','Snapshot terakhir belum diperbarui, jadi rencana tindakan tidak disusun. Data campaign tetap ada di Per campaign.'],historical:['Mode baca-saja','Rencana tindakan tidak disusun untuk snapshot histori. Data campaign tetap lengkap di Per campaign.'],past:['Mode baca-saja','Rencana tindakan hanya untuk snapshot terbaru. Data campaign jam ini tetap lengkap di Per campaign.'],missing:['Belum ada snapshot','Belum ada snapshot untuk tanggal ini.']};
type Mode='live'|'partial'|'stale'|'historical'|'missing'|'past';
const modeNote:Record<Mode,string>={live:'Prioritas tindakan tim · tidak mengubah budget otomatis.',partial:'Cakupan snapshot hari ini sebagian. Alert tetap tampil, tetapi nominal dan langkah aman disembunyikan sampai cakupan lengkap.',stale:'Data belum diperbarui. Tunggu data terbaru sebelum bertindak; nominal dan langkah aman disembunyikan.',historical:'Hanya untuk evaluasi. Rencana tindakan hanya untuk snapshot terbaru di tanggal kembar atau H+1.',missing:'Belum ada snapshot untuk dinilai.',past:'Jam lampau: hanya untuk evaluasi. Kembali ke terbaru untuk rencana tindakan.'};
const modeLine:Record<Mode,string>={live:'',partial:'Cakupan sebagian: cek lagi setelah snapshot lengkap.',stale:'Tunggu data terbaru.',historical:'Histori: hanya evaluasi.',missing:'Belum ada snapshot.',past:'Jam lampau: hanya evaluasi.'};
const approx=(f:Funnel|null|undefined)=>f?.traffic_approx?'≈ ':'';

const sevLabel:Record<Severity,string>={urgent:'Mendesak',warning:'Perlu dicek',monitor:'Pantau',none:'Tidak aktif',unknown:'Belum dapat dinilai'};
const qualityLabel:Record<IntervalQuality|'observed',string>={valid:'Interval valid',gap:'Ada jeda',partial:'Data sebagian',revision:'Revisi sumber',missing:'Tidak teramati',observed:'Teramati'};
const freshLabel={fresh:'Data terbaru',stale:'Data belum diperbarui',historical:'Data historis',missing:'Belum ada snapshot'} as const;
const confLabel={low:'rendah',medium:'sedang',high:'tinggi',unknown:'tidak diketahui'} as const;

function CountNum({v,fmt,memKey}:{v:number|null;fmt:(v:number|null)=>string;memKey?:string}){const ref=useRef<HTMLSpanElement>(null);const shown=useCountUp(v,ref,900,memKey);return <span ref={ref} className="cl2-num">{v==null?'—':fmt(shown??v)}</span>;}

function Versus({now,then,goodUp,label}:{now:number|null|undefined;then:number|null|undefined;goodUp:boolean|null;label:string}){
 if(now==null||then==null||then===0)return <span className="cl2-vs is-none">Pembanding jam sama tidak tersedia</span>;
 const p=(now-then)/Math.abs(then)*100,dir=p>=.5?'up':p<=-.5?'down':'flat',tone=dir==='flat'||goodUp==null?'neutral':(dir==='up')===goodUp?'good':'bad';
 return <span className={'cl2-vs is-'+tone}><b>{dir==='up'?'▲ +'+n(p,1)+'%':dir==='down'?'▼ '+n(p,1)+'%':'Setara'}</b> vs jam sama {label}</span>;}

function SevChip({s}:{s:Severity}){return <span className="cl2-sev" data-sev={s}>{sevLabel[s]}</span>;}
function Quality({q}:{q:IntervalQuality|'observed'}){return <span className="cl2-q" data-q={q}>{qualityLabel[q]}</span>;}

type Kind='gmv'|'spend'|'roas'|'roas_interval'|'ctr'|'cpc'|'cvr';
const kindLabel:Record<Kind,string>={gmv:'GMV iklan',spend:'Biaya',roas:'ROAS',roas_interval:'ROAS interval',ctr:'CTR',cpc:'CPC',cvr:'Tingkat konversi'};

type CampaignSort='priority'|'name'|'roas'|'direct'|'interval'|'spend'|'gmv'|'used'|'eta'|'target'|'budget'|'remaining';
const sortOptions:Record<CampaignSort,string>={priority:'Prioritas sistem',name:'Nama campaign',roas:'ROAS',direct:'ROAS langsung',interval:'ROAS interval',spend:'Biaya iklan',gmv:'GMV iklan',used:'Budget terpakai (%)',eta:'Perkiraan habis',target:'Target ROAS',budget:'Budget harian',remaining:'Sisa budget'};
const activeStatus=(c:CampaignV2)=>/^(berjalan|active|running)$/i.test(c.status.trim());
const hasAttribution=(c:CampaignV2)=>(c.current.spend??0)>0||(c.current.gmv??0)>0||(c.current.direct_gmv??0)>0||(c.current.conv??0)>0||(c.current.direct_conv??0)>0;
function sortValue(c:CampaignV2,k:CampaignSort):number|string|null{
 switch(k){
 case 'name':return c.name;case 'roas':return c.funnel.cumulative.roas;case 'direct':return c.funnel.cumulative.direct_roas;
 case 'interval':return c.funnel.interval?.roas??null;case 'spend':return c.current.spend;case 'gmv':return c.current.gmv;
 case 'used':return c.budget.used_pct;case 'eta':return c.budget.eta_hours;case 'target':return c.target_roas;
 case 'budget':return c.budget.daily_budget_rp;case 'remaining':return c.budget.remaining_rp;default:return null;
 }
}
function sortCampaignRows(rows:CampaignV2[],key:CampaignSort,dir:'asc'|'desc'){
 if(key==='priority')return rows;
 return [...rows].sort((a,b)=>{const av=sortValue(a,key),bv=sortValue(b,key);
  if(av==null)return bv==null?0:1;if(bv==null)return -1;
  const diff=typeof av==='string'&&typeof bv==='string'?av.localeCompare(bv,'id'):Number(av)-Number(bv);
  return dir==='asc'?diff:-diff;
 });
}
function CampaignCoverage({rows,coverage}:{rows:CampaignV2[];coverage:CampaignLiveV2View['header']['coverage']}){
 const active=rows.filter(c=>c.kind!=='auto_total'&&activeStatus(c)).length;
 const auto=rows.filter(c=>c.kind==='auto_total').length;
 const nonactive=rows.filter(c=>c.kind!=='auto_total'&&!activeStatus(c)&&hasAttribution(c)).length;
 const other=rows.length-active-auto-nonactive;
 return <div className="cl2-coverage"><div className="cl2-coverage-top"><strong>{rows.length} baris snapshot</strong><span data-kind="active">{active} individual/grup aktif</span>{auto>0&&<span data-kind="auto">{auto} pool otomatis</span>}{nonactive>0&&<span data-kind="inactive">{nonactive} nonaktif beratribusi</span>}{other>0&&<span>{other} status lainnya</span>}</div><p>{coverage!=='complete'?'Cakupan snapshot belum lengkap. ':''}Pool otomatis menggabungkan semua produk di dalamnya agar biaya/GMV tidak dihitung ganda. Campaign nonaktif tampil bila masih ada biaya atau penjualan atribusi.</p></div>;
}

export default function CampaignLiveV2({view,onBack,controls:ctl}:{view:CampaignLiveV2View;onBack?:()=>void;controls?:LiveV2Controls}){
 const {header:h,account:a}=view;
 const byId=useMemo(()=>new Map(view.campaigns.map(c=>[c.campaign_id,c])),[view.campaigns]);
 const actions=view.actions.map(r=>byId.get(r.campaign_id)).filter((c):c is CampaignV2=>!!c);
 const atLatest=!ctl||h.selected_hour==null||ctl.latestHour==null||h.selected_hour===ctl.latestHour;
 const onToday=!ctl||ctl.date===ctl.maxDate;
 const dataMode:Mode=ctl&&onToday&&!atLatest&&h.freshness!=='missing'?'past':h.freshness==='historical'?'historical':h.freshness==='stale'?'stale':h.freshness==='missing'||h.coverage==='missing'?'missing':h.coverage==='partial'?'partial':!atLatest?'past':'live';
 const live=dataMode==='live';
 const inActions=new Set(actions.map(c=>c.campaign_id));
 const allCampaigns=[...actions,...view.campaigns.filter(c=>!inActions.has(c.campaign_id))];
 const urgent=actions.filter(c=>c.action.severity==='urgent'||c.action.severity==='warning');
 const neutral=!a.evaluable&&!urgent.length;
 const urgentCount=actions.filter(c=>c.action.severity==='urgent').length, warningCount=actions.filter(c=>c.action.severity==='warning').length, monitorCount=actions.filter(c=>c.action.severity==='monitor').length;
 const defaultActions=(urgent.length?urgent:actions).slice(0,4);
 const [showAll,setShowAll]=useState(false);
 const [kind,setKind]=useState<Kind>('gmv');
 const [mode,setMode]=useState<'cumulative'|'delta'>('cumulative');
 const [pick,setPick]=useState<number|null>(null);
 const [query,setQuery]=useState('');
 const [filter,setFilter]=useState<'all'|'attention'>('all');
 const [sort,setSort]=useState<CampaignSort>('priority');
 const [sortDir,setSortDir]=useState<'asc'|'desc'>('desc');
 const revealedCampaigns=useRef(new Set<string>());
 const chooseSort=(k:CampaignSort)=>{if(k===sort&&k!=='priority')setSortDir(d=>d==='asc'?'desc':'asc');else{setSort(k);setSortDir(k==='name'||k==='eta'?'asc':'desc')}};
 const [open,setOpen]=useState<string|null>(null);
 const [marker,setMarker]=useState<number|null>(null);
 const chartRef=useRef<HTMLDivElement>(null);
 const grow=useGrow(chartRef,kind+':'+mode+':'+h.report_day);
 const sel=view.hourly.find(p=>p.hour===(ctl?h.selected_hour??ctl.latestHour:pick??h.selected_hour))??null;
 const choose=(hour:number)=>{if(ctl)ctl.onSelectHour(hour===ctl.latestHour?null:hour);else setPick(hour);};
 const toLatest=ctl?()=>{if(!onToday)ctl.onDateChange(ctl.maxDate);ctl.onSelectHour(null);}:undefined;
 const postFor=(id:string):Post|undefined=>ctl?.postEvent?ctl.postEvent.budgets[id]??{normal_budget_rp:null,proposed_budget_rp:null}:undefined;
 const q=query.trim().toLowerCase();
 const shown=sortCampaignRows(allCampaigns.filter(c=>(filter==='all'||c.action.severity==='urgent'||c.action.severity==='warning')&&(!q||c.name.toLowerCase().includes(q))),sort,sortDir);
 const detail=open?byId.get(open)??null:null;
 const valueOf=(p:HourPoint,which:'now'|'cmp'):number|null=>{
  const interval=kind==='roas_interval'||mode==='delta';
  const m=which==='now'?(interval?p.delta:p.cumulative):(interval?p.compare_delta:p.compare);
  const f=which==='now'?(interval?p.funnel_interval:p.funnel_cumulative):(interval?p.compare_funnel_interval:p.compare_funnel_cumulative);
  if(kind==='gmv')return m?.gmv??null; if(kind==='spend')return m?.spend??null;
  if(kind==='roas'||kind==='roas_interval')return f?.roas??null; if(kind==='ctr')return f?.ctr_pct??null; if(kind==='cpc')return f?.cpc_rp??null; return f?.conversion_rate_pct??null;};
 const fmtKind=(v:number|null)=>kind==='gmv'||kind==='spend'||kind==='cpc'?money(v):kind==='roas'||kind==='roas_interval'?x(v):pct(v,2);
 const max=Math.max(1,...view.hourly.flatMap(p=>[valueOf(p,'now')??0,valueOf(p,'cmp')??0]));
 const markersAt=(hour:number)=>view.markers.filter(m=>Number(time(m.observed_between_end).slice(0,2))===hour);
 const markHour=marker!=null?markersAt(marker):[];

 return <CountMemory><div className="cl2-root hp-stack">
  <section className="cl2-hero" aria-label="Campaign Live">
   <div className="cl2-hero-top">
    {onBack&&<Button icon="back" variant="onDark" onClick={onBack}>Evaluasi Ads</Button>}
    <span className="cl2-brand" aria-hidden="true">S</span>
    <div className="cl2-titles"><p>Shopee Ads · Iklan Produk · {h.account.replace('shopee - ','')}{ctl?.postEvent&&<> · {ctl.postEvent.label}</>}</p><h2>Campaign Live</h2></div>
    {ctl?<div className="cl2-dctl"><label className="cl2-dfield"><span>Tanggal campaign</span><input type="date" value={ctl.date} max={ctl.maxDate} min={ctl.minDate} onChange={e=>{if(e.target.value)ctl.onDateChange(e.target.value)}}/></label><Button variant="onDark" icon="refresh" onClick={ctl.onReload} disabled={ctl.reloading}>{ctl.reloading?'Memuat…':'Muat ulang'}</Button></div>:
    <div className="cl2-date"><Icon name="calendar" size={16} aria-hidden="true"/><span>{dateLabel(h.report_day)}</span></div>}
   </div>
   <div className="cl2-status" role="status">
    <span className="cl2-chip" data-state={h.freshness}>{h.freshness==='fresh'&&<i className="cl2-dot" aria-hidden="true"/>}{dataMode==='past'?'Jam lampau · baca-saja':freshLabel[h.freshness]}</span>
    <span className="cl2-chip">Snapshot {time(h.captured_at)} WIB</span>
    <span className="cl2-chip" data-state={h.coverage==='complete'?'ok':'warn'}>Cakupan {h.coverage==='complete'?'lengkap':h.coverage==='partial'?'sebagian':'tidak ada'}</span>
    <span className="cl2-chip">{h.hours_observed}/24 jam tercatat</span>
    {h.compare_day&&<span className="cl2-chip">Pembanding {dateLabel(h.compare_day)} · jam sama</span>}
    {live&&h.next_snapshot_at&&<span className="cl2-chip is-soft">Snapshot berikutnya ±{time(h.next_snapshot_at)}</span>}
   </div>
  </section>

  {!live&&<div className="cl2-modenote" data-mode={dataMode} role="status"><Icon name="info" size={16} aria-hidden="true"/><div><b>{dataMode==='historical'?'Mode baca-saja · '+dateLabel(h.report_day):dataMode==='stale'?'Mode baca-saja · data belum diperbarui':dataMode==='past'?'Mode baca-saja · snapshot '+time(h.captured_at)+' WIB':dataMode==='partial'?'Cakupan snapshot sebagian':'Belum ada snapshot'}</b><span>{dataMode==='missing'?modeNote.missing:(dataMode==='partial'?'':'Angka di bawah adalah data asli snapshot '+(dataMode==='historical'?'tanggal itu':'tersebut')+', bukan data kosong. ')+modeNote[dataMode]}</span></div>{ctl&&(dataMode==='historical'||dataMode==='past')&&(!onToday||!atLatest)&&<Button variant="ghost" icon="back" onClick={toLatest}>Kembali ke terbaru</Button>}{ctl&&(dataMode==='stale'||dataMode==='missing')&&<Button variant="ghost" icon="refresh" onClick={ctl.onReload} disabled={ctl.reloading}>{ctl.reloading?'Memuat…':'Muat ulang'}</Button>}</div>}

  <div className="cl2-kpis">
   {([
    {label:'Biaya iklan',big:<Rp v={a.current.spend} animate countKey="cl2:spend"/>,iv:'Interval '+signed(a.observed_interval.delta?.spend),now:a.current.spend,then:a.compare?.spend,good:null},
    {label:'GMV iklan',big:<Rp v={a.current.gmv} animate countKey="cl2:gmv"/>,iv:'Interval '+signed(a.observed_interval.delta?.gmv),now:a.current.gmv,then:a.compare?.gmv,good:true},
    {label:'ROAS',big:<CountNum v={a.funnel.cumulative.roas} fmt={x} memKey="cl2:roas"/>,iv:'Interval '+x(a.funnel.interval?.roas),now:a.funnel.cumulative.roas,then:a.compare_funnel?.roas,good:true,key:true},
    {label:'ROAS langsung',big:<CountNum v={a.funnel.cumulative.direct_roas} fmt={x} memKey="cl2:droas"/>,iv:'Interval '+x(a.funnel.interval?.direct_roas),now:a.funnel.cumulative.direct_roas,then:a.compare_funnel?.direct_roas,good:true},
   ]).map((k,i)=><div key={i} className={'cl2-kpi'+(k.key?' is-key':'')}><small>{k.label}</small><strong>{k.big}</strong><span className="cl2-kpi-iv">{k.iv}<em> · {time(a.observed_interval.start_at)}–{time(a.observed_interval.end_at)}</em></span><Versus now={k.now} then={k.then} goodUp={k.good} label={dateLabel(h.compare_day)}/></div>)}
  </div>

  <div className="cl2-main">
   <Card title="Pusat keputusan" icon="target" id="cl2-actions" className="cl2-actions" sub={modeNote[dataMode]}>
    {neutral?<div className="cl2-neutral" role="status"><b>{neutralCopy[dataMode][0]}</b><p>{neutralCopy[dataMode][1]}</p>{a.wallet_alert&&<p className="cl2-neutral-wallet">Peringatan saldo iklan tetap aktif; lihat kotak Saldo.</p>}</div>:
    !actions.length?<div className="cl2-neutral" role="status"><b>Tidak ada aksi dari sistem</b><p>Snapshot ini dapat dinilai, dan tidak ada campaign yang perlu ditindaklanjuti sekarang. Semua {view.campaigns.length} campaign tetap ada di Per campaign.</p>{a.wallet_alert&&<p className="cl2-neutral-wallet">Peringatan saldo iklan tetap aktif; lihat kotak Saldo.</p>}</div>:
    <><div className="cl2-action-summary" aria-label="Jumlah prioritas"><span data-sev="urgent"><b>{urgentCount}</b> Mendesak</span><span data-sev="warning"><b>{warningCount}</b> Perlu dicek</span><span data-sev="monitor"><b>{monitorCount}</b> Pantau</span></div><ol className="cl2-alist">{(showAll?actions:defaultActions).map(c=><ActionRow key={c.campaign_id} c={c} mode={dataMode} post={postFor(c.campaign_id)} onOpen={()=>setOpen(c.campaign_id)}/>)}</ol></>}
    {!neutral&&actions.length>defaultActions.length&&<Button variant="link" onClick={()=>setShowAll(s=>!s)}>{showAll?'Tampilkan prioritas utama':'Lihat '+(actions.length-defaultActions.length)+' campaign lainnya'}</Button>}
   </Card>
   <div className="cl2-side">
    <section className="cl2-panel" aria-labelledby="cl2-wallet-t">
     <h3 id="cl2-wallet-t"><Icon name="wallet" size={17} aria-hidden="true"/>Saldo &amp; plafon</h3>
     <div className="cl2-pair">
      <div data-tone={a.wallet_alert?'warn':undefined}><small>Saldo iklan akun</small><b><CountNum v={a.wallet_balance_rp} fmt={money} memKey="cl2:wallet"/></b>{a.wallet_alert&&<span className="cl2-flag">Berisiko habis</span>}</div>
      <div><small>Sisa plafon campaign</small><b><CountNum v={a.capped_remaining_rp} fmt={money} memKey="cl2:cap"/></b><em>{a.covered_count}/{a.capped_count} campaign berplafon</em></div>
     </div>
     <details className="cl2-explain"><summary>Keterangan saldo &amp; plafon</summary><p>{a.wallet_note}</p><p>{a.unlimited_count} campaign tanpa batas tidak dihitung dalam sisa plafon.</p></details>
    </section>
    <section className="cl2-panel" aria-labelledby="cl2-need-t">
     <h3 id="cl2-need-t"><Icon name="clock" size={17} aria-hidden="true"/>Kebutuhan 2 jam &amp; proyeksi</h3>
     <div className="cl2-pair">
      <div><small>Risiko biaya 2 jam</small><b>{money(a.required_next_2h_rp)}</b><em>Estimasi, bukan instruksi</em></div>
      {ctl?.postEvent?<div><small>H+1 · budget</small><b>Ikuti budget normal</b><em>Tambahan modal Hari-H tidak diusulkan di H+1; lihat budget normal dan usulan di tiap campaign.</em></div>:<div><small>Kebutuhan tambahan</small><b>{a.ideal_increase_total_rp==null?'—':'+'+money(a.ideal_increase_total_rp)}</b><em>Teknis, bukan persetujuan</em></div>}
     </div>
     <details className="cl2-explain"><summary>Dasar estimasi biaya</summary><p>Estimasi risiko dari laju konservatif ×125%, bukan instruksi eksekusi.</p></details>
     <ProjectionBlock p={a.projection}/>
    </section>
   </div>
  </div>

  <Card title="Funnel iklan" icon="filter" className="cl2-funnel" sub={<span>Kumulatif vs interval {time(a.observed_interval.start_at)}–{time(a.observed_interval.end_at)} WIB · <Quality q={a.observed_interval.quality}/>{a.funnel.cumulative.traffic_approx&&<> · ≈ trafik dibulatkan sumber</>}</span>}>
   <FunnelGrid f={a.funnel}/>
  </Card>

  <Card title="Tren per jam" icon="chart" className="cl2-chart-card" sub={ctl?"Ketuk jam untuk menampilkan seluruh layar pada snapshot itu. Jam tanpa data tidak digambar sebagai nol; ▲ = perubahan setting teramati.":"Jam tanpa data tidak digambar sebagai nol. Penanda ▲ = perubahan setting teramati di antara dua snapshot."}>
   <div className="cl2-tools">
    <label className="cl2-select">Metrik<select value={kind} onChange={e=>setKind(e.target.value as Kind)} aria-label="Metrik grafik">{(Object.keys(kindLabel) as Kind[]).map(k=><option key={k} value={k}>{kindLabel[k]}</option>)}</select></label>
    <Segmented label="Jenis tren" value={kind==='roas_interval'?'delta':mode} onChange={v=>{if(kind!=='roas_interval')setMode(v)}} options={[{id:'cumulative',label:'Kumulatif',disabled:kind==='roas_interval'},{id:'delta',label:'Perubahan teramati'}]}/>
    {ctl&&!atLatest&&<Button variant="ghost" icon="back" onClick={toLatest}>Kembali ke terbaru</Button>}
    <span className="cl2-legend"><i/> {dateLabel(h.report_day)}{h.compare_day&&<><i className="is-cmp"/> {dateLabel(h.compare_day)}</>}<i className="is-gap"/> tidak teramati</span>
   </div>
   <div className="cl2-chart" ref={chartRef} data-grow={grow} aria-label={'Grafik '+kindLabel[kind]+' per jam WIB'}>
    {view.hourly.map(p=>{const v=valueOf(p,'now'),c=valueOf(p,'cmp'),ms=markersAt(p.hour),isSel=sel?.hour===p.hour,isNow=!!ctl&&p.hour===ctl.latestHour,observed=p.quality!=='gap'&&p.quality!=='missing';
     return <div key={p.hour} className={'cl2-slot'+(isSel?' is-sel':'')} data-q={p.quality}>
      <div className="cl2-marks">{ms.length>0&&<button type="button" className="cl2-mark" data-count={ms.length>1?ms.length:undefined} aria-label={ms.length===1?'Perubahan setting '+(byId.get(ms[0].campaign_id)?.name??'')+', teramati antara '+time(ms[0].observed_between_start)+' dan '+time(ms[0].observed_between_end)+' WIB':ms.length+' perubahan setting teramati sekitar '+String(p.hour).padStart(2,'0')+'.00 WIB'} aria-expanded={marker===p.hour} aria-controls="cl2-marknote" onClick={()=>setMarker(marker===p.hour?null:p.hour)}>▲{ms.length>1&&<span>{ms.length}</span>}</button>}</div>
      <button type="button" className="cl2-barbtn" disabled={!observed} aria-pressed={isSel} aria-label={String(p.hour).padStart(2,'0')+'.00 WIB; '+(observed?kindLabel[kind]+' '+fmtKind(v):'tidak teramati')} onClick={()=>choose(p.hour)}>
       <span className="cl2-bars">{observed&&v!=null?<i style={{height:Math.max(v/max*100,v===0?1:3)+'%','--i':p.hour} as React.CSSProperties}/>:<span className="cl2-nobar" aria-hidden="true">{observed?'–':''}</span>}{c!=null&&<i className="is-cmp" style={{height:Math.max(c/max*100,c===0?1:3)+'%','--i':p.hour} as React.CSSProperties}/>}</span>
       <span className="cl2-hour">{String(p.hour).padStart(2,'0')}{isNow&&<em className="hp-sr"> (terbaru)</em>}</span>
      </button>
     </div>})}
   </div>
   {markHour.length>0&&<MarkerNote items={markHour.map(m=>({m,name:byId.get(m.campaign_id)?.name??''}))} onClose={()=>setMarker(null)}/>}
   {sel&&<div className="cl2-readout" aria-live="polite"><b>{time(sel.captured_at)} WIB</b><Quality q={sel.quality}/><span>Biaya {money(sel.cumulative?.spend)}</span><span>GMV {money(sel.cumulative?.gmv)}</span><span>ROAS {x(sel.funnel_cumulative?.roas)}</span><span>Δ biaya {money(sel.delta?.spend)}</span><span>Δ GMV {money(sel.delta?.gmv)}</span><span>ROAS interval {x(sel.funnel_interval?.roas)}</span></div>}
   <p className="cl2-caption">Perubahan teramati = selisih dua snapshot berdekatan (45–75 menit, cakupan lengkap), bukan penjualan persis di jam itu.</p>
  </Card>

  <Card title="Per campaign" icon="layers" className="cl2-campaigns" sub="Bandingkan performa dan budget; buka nama campaign untuk funnel, riwayat dan rencana tindakan.">
   {allCampaigns.length>0&&<><CampaignCoverage rows={view.campaigns} coverage={h.coverage}/><div className="cl2-ctools"><label className="cl2-search"><Icon name="search" size={16} aria-hidden="true"/><input type="search" placeholder="Cari campaign" aria-label="Cari campaign" value={query} onChange={e=>setQuery(e.target.value)}/></label><Segmented label="Filter campaign" value={filter} onChange={setFilter} options={[{id:'all',label:'Semua'},{id:'attention',label:'Perlu perhatian'}]}/><label className="cl2-sort"><span>Urutkan</span><select value={sort} aria-label="Urutkan campaign" onChange={e=>chooseSort(e.target.value as CampaignSort)}>{Object.entries(sortOptions).map(([k,label])=><option key={k} value={k}>{label}</option>)}</select></label><button type="button" className="cl2-sortdir" disabled={sort==='priority'} onClick={()=>setSortDir(d=>d==='asc'?'desc':'asc')} aria-label={sortDir==='asc'?'Urutan menaik; ubah ke menurun':'Urutan menurun; ubah ke menaik'} title={sortDir==='asc'?'Menaik':'Menurun'}>{sortDir==='asc'?'↑':'↓'}</button><span className="cl2-count" aria-live="polite">{shown.length} dari {allCampaigns.length}</span></div></>}
   {!allCampaigns.length?<div className="cl2-neutral" role="status"><b>Belum ada campaign</b><p>Snapshot ini tidak memuat campaign Iklan Produk.</p></div>:shown.length?<CampaignRows rows={shown} sort={sort} dir={sortDir} revealed={revealedCampaigns.current} onSort={chooseSort} live={live} postFor={postFor} onOpen={setOpen}/>:<div className="cl2-neutral" role="status"><b>Tidak ada campaign yang cocok</b><p>Ubah kata kunci atau pilih Semua.</p></div>}
  </Card>

  <p className="cl2-prov"><Icon name="info" size={14} aria-hidden="true"/>{view.provenance.source} · {view.provenance.scope}. {view.provenance.note}</p>

  <Drawer open={!!detail} title={detail?.name??'Detail campaign'} sub={detail?<span>{detail.status} · {kindName(detail.kind)} · <Quality q={detail.observed_interval.quality}/></span>:undefined} onClose={()=>setOpen(null)} footer={<p className="cl2-caption">Keputusan read-only. Perubahan budget tetap lewat persetujuan Owner di Seller Centre.</p>}>
   {detail&&<CampaignDetail c={detail} mode={dataMode} post={postFor(detail.campaign_id)} markers={view.markers.filter(m=>m.campaign_id===detail.campaign_id)}/>}
  </Drawer>
 </div></CountMemory>;
}

// Explicit wording for the existing decision; positive proposals come only from the guarded selector.
function decisionPresentation(c:CampaignV2,live:boolean,post?:Post):{label:string;tone:'hold'|'propose'|'check'|'neutral';note:string}{
 const t=c.action,b=c.budget;
 if(!live)return {label:'Hanya evaluasi',tone:'neutral',note:'Lihat data terbaru sebelum mengambil tindakan.'};
 if(t.code==='no_data')return {label:'Tunggu data lengkap',tone:'neutral',note:t.next_action};
 if(!activeStatus(c))return {label:'Biarkan nonaktif',tone:'neutral',note:t.next_action};
 if(post&&post.proposed_budget_rp!=null&&Number.isFinite(post.proposed_budget_rp)&&b.daily_budget_rp!=null&&post.proposed_budget_rp<b.daily_budget_rp)return {label:'Ajukan budget '+money(post.proposed_budget_rp),tone:'propose',note:'Usulan H+1, perlu persetujuan Owner. '+t.next_action};
 if(!post&&t.code==='scale_candidate'&&t.permitted_step_rp!=null&&Number.isFinite(t.permitted_step_rp)&&t.permitted_step_rp>0)return {label:'Ajukan kenaikan +'+money(t.permitted_step_rp),tone:'propose',note:'Perlu persetujuan Owner. '+t.next_action};
 if(t.code==='budget'||t.code==='risk'||t.code==='scale_candidate')return {label:'Tahan budget',tone:'hold',note:'Jangan tambah budget saat ini. '+t.next_action};
 if(t.code==='review')return {label:'Cek ulang setting',tone:'check',note:'Jangan ubah setting dulu. '+t.next_action};
 return {label:'Pertahankan budget',tone:'neutral',note:t.next_action};
}
function DecisionBadge({c,live,post}:{c:CampaignV2;live:boolean;post?:Post}){const d=decisionPresentation(c,live,post);return <span className="cl2-decision-chip" data-tone={d.tone}>{d.label}</span>;}

function ActionRow({c,mode,post,onOpen}:{c:CampaignV2;mode:Mode;post?:Post;onOpen:()=>void}){const t=c.action,live=mode==='live',attention=t.severity==='urgent'||t.severity==='warning',d=decisionPresentation(c,live,post);
 return <li className="cl2-action" data-sev={t.severity}><button type="button" onClick={onOpen} aria-label={'Buka detail '+c.name}>
  <div className="cl2-actbody"><div className="cl2-action-top"><SevChip s={t.severity}/><span className="cl2-action-label">{t.label}</span></div><b className="cl2-action-name">{c.name}</b><div className="cl2-decision-inline"><DecisionBadge c={c} live={live} post={post}/>{live&&t.check_again_at&&<small>Cek {time(t.check_again_at)} WIB</small>}</div>{attention&&<span className="cl2-next" data-mode={mode}>{live?t.next_action:modeLine[mode]}</span>}</div>
  <div className="cl2-actstats">{c.budget.eta_hours!=null&&<span className="cl2-eta" data-urgent={c.budget.eta_hours<=1||undefined}>Habis {hours(c.budget.eta_hours)}</span>}{live&&attention&&(post?<div className="cl2-actvalue"><small>Usulan H+1</small><b>{post.proposed_budget_rp==null?'Tidak diusulkan':money(post.proposed_budget_rp)}</b></div>:<div className="cl2-actvalues"><div className="cl2-actvalue"><small>Kebutuhan teknis</small><b>{need(t.technical_need_rp)}</b></div><div className="cl2-actvalue"><small>Langkah aman</small><b>{t.permitted_step_rp==null?'Tidak diusulkan':'+'+money(t.permitted_step_rp)}</b></div></div>)}</div>
  <span className="cl2-actarrow" aria-hidden="true"><Icon name="arrowRight" size={17}/></span>
 </button></li>;}

function CampaignRows({rows,sort,dir,revealed,onSort,live,postFor,onOpen}:{rows:CampaignV2[];sort:CampaignSort;dir:'asc'|'desc';revealed:Set<string>;onSort:(k:CampaignSort)=>void;live:boolean;postFor:(id:string)=>Post|undefined;onOpen:(id:string)=>void}){
 const bodyRef=useRef<HTMLTableSectionElement>(null), reduce=useReducedMotion(), lastSort=useRef(sort+':'+dir), prior=useRef(new Map<string,number>()), animations=useRef<Animation[]>([]);
 // Only an explicit sort reorders with a short, bounded transition; refreshes and filters never replay it.
 useLayoutEffect(()=>{
  const body=bodyRef.current;if(!body)return;
  const top=body.getBoundingClientRect().top,next=new Map<string,number>(),key=sort+':'+dir,changed=lastSort.current!==key;
  if(changed||reduce){animations.current.forEach(a=>a.cancel());animations.current=[];}
  for(const row of Array.from(body.rows)){
   const id=row.dataset.campaignId;if(!id)continue;
   const r=row.getBoundingClientRect(), y=r.top-top, old=prior.current.get(id);next.set(id,y);
   if(changed&&!reduce&&old!=null&&row.dataset.revealed==='yes'&&r.top<window.innerHeight&&r.bottom>0&&Math.abs(old-y)>2&&typeof row.animate==='function'){
    const delta=Math.max(-32,Math.min(32,old-y));
    animations.current.push(row.animate([{translate:'0 '+delta+'px'},{translate:'0 0'}],{duration:210,easing:'cubic-bezier(.2,.8,.2,1)'}));
   }
  }
  prior.current=next;lastSort.current=key;
 },[rows,sort,dir,reduce]);
 useEffect(()=>()=>{animations.current.forEach(a=>a.cancel());},[]);
 const head=(key:CampaignSort,label:string)=> <th scope="col" aria-sort={sort===key?(dir==='asc'?'ascending':'descending'):'none'}><button type="button" onClick={()=>onSort(key)}>{label}<span aria-hidden="true">{sort===key?(dir==='asc'?'↑':'↓'):'↕'}</span></button></th>;
 return <div className="cl2-rowwrap"><table className="cl2-rtable" aria-label="Performa per campaign">
  <colgroup><col className="cl2-col-campaign"/><col className="cl2-col-roas"/><col className="cl2-col-cost"/><col className="cl2-col-gmv"/><col className="cl2-col-budget"/><col className="cl2-col-eta"/><col className="cl2-col-action"/></colgroup>
  <thead><tr>{head('name','Campaign')}{head('roas','ROAS')}{head('spend','Biaya')}{head('gmv','GMV')}{head('used','Budget')}{head('eta','Est. habis')}{head('priority','Keputusan')}</tr></thead>
  <tbody ref={bodyRef}>{rows.map(c=><CampaignDisplayRow key={c.campaign_id} c={c} live={live} post={postFor(c.campaign_id)} revealed={revealed} onOpen={onOpen}/>)}</tbody>
 </table></div>;
}
function CampaignDisplayRow({c,live,post,revealed,onOpen}:{c:CampaignV2;live:boolean;post?:Post;revealed:Set<string>;onOpen:(id:string)=>void}){
 const rowRef=useRef<HTMLTableRowElement>(null), seen=useSeenSettled(rowRef,c.campaign_id), reduce=useReducedMotion(), [shown,setShown]=useState(()=>revealed.has(c.campaign_id));
 useEffect(()=>{if(seen&&!shown){revealed.add(c.campaign_id);const f=requestAnimationFrame(()=>setShown(true));return()=>cancelAnimationFrame(f);}},[seen,shown,c.campaign_id,revealed]);
 const b=c.budget,t=c.action,r=c.funnel.cumulative.roas,ri=c.funnel.interval?.roas??null,d=c.funnel.cumulative.direct_roas,tg=c.target_roas;
 const roasRef=useRef<HTMLTableCellElement>(null),usedRef=useRef<HTMLTableCellElement>(null);
 // A single displayed value drives both its label and its fill on every animation frame. Distinct DOM refs use the shared stage-1 scroll-settled hook without replacing each other.
 const displayedRoas=useCountUp(r,roasRef,700,'cl2:row:roas:'+c.campaign_id);
 const displayedUsed=useCountUp(b.used_pct,usedRef,700,'cl2:row:budget:'+c.campaign_id);
 const tone=r==null||tg==null?'none':r>=tg?'good':r>=tg*.8?'warn':'bad',scale=r!=null&&tg!=null?Math.max(r,tg)*1.25:0,q=c.observed_interval.quality;
 const ideal=!post&&live&&b.ideal_increase_rp!=null&&b.ideal_increase_rp>0;
 return <tr ref={rowRef} data-campaign-id={c.campaign_id} data-revealed={shown||reduce?'yes':'no'} data-sev={t.severity}>
    <td className="cl2-rname" data-label="Campaign"><button type="button" className="cl2-rdetail" aria-label={'Buka detail '+c.name} onClick={()=>onOpen(c.campaign_id)}><span><b>{c.name}</b><small>{activeStatus(c)?'Aktif':c.status} · {c.kind==='auto_total'?'Pool otomatis':kindName(c.kind)}{q!=='valid'&&<> · <Quality q={q}/></>}</small></span><span aria-hidden="true">›</span></button></td>
    <td ref={roasRef} className="cl2-rroas" data-label="ROAS"><strong data-tone={tone}>{x(displayedRoas)}</strong><small>Target {x(tg)}</small>{scale>0&&<span className="cl2-tbar" data-tone={tone} aria-hidden="true"><i style={{width:Math.max(0,Math.min(100,(displayedRoas??0)/scale*100))+'%'}}/><b style={{left:(tg as number)/scale*100+'%'}}/></span>}<small>Langsung {x(d)} · Interval {x(ri)}</small></td>
    <td className="cl2-rnum" data-label="Biaya"><b>{shortMoney(c.current.spend)}</b></td>
    <td className="cl2-rnum" data-label="GMV"><b>{shortMoney(c.current.gmv)}</b></td>
    <td ref={usedRef} className="cl2-rbudget" data-label="Budget">{b.budget_unlimited?<b>Tanpa batas</b>:b.daily_budget_rp==null?<b>Belum diketahui</b>:<><b>{shortMoney(b.daily_budget_rp)} <small>· {pct(displayedUsed,0)}</small></b>{b.used_pct!=null&&<span className="cl2-usage"><i data-level={b.used_pct>=95?'red':b.used_pct>=80?'amber':undefined} style={{width:Math.max(0,Math.min(100,displayedUsed??0))+'%'}}/></span>}<small>Sisa {shortMoney(b.remaining_rp)}</small></>}</td>
    <td className="cl2-reta" data-label="Est. habis"><b data-risk={b.eta_hours!=null&&b.eta_hours<=1?'urgent':b.eta_hours!=null&&b.eta_hours<=2?'warning':'none'}>{hours(b.eta_hours)}</b></td>
    <td className="cl2-raction" data-label="Keputusan"><DecisionBadge c={c} live={live} post={post}/><SevChip s={t.severity}/><b>{t.label}</b>{post&&<small>Normal H-1 {post.normal_budget_rp==null?'—':shortMoney(post.normal_budget_rp)}{live&&<> · Usulan H+1 {post.proposed_budget_rp==null?'—':shortMoney(post.proposed_budget_rp)}</>}</small>}{ideal&&<small>Ideal +{shortMoney(b.ideal_increase_rp)} · langkah aman {b.safe_step_rp==null?'tidak diusulkan':'+'+shortMoney(b.safe_step_rp)}</small>}</td>
   </tr>;
}


function FunnelGrid({f}:{f:{cumulative:Funnel;interval:Funnel|null}}){
 const rows:[string,(v:Funnel|null|undefined)=>string][]=[
  ['CTR',v=>approx(v)+pct(v?.ctr_pct,2)],['CPC',v=>approx(v)+money(v?.cpc_rp==null?null:Math.round(v.cpc_rp))],['Tingkat konversi',v=>approx(v)+pct(v?.conversion_rate_pct,2)],
  ['Nilai per konversi',v=>money(v?.value_per_conversion_rp==null?null:Math.round(v.value_per_conversion_rp))],['Nilai per pesanan (AOV)',v=>v?.aov_rp==null?'Tidak tersedia':money(Math.round(v.aov_rp))],
  ['ROAS',v=>x(v?.roas)],['ROAS langsung',v=>x(v?.direct_roas)]];
 return <div className="cl2-fgrid">{rows.map(([label,fmt])=><div key={label} className="cl2-fcell"><small>{label}</small><b>{fmt(f.cumulative)}</b><span>Interval <strong>{f.interval?fmt(f.interval):'—'}</strong></span></div>)}</div>;}

function ProjectionBlock({p}:{p:Projection}){
 if(!p.available)return <div className="cl2-proj is-off"><small>Proyeksi akhir hari</small><b>{p.reason??'Menunggu 2 interval valid'}</b><em>Butuh 2 interval valid berturut-turut.</em></div>;
 return <div className="cl2-proj"><small>Proyeksi akhir hari · skenario, bukan jaminan</small>
  <div className="cl2-proj-grid"><span><em>Biaya</em><b>{shortMoney(p.spend_low_rp)}–{shortMoney(p.spend_high_rp)}</b></span><span><em>GMV</em><b>{shortMoney(p.gmv_low_rp)}–{shortMoney(p.gmv_high_rp)}</b></span><span><em>ROAS</em><b>{x(p.roas_low)}–{x(p.roas_high)}</b></span></div>
  <em>Per {time(p.as_of_at)} WIB · {p.interval_count} interval valid · sisa {n(p.horizon_hours,1)} jam{p.cap_scenario?' · berhenti di plafon saat ini':''}</em>
  {p.assumptions.length>0&&<details><summary>Asumsi proyeksi</summary><ul>{p.assumptions.map(s=><li key={s}>{s}</li>)}</ul></details>}
 </div>;}

function markParts(m:ChangeMarker){return [m.budget_before_rp!==m.budget_after_rp&&'Budget '+money(m.budget_before_rp)+' → '+money(m.budget_after_rp),m.target_before!==m.target_after&&'Target '+x(m.target_before)+' → '+x(m.target_after),m.status_before!==m.status_after&&'Status '+(m.status_before??'—')+' → '+(m.status_after??'—')].filter(Boolean).join(' · ')||'Perubahan setting teramati';}
const verLabel=(v:ChangeMarker['verification_status'])=>v==='source_timestamp_verified'?'waktu sumber terverifikasi':v==='observed_change'?'waktu persis tidak diketahui':'belum terverifikasi';
function MarkerNote({items,onClose}:{items:{m:ChangeMarker;name:string}[];onClose:()=>void}){
 return <div className="cl2-marknote" id="cl2-marknote" role="status"><ul>{items.map(({m,name},i)=><li key={i}><b>{name}</b><span>{markParts(m)}</span><em>Teramati antara {time(m.observed_between_start)}–{time(m.observed_between_end)} WIB · {verLabel(m.verification_status)}</em></li>)}</ul><Button variant="quiet" icon="close" onClick={onClose}><span className="hp-sr">Tutup</span></Button></div>;}

function CampaignDetail({c,mode,post,markers}:{c:CampaignV2;mode:Mode;post?:Post;markers:ChangeMarker[]}){const t=c.action,b=c.budget,live=mode==='live',d=decisionPresentation(c,live,post);
 return <div className="cl2-detail">
  <section className="cl2-recommend" data-tone={d.tone}><div className="cl2-recommend-top"><small><Icon name="target" size={16} aria-hidden="true"/>REKOMENDASI TINDAKAN</small>{live&&t.check_again_at&&<span>Cek lagi {time(t.check_again_at)} WIB</span>}</div><h3>{d.label}</h3><p>{live?d.note:modeNote[mode]}</p>{live&&<div className="cl2-recommend-evidence"><span>ROAS <b>{x(c.funnel.cumulative.roas)}</b></span><span>ROAS langsung <b>{x(c.funnel.cumulative.direct_roas)}</b></span><span>ROAS interval <b>{x(c.funnel.interval?.roas)}</b></span>{c.target_roas!=null&&<span>Target <b>{x(c.target_roas)}</b></span>}</div>}</section>
  <section className="cl2-dblock" data-sev={t.severity}><div className="cl2-action-top"><SevChip s={t.severity}/><span className="cl2-action-label">{t.label}</span></div><p>{t.reason}</p>
   <dl className="cl2-dl">{post?<><div><dt>Budget saat ini</dt><dd>{b.budget_unlimited?'Tanpa batas':money(b.daily_budget_rp)}</dd></div><div><dt>Normal H-1</dt><dd>{post.normal_budget_rp==null?'Belum diketahui':money(post.normal_budget_rp)}</dd></div>{live&&<div><dt>Usulan H+1</dt><dd>{post.proposed_budget_rp==null?'Tidak diusulkan':money(post.proposed_budget_rp)}</dd></div>}</>:live&&<><div><dt>Kebutuhan teknis</dt><dd>{need(t.technical_need_rp)}</dd></div><div><dt>Langkah aman</dt><dd>{t.permitted_step_rp==null?'Tidak diusulkan':'+'+money(t.permitted_step_rp)}</dd></div><div><dt>Dampak (skenario)</dt><dd>{money(t.impact_estimate_rp)}</dd></div></>}<div><dt>Keyakinan</dt><dd>{confLabel[t.confidence]}</dd></div>{live&&<div><dt>Cek lagi</dt><dd>{t.check_again_at?time(t.check_again_at)+' WIB':'—'}</dd></div>}<div><dt>Guard</dt><dd>{t.guard_status??'—'}</dd></div></dl>
   {!post&&live&&t.impact_basis&&<p className="cl2-caption">{t.impact_basis}</p>}</section>
  <section><h4>Budget &amp; pacing · estimasi risiko, bukan instruksi</h4><dl className="cl2-dl">
   <div><dt>Plafon harian</dt><dd>{b.budget_unlimited?'Tanpa batas':money(b.daily_budget_rp)}</dd></div><div><dt>Sisa</dt><dd>{b.budget_unlimited?'—':money(b.remaining_rp)}</dd></div>
   <div><dt>Laju biaya</dt><dd>{money(b.spend_per_hour_rp)}/jam</dd></div><div><dt>ETA habis</dt><dd>{hours(b.eta_hours)}</dd></div>
   <div><dt>Risiko biaya 2 jam</dt><dd>{money(b.required_next_2h_rp)}</dd></div>{!post&&<div><dt>Modal ideal</dt><dd>{money(b.ideal_budget_rp)}</dd></div>}
   {!post&&live&&<div><dt>Setelah langkah aman</dt><dd>{money(b.post_step_budget_rp)}</dd></div>}<div><dt>Saldo iklan akun</dt><dd>{money(b.wallet_balance_rp)}</dd></div></dl>{b.note&&<p className="cl2-caption">{b.note}</p>}</section>
  <section><h4>Funnel · kumulatif vs interval</h4><FunnelGrid f={c.funnel}/>{c.observed_interval.revision_keys.length>0&&<p className="cl2-caption">Metrik direvisi sumber ({c.observed_interval.revision_keys.join(', ')}): delta tidak dihitung.</p>}</section>
  <section><h4>Proyeksi akhir hari</h4><ProjectionBlock p={c.projection}/></section>
  {markers.length>0&&<section><h4>Perubahan setting teramati</h4><ul className="cl2-mlist">{markers.map((m,i)=><li key={i}>{markParts(m)}<em>Antara {time(m.observed_between_start)}–{time(m.observed_between_end)} WIB · {verLabel(m.verification_status)}</em></li>)}</ul></section>}
 </div>;}
