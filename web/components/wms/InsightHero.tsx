import type { ReactNode } from "react";

type Metric = {label:string;value:ReactNode;note?:string};
/** Read-only visual summary. All values and ratios are supplied by the already-authorized page. */
export default function WmsInsightHero({title,value,description,detail,ratio}:{title:string;value:ReactNode;description:string;detail:Metric[];ratio?:{label:string;value:number|null}}){
  const displayed=ratio&&ratio.value!==null&&Number.isFinite(ratio.value)?ratio.value:null;
  const arc=displayed===null?0:Math.min(100,Math.max(0,displayed));
  return <section data-hp-insight-hero="" aria-label={title}>
    <div className="hp-insight-content">
      <h2>{title}</h2><strong className="hp-insight-value">{value}</strong><p className="hp-insight-description">{description}</p>
      <div className="hp-insight-details">{detail.map(d=><div key={d.label}><span>{d.label}</span><b>{d.value}</b>{d.note&&<small>{d.note}</small>}</div>)}</div>
    </div>
    {ratio&&<div className="hp-insight-ratio">
      <svg viewBox="0 0 120 120" aria-hidden="true"><circle cx="60" cy="60" r="49" fill="none" stroke="#ffffff26" strokeWidth="10"/><circle cx="60" cy="60" r="49" fill="none" stroke="#a8e2ce" strokeWidth="10" strokeLinecap="round" pathLength="100" strokeDasharray={arc+" 100"} transform="rotate(-90 60 60)"/></svg>
      <div><b>{displayed===null?"—":displayed.toLocaleString("id-ID",{minimumFractionDigits:1,maximumFractionDigits:2})+"%"}</b><span>{ratio.label}</span></div>
    </div>}
  </section>
}
