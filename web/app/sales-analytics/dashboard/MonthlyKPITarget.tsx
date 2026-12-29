"use client";
import {useEffect,useMemo,useRef,useState} from "react";
import {Target,Settings,CheckCircle2,TrendingUp,Info,ChevronRight} from "lucide-react";
import {createClient} from "@/utils/supabase/client";
import type {CombinedReport,Period} from "./CombinedDashboard";
const groups=[
 ["shopee","Shopee"],["tiktok","TikTok Shop"],["store","Offline Reguler"],["whatsapp","WhatsApp"],["website","Website"],["clearance","Clearance Offline"]
] as const;
type Key=typeof groups[number][0];
type Config={month:string;end:string;can_edit:boolean;targets:Record<Key,number|null>};
const fmt=new Intl.NumberFormat("id-ID",{maximumFractionDigits:0}), money=(n:number|null)=>n===null?"—":"Rp"+fmt.format(n);
const pct=(n:number)=>new Intl.NumberFormat("id-ID",{maximumFractionDigits:1}).format(n)+"%";
const sum=(values:(number|null)[])=>values.some(v=>v!==null)?values.reduce<number>((a,v)=>a+(v??0),0):null;
function baseKpiActual(data:CombinedReport):Record<Key,number|null>{
 const amount=(kind:string)=>sum(data.channels.filter(x=>x.kind===kind).map(x=>x.amount));
 const platform=(prefix:string)=>sum(data.channels.filter(x=>x.kind==="marketplace"&&(x.label.trim().toLowerCase().split(" - ")[0]===prefix||(prefix==="tiktok"&&x.label.trim().toLowerCase().split(" - ")[0]==="tiktok shop"))).map(x=>x.amount));
 return {shopee:platform("shopee"),tiktok:platform("tiktok"),store:sum([amount("regular"),amount("store_history")]),whatsapp:amount("whatsapp"),website:amount("website"),clearance:amount("event")};
}
// The agreed Clearance Sale KPI includes STORE Regular POS only on 25–29 Dec 2026.
// The canonical report is closed-day WIB only; intersect, never extend its cutoff.
export function clearanceKpiPeriod(p:Period):Period|null{
 if(!p.from.endsWith("-01")||p.from.slice(0,7)!==p.to.slice(0,7))return null;
 const from=p.from>"2026-12-25"?p.from:"2026-12-25",to=p.to<"2026-12-29"?p.to:"2026-12-29";
 return from<=to?{from,to}:null;
}
export async function loadKpiClearanceRegular(db:ReturnType<typeof createClient>,data:CombinedReport):Promise<number|null>{
 const span=clearanceKpiPeriod(data);
 if(!span)return null;
 try{
  const r=await db.rpc("wms_combined_sales_report_v3",{lo:span.from,hi:span.to});
  if(r.error||r.data?.from!==span.from||r.data?.to!==span.to||!Array.isArray(r.data?.channels))return null;
  const rows=r.data.channels.filter((x:CombinedReport["channels"][number])=>x.kind==="regular");
  const amount=rows.length===1?rows[0].amount:null;
  return typeof amount==="number"&&Number.isFinite(amount)?amount:null;
 }catch{return null}
}
export function kpiActual(data:CombinedReport):Record<Key,number|null>{
 const base=baseKpiActual(data);
 if(!clearanceKpiPeriod(data))return base;
 const moved=data.kpi_clearance_regular,regular=sum(data.channels.filter(x=>x.kind==="regular").map(x=>x.amount));
 // If classification cannot be verified, the two affected categories stay unknown,
 // never incorrectly assign STORE sales to either channel or invent a zero.
 if(moved==null||!Number.isFinite(moved)||regular===null||base.store===null||base.clearance===null)return {...base,store:null,clearance:null};
 return {...base,store:base.store-moved,clearance:base.clearance+moved};
}
export function kpiClearanceNote(data:CombinedReport):string|null{
 if(!clearanceKpiPeriod(data))return null;
 const actual=kpiActual(data);
 return actual.store===null||actual.clearance===null
  ?"Alokasi POS Reguler STORE 25–29 Des 2026 belum dapat diverifikasi; aktual kedua channel dan subtotal reguler ditahan. Total KPI tercatat tetap berdasarkan omzet sumber. Hari berjalan tidak termasuk."
  :"Clearance Sale 25–29 Des 2026 mencakup POS Event + POS Reguler STORE selama event ("+money(data.kpi_clearance_regular??null)+" dialihkan dari Offline Reguler, bukan tambahan omzet). Hanya hari yang sudah tutup; pencapaian live event terpisah.";
}

