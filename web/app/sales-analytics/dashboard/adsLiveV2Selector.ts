/** Pure V2 read-model from the existing authorized v1 RPC. No writes, queries, or UI side effects. */
import {adjacent,compareHour,decision,emptyMetric,isPostTwin,isTwin,keys,localDay,ratio,timeLabel,type Campaign,type Decision,type DecisionContext,type LiveReport,type Metric,type Observation} from './adsLiveModel';
import type {Action,Budget,CampaignLiveV2View,CampaignV2,ChangeMarker,Funnel,HourPoint,ObservedInterval,Projection,Severity} from './live-v2/liveV2Types';

const ms=(o:Observation)=>Date.parse(o.captured_at);
const active=(c:Campaign)=>/^(berjalan|active|running)$/i.test(c.status);
const at=(o:Observation|undefined)=>o?.captured_at??null;
const finite=(v:number|null|undefined):v is number=>v!=null&&Number.isFinite(v);
const sameKind=(a:Campaign|undefined,b:Campaign|undefined)=>!!a&&!!b&&a.id===b.id&&a.kind===b.kind;
const dayOf=(o:Observation)=>localDay(new Date(o.captured_at));
const validObs=(o:Observation,day:string)=>Number.isFinite(ms(o))&&dayOf(o)===day&&o.hour>=0&&o.hour<24&&Number(timeLabel(o.captured_at).split(':')[0])===o.hour;
function byHour(obs:Observation[],day:string){
 const map=new Map<number,Observation>();
 for(const o of obs)if(validObs(o,day)&&(!map.has(o.hour)||ms(o)>ms(map.get(o.hour)!)))map.set(o.hour,o);
 return [...map.values()].sort((a,b)=>a.hour-b.hour);
}
const find=(obs:Observation[],h:number)=>obs.find(o=>o.hour===h);
const campaign=(o:Observation|undefined,id:string)=>o?.campaigns.find(c=>c.id===id);
const cohort=(o:Observation)=>o.campaigns.map(c=>c.id+':'+c.kind).sort();
function sameCohort(a:Observation,b:Observation){const x=cohort(a),y=cohort(b);return new Set(x).size===x.length&&new Set(y).size===y.length&&x.length===y.length&&x.every((id,i)=>id===y[i]);}
function sameSettings(a:Campaign,b:Campaign){return sameKind(a,b)&&a.daily_budget===b.daily_budget&&a.budget_unlimited===b.budget_unlimited&&a.status===b.status&&a.target_roas===b.target_roas&&a.learning===b.learning&&a.dynamic_budget===b.dynamic_budget&&a.promo_automation===b.promo_automation;}
export function v2Funnel(m:Metric|null,approx=false):Funnel{
 const d=m??emptyMetric(),div=(a:number|null,b:number|null)=>ratio(a,b);
 const ctr=div(d.clicks,d.impressions),cvr=div(d.conv,d.clicks);
 return {ctr_pct:ctr==null?null:ctr*100,cpc_rp:div(d.spend,d.clicks),conversion_rate_pct:cvr==null?null:cvr*100,value_per_conversion_rp:div(d.gmv,d.conv),aov_rp:div(d.gmv,d.orders),roas:div(d.gmv,d.spend),direct_roas:div(d.direct_gmv,d.spend),traffic_approx:approx};
}
export function v2Interval(prev:Observation|undefined,cur:Observation|undefined,id?:string):ObservedInterval{
 const duration=prev&&cur?(ms(cur)-ms(prev))/60000:null;
 const blank=(quality:ObservedInterval['quality']):ObservedInterval=>({start_at:at(prev),end_at:at(cur),duration_min:duration,quality,delta:null,revision_keys:[]});
 if(!prev||!cur)return blank('missing');
 if(prev.coverage!=='complete'||cur.coverage!=='complete')return blank('partial');
 if(dayOf(prev)!==dayOf(cur)||!adjacent(prev,cur))return blank('gap');
 if(!sameCohort(prev,cur))return blank('gap');
 const p=id?campaign(prev,id):undefined,c=id?campaign(cur,id):undefined;
 if(id&&!sameKind(p,c))return blank('gap');
 const a=id?p!.metrics:prev.total,b=id?c!.metrics:cur.total,delta=emptyMetric(),revision_keys:string[]=[];
 for(const k of keys){const x=a[k],y=b[k];if(!finite(x)||!finite(y))continue;if(y<x){revision_keys.push(k);continue}
  // Rounded traffic counters may conceal activity when the displayed number does not move.
  if((k==='clicks'||k==='impressions')&&(prev.traffic_approx||cur.traffic_approx)&&y===x)continue;
  delta[k]=y-x;
 }
 return {start_at:at(prev),end_at:at(cur),duration_min:duration,quality:revision_keys.length?'revision':'valid',delta,revision_keys};
}
const intervalFunnel=(i:ObservedInterval,a:Observation|undefined,b:Observation|undefined)=>i.delta?v2Funnel(i.delta,!!(a?.traffic_approx||b?.traffic_approx)):null;
const validSpend=(i:ObservedInterval)=>(i.quality==='valid'||i.quality==='revision')&&finite(i.delta?.spend)&&finite(i.duration_min)&&i.duration_min>0;
const rate=(i:ObservedInterval)=>validSpend(i)?i.delta!.spend!*60/i.duration_min!:null;
const validProjection=(i:ObservedInterval)=>i.quality==='valid'&&validSpend(i)&&i.delta!.spend!>0&&finite(i.delta?.gmv);
function noProjection(reason:string,as_of_at:string|null=null,interval_count=0,horizon_hours:number|null=null):Projection{
 return {available:false,reason,horizon_hours,interval_count,spend_low_rp:null,spend_high_rp:null,gmv_low_rp:null,gmv_high_rp:null,roas_low:null,roas_high:null,as_of_at,assumptions:[]};
}
const horizon=(o:Observation)=>Math.max(0,24-o.hour-Number(timeLabel(o.captured_at).split(':')[1])/60);
type Scenario={spend:number;gmv:number;cap:boolean};
function campaignProjection(c:Campaign,prev:Campaign|undefined,earlier:Campaign|undefined,i:ObservedInterval,j:ObservedInterval,focus:Observation,eligible:boolean):{projection:Projection;scenarios:Scenario[]|null}{
 const count=validProjection(i)?(validProjection(j)?2:1):0;
 const h=horizon(focus);
 const off=(reason:string)=>({projection:noProjection(reason,at(focus),count,h),scenarios:null});
 if(!eligible)return off('Snapshot tidak layak proyeksi akhir hari');
 if(!active(c))return off('Campaign tidak berjalan');
 if(count<2)return off('Menunggu 2 interval valid');
 if(!prev||!earlier||!sameSettings(earlier,prev)||!sameSettings(prev,c))return off('Perubahan setting teramati; proyeksi ditunda');
 if(!finite(c.metrics.spend)||!finite(c.metrics.gmv)||c.budget_unlimited===null||(c.budget_unlimited===false&&!finite(c.daily_budget)))return off('Plafon atau metrik belum terverifikasi');
 const spend=c.metrics.spend,gmv=c.metrics.gmv;
 const scenarios=[i,j].map(v=>{
  const r=rate(v)!, demand=Math.max(0,r*h),limit=c.budget_unlimited===false?Math.max(0,c.daily_budget!-spend):Infinity;
  const inc=Math.min(demand,limit),g=inc*(v.delta!.gmv!/v.delta!.spend!);
  return {spend:spend+inc,gmv:gmv+g,cap:inc<demand};
 }).sort((a,b)=>a.spend-b.spend);
 return {projection:fromScenarios(scenarios,focus,2,['Laju rendah/tinggi dari dua interval valid terakhir; bukan interval kepercayaan statistik.','GMV memakai ROAS interval masing-masing; atribusi bukan omzet atau laba.','Campaign berplafon dibatasi oleh sisa modal saat ini.']),scenarios};
}
function fromScenarios(s:Scenario[],o:Observation,count:number,assumptions:string[]):Projection{
 const spend=s.map(v=>v.spend),gmv=s.map(v=>v.gmv),roas=s.map(v=>ratio(v.gmv,v.spend));
 return {available:true,reason:null,horizon_hours:horizon(o),interval_count:count,
 spend_low_rp:Math.round(Math.min(...spend)),spend_high_rp:Math.round(Math.max(...spend)),gmv_low_rp:Math.round(Math.min(...gmv)),gmv_high_rp:Math.round(Math.max(...gmv)),roas_low:roas.every(finite)?Math.min(...roas):null,roas_high:roas.every(finite)?Math.max(...roas):null,
 as_of_at:o.captured_at,assumptions,cap_scenario:s.some(v=>v.cap)};
}
function severity(c:Campaign,d:Decision):Severity{
 if(d.code==='no_data')return 'unknown';
 if(d.code==='risk')return c.stock_gate==='out'?'urgent':'warning';
 if(d.code==='budget'||d.code==='scale_candidate')return (d.used_pct??0)>=95||(d.eta_hours!=null&&d.eta_hours<=1)?'urgent':'warning';
 if(d.code==='review')return 'warning';
 return active(c)?'monitor':'none';
}
const genuine=(d:Decision)=>['budget','risk','review','scale_candidate'].includes(d.code)||(d.needed_increase??0)>0;
function markers(obs:Observation[]):ChangeMarker[]{
 const result:ChangeMarker[]=[];
 for(let i=1;i<obs.length;i++){
  const prev=obs[i-1],cur=obs[i];
  for(const c of cur.campaigns){const p=campaign(prev,c.id);if(!p||!sameKind(p,c))continue;
   const budget=finite(p.daily_budget)&&finite(c.daily_budget)&&p.daily_budget!==c.daily_budget;
   const target=finite(p.target_roas)&&finite(c.target_roas)&&p.target_roas!==c.target_roas;
   const status=!!p.status&&!!c.status&&p.status!==c.status;
   const unlimited=p.budget_unlimited!==null&&c.budget_unlimited!==null&&p.budget_unlimited!==c.budget_unlimited;
   const control=(['learning','dynamic_budget','promo_automation'] as const).some(k=>p[k]!==null&&c[k]!==null&&p[k]!==c[k]);
   if(!budget&&!target&&!status&&!unlimited&&!control)continue;
   result.push({campaign_id:c.id,observed_between_start:prev.captured_at,observed_between_end:cur.captured_at,budget_before_rp:budget?p.daily_budget:null,budget_after_rp:budget?c.daily_budget:null,target_before:target?p.target_roas:null,target_after:target?c.target_roas:null,status_before:status?p.status:null,status_after:status?c.status:null,learning:c.learning,dynamic_budget:c.dynamic_budget,promo_automation:c.promo_automation,verification_status:'observed_change'});
  }
 }
 return result;
}
/** Select one existing, read-only RPC report; use caller's explicit now (testable, never faked). */
export function selectCampaignLiveV2WithControls(report:LiveReport,selectedHour:number|null=null,now=Date.now()) {
 if(report.version!==1||report.scope!=='product_ads'||report.account!=='shopee - hi.prima'||report.timezone!=='Asia/Jakarta')throw new Error('Sumber snapshot bukan laporan Iklan Produk hi.prima');
 const obs=byHour(report.observations,report.report_day),cmp=report.comparison_day?byHour(report.comparison_observations,report.comparison_day):[];
 const latest=obs.at(-1),focus=selectedHour==null?latest:find(obs,selectedHour);
 const prev=focus?find(obs,focus.hour-1):undefined,earlier=prev?find(obs,prev.hour-1):undefined;
 const today=localDay(new Date(now)),same=focus?cmp.find(o=>compareHour(focus,o)):undefined;
 const current=!!focus&&focus===latest&&report.report_day===today&&(isTwin(today)||isPostTwin(today));
 const age=focus?now-ms(focus):Infinity, fresh=current&&age>=0&&age<90*60000,complete=focus?.coverage==='complete',eligible=fresh&&complete;
 const freshness:CampaignLiveV2View['header']['freshness']=!focus?'missing':!current?'historical':fresh?'fresh':'stale';
 const next=current?new Date((Math.floor(now/3600000)+1)*3600000).toISOString():null;
 const ai=v2Interval(prev,focus),aj=v2Interval(earlier,prev);
 const currentTotal=focus?.total??emptyMetric();
 const outputs:{row:CampaignV2;decision:Decision;scenarios:Scenario[]|null}[]=[];
 const postEvent=isPostTwin(report.report_day)?{label:'H+1 · Evaluasi kembali budget',budgets:Object.create(null) as Record<string,{normal_budget_rp:number|null;proposed_budget_rp:number|null}>}:undefined;
 const baselineDay=new Date(report.report_day+'T00:00:00Z');baselineDay.setUTCDate(baselineDay.getUTCDate()-2);
 for(const c of focus?.campaigns??[]){
  const p=campaign(prev,c.id),pp=campaign(earlier,c.id),comparable=sameKind(p,c)?p:undefined;
  const i=v2Interval(prev,focus,c.id),j=v2Interval(earlier,prev,c.id);
  const compCampaign=campaign(same,c.id);
  const demand=compCampaign&&sameKind(compCampaign,c)&&finite(compCampaign.metrics.gmv)&&compCampaign.metrics.gmv>0&&finite(c.metrics.gmv)?c.metrics.gmv/compCampaign.metrics.gmv:null;
  const context:DecisionContext={live:current,fresh,adjacent:i.quality==='valid'||i.quality==='revision',complete,prior_complete:prev?.coverage==='complete',hour:focus!.hour,minute:Number(timeLabel(focus!.captured_at).split(':')[1]),report_day:report.report_day,interval_minutes:i.duration_min??undefined,prior_rate:rate(j),event_demand_ratio:demand,post_event:isPostTwin(report.report_day)};
  const normal=c.normal_budget,validBaseline=finite(normal)&&normal>=0&&!!c.normal_budget_at&&Number.isFinite(Date.parse(c.normal_budget_at))&&localDay(new Date(c.normal_budget_at))===baselineDay.toISOString().slice(0,10);
  const d=decision(postEvent&&!validBaseline?{...c,normal_budget:null}:c,comparable??null,context);
  // H+1 controls use the exact same decision and eligibility as the view-model.
  if(postEvent){
   postEvent.budgets[c.id]={normal_budget_rp:validBaseline?normal:null,proposed_budget_rp:eligible&&validBaseline&&finite(c.daily_budget)&&finite(d.proposed_budget)&&d.proposed_budget<c.daily_budget?d.proposed_budget:null};
  }
  const canStep=eligible&&d.code==='scale_candidate'&&finite(d.proposed_budget)&&finite(c.daily_budget)&&d.proposed_budget>c.daily_budget;
  const step=canStep?d.proposed_budget!-c.daily_budget!:null;
  const budget:Budget={daily_budget_rp:c.daily_budget,budget_unlimited:c.budget_unlimited,spend_rp:c.metrics.spend,remaining_rp:d.remaining,used_pct:d.used_pct,spend_per_hour_rp:d.spend_per_hour,eta_hours:d.eta_hours,required_next_2h_rp:d.reserve,ideal_budget_rp:d.ideal_budget,ideal_increase_rp:d.needed_increase,safe_step_rp:step,post_step_budget_rp:step!=null?d.proposed_budget:null,wallet_balance_rp:focus!.wallet_balance,estimate_quality:d.reserve!=null?'estimate':i.quality==='valid'?'insufficient':'unknown',note:d.estimate_note};
  const f=intervalFunnel(i,prev,focus),impact=(d.code==='scale_candidate'||d.code==='budget')&&eligible&&i.quality==='valid'&&finite(d.reserve)&&finite(d.remaining)&&finite(f?.roas)?Math.round(Math.max(0,d.reserve-d.remaining)*f!.roas!):null;
  const sev=severity(c,d);
  const action:Action={code:d.code,label:d.label,severity:sev,reason:d.why,next_action:d.next,technical_need_rp:d.needed_increase,permitted_step_rp:step,impact_estimate_rp:impact,impact_basis:impact!=null?'Skenario GMV atribusi terpapar: kebutuhan 2 jam dikurangi sisa modal × ROAS interval. Bukan lost sales aktual.':null,confidence:!eligible||d.code==='no_data'?'unknown':step!=null?'high':i.quality==='valid'?'medium':'low',check_again_at:current&&fresh?next:null,guard_status:step!=null?'Guard v1 lulus':d.code==='scale_candidate'?'Usulan tertahan':d.code==='budget'||d.code==='risk'||d.code==='review'?'Perlu verifikasi; tidak ada tambahan aman yang disetujui':null};
  const projected=campaignProjection(c,comparable,pp,i,j,focus!,eligible);
  outputs.push({row:{campaign_id:c.id,name:c.name,kind:c.kind,status:c.status,target_roas:c.target_roas,current:c.metrics,previous:comparable?.metrics??null,observed_interval:i,funnel:{cumulative:v2Funnel(c.metrics,focus!.traffic_approx),interval:f},budget,projection:projected.projection,action},decision:d,scenarios:projected.scenarios});
 }
 const campaigns=outputs.map(o=>o.row);
 const alertRows=outputs.filter(o=>genuine(o.decision));
 const activeRows=outputs.filter(o=>/^(berjalan|active|running)$/i.test(o.row.status));
 const capped=activeRows.filter(o=>o.row.budget.budget_unlimited===false);
 const covered=capped.filter(o=>finite(o.row.budget.remaining_rp));
 const sumOrNull=(values:(number|null)[])=>values.length>0&&values.every(finite)?values.reduce((s,v)=>s!+v!,0):null;
 const remaining=covered.length?sumOrNull(covered.map(o=>o.row.budget.remaining_rp)):null;
 const reservable=capped.filter(o=>finite(o.row.budget.required_next_2h_rp));
 const allCappedCovered=eligible&&capped.length>0&&reservable.length===capped.length;
 // Account-wide product-ad demand includes the unlimited pool once; unlike cap increases, it is not a recommendation.
 const accountRate=rate(ai);
 const need=eligible&&focus&&accountRate!=null&&Math.max(accountRate,rate(aj)??0)>0?Math.ceil(Math.max(accountRate,rate(aj)??0)*1.25*Math.min(2,horizon(focus))/1000)*1000:null;
 const increase=allCappedCovered?sumOrNull(reservable.map(o=>o.row.budget.ideal_increase_rp)):null;
 const walletRisk=!!(current&&fresh&&focus&&finite(focus.wallet_balance)&&validSpend(ai)&&rate(ai)!>0&&focus.wallet_balance<rate(ai)!*1.25*2);
 const evaluable=eligible&&(alertRows.length>0||outputs.some(({row,decision:d})=>d.code!=='no_data'&&/^(berjalan|active|running)$/i.test(row.status)&&(row.current.spend??0)>0&&finite(row.current.gmv)&&finite(row.target_roas)&&row.target_roas>0));
 const ranks:Record<Severity,number>={urgent:0,warning:1,monitor:2,none:3,unknown:4};
 const actions=outputs.filter(o=>genuine(o.decision)||o.row.action.severity==='monitor').sort((a,b)=>{
  const x=a.row,y=b.row;return ranks[x.action.severity]-ranks[y.action.severity]||
   (y.action.impact_estimate_rp??-1)-(x.action.impact_estimate_rp??-1)||
   ((x.budget.eta_hours??Infinity)-(y.budget.eta_hours??Infinity)||0)||x.campaign_id.localeCompare(y.campaign_id);
 }).map(o=>({campaign_id:o.row.campaign_id}));
 // Aggregate scenarios only when every active campaign has a valid forecast; don't silently extrapolate a subset.
 const count=validProjection(ai)?(validProjection(aj)?2:1):0;
 let projection=noProjection(!eligible?'Snapshot tidak layak proyeksi akhir hari':count<2?'Menunggu 2 interval valid':'Sebagian campaign belum dapat diproyeksikan',at(focus),count,focus?horizon(focus):null);
 if(eligible&&focus&&count===2&&activeRows.length>0&&activeRows.every(o=>o.scenarios?.length===2)&&finite(currentTotal.spend)&&finite(currentTotal.gmv)){
  const scenarios=[0,1].map(idx=>activeRows.reduce<Scenario>((s,o)=>{const a=o.scenarios![idx];return {spend:s.spend+a.spend-(o.row.current.spend??0),gmv:s.gmv+a.gmv-(o.row.current.gmv??0),cap:s.cap||a.cap}},{spend:currentTotal.spend!,gmv:currentTotal.gmv!,cap:false}));
  projection=fromScenarios(scenarios,focus,2,['Semua campaign aktif harus punya dua interval valid dan setting stabil.','Atribusi kumulatif campaign tidak aktif tetap tercakup pada angka saat snapshot; kenaikan berikutnya tidak diproyeksikan.','Setiap campaign berplafon berhenti pada modal saat ini. Pool otomatis dihitung sekali.','Rentang skenario laju biaya dan ROAS interval, bukan jaminan omzet atau laba.']);
 }
 const hourly:HourPoint[]=Array.from({length:24},(_,hour)=>{
  const a=find(obs,hour),p=find(obs,hour-1),b=a?cmp.find(o=>compareHour(a,o)):undefined,bp=b?find(cmp,hour-1):undefined;
  const i=v2Interval(p,a),j=v2Interval(bp,b);
  const quality:HourPoint['quality']=!a?(latest&&hour<latest.hour?'gap':'missing'):a.coverage==='partial'?'partial':i.quality==='revision'?'revision':i.quality==='valid'?'valid':'observed';
  return {hour,captured_at:at(a),quality,cumulative:a?.total??null,delta:i.delta,funnel_cumulative:a?v2Funnel(a.total,a.traffic_approx):null,funnel_interval:intervalFunnel(i,p,a),compare:b?.total??null,compare_delta:j.delta,compare_funnel_cumulative:b?v2Funnel(b.total,b.traffic_approx):null,compare_funnel_interval:intervalFunnel(j,bp,b)};
 });
 const view:CampaignLiveV2View={header:{report_day:report.report_day,timezone:'Asia/Jakarta',account:report.account,captured_at:at(focus),selected_hour:focus?.hour??null,coverage:focus?.coverage??'missing',freshness,compare_day:report.comparison_day,hours_observed:obs.length,next_snapshot_at:next},account:{current:currentTotal,compare:same?.total??null,compare_funnel:same?v2Funnel(same.total,same.traffic_approx):null,observed_interval:ai,funnel:{cumulative:v2Funnel(currentTotal,!!focus?.traffic_approx),interval:intervalFunnel(ai,prev,focus)},capped_remaining_rp:remaining,capped_count:capped.length,covered_count:covered.length,unlimited_count:activeRows.filter(o=>o.row.budget.budget_unlimited===true).length,wallet_balance_rp:focus?.wallet_balance??null,wallet_alert:walletRisk,wallet_note:'Indikasi berdasarkan laju biaya Iklan Produk; jenis iklan lain dapat menggunakan saldo. ETA saldo akun tidak terverifikasi.',required_next_2h_rp:need,ideal_increase_total_rp:increase,projection,evaluable},actions,hourly,markers:markers(obs),campaigns,provenance:{source:'Seller Centre · snapshot kumulatif (wms_shopee_ads_intraday_v1)',scope:'Akun hi.prima · Iklan Produk · WIB',note:'Tidak termasuk Iklan Toko+/Live/CPAS. Nilai kosong bukan nol. Perubahan teramati bukan penjualan persis per jam. Estimasi bukan instruksi otomatis.'}};
 return {view,latestHour:latest?.hour??null,postEvent};
}
export function selectCampaignLiveV2(report:LiveReport,selectedHour:number|null=null,now=Date.now()):CampaignLiveV2View{return selectCampaignLiveV2WithControls(report,selectedHour,now).view;}
