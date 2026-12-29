"use client";
import {useEffect,useMemo,useState} from "react";
import {createClient} from "@/utils/supabase/client";
import SellerDashboard from "./SellerDashboard";
import CombinedDashboard,{defaultPeriod,type Period} from "./CombinedDashboard";
import HistoricalDashboard from "./HistoricalDashboard";
import PerformanceDashboard,{Access} from "./PerformanceDashboard";
function closedPeriod(p:Period):Period{
 const end=defaultPeriod().to;
 const to=p.to&&p.to<=end?p.to:end;
 const from=p.from&&p.from<=to?p.from:to;
 return {from,to};
}
export default function Page(){
 const db=useMemo(()=>createClient(),[]),[access,setAccess]=useState<Access|null>(null),[historical,setHistorical]=useState(false),[seller,setSeller]=useState(false),[operations,setOperations]=useState(false),[period,setPeriod]=useState<Period>(defaultPeriod),[error,setError]=useState("");
 useEffect(()=>{let live=true;void db.rpc("wms_sales_performance_access_v1").then(r=>{if(!live)return;if(r.error||!r.data?.allowed)setError(r.error?.message||"Akses Performa Penjualan belum tersedia.");else setAccess(r.data)});return()=>{live=false}},[db]);
 if(error)return <main className="p-6"><h1 className="text-xl font-bold">Performa Penjualan</h1><p role="alert">{error}</p><a href="/">Kembali ke Dashboard</a></main>;
 if(!access)return <main className="p-6">Memeriksa akses Performa Penjualan…</main>;
 if(seller&&access.supervisor)return <SellerDashboard onBack={()=>setSeller(false)} initialPeriod={period}/>;
 if(historical&&access.supervisor)return <><div className="fixed z-50 top-2 right-2"><button className="bg-white border rounded-xl px-3 py-2 text-sm font-semibold" onClick={()=>setHistorical(false)}>← Performa Penjualan</button></div><HistoricalDashboard/></>;
 if(access.supervisor&&!operations)return <CombinedDashboard initialPeriod={period} onPeriodChange={setPeriod} onSeller={()=>setSeller(true)} onOperations={()=>setOperations(true)} onHistorical={()=>setHistorical(true)}/>;
 return <PerformanceDashboard access={access} initialPeriod={access.supervisor?period:undefined} onBack={access.supervisor?(p)=>{if(p)setPeriod(closedPeriod(p));setOperations(false)}:undefined} onSeller={access.supervisor?(p)=>{if(p)setPeriod(closedPeriod(p));setOperations(false);setSeller(true)}:undefined} onHistorical={access.supervisor?()=>{setOperations(false);setHistorical(true)}:undefined}/>;
}
