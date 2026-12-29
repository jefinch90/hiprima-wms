"use client";
import {useEffect,useMemo,useRef,useState} from "react";
import {Target,Settings,CheckCircle2} from "lucide-react";
import {createClient} from "@/utils/supabase/client";
import type {CombinedReport} from "./CombinedDashboard";
const groups=[
 ["shopee","Shopee"],["tiktok","TikTok Shop"],["store","Offline Reguler"],["whatsapp","WhatsApp"],["website","Website"],["clearance","Clearance Offline"]
] as const;
type Key=typeof groups[number][0];
type Config={month:string;end:string;can_edit:boolean;targets:Record<Key,number|null>};
const fmt=new Intl.NumberFormat("id-ID",{maximumFractionDigits:0}), money=(n:number|null)=>n===null?"—":"Rp"+fmt.format(n);
const pct=(n:number)=>new Intl.NumberFormat("id-ID",{maximumFractionDigits:1}).format(n)+"%";
const sum=(values:(number|null)[])=>values.some(v=>v!==null)?values.reduce<number>((a,v)=>a+(v??0),0):null;
export function kpiActual(data:CombinedReport):Record<Key,number|null>{
 const amount=(kind:string)=>sum(data.channels.filter(x=>x.kind===kind).map(x=>x.amount));
 const platform=(prefix:string)=>sum(data.channels.filter(x=>x.kind==="marketplace"&&(x.label.trim().toLowerCase().split(" - ")[0]===prefix||(prefix==="tiktok"&&x.label.trim().toLowerCase().split(" - ")[0]==="tiktok shop"))).map(x=>x.amount));
 return {shopee:platform("shopee"),tiktok:platform("tiktok"),store:sum([amount("regular"),amount("store_history")]),whatsapp:amount("whatsapp"),website:amount("website"),clearance:amount("event")};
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
 const regular=sum(groups.slice(0,5).map(([k])=>actual[k])),all=sum(groups.map(([k])=>actual[k]));
 const regularTarget=target?sumKnown(groups.slice(0,5).map(([k])=>target[k])):null,allTarget=target?sumKnown(groups.map(([k])=>target[k])):null;
 const bazar=sum(data.channels.filter(x=>x.kind==="bazar").map(x=>x.amount));
 const expected=1+Math.round((Date.parse(data.to)-Date.parse(data.from))/86400000);
 const partial=data.marketplace.gap_groups>0||data.marketplace.covered.length!==expected||data.marketplace.legacy_covered.length!==expected||data.product_covered.length!==expected||data.excluded.length>0||data.regular_start===null||data.from<data.regular_start||data.product_error!==null||groups.some(([k])=>actual[k]===null);
 const percent=(v:number|null,t:number|null)=>v!==null&&t!==null&&t>0?pct(v/t*100):"—";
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
  <header><div><h3>Target Penjualan · {monthLabel}</h3><p>Target sebulan penuh · aktual sampai {data.to} · Bazar di luar KPI.</p></div><div className="cg-kpi-actions">{config?.can_edit&&<button onClick={editing?()=>setEditing(false):openEdit}><Settings size={15}/>{editing?"Batal":"Atur target"}</button>}<Target size={21}/></div></header>
  {notice&&<p role="status" className="cg-kpi-note">{notice}</p>}
  {!config?<p>{notice?"Target belum tersedia.":"Memuat target bulanan…"}</p>:<>
   <div className="cg-kpi-summary"><div><span>Aktual KPI tercatat</span><b>{money(all)}</b></div><div><span>Target termasuk clearance</span><b>{money(allTarget)}</b></div><div><span>{partial?"Pencapaian sementara":"Pencapaian tercatat"}</span><b>{percent(all,allTarget)}</b></div></div>
   <div className="cg-kpi-scroll"><table><thead><tr><th>Channel</th><th>Aktual</th><th>Target</th><th>Capaian</th></tr></thead><tbody>{groups.map(([k,label])=><tr key={k}><td>{label}{k==="store"&&<small>iSeller historis + POS WMS</small>}{k==="shopee"&&<small>Seluruh akun Shopee</small>}</td><td>{money(actual[k])}</td><td>{editing?<input type="text" inputMode="numeric" aria-label={"Target "+label} value={draft[k]??""} onChange={e=>setDraft({...draft,[k]:e.target.value})}/>:money(target?.[k]??null)}</td><td>{percent(actual[k],target?.[k]??null)}</td></tr>)}
    <tr className="cg-kpi-total"><td>Total reguler</td><td>{money(regular)}</td><td>{money(regularTarget)}</td><td>{percent(regular,regularTarget)}</td></tr>
    <tr className="cg-kpi-total"><td>Total termasuk event</td><td>{money(all)}</td><td>{money(allTarget)}</td><td>{percent(all,allTarget)}</td></tr></tbody></table></div>
   {editing&&<button className="cg-primary" disabled={busy} onClick={()=>void save()}><CheckCircle2 size={16}/>Simpan target bulanan</button>}
   <p className="cg-kpi-note">Bazar {money(bazar)} tidak masuk KPI. {partial?"Angka pencapaian bersifat sementara, belum siap finalisasi insentif; selisih dan histori tetap diaudit.":"Pencapaian berdasarkan omzet tercatat, bukan hasil audit final."} Target resmi POS Event tetap terpisah.</p>
  </>}
 </section>
}
