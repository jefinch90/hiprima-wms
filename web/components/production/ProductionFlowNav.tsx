"use client";
import Link from "next/link";
import "@/app/production-planning/production-ui.css";
type Stage="prioritas"|"draft"|"persetujuan"|"tracking";
const stages:{id:Stage;title:string;hint:string;href:string}[]=[
 {id:"prioritas",title:"Prioritas",hint:"Cek risiko stok",href:"/production-planning/v4/"},
 {id:"draft",title:"Usulan",hint:"Jumlah per SKU",href:"/production-planning/v4/review/"},
 {id:"persetujuan",title:"Persetujuan",hint:"Setujui & buat PO",href:"/production-planning/v4/operations/"},
 {id:"tracking",title:"PO & Pantau",hint:"Pantau barang",href:"/production-planning/orders/#r10-tracking"},
];
/** One-row stage bar for Perencanaan Produksi. Any stage can be opened directly. Styles: production-ui.css (.pp-flow). */
export default function ProductionFlowNav({active,dirty=false}:{active:Stage;dirty?:boolean}){
 return <nav aria-label="Tahap perencanaan produksi" className="pp-flow">
  <ol>{stages.map((s,i)=>{const on=active===s.id;return <li key={s.id}><Link href={s.href} aria-current={on?"step":undefined} title={s.title+" · "+s.hint} onClick={e=>{if(on&&active!=="tracking"){e.preventDefault();return;}if(dirty&&!window.confirm("Perubahan usulan belum tersimpan. Tinggalkan halaman ini?"))e.preventDefault();}} className={on?"is-on":undefined}>
   <b aria-hidden="true">{i+1}</b><span className="pp-flow-text"><strong>{s.title}</strong><small>{s.hint}</small></span>
  </Link></li>;})}</ol>
 </nav>;
}
