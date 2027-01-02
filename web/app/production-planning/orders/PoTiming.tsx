"use client";
import Link from "next/link";
import {useRef,useState,useEffect,useMemo} from "react";
import {createClient} from "@/utils/supabase/client";
import {useCountUp} from "@/components/hiprima/lib/motion";
import {type TimingReport,type TimingResult,type ScoreState,parseTimingReport,scoreLabels,pendingLabels,stageLabels,evaluateGroup,fmtTimingDay,fmtTimingStamp,elapsedHours} from "./poTimingModel";
import "./po-timing.css";
const fmt=(n:number)=>n.toLocaleString("id-ID");
export function usePoTiming(refreshKey:unknown) {
 const client=useMemo(()=>createClient(),[]),[report,setReport]=useState<TimingReport|null>(null),[state,setState]=useState<"loading"|"ready"|"error">("loading");
 useEffect(()=>{let active=true;setState("loading");setReport(null);
 void (async()=>{try{const {data,error}=await client.rpc("wms_po_timing_report_v1");const parsed=parseTimingReport(data);if(error||!parsed)throw Error("Evaluasi belum tersedia");if(active){setReport(parsed);setState("ready")}}catch{if(active)setState("error")}})();return()=>{active=false}},[client,refreshKey]);
 return {report,state};
}
function TimingKpi({label,value,tone,detail}:{label:string;value:number|null;tone:string;detail:string}) {
 const ref=useRef<HTMLDivElement>(null),num=useCountUp(value,ref,750);
 return <div ref={ref} className={"pot-kpi pot-"+tone}><small>{label}</small><strong>{num==null?"—":fmt(Math.round(num))}</strong><small>{detail}</small></div>;
}
export function PoTimingPanel({report,state,unknownRows}:{report:TimingReport|null;state:"loading"|"ready"|"error";unknownRows:number}){
 const current=report?.capture_status==="current",score=report?.score_counts,known=score?score.on_time+score.late:0;
 const status=state==="loading"?"Memuat evaluasi…":state==="error"?"Data evaluasi belum tersedia":current?"Snapshot hari ini":report?.capture_status==="stale"?"Snapshot belum diperbarui":"Menunggu snapshot pertama";
 return <section className="pot-panel" aria-label="Evaluasi ketepatan naik PO"><header><div><p>EVALUASI TIM · TERPISAH DARI VENDOR</p><h3>Ketepatan naik PO</h3><small>Finalisasi dibandingkan dengan batas ideal saat rekomendasi pertama diterima, bukan ETA vendor.</small></div><span className={"pot-badge pot-"+(current?"on_time":"unknown")}>{status}</span></header>
 {report?.captured_at&&<p className="pot-meta">Snapshot {fmtTimingStamp(report.captured_at)} · Penjualan s.d. {fmtTimingDay(report.source_date)} · {report.rows===null?"—":fmt(report.rows)} SKU tercatat</p>}
 <div className="pot-kpis"><TimingKpi label="Tepat waktu" value={score?score.on_time:null} tone="on_time" detail="Baris PO Final · 90 hari"/><TimingKpi label="Telat naik PO" value={score?score.late:null} tone="late" detail="Baris PO Final · 90 hari"/><TimingKpi label="Risiko awal" value={score?score.baseline:null} tone="baseline" detail="Tidak masuk penilaian tim"/><TimingKpi label="Belum dinilai" value={state==="ready"?unknownRows:null} tone="unknown" detail="Termasuk PO historis di layar"/></div>
 <p className="pot-meta">{known?fmt(known)+" baris Final dapat dinilai. Ketepatan: "+Math.round((score!.on_time/known)*100)+"%.":"Belum ada PO Final yang dapat dinilai. PO historis tidak dinilai terlambat berdasarkan tanggal impor."}</p>
 <div className="pot-open"><div><h4>Usulan yang perlu ditindaklanjuti</h4><small>Deadline kalender WIB. Tidak membuat PO otomatis.</small></div><Link href="/production-planning/v4/" className="pot-link">Buka Prioritas →</Link></div>
 <div className="pot-pending-summary">{(["overdue","due_today","upcoming","baseline"] as const).map(k=><span className={"pot-badge pot-"+(k==="overdue"?"late":k==="due_today"||k==="baseline"?"baseline":"on_time")} key={k}>{pendingLabels[k]}: {current?fmt(report!.pending_counts[k]??0):"—"}</span>)}</div>
 {!current?<p className="pot-meta">Menunggu pencatatan rekomendasi lengkap H-1. Tidak memberi status telat untuk data yang tidak segar.</p>:report!.pending.length>0?<details className="pot-open-detail"><summary>Lihat daftar prioritas SKU ({report!.pending.length} pertama)</summary><div className="pot-pending-list">{report!.pending.map(p=><div key={p.variant_id}><b>{p.sku}</b><small>{p.vendor||"Vendor belum tersedia"} · saran {fmt(p.need)} pcs</small><span>Batas {fmtTimingDay(p.deadline)}</span><span className={"pot-badge pot-"+(p.status==="overdue"?"late":p.status==="baseline"||p.status==="due_today"?"baseline":"on_time")}>{pendingLabels[p.status]}</span></div>)}</div></details>:<p className="pot-meta">Tidak ada usulan yang dapat dinilai pada snapshot ini.</p>}
 {current&&<p className="pot-meta">{fmt(report!.pending_counts.uncertain??0)} SKU belum dapat dinilai (termasuk incoming dan ETA yang belum terkonfirmasi).</p>}
 </section>
}
export function PoTimingBadge({ids,results}:{ids:string[];results:ReadonlyMap<string,TimingResult>}) {
 const {counts,maxLate}=evaluateGroup(ids,results);
 return <div className="pot-group-badges">{(["late","on_time","baseline","unknown"] as const).filter(k=>counts[k]>0).map(k=><span key={k} className={"pot-badge pot-"+k}>{counts[k]>1?counts[k]+" baris · ":""}{scoreLabels[k]}{k==="late"?" +"+fmt(maxLate)+" hari":""}</span>)}</div>
}
export function PoTimingLine({result}:{result:TimingResult|undefined}) {
 if(!result)return <div className="pot-line"><span className="pot-badge pot-unknown">Belum dinilai</span><small>Belum ada histori rekomendasi dan alur PO yang tertaut.</small></div>;
 return <div className="pot-line"><span className={"pot-badge pot-"+result.status}>{scoreLabels[result.status]}{result.status==="late"?" +"+result.late_days+" hari":""}</span>
 <small>Rekomendasi: {fmtTimingDay(result.first_day)} · Batas: {fmtTimingDay(result.deadline)}</small>
 {result.status==="baseline"&&<small>Sudah mendesak saat pencatatan pertama; tidak menilai staf terlambat.</small>}
 {result.stage&&<small>Batas terlewati pada tahap {stageLabels[result.stage]}; bukan kesimpulan siapa yang bersalah.</small>}
 <div className="pot-timeline">{([["Usulan",result.review_at,null],["Ajukan",result.submitted_at,result.review_at],["Setujui",result.approved_at,result.submitted_at],["PO Final",result.finalized_at,result.approved_at]] as const).map(([label,date,prev])=>{const hours=elapsedHours(prev,date);return <span key={label}><b>{label}</b><small>{fmtTimingStamp(date)}{hours!==null?" · "+fmt(hours)+" jam":""}</small></span>})}</div></div>
}
