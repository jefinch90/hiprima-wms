/** Derived estimates only. Never persist these values or mix them with confirmed stock. */
export type EtaContext = {
  line_id:string; product_code:string|null; verified_lead_days:number|null;
  vendor_median_days:number|null; vendor_min_days:number|null; vendor_max_days:number|null;
  vendor_sample_count:number|null; planned_ship_hint:string|null; wait_material:boolean;
  auto_eta_origin:boolean;
};
export type EtaSource = "product"|"vendor"|"unknown";
export type EtaResult = {
  source:EtaSource; lead:number|null; baseline:string|null; rangeStart:string|null; rangeEnd:string|null;
  plannedShip:string|null; actualShip:string|null; storedEta:string|null; storedOrigin:"system"|"team"|"unknown";
  waitMaterial:boolean; mapped:boolean; contextKnown:boolean; productCode:string|null; sampleCount:number|null;
  status:"mapping"|"material"|"scheduled"|"shipped"|"stored"|"estimate"|"fallback"|"unknown";
  followUp:boolean; hint:string; effectiveSortDate:string|null;
};
const monthNames=["januari","februari","maret","april","mei","juni","juli","agustus","september","oktober","november","desember"];
export function validIso(value:unknown):string|null {
  if(typeof value!=="string"||!/^\d{4}-\d{2}-\d{2}$/.test(value))return null;
  const d=Date.parse(value+"T00:00:00Z");
  return Number.isFinite(d)&&new Date(d).toISOString().slice(0,10)===value?value:null;
}
export function leadDays(value:unknown):number|null {
  return typeof value==="number"&&Number.isInteger(value)&&value>0&&value<=365?value:null;
}
export function addCalendarDays(value:unknown,days:unknown):string|null {
  const iso=validIso(value),n=leadDays(days);if(!iso||n===null)return null;
  return new Date(Date.parse(iso+"T00:00:00Z")+86400000*n).toISOString().slice(0,10);
}
/** Yearless ship hint: same PO year, or Nov/Dec -> Jan/Feb rollover only. Ambiguity is unknown. */
export function parsePlannedShip(hint:unknown,orderDate:unknown):string|null {
  const order=validIso(orderDate);if(!order||typeof hint!=="string")return null;
  const m=hint.trim().toLowerCase().match(/^kirim\s+(?:(?:tgl|tanggal)\s+)?(\d{1,2})\s+([a-z]+)(?:\s+(20\d{2}))?$/);
  if(!m)return null;const month=monthNames.indexOf(m[2])+1;if(!month)return null;
  const orderYear=Number(order.slice(0,4)),orderMonth=Number(order.slice(5,7));
  const year=m[3]?Number(m[3]):orderYear+(orderMonth>=11&&month<=2?1:0);
  const iso=validIso(`${year}-${String(month).padStart(2,"0")}-${String(Number(m[1])).padStart(2,"0")}`);
  if(!iso||iso<order||Date.parse(iso)-Date.parse(order)>366*86400000)return null;
  return iso;
}
export function deriveEta(input:{orderDate:unknown;etaDate:unknown;shippedDate:unknown;variantId:unknown;stage:unknown;context?:EtaContext;today:unknown}):EtaResult {
  const {context:c}=input, product=leadDays(c?.verified_lead_days), median=leadDays(c?.vendor_median_days);
  const sample=typeof c?.vendor_sample_count==="number"&&Number.isSafeInteger(c.vendor_sample_count)&&c.vendor_sample_count>0?c.vendor_sample_count:null;
  const source:EtaSource=product?"product":median&&sample?"vendor":"unknown";
  const lead=product??(source==="vendor"?median:null);
  const baseline=addCalendarDays(input.orderDate,lead);
  const rangeStart=source==="vendor"?addCalendarDays(input.orderDate,c?.vendor_min_days):null;
  const rangeEnd=source==="vendor"?addCalendarDays(input.orderDate,c?.vendor_max_days):null;
  const storedEta=validIso(input.etaDate),actualShip=validIso(input.shippedDate),plannedShip=parsePlannedShip(c?.planned_ship_hint,input.orderDate);
  const waitMaterial=c?.wait_material===true&&input.stage==="UNCONFIRMED",mapped=typeof input.variantId==="string"&&input.variantId.length>0,today=validIso(input.today);
  const storedOrigin=storedEta?(c?.auto_eta_origin===true?"system":c?.auto_eta_origin===false?"team":"unknown"):"unknown";
  const staleBaseline=!!baseline&&!!today&&baseline<today;
  const staleStored=!!storedEta&&!!today&&storedEta<today;
  const staleShip=!!plannedShip&&!actualShip&&!!today&&plannedShip<today;
  const status:EtaResult["status"]=!mapped?"mapping":waitMaterial?"material":actualShip?"shipped":plannedShip?"scheduled":storedEta?"stored":source==="product"&&baseline?"estimate":source==="vendor"&&baseline?"fallback":"unknown";
  const followUp=!mapped||waitMaterial||source!=="product"||staleStored||staleShip||(!storedEta&&!plannedShip&&staleBaseline)||(!storedEta&&!!actualShip)||(!storedEta&&!!plannedShip&&!actualShip);
  const hint=!mapped?"SKU belum terpetakan; tidak menjadi incoming.":waitMaterial?"Bahan belum tersedia; baseline berisiko mundur.":actualShip?storedEta?"Pengiriman tercatat; lihat ETA tersimpan.":"Pengiriman tercatat; konfirmasi tanggal tiba.":plannedShip?staleShip?"Jadwal kirim terlewati; follow-up vendor.":"Tanggal kirim dari catatan vendor, bukan ETA tiba.":storedEta?storedOrigin==="system"?"ETA sistem tersimpan; bukan konfirmasi vendor.":"ETA tersimpan; verifikasi dengan vendor bila berubah.":source==="vendor"?"Estimasi median vendor, perlu konfirmasi.":staleBaseline?"Baseline terlewati; follow-up vendor.":source==="product"?"Estimasi tanggal PO + lead time produk.":"Lead time atau tanggal PO tidak tersedia.";
  // Schedule guard: a ship date never fabricates an arrival date. Use it as sort proxy only.
  const effectiveSortDate=storedEta??actualShip??plannedShip??(waitMaterial?null:baseline);
  return {source,lead,baseline,rangeStart,rangeEnd,plannedShip,actualShip,storedEta,storedOrigin,waitMaterial,mapped,contextKnown:!!c,productCode:c?.product_code??null,sampleCount:sample,status,followUp,hint,effectiveSortDate};
}

