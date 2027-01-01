/** Intraday observations are informational; never mutate native campaign settings. */
export type Metric = { spend:number|null; gmv:number|null; direct_gmv:number|null; conv:number|null; direct_conv:number|null; orders:number|null; units:number|null; impressions:number|null; clicks:number|null };
export type Campaign = { id:string; name:string; kind:'individual'|'group'|'auto_total'; status:string; metrics:Metric; target_roas:number|null; daily_budget:number|null; budget_unlimited:boolean|null; learning:boolean|null; dynamic_budget:boolean|null; promo_automation:boolean|null; changed_today:boolean|null; baseline_roas_7d:number|null; normal_budget?:number|null; normal_budget_at?:string|null; min_direct_roas:number|null; stock_gate:'ok'|'low'|'out'|'unknown'; margin_gate:'ok'|'risk'|'unknown'; approved_budget_remaining:number|null };
export type Observation = { captured_at:string; hour:number; coverage:'complete'|'partial'; source:'seller_center_snapshot'; total:Metric; campaigns:Campaign[]; traffic_approx:boolean; wallet_balance:number|null };
export type LiveReport = { version:1; account:'shopee - hi.prima'; scope:'product_ads'; timezone:'Asia/Jakarta'; report_day:string; available_days:string[]; observations:Observation[]; comparison_day:string|null; comparison_observations:Observation[] };
export const keys=['spend','gmv','direct_gmv','conv','direct_conv','orders','units','impressions','clicks'] as const;
export const emptyMetric=():Metric=>Object.fromEntries(keys.map(k=>[k,null])) as Metric;
export const ratio=(value:number|null,spend:number|null)=>value==null||spend==null||spend<=0?null:value/spend;
const dt=(t:string)=>Date.parse(t);
export const localDay=(d:Date)=>new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Jakarta',year:'numeric',month:'2-digit',day:'2-digit'}).format(d);
export const isTwin=(d:string)=>d.slice(5,7)===d.slice(8,10);
export const isPostTwin=(d:string)=>{const t=new Date(d+'T00:00:00Z');t.setUTCDate(t.getUTCDate()-1);return isTwin(t.toISOString().slice(0,10))};
export const timeLabel=(t:string)=>new Intl.DateTimeFormat('id-ID',{timeZone:'Asia/Jakarta',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(new Date(t)).replace('.',':');
export const compareHour=(a:Observation,b:Observation)=>a.hour===b.hour&&Math.abs((dt(a.captured_at)+7*3600000)%86400000-(dt(b.captured_at)+7*3600000)%86400000)<=10*60000&&a.coverage==='complete'&&b.coverage==='complete';
export function adjacentTime(a:Observation,b:Observation){const mins=(dt(b.captured_at)-dt(a.captured_at))/60000;return b.hour===a.hour+1&&mins>=45&&mins<=75}
export function adjacent(a:Observation,b:Observation){return adjacentTime(a,b)&&a.coverage==='complete'&&b.coverage==='complete'}
export function observedDelta(a:Metric|null,b:Metric|null):{metrics:Metric;revision:boolean}{
 const m=emptyMetric(); let revision=false;
 if(!a||!b)return {metrics:m,revision};
 for(const k of keys){const x=a[k],y=b[k];if(x==null||y==null)continue;if(y<x){revision=true;continue}m[k]=y-x}
 return {metrics:m,revision};
}
export type ActionCode='hold'|'review'|'budget'|'scale_candidate'|'risk'|'no_data';
export type Decision={code:ActionCode;label:string;tone:'good'|'warn'|'bad'|'neutral'|'info';why:string;next:string;proposed_budget:number|null;remaining:number|null;used_pct:number|null;ideal_budget:number|null;needed_increase:number|null;eta_hours:number|null;spend_per_hour:number|null;reserve:number|null;estimate_note:string|null};
const finite=(v:number|null)=>v!=null&&Number.isFinite(v);
export type DecisionContext={live:boolean;fresh:boolean;adjacent:boolean;complete:boolean;prior_complete?:boolean;hour?:number;minute?:number;report_day?:string;interval_minutes?:number;prior_rate?:number|null;event_demand_ratio?:number|null;historic_rate?:number|null;post_event?:boolean};
export function pacingEstimate(c:Campaign,prev:Campaign|null,context:DecisionContext){
 const blank={ideal_budget:null,needed_increase:null,eta_hours:null,spend_per_hour:null,reserve:null,estimate_note:null};
 if(!context.live||!context.fresh||!context.adjacent||!prev||c.budget_unlimited!==false||c.daily_budget==null||c.metrics.spend==null||prev.metrics.spend==null||!/^(berjalan|active|running)$/i.test(c.status))return blank;
 const change=c.metrics.spend-prev.metrics.spend; if(change<0)return {...blank,estimate_note:'Biaya direvisi; laju tidak dapat diperkirakan.'};
 const mins=context.interval_minutes??60;if(mins<45||mins>75)return blank;
 const recent=change*60/mins, candidates=[recent];if(context.prior_rate!=null&&context.prior_rate>=0)candidates.push(context.prior_rate);if(context.historic_rate!=null&&context.historic_rate>=0)candidates.push(context.historic_rate);
 const rate=Math.max(...candidates);if(rate<=0)return {...blank,estimate_note:'Belum ada laju biaya positif yang terverifikasi.'};
 const horizon=Math.max(1/60,Math.min(2,24-(context.hour??12)-(context.minute??0)/60));const reserve=Math.ceil(rate*1.25*horizon/1000)*1000;const required=Math.ceil((c.metrics.spend+reserve)/5000)*5000;
 return {ideal_budget:Math.max(c.daily_budget,required),needed_increase:Math.max(0,required-c.daily_budget),eta_hours:Math.max(0,c.daily_budget-c.metrics.spend)/(rate*1.25),spend_per_hour:Math.ceil(recent),reserve,estimate_note:'Estimasi '+Math.round(horizon*60)+' menit berikutnya: laju konservatif × 125%, dibulatkan Rp5.000. Bukan jaminan.'};
}
export function decision(c:Campaign,prev:Campaign|null,context:DecisionContext):Decision{
 const spend=c.metrics.spend,gmv=c.metrics.gmv,direct=c.metrics.direct_gmv;
 const actual=ratio(gmv,spend),directRoas=ratio(direct,spend);
 const remaining=c.daily_budget!=null&&c.budget_unlimited===false&&spend!=null?Math.max(0,c.daily_budget-spend):null;
 const used_pct=c.daily_budget!=null&&c.daily_budget>0&&spend!=null&&c.budget_unlimited===false?spend/c.daily_budget*100:null;
 const pace=pacingEstimate(c,prev,context);
 const result=(code:ActionCode,label:string,tone:Decision['tone'],why:string,next:string,proposed_budget:number|null=null):Decision=>({code,label,tone,why,next,proposed_budget,remaining,used_pct,...pace});
 if(!context.live)return result('no_data','Evaluasi histori','neutral','Periode telah berlalu.','Bandingkan pola jam; jangan gunakan setting lama.');
 if(!context.fresh||spend==null||gmv==null)return result('no_data','Data belum lengkap','warn','Snapshot belum cukup baru atau lengkap.','Tunggu sinkronisasi dan jangan ubah iklan berdasarkan data ini.');
 if(!context.complete){if((used_pct??0)>=80||(pace.eta_hours!=null&&pace.eta_hours<=2))return result('budget','Modal berisiko · data sebagian','warn','Campaign terpantau, tetapi cakupan sumber belum lengkap.','Periksa angka di Seller Centre; estimasi teknis bukan persetujuan kenaikan.');return result('no_data','Data sebagian','warn','Cakupan sumber belum lengkap.','Tunggu rekaman berikutnya.');}
 if(!/^(berjalan|active|running)$/i.test(c.status))return result('hold','Tidak aktif','neutral','Campaign tidak terverifikasi berjalan.','Jangan aktifkan ulang otomatis.');
 if(c.stock_gate==='out'||c.stock_gate==='low'||c.margin_gate==='risk')return result('risk','Tahan budget','bad','Stok atau margin produk berisiko.','Cek stok saleable, fee dan harga promo sebelum menambah biaya.');
 const priorMetrics=prev?.metrics??null,delta=observedDelta(priorMetrics,c.metrics);
 if(delta.revision)return result('review','Atribusi direvisi','warn','Nilai kumulatif sumber berubah mundur.','Periksa pembaruan sumber; jangan menafsirkan sebagai penjualan negatif.');
 const sameSetting=!!prev&&prev.daily_budget===c.daily_budget&&prev.target_roas===c.target_roas&&prev.status===c.status&&prev.promo_automation===c.promo_automation&&prev.dynamic_budget===c.dynamic_budget;
 const stable=context.adjacent&&context.prior_complete!==false&&sameSetting&&prev!=null;
 const recent=ratio(delta.metrics.gmv,delta.metrics.spend),recentDirect=ratio(delta.metrics.direct_gmv,delta.metrics.spend);
 const priorROAS=prev?ratio(prev.metrics.gmv,prev.metrics.spend):null;
 const sample=stable&&delta.metrics.spend!=null&&delta.metrics.spend>=30000&&(delta.metrics.conv??0)>=3;
 const meets=sample&&actual!=null&&priorROAS!=null&&recent!=null&&c.target_roas!=null&&c.baseline_roas_7d!=null&&actual>=c.target_roas&&priorROAS>=c.target_roas&&recent>=c.target_roas&&c.baseline_roas_7d>=c.target_roas;
 const profit=directRoas!=null&&recentDirect!=null&&finite(c.min_direct_roas)&&c.min_direct_roas!>0&&directRoas>=c.min_direct_roas!&&recentDirect>=c.min_direct_roas!&&c.margin_gate==='ok';
 const controls=c.promo_automation===false&&c.dynamic_budget===false&&c.learning===false&&c.changed_today===false;
 if(context.post_event){
   const normal=c.normal_budget;const normalDate=context.report_day?new Date(context.report_day+'T00:00:00Z'):null;if(normalDate)normalDate.setUTCDate(normalDate.getUTCDate()-2);const validBaseline=!!c.normal_budget_at&&Number.isFinite(dt(c.normal_budget_at))&&!!normalDate&&localDay(new Date(c.normal_budget_at))===normalDate.toISOString().slice(0,10); if(normal==null||!validBaseline||c.daily_budget==null||c.budget_unlimited!==false)return result('review','Cek baseline H-1','warn','Budget normal sebelum event belum terverifikasi.','Ambil setting asli H-1 sebelum menyesuaikan budget.');
   if(c.daily_budget<=normal)return result('hold','Budget normal','good','Modal sudah sama dengan atau lebih rendah dari budget normal.','Pantau permintaan H+1; jangan menurunkan tanpa analisis.');
   if(!sample||pace.reserve==null||directRoas==null||c.min_direct_roas==null||c.margin_gate!=='ok'||c.stock_gate!=='ok'||c.promo_automation!==false||c.dynamic_budget!==false||c.learning!==false||c.changed_today!==false)return result('review','Evaluasi H+1','warn','Belum cukup data atau pengaman untuk mengembalikan modal.','Bandingkan dengan budget normal dan cek demand, margin, stok, serta setting otomatis.');
   const safe=Math.max(normal,Math.ceil(((spend??0)+pace.reserve)/5000)*5000);
   if(safe>=c.daily_budget||(context.event_demand_ratio!=null&&context.event_demand_ratio>=.85))return result('hold','Pertahankan tambahan','good','Permintaan atau laju biaya H+1 masih kuat dibandingkan campaign.','Evaluasi kembali jam berikutnya, jangan mengurangi modal sampai menghambat penjualan.');
   if(directRoas<c.min_direct_roas)return result('review','Evaluasi efisiensi H+1','warn','ROAS langsung di bawah lantai profit terverifikasi.','Tinjau harga dan margin sebelum menentukan budget.');
   return result('review','Calon kembali normal','info','Demand teramati memungkinkan penyesuaian tanpa mengganggu kebutuhan dua jam berikutnya.','Ajukan pengurangan bertahap; pastikan target dan budget sebelum promo tetap berdasarkan sumber.',Math.max(safe,Math.ceil(c.daily_budget*.8/1000)*1000));
 }
 if(sample&&c.target_roas!=null&&actual!=null&&priorROAS!=null&&recent!=null&&actual<c.target_roas*.8&&priorROAS<c.target_roas*.8&&recent<c.target_roas*.8)return result('risk','Tahan kenaikan','bad','ROAS kumulatif dan pengamatan terakhir di bawah 80% target dengan sampel cukup.','Cek stok, promo, harga, konversi dan keterlambatan atribusi. Kebutuhan teknis modal bukan saran tambah budget.');
 if((used_pct!=null&&used_pct>=80)||(pace.eta_hours!=null&&pace.eta_hours<=2)){
   const urgent=(used_pct!=null&&used_pct>=95)||(pace.eta_hours!=null&&pace.eta_hours<=1);
   const can=meets&&profit&&controls&&c.stock_gate==='ok'&&c.approved_budget_remaining!=null&&c.daily_budget!=null&&c.approved_budget_remaining>0;
   if(can&&pace.needed_increase!=null&&pace.needed_increase>0){const inc=Math.min(pace.needed_increase,Math.floor(c.daily_budget!*0.20/1000)*1000,Math.floor(c.approved_budget_remaining!/1000)*1000);if(inc>=1000)return result('scale_candidate','Calon tambah modal','good','Laju biaya dan performa menunjukkan risiko modal habis; baseline, margin/stok dan plafon terverifikasi.',inc<pace.needed_increase?'Kebutuhan ideal lebih besar dari langkah manual aman; ajukan plafon campaign lebih besar atau review mode modal dinamis (tidak otomatis).':'Ajukan kenaikan sesuai kebutuhan dua jam, jangan ubah target ROAS bersamaan.',c.daily_budget!+inc)}
   return result('budget',urgent?'Modal hampir habis':'Pantau modal',urgent?'bad':'warn',
    (used_pct!=null?`${used_pct.toFixed(0)}% dari modal harian terpakai. `:'')+(pace.eta_hours!=null?`Perkiraan habis ${pace.eta_hours.toFixed(1)} jam.`:'Laju biaya belum terverifikasi.'),
    c.promo_automation!==false||c.dynamic_budget!==false?'Cek apakah optimasi promo/modal dinamis aktif. Jangan tumpuk perubahan manual.':c.changed_today===true||c.learning===true?'Kebutuhan tetap terlihat, tetapi perubahan berulang berisiko mengganggu pembelajaran. Review plafon dan setting dengan Owner.':'Cek baseline 7 hari, ROAS langsung, stok, margin, serta plafon sebelum mengajukan kenaikan.');
 }
 if(c.learning===true||c.changed_today===true)return result('hold','Jaga stabilitas','info','Campaign dalam masa adaptasi atau setting sudah berubah hari ini.','Pantau saja; hindari perubahan berulang.');

 if(stable&&delta.metrics.spend!=null&&delta.metrics.spend>=30000&&delta.metrics.conv===0)return result('review','Belum konversi','warn','Biaya bertambah tanpa konversi teramati pada interval terakhir.','Tunggu pengamatan berikutnya; cek halaman produk, stok dan harga.');
 if(!sample)return result('hold','Pantau dulu','neutral','Belum cukup pengamatan dan konversi untuk mengambil keputusan.','Tunggu data berikutnya; tidak perlu mengubah setting.');
 return result('hold','Pertahankan','good','Performa dapat dipantau dan budget belum mendesak.','Jaga stabilitas, lakukan review berikutnya.');
}