const attainment=(v:number|null,t:number|null)=>v!==null&&t!==null&&t>0?v/t*100:null;
function progressTone(p:number|null){return p===null?"unknown":p>=100?"achieved":p>=90?"near":"below"}
const progressLabel={unknown:"Belum tersedia",achieved:"Tercapai",near:"Mendekati",below:"Belum tercapai"};
function targetGap(v:number|null,t:number|null){
 const delta=v!==null&&t!==null&&t>0?t-v:null;
 return {label:delta!==null&&delta<0?"Di atas target":"Sisa target",amount:delta===null?null:Math.abs(delta)};
}
function Progress({value,label}:{value:number|null;label:string}){
 const width=Math.max(0,Math.min(100,value??0));
 const tone=progressTone(value);
 return <div className={"cg-kpi-compare cg-kpi-"+tone}><div className="cg-kpi-progress" role={value===null?undefined:"progressbar"} aria-label={label} aria-valuemin={value===null?undefined:0} aria-valuemax={value===null?undefined:100} aria-valuenow={value===null?undefined:width} aria-valuetext={value===null?undefined:pct(value)}><i style={{width:width+"%"}}/><span className="cg-kpi-mark90" aria-hidden="true"/><span className="cg-kpi-mark100" aria-hidden="true"/></div>{value!==null&&value>100&&<ChevronRight className="cg-kpi-overflow" size={17} strokeWidth={3} aria-hidden="true"/>}<b className="cg-kpi-pct">{value===null?"—":pct(value)}</b></div>;
}
function Gauge({value,partial}:{value:number|null;partial:boolean}){
 const width=Math.max(0,Math.min(100,value??0));
 const label=partial?"Pencapaian sementara":"Pencapaian tercatat";
 return <div className={"cg-kpi-gauge cg-kpi-"+progressTone(value)} role={value===null?undefined:"progressbar"} aria-label="Capaian total KPI" aria-valuemin={value===null?undefined:0} aria-valuemax={value===null?undefined:100} aria-valuenow={value===null?undefined:width} aria-valuetext={value===null?undefined:pct(value)}>
   <svg viewBox="0 0 180 103" aria-hidden="true"><path d="M 15 90 A 75 75 0 0 1 165 90" pathLength="100" fill="none" stroke="#dce9e6" strokeWidth="14" strokeLinecap="round"/>
   {width>0&&<path d="M 15 90 A 75 75 0 0 1 165 90" pathLength="100" fill="none" stroke="var(--kpi-fill)" strokeWidth="14" strokeLinecap="round" strokeDasharray={width+" 100"}/>}</svg>
   <div className="cg-kpi-gauge-number"><strong style={{color:"var(--kpi-text)"}}>{value===null?"—":pct(value)}</strong><span>{label}</span></div>
   <div className="cg-kpi-gauge-scale" aria-hidden="true"><span>0%</span><span>100%</span></div>
 </div>;
}
const sumKnown=(values:(number|null)[])=>values.every(v=>v!==null)?values.reduce<number>((a,v)=>a+(v??0),0):null;
export default function MonthlyKPITarget({data}:{data:CombinedReport}){
 const db=useMemo(()=>createClient(),[]),month=data.from.slice(0,7)+"-01";
 const eligible=data.from===month&&data.to.slice(0,7)===month.slice(0,7);
 const [config,setConfig]=useState<Config|null>(null),[editing,setEditing]=useState(false),[draft,setDraft]=useState<Record<string,string>>({}),[notice,setNotice]=useState(""),[busy,setBusy]=useState(false);
 const seq=useRef(0);
 useEffect(()=>{const s=++seq.current;setConfig(null);setEditing(false);setNotice("");setBusy(false);if(!eligible)return;void db.rpc("wms_sales_kpi_monthly_target_v1",{p_month:month,p_op:"get"}).then(r=>{if(s!==seq.current)return;if(r.error||!r.data?.targets)setNotice("Target KPI belum dapat dimuat.");else setConfig(r.data)});return()=>{seq.current++}},[db,month,eligible]);
 if(!eligible)return null;
 const actual=kpiActual(data),target=config?.targets;
 const allocationUnknown=!!clearanceKpiPeriod(data)&&(actual.store===null||actual.clearance===null);
 const regular=allocationUnknown?null:sum(groups.slice(0,5).map(([k])=>actual[k]));
 // The overall KPI is calculated from the pre-allocation source totals, so transfer
 // cannot alter the company/KPI headline or reduce it when allocation is unknown.
 const base=baseKpiActual(data),all=sum(groups.map(([k])=>base[k]));
 const regularTarget=target?sumKnown(groups.slice(0,5).map(([k])=>target[k])):null,allTarget=target?sumKnown(groups.map(([k])=>target[k])):null;
 const bazar=sum(data.channels.filter(x=>x.kind==="bazar").map(x=>x.amount));
 const expected=1+Math.round((Date.parse(data.to)-Date.parse(data.from))/86400000);
 const partial=data.marketplace.gap_groups>0||data.marketplace.covered.length!==expected||data.marketplace.legacy_covered.length!==expected||data.product_covered.length!==expected||data.excluded.length>0||(data.to>="2026-12-20"&&data.regular_start===null)||data.from<"2026-01-01"||data.product_error!==null||groups.some(([k])=>actual[k]===null);
 const percent=(v:number|null,t:number|null)=>{const p=attainment(v,t);return p===null?"—":pct(p)};
 const totalProgress=attainment(all,allTarget),totalGap=targetGap(all,allTarget);
 const monthLabel=new Date(month+"T00:00:00+07:00").toLocaleDateString("id-ID",{month:"long",year:"numeric",timeZone:"Asia/Jakarta"});
 function openEdit(){if(!config?.can_edit)return;setDraft(Object.fromEntries(groups.map(([k])=>[k,String(config.targets[k]??"")])));setEditing(true);setNotice("")}
 async function save(){
  if(!config?.can_edit||busy)return;
  if(groups.some(([k])=>!/^[1-9][0-9]{0,14}$/.test(draft[k]??"")||Number(draft[k])>1e14)){setNotice("Isi enam target dengan nominal rupiah bulat positif.");return}
  const targets=Object.fromEntries(groups.map(([k])=>[k,Number(draft[k])]));
  if(!confirm("Simpan 6 target KPI "+monthLabel+"?"))return;
  const s=seq.current;setBusy(true);setNotice("");
  try{const r=await db.rpc("wms_sales_kpi_monthly_target_v1",{p_month:month,p_op:"set",p_targets:targets});if(s!==seq.current)return;if(r.error||!r.data?.targets){setNotice(r.error?.message??"Target belum tersimpan.");return}setConfig(r.data);setEditing(false);setNotice("Target berhasil disimpan.");}catch(e){if(s===seq.current)setNotice(e instanceof Error?e.message:String(e))}finally{if(s===seq.current)setBusy(false)}
 }
 return <section className="cg-card cg-monthly-kpi" aria-label="Target penjualan bulanan">
  <header>
   <div className="cg-kpi-title"><div className="cg-kpi-title-icon"><Target size={20}/></div><div><h3>Target Penjualan · {monthLabel}</h3><p>Target sebulan penuh · aktual sampai {data.to} · Bazar di luar KPI.</p></div></div>
   <div className="cg-kpi-actions">{config?.can_edit&&<button onClick={editing?()=>setEditing(false):openEdit}><Settings size={15}/>{editing?"Batal":"Atur target"}</button>}</div>
  </header>
  {notice&&<p role="status" className="cg-kpi-note">{notice}</p>}
  {!config?<p>{notice?"Target belum tersedia.":"Memuat target bulanan…"}</p>:<>
   <div className="cg-kpi-overview">
    <div className="cg-kpi-overview-main"><span className="cg-kpi-overline">Aktual KPI tercatat · termasuk clearance</span><strong>{money(all)}</strong><p>Target bulanan <b>{money(allTarget)}</b></p></div>
    <div className="cg-kpi-overview-gap"><span>{totalGap.label}</span><strong>{money(totalGap.amount)}</strong><small>Seluruh channel KPI</small></div>
    <Gauge value={totalProgress} partial={partial}/>
   </div>
   <div className="cg-kpi-section-label"><h4>Performa per channel</h4>{partial&&<span className="cg-kpi-provisional"><Info size={13}/> Data sementara</span>}</div>
   <div className="cg-kpi-list">
    <div className="cg-kpi-head"><span>Channel</span><div><span>Capaian terhadap target</span><div className="cg-kpi-scale"><span>0%</span><span>50%</span><span>100%</span></div></div><span>Aktual</span><span>Target</span><span>Selisih target</span></div>
    {groups.map(([k,label])=>{
     const av=actual[k],tv=target?.[k]??null,p=attainment(av,tv),tone=progressTone(p),gap=targetGap(av,tv);
     return <article key={k} className="cg-kpi-channel" aria-label={label}>
      <div className="cg-kpi-channel-name"><h5>{label}</h5><span className={"cg-kpi-status cg-kpi-"+tone}><i/>{progressLabel[tone]}</span></div>
      <Progress value={p} label={"Capaian "+label}/>
      <div className="cg-kpi-value cg-kpi-actual"><span className="cg-kpi-mobile-label">Aktual</span><strong>{money(av)}</strong></div>
      <div className="cg-kpi-value cg-kpi-target"><span className="cg-kpi-mobile-label">Target</span>{editing?<input type="text" inputMode="numeric" aria-label={"Target "+label} value={draft[k]??""} onChange={e=>setDraft({...draft,[k]:e.target.value})}/>:<b>{money(tv)}</b>}</div>
      <div className="cg-kpi-value cg-kpi-gap"><b>{money(gap.amount)}</b><span className={gap.label==="Di atas target"?"cg-kpi-gap-plus":""}>{gap.label}</span></div>
     </article>
    })}
   </div>
   <div className="cg-kpi-axis-note"><span><i className="cg-kpi-dash"/> Ambang 90%</span><span><i className="cg-kpi-end"/> Target 100%</span><span><ChevronRight size={13}/> Melebihi 100% · panjang bar dibatasi</span></div>
   {editing&&<button className="cg-primary" disabled={busy} onClick={()=>void save()}><CheckCircle2 size={16}/>Simpan target bulanan</button>}
   <div className="cg-kpi-regular"><div className="cg-kpi-regular-title"><TrendingUp size={17}/><div><b>Total reguler</b><span>Tanpa clearance offline</span></div></div><div><span>Aktual</span><b>{money(regular)}</b></div><div><span>Target</span><b>{money(regularTarget)}</b></div><div><span>Capaian</span><b className={"cg-kpi-stat cg-kpi-"+progressTone(attainment(regular,regularTarget))}>{percent(regular,regularTarget)}</b></div></div>
   <p className="cg-kpi-note"><Info size={15}/><span>Shopee mencakup seluruh akun; Offline Reguler: iSeller hingga 19 Des, POS WMS mulai 20 Des 2026. Bazar {money(bazar)} tidak masuk KPI. {partial?"Capaian sementara, belum siap finalisasi insentif; selisih dan histori tetap diaudit.":"Pencapaian berdasarkan omzet tercatat, bukan hasil audit final."} {kpiClearanceNote(data)??"Target resmi POS Event tetap terpisah."}</span></p>
  </>}
 </section>
}
