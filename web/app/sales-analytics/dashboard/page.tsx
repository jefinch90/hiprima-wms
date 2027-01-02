"use client";
import {useEffect,useMemo,useState} from "react";
import {createClient} from "@/utils/supabase/client";
import SellerDashboard,{type MarketplaceTab} from "./SellerDashboard";
import CombinedDashboard,{defaultPeriod,type Period} from "./CombinedDashboard";
import RayaPreorder from "./RayaPreorder";
import HistoricalDashboard from "./HistoricalDashboard";
import PerformanceDashboard,{Access} from "./PerformanceDashboard";
function closedPeriod(p:Period):Period{
 const end=defaultPeriod().to;
 const to=p.to&&p.to<=end?p.to:end;
 const from=p.from&&p.from<=to?p.from:to;
 return {from,to};
}
function readTab():MarketplaceTab{const t=new URLSearchParams(window.location.search).get("tab");return t==="pricing"||t==="ads"||t==="audit"?t:"summary";}
export default function Page(){
 const db=useMemo(()=>createClient(),[]),[access,setAccess]=useState<Access|null>(null),[historical,setHistorical]=useState(false),[seller,setSeller]=useState(false),[preorder,setPreorder]=useState(false),[marketTab,setMarketTab]=useState<MarketplaceTab>('summary'),[operations,setOperations]=useState(false),[period,setPeriod]=useState<Period>(defaultPeriod),[error,setError]=useState("");
 useEffect(()=>{let live=true;void db.rpc("wms_sales_performance_access_v1").then(r=>{if(!live)return;if(r.error||!r.data?.allowed)setError(r.error?.message||"Akses Performa Penjualan belum tersedia.");else setAccess(r.data)});return()=>{live=false}},[db]);
 useEffect(()=>{const sync=()=>{const p=new URLSearchParams(window.location.search);setSeller(p.get("view")==="marketplace");setPreorder(p.get("view")==="preorder");setMarketTab(readTab());setHistorical(false);setOperations(false)};sync();window.addEventListener("popstate",sync);return()=>window.removeEventListener("popstate",sync)},[]);
 function urlFor(open:boolean,tab:MarketplaceTab="summary",replace=false){const u=new URL(window.location.href);if(open){u.searchParams.set("view","marketplace");u.searchParams.set("tab",tab)}else{u.searchParams.delete("view");u.searchParams.delete("tab")}if(!open||tab!=="ads"){u.searchParams.delete("adsMode");if(u.hash==="#cl-priority")u.hash=""}if(replace)window.history.replaceState(null,"",u);else window.history.pushState(null,"",u)}
 function openMarketplace(){setPreorder(false);setHistorical(false);setOperations(false);setMarketTab("summary");setSeller(true);urlFor(true)}
 function closeMarketplace(){setSeller(false);urlFor(false)}
 function openPreorder(){setSeller(false);setHistorical(false);setOperations(false);setPreorder(true);const u=new URL(window.location.href);u.searchParams.set("view","preorder");u.searchParams.delete("tab");u.searchParams.delete("adsMode");u.hash="";window.history.pushState(null,"",u)}
 function closePreorder(){setPreorder(false);urlFor(false)}
 if(error)return <main className="p-6"><h1 className="text-xl font-bold">Performa Penjualan</h1><p role="alert">{error}</p><a href="/">Kembali ke Dashboard</a></main>;
 if(!access)return <main className="p-6">Memeriksa akses Performa Penjualan…</main>;
 if(preorder&&access.supervisor)return <RayaPreorder onBack={closePreorder}/>;
 if(seller&&access.supervisor)return <SellerDashboard onBack={closeMarketplace} initialPeriod={period} onPeriodChange={p=>setPeriod(closedPeriod(p))} activeTab={marketTab} onTabChange={t=>{setMarketTab(t);urlFor(true,t,true)}}/>;
 if(historical&&access.supervisor)return <><div className="fixed z-50 top-2 right-2"><button className="bg-white border rounded-xl px-3 py-2 text-sm font-semibold" onClick={()=>setHistorical(false)}>← Performa Penjualan</button></div><HistoricalDashboard/></>;
 if(access.supervisor&&!operations)return <CombinedDashboard initialPeriod={period} onPeriodChange={setPeriod} onSeller={openMarketplace} onPreorder={openPreorder} onOperations={()=>setOperations(true)} onHistorical={()=>setHistorical(true)}/>;
 return <PerformanceDashboard access={access} initialPeriod={access.supervisor?period:undefined} onBack={access.supervisor?(p)=>{if(p)setPeriod(closedPeriod(p));setOperations(false)}:undefined} onSeller={access.supervisor?(p)=>{if(p)setPeriod(closedPeriod(p));openMarketplace()}:undefined} onHistorical={access.supervisor?()=>{setOperations(false);setHistorical(true)}:undefined}/>;
}

