import {
  Row, Rank, Agg, sum, add, zero, rank, norm,
  shift, daysBetween, dateList, monthEnd,
  ratio, growth, channel
} from "./analytics";

export type ProRow = Row & {
  master: string;
  masterSku: string;
  mapping: string;
  segment: string;
  segmentReason?: string;
  color: string;
  size: string;
};

export type Range = {start:string;end:string};

export type SnapshotView = {
  rows:Row[];
  covered:Set<string>;
  latest:string;
  lower:string;
  batches:number;
  readRows:number;
  verifiedAt:string;
};

export const unknown = "Tidak diketahui";

export function clean(v:unknown) {
  return String(v??"").normalize("NFKC")
    .trim().replace(/\s+/g," ");
}

export function categoryLabel(v:unknown) {
  const s=clean(v).toLowerCase();
  if(!s || s==="tidak diketahui") return unknown;
  if(["top","tops"].includes(s)) return "Tops";
  if(["cullotes","culottes"].includes(s)) return "Culottes";
  if(["tunic","tunik"].includes(s)) return "Tunic";
  return s.charAt(0).toUpperCase()+s.slice(1);
}

export function variantKey(v:unknown) {
  const s=clean(v).toLowerCase().replace(/\s*,\s*/g,", ");
  return s || unknown;
}

export function proChannel(
  raw:unknown,title:unknown,user:unknown,account:unknown
) {
  const c=norm(raw);
  const a=norm(account);

  if(c==="pos") return channel(raw,title,user);

  const known=(x:string)=>{
    const hits=[
      ["shopee","Shopee"],
      ["tiktok","TikTok Shop"],
      ["tokopedia","Tokopedia"],
      ["lazada","Lazada"]
    ].filter(([key])=>x.includes(key));
    return hits.length===1?hits[0][1]:null;
  };

  if(c==="marketplace") {
    return known(a) || "Marketplace - Perlu Review";
  }

  return known(c) || channel(raw,title,user);
}

function singleHour(v:string):number|null {
  const s=v.trim().toLowerCase();

  let m=s.match(
    /^(\d{1,2})(?:[:.](\d{2})(?::(\d{2})(?:\.\d+)?)?)?\s*(am|pm)$/
  );

  if(m) {
    let h=Number(m[1]);
    if(h<1||h>12||
       Number(m[2]??0)>59||
       Number(m[3]??0)>59) return null;
    h=h%12+(m[4]==="pm"?12:0);
    return h;
  }

  m=s.match(
    /^(\d{1,2})(?:[:.](\d{2})(?::(\d{2})(?:\.\d+)?)?)?$/
  );

  if(!m) return null;

  const h=Number(m[1]);

  if(h>23||
     Number(m[2]??0)>59||
     Number(m[3]??0)>59) return null;

  return h;
}

export function proHour(raw:unknown) {
  let s=clean(raw);
  if(!s) return unknown;

  s=s.replace(/\ba\.m\./gi,"am")
     .replace(/\bp\.m\./gi,"pm");

  let h=singleHour(s);

  if(h===null) {
    const parts=s.split(/\s*(?:-|–|—|\bto\b|\bs\/d\b)\s*/i);

    if(parts.length===2) {
      const first=singleHour(parts[0]);
      const last=singleHour(parts[1]);

      if(first!==null && last!==null &&
        (last===first||last===(first+1)%24)) h=first;
    }
  }

  return h===null?unknown:String(h).padStart(2,"0")+":00";
}

export function shiftMonth(d:string,n:number) {
  const y=Number(d.slice(0,4));
  const m=Number(d.slice(5,7))-1;
  const day=Number(d.slice(8,10));

  const first=new Date(Date.UTC(y,m+n,1));
  const max=new Date(Date.UTC(
    first.getUTCFullYear(),first.getUTCMonth()+1,0
  )).getUTCDate();

  first.setUTCDate(Math.min(day,max));

  return first.toISOString().slice(0,10);
}

export function validRange(r:Range) {
  if(!/^\d{4}-\d{2}-\d{2}$/.test(r.start)||
     !/^\d{4}-\d{2}-\d{2}$/.test(r.end)) return false;
  const n=daysBetween(r.start,r.end);
  return Number.isFinite(n)&&n>=1&&n<=366;
}

export function coverage(
  r:Range,covered:Set<string>
) {
  const days=dateList(r.start,r.end);
  return {
    days:days.length,
    covered:days.filter(d=>covered.has(d)).length
  };
}

export function previousRange(r:Range,mode:string):Range {
  if(mode==="yoy") return {
    start:shiftMonth(r.start,-12),
    end:shiftMonth(r.end,-12)
  };

  if(mode==="month") return {
    start:shiftMonth(r.start,-1),
    end:shiftMonth(r.end,-1)
  };

  const n=daysBetween(r.start,r.end);

  return {
    start:shift(r.start,-n),
    end:shift(r.start,-1)
  };
}

export function inRange(rows:ProRow[],r:Range) {
  return rows.filter(x=>x.date>=r.start&&x.date<=r.end);
}

