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
