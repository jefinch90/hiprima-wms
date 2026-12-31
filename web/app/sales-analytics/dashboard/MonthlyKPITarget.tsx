"use client";
import {useEffect,useMemo,useRef,useState} from "react";
import {Badge,Button,Rp,StateBlock} from "@/components/hiprima/components/primitives";
import {BulletCount,Gauge} from "@/components/hiprima/components/charts";
import {Icon} from "@/components/hiprima/components/Icon";
import {achievementTone,dateId,toneLabel} from "@/components/hiprima/lib/format";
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
// The agreed Clearance Sale KPI includes STORE Regular POS only on 25–31 Dec 2026.
// The canonical report is closed-day WIB only; intersect, never extend its cutoff.
export function clearanceKpiPeriod(p:Period):Period|null{
 if(!p.from.endsWith("-01")||p.from.slice(0,7)!==p.to.slice(0,7))return null;
 const from=p.from>"2026-12-25"?p.from:"2026-12-25",to=p.to<"2026-12-31"?p.to:"2026-12-31";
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
  ?"Alokasi POS Reguler STORE 25–31 Des 2026 belum dapat diverifikasi; aktual kedua channel dan subtotal reguler ditahan. Total KPI tercatat tetap berdasarkan omzet sumber. Hari berjalan tidak termasuk."
  :"Clearance Sale 25–31 Des 2026 mencakup POS Event + POS Reguler STORE selama event ("+money(data.kpi_clearance_regular??null)+" dialihkan dari Offline Reguler, bukan tambahan omzet). Hanya hari yang sudah tutup; pencapaian live event terpisah.";
}

const attainment=(v:number|null,t:number|null)=>v!==null&&t!==null&&t>0?v/t*100:null;
function progressTone(p:number|null){return p===null?"unknown":p>=100?"achieved":p>=90?"near":"below"}
const progressLabel={unknown:"Belum tersedia",achieved:"Tercapai",near:"Mendekati",below:"Belum tercapai"};
function targetGap(v:number|null,t:number|null){
 const delta=v!==null&&t!==null&&t>0?t-v:null;
 return {label:delta!==null&&delta<0?"Di atas target":"Sisa target",amount:delta===null?null:Math.abs(delta)};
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
 const tone=(p:number|null)=>achievementTone(p);
 return <section className="hp-card hp-target" aria-labelledby="tg-t">
  <header className="hp-card__head">
   <div className="hp-card__titles"><h3 id="tg-t" className="hp-card__title"><Icon name="target" size={16}/>Target Penjualan · {monthLabel}</h3><p className="hp-card__sub">Target sebulan penuh · aktual sampai {dateId(data.to)} · Bazar di luar KPI.</p></div>
   <div className="hp-card__actions">{config?.can_edit?<Button className="hp-magnetic" icon={editing?"close":"edit"} onClick={editing?()=>setEditing(false):openEdit}>{editing?"Batal":"Atur target"}</Button>:config?<Badge icon="lock">Baca saja</Badge>:null}</div>
  </header>
  {notice&&<p role="status" className="hp-help"><Icon name="info" size={13}/>{notice}</p>}
  {!config?(notice?<StateBlock state="unavailable" compact title="Target belum tersedia." message="Coba muat ulang halaman."/>:<StateBlock state="loading" compact/>):<>
   <div className={`hp-target__hero hp-tone-${tone(totalProgress)}`}>
    <div className="hp-target__main"><span className="hp-lbl">Aktual KPI tercatat · termasuk clearance</span><b className="hp-target__big"><Rp v={all} animate countKey="performa.target.actual"/></b><span className="hp-target__sub">Target bulanan <Rp v={allTarget}/></span></div>
    <div className="hp-target__rem"><span className="hp-lbl">{totalGap.label}</span><b><Rp v={totalGap.amount} animate countKey="performa.target.gap"/></b><span className="hp-target__sub">Seluruh channel KPI</span></div>
    <div className="hp-target__gauge"><Gauge value={totalProgress} size={156} countKey="performa.target.gauge"/><span className="hp-target__sub">{partial?"Pencapaian sementara":"Pencapaian tercatat"}</span></div>
   </div>
   <div className="hp-target__chhead"><h4>Performa per channel</h4><div className="hp-legend hp-legend--bullet"><span><i className="hp-swatch is-band"/>Ambang 90%</span><span><i className="hp-swatch is-mark"/>Target 100%</span><span>Bar penuh = 125% · di atas itu diberi panah</span></div>{partial&&<Badge tone="warn" icon="info">Data sementara</Badge>}</div>
   <div className="hp-chtable" role="table" aria-label="Performa per channel">
    <div className="hp-chtable__head" role="row">
     <span role="columnheader">Channel</span>
     <span role="columnheader">Capaian terhadap target <i className="hp-chtable__scale">{[0,50,100].map(v=><em key={v} style={{left:`${v/125*100}%`}}>{v}%</em>)}</i></span>
     <span role="columnheader" className="r">Aktual</span>
     <span role="columnheader" className="r">Target</span>
     <span role="columnheader" className="r">Selisih target</span>
    </div>
    {groups.map(([k,label])=>{
     const av=actual[k],tv=target?.[k]??null,p=attainment(av,tv),t=tone(p),gap=targetGap(av,tv);
     return <div className="hp-chtable__row" role="row" key={k}>
      <span role="cell" className="hp-chtable__name"><b>{label}</b><span className={`hp-chstatus hp-tone-${t}`}>{progressLabel[progressTone(p)]}</span></span>
      <span role="cell" className="hp-chtable__bar"><BulletCount value={p} hasTarget={p!==null} format={pct} countKey={"performa.channel."+k} className={`hp-tone-${t}`}/></span>
      <span role="cell" className="r" data-l="Aktual"><b><Rp v={av}/></b></span>
      <span role="cell" className="r" data-l="Target">{editing?<input className="hp-input-num" type="text" inputMode="numeric" aria-label={"Target "+label} value={draft[k]??""} onChange={e=>setDraft({...draft,[k]:e.target.value})}/>:<Rp v={tv}/>}</span>
      <span role="cell" className={`r hp-chtable__gap ${gap.label==="Di atas target"?"is-good":""}`} data-l="Selisih">{gap.amount===null?"—":<><Rp v={gap.amount}/><small>{gap.label}</small></>}</span>
      <span className="hp-sr">{toneLabel[t]}</span>
     </div>
    })}
   </div>
   {editing&&<div className="hp-linkrow"><Button variant="primary" icon="check" disabled={busy} onClick={()=>void save()}>Simpan target bulanan</Button></div>}
   <div className="hp-regular">
    <span className="hp-regular__t"><b>Total reguler</b><small>Tanpa clearance offline</small></span>
    <span className={`hp-regular__pct hp-tone-${tone(attainment(regular,regularTarget))}`}><small>Capaian</small><b>{percent(regular,regularTarget)}</b></span>
    <span className="r"><small>Aktual</small><Rp v={regular}/></span>
    <span className="r"><small>Target</small><Rp v={regularTarget}/></span>
   </div>
   <p className="hp-help"><Icon name="info" size={13}/><span>Shopee mencakup seluruh akun; Offline Reguler: iSeller hingga 19 Des, POS WMS mulai 20 Des 2026. Bazar {money(bazar)} tidak masuk KPI. {partial?"Capaian sementara, belum siap finalisasi insentif; selisih dan histori tetap diaudit.":"Pencapaian berdasarkan omzet tercatat, bukan hasil audit final."} {kpiClearanceNote(data)??"Target resmi POS Event tetap terpisah."}</span></p>
  </>}
 </section>
}
