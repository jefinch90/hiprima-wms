'use client';
import {useEffect,useMemo,useRef,useState} from 'react';
import {createClient} from '@/utils/supabase/client';
import {Button,Card} from '@/components/hiprima/components/primitives';
import {localDay,type LiveReport} from './adsLiveModel';
import {selectCampaignLiveV2WithControls} from './adsLiveV2Selector';
import CampaignLiveV2 from './live-v2/CampaignLiveV2';

const isReport=(value:unknown,day:string):value is LiveReport=>{
 const r=value as LiveReport|null;
 return !!r&&r.version===1&&r.report_day===day&&r.scope==='product_ads'&&r.account==='shopee - hi.prima'&&r.timezone==='Asia/Jakarta'&&Array.isArray(r.observations)&&Array.isArray(r.comparison_observations)&&Array.isArray(r.available_days);
};
export default function AdsCampaignLiveV2Host({onBack}:{onBack:()=>void}){
 const db=useMemo(()=>createClient(),[]),[date,setDate]=useState(()=>localDay(new Date())),[clock,setClock]=useState(Date.now),[report,setReport]=useState<LiveReport|null>(null),[selectedHour,setSelectedHour]=useState<number|null>(null),[retry,setRetry]=useState(0),[loading,setLoading]=useState(true),[error,setError]=useState('');
 const latestRequest=useRef(0);
 const today=localDay(new Date(clock));
 useEffect(()=>{
  let mounted=true;
  const load=async()=>{
   const seq=++latestRequest.current;
   setLoading(true);setError('');setClock(Date.now());
   try{
    const res=await db.rpc('wms_shopee_ads_intraday_v1',{p_day:date});
    if(!mounted||seq!==latestRequest.current)return;
    if(res.error||!isReport(res.data,date))throw new Error('Snapshot belum dapat dimuat. Muat ulang untuk mencoba lagi.');
    setReport(res.data);setClock(Date.now());
   }catch{
    if(mounted&&seq===latestRequest.current){setReport(null);setError('Snapshot belum dapat dimuat. Muat ulang untuk mencoba lagi.');}
   }finally{if(mounted&&seq===latestRequest.current)setLoading(false)}
  };
  void load();const t=setInterval(()=>void load(),60000);
  return ()=>{mounted=false;clearInterval(t)};
 },[db,date,retry]);
 const selection=useMemo(()=>{try{return {value:report?.report_day===date?selectCampaignLiveV2WithControls(report,selectedHour,clock):null,invalid:false}}catch{return {value:null,invalid:true}}},[report,date,selectedHour,clock]);
 const selected=selection.value;
 const changeDate=(day:string)=>{if(!/^\d{4}-\d{2}-\d{2}$/.test(day)||day>today)return;setSelectedHour(null);if(day!==date){setReport(null);setError('');setLoading(true);setDate(day)}};
 const reload=()=>setRetry(v=>v+1);
 if(!selected)return <Card title="Campaign Live · Shopee Ads" icon="chart"><div className="hp-stack"><Button icon="back" variant="ghost" onClick={onBack}>Kembali ke Evaluasi Ads</Button>{error||selection.invalid?<><p role="alert">{error||'Format snapshot belum valid. Muat ulang untuk mencoba lagi.'}</p><Button icon="refresh" onClick={reload}>Muat ulang</Button></>:<p role="status">Memuat snapshot aktual…</p>}</div></Card>;
 return <CampaignLiveV2 view={selected.view} onBack={onBack} controls={{date,maxDate:today,onDateChange:changeDate,onReload:reload,reloading:loading,latestHour:selected.latestHour,onSelectHour:setSelectedHour,postEvent:selected.postEvent}}/>;
}
