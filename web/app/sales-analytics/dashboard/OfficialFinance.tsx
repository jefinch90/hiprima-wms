"use client";
import {useEffect,useMemo,useState} from "react";
import {Card,Rp,StateBlock} from "@/components/hiprima/components/primitives";
import {Icon} from "@/components/hiprima/components/Icon";
import {dateId} from "@/components/hiprima/lib/format";
import {createClient} from "@/utils/supabase/client";
type Rec={status:string;orders:number;amount:number};
type Shop={account:string;covered:number;released:number|null;unmatched:number;conflicts:number};
type FinanceSummary={from:string;to:string;covered:number;expected_days:number;released:number|null;tiktok:number|null;tokopedia:number|null;withdrawn:number|null;pending_estimate:number|null;pending_at:string|null;pending_orders:number;shopee:Shop[];reconciliation:Rec[]};
const rp=(n:number|null|undefined)=>n==null?"—":"Rp"+new Intl.NumberFormat("id-ID",{maximumFractionDigits:0}).format(n);
const timestamp=(v:string)=>new Intl.DateTimeFormat("id-ID",{dateStyle:"medium",timeStyle:"short",timeZone:"Asia/Jakarta"}).format(new Date(v))+" WIB";
export default function OfficialFinance({from,to,account}:{from:string;to:string;account:string}){const db=useMemo(()=>createClient(),[]),[data,setData]=useState<FinanceSummary|null>(null),[error,setError]=useState(false);useEffect(()=>{let current=true;setData(null);setError(false);void db.rpc("wms_native_tiktok_finance_summary_v1",{lo:from,hi:to}).then(r=>{if(current){if(r.error||!r.data||r.data.from!==from||r.data.to!==to)setError(true);else setData(r.data as FinanceSummary)}});return()=>{current=false}},[db,from,to]);if(error)return <StateBlock state="unavailable" compact title="Rekap pencairan resmi belum tersedia." message="Omzet iSeller di atas tetap berlaku."/>;if(!data)return <StateBlock state="loading" compact/>;const showTiktok=!account||account==="tiktok - hi.prima",shops=(data.shopee??[]).filter(s=>!account||s.account===account),pending=data.reconciliation?.find(x=>x.status==="pending");
return <Card title="Pencairan resmi marketplace" icon="wallet" id="official" sub={<>Basis tanggal dana dilepas · {dateId(from)} s.d. {dateId(to)}. Tidak ditambahkan ke omzet iSeller.</>}>
<div className="hp-kpi2 hp-kpi2--4">
{shops.map(s=><div className="hp-mini" key={s.account}><span className="hp-lbl">{s.account==="shopee - hi.prima"?"Shopee HI.PRIMA":"Shopee PHO"}</span><strong><Rp v={s.released}/></strong><small>{s.covered}/{data.expected_days} hari laporan · {s.conflicts?s.conflicts+" konflik versi":s.unmatched?s.unmatched+" belum cocok iSeller":"Sumber resmi"}</small></div>)}
{showTiktok&&<div className="hp-mini"><span className="hp-lbl">TikTok + Tokopedia · dilepas</span><strong><Rp v={data.released}/></strong><small>{data.covered}/{data.expected_days} hari · TikTok <Rp v={data.tiktok}/> · Tokopedia <Rp v={data.tokopedia}/></small></div>}
{showTiktok&&<div className="hp-mini"><span className="hp-lbl">TikTok/Tokopedia · ditarik ke bank</span><strong><Rp v={data.withdrawn}/></strong><small>Riwayat penarikan resmi, bukan omzet tambahan</small></div>}
{showTiktok&&<div className="hp-mini is-warn"><span className="hp-lbl"><Icon name="clock" size={13}/> Onhold terbaru · estimasi</span><strong><Rp v={data.pending_estimate}/></strong><small>{data.pending_at?timestamp(data.pending_at):"Belum ada snapshot"} · bukan saldo final</small></div>}</div>
{showTiktok&&pending&&<div className="hp-alert" role="status"><Icon name="shield" size={18}/><div><b>{pending.orders} pesanan · {rp(pending.amount)} sudah dilepas di TikTok, iSeller masih pending.</b><span>Selisih dicatat untuk rekonsiliasi; omzet dan histori tidak ditimpa.</span></div></div>}
<p className="hp-help">Dana pending Shopee tetap estimasi dari iSeller. Pencairan, penarikan bank, dan pending merupakan tiga hal berbeda; tidak dijumlahkan.</p></Card>}