export function abc(items:Rank[]) {
  const positive=items.filter(r=>r.net>0)
    .sort((a,b)=>b.net-a.net);
  const total=positive.reduce((a,b)=>a+b.net,0);

  let running=0;

  const results=positive.map(r=>{
    const before=running;
    running+=r.net;

    const cls=before<total*.8?"A":
      before<total*.95?"B":"C";

    return {
      ...r,matrix:cls,
      cumulative:total?running/total*100:0
    };
  });

  return {
    total,
    rows:[
      ...results,
      ...items.filter(r=>r.net<=0).map(r=>({
        ...r,matrix:"Review",cumulative:null
      }))
    ]
  };
}

export function decline(
  current:Agg,prior:Agg,valid:boolean
) {
  if(!valid||current.units<=0||prior.units<=0) return null;

  const oldValue=prior.net/prior.units;
  const newValue=current.net/current.units;

  return {
    volume:(current.units-prior.units)*oldValue,
    value:current.units*(newValue-oldValue),
    total:current.net-prior.net
  };
}

export function calendarCount(
  days:string[],key:(d:string)=>string
) {
  const out:Record<string,number>={};
  for(const d of days) {
    const k=key(d);
    out[k]=(out[k]??0)+1;
  }
  return out;
}

export function band(p:number|null,step:number) {
  if(p===null||p<0) return unknown;
  if(p>=1000000) return "Rp1 juta ke atas";
  const a=Math.floor(p/step)*step;
  const b=a+step;
  return `Rp${a/1000} - <${b/1000} ribu`;
}

export function groupTime(
  rows:ProRow[],days:string[],
  key:(d:string)=>string
) {
  const groups=new Map<string,Agg & {
    name:string;days:number
  }>();

  for(const d of days) {
    const k=key(d);
    if(!groups.has(k))
      groups.set(k,{name:k,...zero(),days:0});
    groups.get(k)!.days++;
  }

  for(const r of rows) {
    const k=key(r.date);
    if(groups.has(k)) add(groups.get(k)!,r);
  }

  return Array.from(groups.values()).map(r=>({
    ...r,average:r.days?r.net/r.days:0
  }));
}

export function mappingBase(r:Row):ProRow {
  return {
    ...r,
    master:"Sumber: "+r.title,
    masterSku:r.sku,
    mapping:"Sumber iSeller",
    segment:"Belum terverifikasi",
    color:unknown,size:unknown
  };
}

type Alias = {
  id:string;
  iseller_sku:string;
  variant_id:string|null;
  category:string;
};

type Variant = {
  id:string;sku:string;product_id:string;
  color:string|null;size:string|null;
};

type Product = {id:string;name:string};

export function enrich(
  rows:Row[],
  aliases:Alias[],
  variants:Variant[],
  products:Product[]
):ProRow[] {

  const aliasMap=new Map<string,Alias[]>();
  const exact=new Map<string,Variant[]>();
  const byId=new Map(variants.map(v=>[v.id,v]));
  const productMap=new Map(products.map(p=>[p.id,p]));
  const key=(v:unknown)=>clean(v).toUpperCase();

  for(const a of aliases) {
    const k=key(a.iseller_sku);
    const list=aliasMap.get(k)??[];
    list.push(a);aliasMap.set(k,list);
  }

  for(const v of variants) {
    const k=key(v.sku);
    if(!k) continue;
    const list=exact.get(k)??[];
    list.push(v);exact.set(k,list);
  }

  return rows.map(r=>{
    const out=mappingBase(r);
    const aa=aliasMap.get(key(r.sku))??[];
    let v:Variant|undefined;

    if(aa.length>0) {
      const signatures=new Set(
        aa.map(a=>a.category+"|"+a.variant_id)
      );
      if(signatures.size!==1) {
        out.mapping="Alias konflik";
        return out;
      }

      const a=aa[0];

      if(a.category==="non_fashion") {
        out.segment="Non-Fashion terverifikasi";
        out.mapping="Alias Non-Fashion";
        return out;
      }

      if(a.category==="fashion"&&a.variant_id) {
        v=byId.get(a.variant_id);
        if(v) {
          out.segment="Fashion terverifikasi";
          out.mapping="Verified Alias";
        }
      }

      if(!v) {
        out.mapping="Alias perlu review";
        return out;
      }
    } else {

      const vv=exact.get(key(r.sku))??[];

      if(vv.length>1) {
        out.mapping="SKU master ambigu";
        return out;
      }

      if(vv.length===1) {
        v=vv[0];
        out.mapping="Exact Master SKU";
      }
    }

    if(v) {
      out.masterSku=v.sku;
      out.color=clean(v.color)||unknown;
      out.size=clean(v.size)||unknown;

      const p=productMap.get(v.product_id);

      if(p) {
        // Keep unique identity even when names are identical.
        out.master=p.name+" ["+p.id.slice(0,8)+"]";
      } else {
        out.mapping+=" / Master tidak terbaca";
      }
    }

    return out;
  });
}

export function returnRank(
  rows:Rank[],minUnits:number,minRate:number
) {
  return rows.filter(r=>
    r.units>=minUnits &&
    (ratio(r.returned,r.units)??-1)>=minRate
  ).sort((a,b)=>b.refund-a.refund||
    b.returned-a.returned);
}