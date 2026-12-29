"use client";
import Link from "next/link";
type Stage="prioritas"|"draft"|"persetujuan"|"tracking";
const stages:{id:Stage;title:string;subtitle:string;href:string;symbol:string}[]=[
 {id:"prioritas",title:"Prioritas",subtitle:"Cek risiko stok",href:"/production-planning/v4/",symbol:"01"},
 {id:"draft",title:"Draft",subtitle:"Usulan tersimpan",href:"/production-planning/v4/review/",symbol:"02"},
 {id:"persetujuan",title:"Persetujuan",subtitle:"Periksa & ajukan",href:"/production-planning/v4/operations/",symbol:"03"},
 {id:"tracking",title:"PO & Tracking",subtitle:"Pantau barang",href:"/production-planning/orders/#r10-tracking",symbol:"04"},
];
export default function ProductionFlowNav({active,dirty=false}:{active:Stage;dirty?:boolean}){
 return <nav aria-label="Rencana Produksi · akses langsung" className="min-w-0 rounded-2xl border border-teal-100 bg-white p-2.5 shadow-sm sm:p-3">
  <p className="mb-2 text-[11px] font-bold uppercase tracking-wide text-teal-800">Rencana Produksi <span className="font-normal normal-case tracking-normal text-slate-500">· buka tahap mana pun</span></p>
  <div className="grid min-w-0 grid-cols-2 gap-2 md:grid-cols-4">{stages.map(s=><Link key={s.id} href={s.href} aria-current={active===s.id?"page":undefined} onClick={e=>{if(s.id===active&&active!=="tracking"){e.preventDefault();return;}if(dirty&&!window.confirm("Perubahan draft belum tersimpan. Tinggalkan halaman ini?"))e.preventDefault();}} className={"group flex min-w-0 items-center gap-2 rounded-xl border px-2.5 py-2.5 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-400 sm:px-3 "+(active===s.id?"border-teal-700 bg-gradient-to-br from-[#114a50] to-[#08796e] text-white shadow-sm":"border-slate-200 bg-slate-50 text-slate-700 hover:border-teal-300 hover:bg-teal-50")}>
    <span aria-hidden="true" className={"grid h-7 w-7 shrink-0 place-items-center rounded-lg text-[10px] font-bold tabular-nums "+(active===s.id?"bg-white/20 text-white":"bg-white text-teal-800")}>{s.symbol}</span>
    <span className="min-w-0"><strong className="block break-words text-[12px] leading-tight sm:text-sm">{s.title}</strong><span className={"mt-1 block break-words text-[10px] leading-tight "+(active===s.id?"text-teal-50":"text-slate-500")}>{s.subtitle}</span></span>
  </Link>)}</div>
 </nav>;
}
