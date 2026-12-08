export type Row = {
  date: string;
  rawHour?: string;
  rawCategory?: string;
  segmentKey?: string;
  rawChannel?: string;
  sku: string;
  title: string;
  variant: string;
  category: string;
  channel: string;
  account: string;
  user: string;
  hour: string;
  price: number | null;
  orders: number;
  units: number;
  returned: number;
  gross: number;
  refund: number;
  discount: number;
  promo: number;
  net: number;
};

export type Agg = {
  rows: number;
  orders: number;
  units: number;
  returned: number;
  gross: number;
  refund: number;
  discount: number;
  promo: number;
  net: number;
};

export type Rank = Agg & {
  name: string;
  prior: number;
  growth: number | null;
  share: number | null;
  matrix?: string;
};

export const zero = (): Agg => ({
  rows: 0, orders: 0, units: 0,
  returned: 0, gross: 0, refund: 0,
  discount: 0, promo: 0, net: 0
});

export function add(a: Agg, r: Row) {
  a.rows++;
  a.orders += r.orders;
  a.units += r.units;
  a.returned += r.returned;
  a.gross += r.gross;
  a.refund += r.refund;
  a.discount += r.discount;
  a.promo += r.promo;
  a.net += r.net;
  return a;
}

export function sum(rows: Row[]): Agg {
  return rows.reduce(add, zero());
}

export function shift(d: string, days: number) {
  const x = new Date(d + "T00:00:00Z");
  x.setUTCDate(x.getUTCDate() + days);
  return x.toISOString().slice(0,10);
}

export function daysBetween(a: string, b: string) {
  return Math.round(
    (Date.parse(b + "T00:00:00Z") -
     Date.parse(a + "T00:00:00Z")) / 86400000
  ) + 1;
}

export function dateList(a: string, b: string) {
  const n = daysBetween(a,b);
  if (!Number.isFinite(n) || n < 1 || n > 2000)
    throw new Error("Invalid date range");
  return Array.from({length:n}, (_,i) => shift(a,i));
}

export function jakartaDate(d = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone:"Asia/Jakarta",
    year:"numeric", month:"2-digit", day:"2-digit"
  }).formatToParts(d);
  const get = (k:string) =>
    parts.find(p => p.type === k)?.value || "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

export function monthEnd(d: string) {
  const x = new Date(d + "T00:00:00Z");
  return new Date(Date.UTC(
    x.getUTCFullYear(), x.getUTCMonth()+1, 0
  )).toISOString().slice(0,10);
}

export function previous(a:string,b:string) {
  const n = daysBetween(a,b);
  return {start:shift(a,-n), end:shift(a,-1)};
}

export function ratio(a:number,b:number) {
  return b > 0 ? a / b * 100 : null;
}

export function growth(
  a:number,b:number,valid:boolean
) {
  return valid && b > 0 ? (a-b)/b*100 : null;
}

export const norm = (s:unknown) =>
  String(s ?? "").trim().toLowerCase();

export function channel(
  raw:unknown,title:unknown,user:unknown
) {
  const c = norm(raw);
  if (c === "pos") {
    if (/^BAZAR(?:\s|$)/i.test(String(title).trim()))
      return "Bazar";
    if (norm(user) === "admin online") return "WhatsApp";
    if (norm(user) === "kasir 1 store") return "Offline Store";
    return "POS - Perlu Review";
  }
  if (/tiktok/.test(c)) return "TikTok Shop";
  if (/shopee/.test(c)) return "Shopee";
  if (/tokopedia/.test(c)) return "Tokopedia";
  if (/lazada/.test(c)) return "Lazada";
  if (/^(website|web|plugo)$/.test(c)) return "Website";
  return c || "Tidak diketahui";
}

export function hourLabel(s:unknown) {
  const v = String(s ?? "").trim();
  const m = v.match(/^(\d{1,2})(?::[0-5]\d(?::[0-5]\d)?)?$/);
  if (!m || Number(m[1]) > 23) return "Tidak diketahui";
  return m[1].padStart(2,"0") + ":00";
}

export function priceBand(p:number|null) {
  if (p === null || p < 0) return "Tidak diketahui";
  if (p < 100000) return "< Rp100 ribu";
  if (p < 200000) return "Rp100-199 ribu";
  if (p < 300000) return "Rp200-299 ribu";
  if (p < 400000) return "Rp300-399 ribu";
  if (p < 500000) return "Rp400-499 ribu";
  return "Rp500 ribu ke atas";
}

export function weekday(d:string) {
  return ["Minggu","Senin","Selasa","Rabu",
          "Kamis","Jumat","Sabtu"][
    new Date(d+"T00:00:00Z").getUTCDay()
  ];
}

export function calendarGroup(d:string) {
  const day = Number(d.slice(8,10));
  const month = Number(d.slice(5,7));
  if(day === month) return "Tanggal Kembar";
  if(day >= 25) return "Payday 25-Akhir Bulan";
  return "Hari Lain";
}

export function periodKey(d:string,mode:string) {
  if(mode === "monthly") return d.slice(0,7);
  if(mode === "quarterly")
    return d.slice(0,4)+" Q"+Math.ceil(Number(d.slice(5,7))/3);
  if(mode === "weekly") {
    const n = new Date(d+"T00:00:00Z").getUTCDay();
    return shift(d,-((n+6)%7));
  }
  return d;
}

function grouped(rows:Row[], key:(r:Row)=>string) {
  const map = new Map<string,Agg>();
  for(const r of rows) {
    const k = key(r);
    if(!map.has(k)) map.set(k,zero());
    add(map.get(k)!,r);
  }
  return map;
}

export function rank(
  current:Row[], prior:Row[],
  key:(r:Row)=>string, valid:boolean
):Rank[] {
  const c = grouped(current,key);
  const p = grouped(prior,key);
  const total = sum(current).net;
  const keys = new Set([...c.keys(),...p.keys()]);

  return Array.from(keys).map(name => {
    const a = c.get(name) || zero();
    const old = p.get(name)?.net || 0;
    return {
      name,...a,prior:old,
      growth:growth(a.net,old,valid),
      share:ratio(a.net,total)
    };
  }).sort((a,b)=>b.net-a.net || a.name.localeCompare(b.name));
}

export function matrix(rows:Rank[], valid:boolean) {
  const pos = rows.filter(r=>r.net>0)
    .map(r=>r.net).sort((a,b)=>a-b);
  const median = pos.length
    ? (pos[Math.floor((pos.length-1)/2)] +
       pos[Math.floor(pos.length/2)])/2
    : 0;

  return rows.map(r=>({
    ...r,
    matrix: !valid ? "Data pembanding belum lengkap" :
      r.prior<=0 ? "Tidak ada baseline positif" :
      r.net>=median && r.net>0
        ? ((r.growth??0)>0 ? "Star Product" : "Cash Cow")
        : ((r.growth??0)>0 ? "Rising Star" : "Low Performer")
  }));
}

export function pareto(rows:Rank[]) {
  const sorted = rows.filter(r=>r.net>0)
    .sort((a,b)=>b.net-a.net);
  const total = sorted.reduce((a,r)=>a+r.net,0);
  let cumulative = 0;
  let count = 0;
  for(const r of sorted) {
    if(cumulative >= total*0.8) break;
    cumulative += r.net;
    count++;
  }
  return {count,total:sorted.length,value:cumulative};
}

export function csvCell(v:unknown) {
  let s = String(v ?? "");
  if(typeof v !== "number" && /^[\s]*[=+\-@]/.test(s))
    s = "'" + s;
  return '"' + s.replace(/"/g,'""') + '"';
}