// Pure decision model: classification never writes a PO or treats a shipping date as an arrival.
export const priorityKeys = ["P1","P2","P3","P4","P5"] as const;
export type PriorityKey = typeof priorityKeys[number];
export type PoPriority = {
  key:PriorityKey; rank:number; label:string; reason:string; action:string;
  baselineDays:number|null;
};
export type ArrivalEstimate = {
  date:string|null; source:"team"|"system"|"product"|"vendor"|"unknown";
  note:string;
};
function daysBetween(a:unknown,b:unknown):number|null {
  const x=validIso(a),y=validIso(b);
  return x&&y?(Date.parse(x+"T00:00:00Z")-Date.parse(y+"T00:00:00Z"))/86400000:null;
}
/** A stored ETA is evidence of a date recorded by the team/system, not proof of vendor confirmation. */
export function deriveArrival(eta:EtaResult,today:unknown):ArrivalEstimate {
  const day=validIso(today);
  const unknown=(note:string):ArrivalEstimate=>({date:null,source:"unknown",note});
  if(!day) return unknown("Tanggal evaluasi belum tersedia.");
  if(eta.waitMaterial) return unknown("Menunggu bahan; estimasi ulang perlu konfirmasi vendor.");
  const ship=eta.actualShip??eta.plannedShip;
  if(eta.storedEta){
    if(eta.storedEta<day)return unknown("ETA tersimpan sudah lewat; minta ETA terbaru.");
    if(ship&&eta.storedEta<ship)return unknown("ETA tersimpan sebelum tanggal kirim; periksa jadwal.");
    if(eta.storedOrigin==="team")return {date:eta.storedEta,source:"team",note:"ETA dicatat tim; konfirmasi dengan vendor."};
    // A system date may merely be the old baseline. Do not use it as arrival once shipping is recorded/planned.
    if(!ship&&eta.storedOrigin==="system")return {date:eta.storedEta,source:"system",note:"Estimasi sistem, bukan konfirmasi vendor."};
    if(!ship&&eta.storedOrigin==="unknown")return unknown("Asal ETA tersimpan belum diketahui.");
    return unknown("Tanggal kirim tersedia, estimasi tiba belum dikonfirmasi.");
  }
  if(ship)return unknown("Tanggal kirim tidak sama dengan tanggal tiba.");
  if(!eta.baseline||eta.baseline<day)return unknown("Estimasi awal belum tersedia atau sudah lewat.");
  if(!eta.contextKnown)return unknown("Konteks lead time belum tersedia.");
  if(eta.source==="product"&&eta.mapped)return {date:eta.baseline,source:"product",note:"Estimasi PO + lead time produk, bukan konfirmasi vendor."};
  if(eta.source==="vendor")return {date:eta.baseline,source:"vendor",note:"Estimasi median vendor; lead time produk belum terverifikasi."};
  return unknown("Lead time produk belum terverifikasi.");
}
/** Only balanced, unique outstanding Draft/Final lines participate in priority totals. */
export function isPriorityEligible(input:{ordered:unknown;cancelled:unknown;received:unknown;remaining:unknown;status:unknown;headerStatus:unknown;duplicate:boolean}):boolean {
  const qty=(v:unknown)=>typeof v==="number"||(typeof v==="string"&&v.trim().length>0)?Number(v):NaN;
  const [ordered,cancelled,received,remaining]=[input.ordered,input.cancelled,input.received,input.remaining].map(qty);
  return !input.duplicate&&[ordered,cancelled,received,remaining].every(n=>Number.isSafeInteger(n)&&n>=0)&&cancelled+received+remaining===ordered&&remaining>0&&(input.status==="DRAFT"||input.status==="FINAL")&&input.status===input.headerStatus;
}
export function derivePoPriority(input:{eta:EtaResult;today:unknown;eligible:boolean;status:string;stage:string}):PoPriority|null {
  if(!input.eligible)return null;
  const {eta:e}=input,today=validIso(input.today);
  const baselineDays=e.source==="product"&&e.contextKnown&&e.mapped?daysBetween(e.baseline,today):null;
  const late=baselineDays!==null&&baselineDays<0;
  const shipMissed=!!today&&!!e.plannedShip&&!e.actualShip&&e.plannedShip<today;
  const scheduleSlipped=!!e.baseline&&((!!e.plannedShip&&!e.actualShip&&e.plannedShip>e.baseline)||(!!e.actualShip&&e.actualShip>e.baseline)||(!!e.storedEta&&e.storedEta>e.baseline));
  const storedStale=!!today&&!!e.storedEta&&e.storedEta<today;
  const datesConflict=!!e.storedEta&&!!(e.actualShip??e.plannedShip)&&e.storedEta<(e.actualShip??e.plannedShip)!;
  const action=(text:string)=>input.status==="DRAFT"?"Verifikasi draf PO; "+text:text;
  const follow=e.actualShip?"Cek resi & kepastian tiba":shipMissed?"Verifikasi realisasi kirim & ETA":e.waitMaterial?"Minta tanggal bahan masuk & timeline baru":input.stage==="READY_AT_VENDOR"?"Minta kirim parsial barang ready":"Minta percepatan / kirim parsial";
  const p=(key:PriorityKey,label:string,reason:string,next:string):PoPriority=>({key,rank:priorityKeys.indexOf(key),label,reason,action:action(next),baselineDays});
  // Baseline stays immutable as the reference even after a new ship date or stored ETA appears.
  if(late)return p("P1",`Lewat +${-baselineDays!} hari`,"Sisa belum diterima setelah ETA awal terverifikasi. Ini keterlambatan terhadap lead time, bukan bukti terlambat kirim.",follow);
  if(e.waitMaterial)return p("P2","Risiko · menunggu bahan","Produksi belum memiliki kepastian bahan masuk; ETA awal bukan kepastian.",follow);
  if(shipMissed)return p("P2","Risiko · jadwal kirim lewat","Jadwal kirim sudah lewat tanpa pengiriman aktual tercatat. Periksa bukti kirim.",follow);
  if(datesConflict)return p("P2","Risiko · tanggal bertentangan","ETA tersimpan mendahului tanggal kirim; perlu verifikasi.",follow);
  if(storedStale)return p("P2","Risiko · ETA tersimpan lewat","ETA yang tersimpan sudah lewat; periksa kedatangan aktual.",follow);
  if(baselineDays!==null&&scheduleSlipped)return p("P2","Risiko · jadwal mundur","Jadwal atau ETA tercatat melampaui ETA awal; tanggal tiba belum tentu pasti.",follow);
  if(baselineDays===null)return p("P5","ETA belum pasti",!e.contextKnown?"Konteks estimasi belum tersedia.":!e.mapped?"SKU belum dipetakan; bukan incoming terkonfirmasi.":e.source==="vendor"?"Hanya median vendor; lead time produk belum terverifikasi.":"Lead time atau tanggal PO belum valid.",!e.mapped?"Petakan SKU & verifikasi lead time":"Verifikasi lead time produk");
  if(baselineDays<=7)return p("P3",baselineDays===0?"Jatuh tempo hari ini":`${baselineDays} hari lagi`,"ETA awal jatuh tempo ≤ 7 hari.",e.actualShip?"Cek resi & kepastian tiba":"Konfirmasi jadwal kirim dan tiba");
  return p("P4","Sesuai lead time","Belum melewati ETA awal; estimasi bukan konfirmasi kedatangan.",e.actualShip?"Pantau resi & tanggal tiba":e.plannedShip?"Konfirmasi perkiraan tiba":"Pantau progres vendor");
}
export type PrioritySummaryInput={priority:PoPriority|null;remaining:number;status:string;vendor:string};
export function summarizePriorities(rows:readonly PrioritySummaryInput[]){
  const counts=[0,0,0,0,0],vendors=priorityKeys.map(()=>new Map<string,number>());
  let total=0,final=0,draft=0;
  for(const r of rows){
    if(!r.priority||!Number.isSafeInteger(r.remaining)||r.remaining<=0||!(r.status==="FINAL"||r.status==="DRAFT"))continue;
    const i=priorityKeys.indexOf(r.priority.key);if(i<0)continue;
    counts[i]+=r.remaining;total+=r.remaining;
    if(r.status==="FINAL")final+=r.remaining;else draft+=r.remaining;
    const name=r.vendor||"Vendor belum tercatat";vendors[i].set(name,(vendors[i].get(name)??0)+r.remaining);
  }
  return {counts,total,final,draft,vendors:vendors.map(m=>[...m.entries()].sort((a,b)=>b[1]-a[1]||a[0].localeCompare(b[0],"id")))};
}

/** Keep the pre-existing follow-up filter for flagged rows, independently of priority eligibility. */
export function needsPoFollowUp(priority:PoPriority|null,eta:EtaResult,status:string,remaining:number|null):boolean {
  return !!priority&&priority.key!=="P4"||eta.followUp&&(status==="DRAFT"||status==="FINAL")&&(remaining??0)>0;
}
