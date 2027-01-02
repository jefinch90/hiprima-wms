import {validIso} from "./etaModel";
export type ScoreState="on_time"|"late"|"baseline"|"unknown";
export type Stage="review"|"submit"|"approval"|"finalize";
export type TimingResult={line_id:string;status:ScoreState;late_days:number|null;stage:Stage|null;first_day:string|null;deadline:string|null;review_at:string|null;submitted_at:string|null;approved_at:string|null;finalized_at:string|null};
export type PendingState="overdue"|"due_today"|"upcoming"|"baseline";
export type PendingTiming={variant_id:string;sku:string;vendor:string|null;need:number;first_day:string;deadline:string;status:PendingState};
export type TimingReport={day:string;capture_status:"current"|"missing"|"stale";captured_at:string|null;source_date:string|null;rows:number|null;pending:PendingTiming[];pending_counts:Partial<Record<PendingState|"uncertain",number>>;results:TimingResult[];score_counts:Record<ScoreState,number>};
const asRecord=(x:unknown):Record<string,unknown>|null=>x!==null&&typeof x==="object"&&!Array.isArray(x)?x as Record<string,unknown>:null;
const count=(x:unknown):x is number=>typeof x==="number"&&Number.isSafeInteger(x)&&x>=0;
const stamp=(x:unknown):x is string|null=>x===null||typeof x==="string"&&Number.isFinite(Date.parse(x));
const day=(x:unknown)=>x===null||validIso(x)!==null;
export function parseTimingReport(raw:unknown):TimingReport|null {
 const r=asRecord(raw);if(!r||!validIso(r.day)||!["current","missing","stale"].includes(String(r.capture_status))||!stamp(r.captured_at)||!day(r.source_date)||r.rows!==null&&!count(r.rows)||!Array.isArray(r.pending)||!Array.isArray(r.results))return null;
 const pc=asRecord(r.pending_counts),sc=asRecord(r.score_counts);if(!pc||!sc||!["on_time","late","baseline","unknown"].every(k=>count(sc[k]))||Object.values(pc).some(v=>!count(v)))return null;
 if(r.capture_status==="current"&&(!r.captured_at||!r.source_date||!count(r.rows)||r.rows===0||!["overdue","due_today","upcoming","baseline","uncertain"].every(k=>count(pc[k]))))return null;
 if(r.capture_status!=="current"&&r.pending.length)return null;
 const pendingIds=new Set<string>(),lineIds=new Set<string>();
 for(const rawP of r.pending){const p=asRecord(rawP);if(!p||typeof p.variant_id!=="string"||pendingIds.has(p.variant_id)||typeof p.sku!=="string"||p.vendor!==null&&typeof p.vendor!=="string"||!count(p.need)||!p.need||!validIso(p.first_day)||!validIso(p.deadline)||!["overdue","due_today","upcoming","baseline"].includes(String(p.status)))return null;pendingIds.add(p.variant_id);}
 for(const rawX of r.results){const x=asRecord(rawX);if(!x||typeof x.line_id!=="string"||lineIds.has(x.line_id)||!["on_time","late","baseline","unknown"].includes(String(x.status))||!day(x.first_day)||!day(x.deadline)||!["review_at","submitted_at","approved_at","finalized_at"].every(k=>stamp(x[k]))) return null;
 if(x.status==="late"&&(!count(x.late_days)||x.late_days===0||!x.deadline||!x.finalized_at||!["review","submit","approval","finalize"].includes(String(x.stage))))return null;
 if(x.status==="on_time"&&(x.late_days!==0||x.stage!==null||!x.deadline||!x.finalized_at))return null;
 if((x.status==="baseline"||x.status==="unknown")&&(x.late_days!==null||x.stage!==null))return null;
 lineIds.add(x.line_id);
 }
 for(const k of ["on_time","late","baseline","unknown"] as const)if(r.results.filter(y=>asRecord(y)?.status===k).length!==sc[k])return null;
 return r as unknown as TimingReport;
}
export const scoreLabels:Record<ScoreState,string>={on_time:"Tepat waktu",late:"Telat naik PO",baseline:"Risiko awal",unknown:"Belum dinilai"};
export const stageLabels:Record<Stage,string>={review:"Siapkan usulan",submit:"Ajukan usulan",approval:"Persetujuan",finalize:"Finalisasi PO"};
export const pendingLabels:Record<PendingState,string>={overdue:"Lewat batas ideal",due_today:"Batas hari ini",upcoming:"Akan jatuh tempo",baseline:"Risiko awal"};
export function evaluateGroup(ids:readonly string[],map:ReadonlyMap<string,TimingResult>){const counts:Record<ScoreState,number>={on_time:0,late:0,baseline:0,unknown:0};let maxLate=0;for(const id of new Set(ids)){const r=map.get(id);counts[r?.status??"unknown"]++;if(r?.status==="late")maxLate=Math.max(maxLate,r.late_days??0)}return {counts,maxLate};}
export function fmtTimingDay(v:unknown){const d=validIso(v);return d?new Intl.DateTimeFormat("id-ID",{day:"numeric",month:"short",year:"2-digit",timeZone:"UTC"}).format(new Date(d+"T00:00:00Z")):"—"}
export function fmtTimingStamp(v:string|null){return v&&stamp(v)?new Intl.DateTimeFormat("id-ID",{day:"numeric",month:"short",hour:"2-digit",minute:"2-digit",timeZone:"Asia/Jakarta"}).format(new Date(v))+" WIB":"—"}
export function elapsedHours(from:string|null,to:string|null){if(!from||!to)return null;const n=(Date.parse(to)-Date.parse(from))/3600000;return Number.isFinite(n)&&n>=0?Math.round(n*10)/10:null}
