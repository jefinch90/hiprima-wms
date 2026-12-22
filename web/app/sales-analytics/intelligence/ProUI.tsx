"use client";

import {useEffect,useMemo,useRef,useState} from "react";
import type {ReactNode} from "react";
import {createClient} from "@/utils/supabase/client";
import {
  Row,Rank,Agg,zero,add,sum,shift,daysBetween,dateList,
  monthEnd,ratio,growth,weekday,calendarGroup,periodKey,
  rank as baseRank,matrix,csvCell,norm
} from "./analytics";
import {
  ProRow,Range,SnapshotView,unknown,variantKey,
  shiftMonth,validRange,coverage,previousRange,
  inRange,abc,decline,band,groupTime,enrich,
  returnRank
} from "./pro";
import {WmsSearchField,WmsActionIcon} from "@/components/wms/SearchControls";



const segmentOptions = ["", "Fashion", "Non-Fashion", "Perlu Review"];
const officialLabels:Record<string,string>={fashion:"Fashion",non_fashion:"Non-Fashion",unknown:"Perlu Review"};
type OfficialSegment = {key:(string|null)[];segment:string;reason:string};

async function loadOfficialSegments(db:ReturnType<typeof createClient>,snapshot:SnapshotView){
  const map=new Map<string,{segment:string;reason:string}>();
  const years=new Map<string,Row[]>();
  for(const r of snapshot.rows){
    if(!r.segmentKey) throw new Error("Identitas klasifikasi sumber tidak tersedia.");
    const y=r.date.slice(0,7);
    const bucket=years.get(y)??[];bucket.push(r);years.set(y,bucket);
  }
  const measures:[keyof Agg,string][]=[
    ["rows","report_rows"],["units","units_sold"],["returned","units_returned"],
    ["orders","orders_aggregate"],["gross","gross_sales"],["refund","refund_amount"],
    ["discount","discount_amount"],["promo","promotion_amount"],["net","net_sales"]
  ];
  function assertTotals(local:Agg,remote:Record<string,unknown>,name:string){
    for(const [a,b] of measures){
      const v=remote[b]; const n=Number(v);
      if(v===null||v===undefined||!Number.isFinite(n)||Math.abs(local[a]-n)>0.025)
        throw new Error("Rekonsiliasi segmen V8 gagal: "+name+" / "+b);
    }
  }
  const chunks=Array.from(years.entries());
  for(let chunkIndex=0;chunkIndex<chunks.length;chunkIndex++){
    const [year,items]=chunks[chunkIndex];
    const start=items.reduce((m,r)=>r.date<m?r.date:m,items[0].date);
    const end=items.reduce((m,r)=>r.date>m?r.date:m,items[0].date);
    // V5.1.5: sequential read-only RPCs, bounded date ranges.
    const classified=await db.rpc(
      "get_iseller_sales_segments_v514",
      {p_start:start,p_end:end}
    );

    const checks=[];
    let rpcError=classified.error;

    if(!rpcError){
      for(const seg of ["all","fashion","non_fashion"]){
        const result=await db.rpc(
          "get_iseller_sales_dashboard_v8",
          {
            p_days:30,
            p_top_limit:1,
            p_segment:seg,
            p_start:start,
            p_end:end
          }
        );

        checks.push(result);

        if(result.error){
          rpcError=result.error;
          break;
        }
      }
    }

    if(rpcError){
      const isTimeout=
        rpcError.code==="57014" ||
        /statement timeout|timed out|timeout/i.test(rpcError.message);

      if(isTimeout && start<end){
        const span=Math.floor(
          (Date.parse(end)-Date.parse(start))/86400000
        );

        const middle=shift(start,Math.floor(span/2));
        const left=items.filter(r=>r.date<=middle);
        const right=items.filter(r=>r.date>middle);

        if(left.length && right.length){
          chunks.splice(
            chunkIndex,1,
            [year,left],
            [year,right]
          );

          chunkIndex--;
          continue;
        }
      }

      throw new Error(
        "Validasi segmen "+start+" s/d "+end+
        ": "+rpcError.message
      );
    }

    if(checks.length!==3){
      throw new Error("Pemeriksaan segmen V8 belum lengkap.");
    }
    if(classified.error)throw new Error(classified.error.message);
    if(!Array.isArray(classified.data))throw new Error("Format klasifikasi V8 tidak valid.");
    const local=new Map<string,{segment:string;reason:string}>();
    for(const row of classified.data as OfficialSegment[]){
      if(!Array.isArray(row.key)||row.key.length!==3||!row.key.every(v=>v===null||typeof v==="string")||!Object.prototype.hasOwnProperty.call(officialLabels,row.segment))throw new Error("Kunci atau segmen V8 tidak valid.");
      const k=JSON.stringify(row.key);
      if(local.has(k))throw new Error("Identitas klasifikasi ganda.");
      const value={segment:officialLabels[row.segment],reason:String(row.reason??"")};
      local.set(k,value);
      const old=map.get(k);
      if(old&&(old.segment!==value.segment||old.reason!==value.reason))throw new Error("Klasifikasi berubah saat snapshot dibaca.");
      map.set(k,value);
    }
    for(const r of items)if(!local.has(r.segmentKey!))throw new Error("Klasifikasi tidak mencakup seluruh baris snapshot.");
    const expectedKeys=new Set(items.map(r=>r.segmentKey));
    if(expectedKeys.size!==local.size)throw new Error("Cakupan identitas klasifikasi berbeda dari snapshot.");
    const partitions=[items,items.filter(r=>local.get(r.segmentKey!)!.segment==="Fashion"),items.filter(r=>local.get(r.segmentKey!)!.segment==="Non-Fashion")];
    for(let i=0;i<checks.length;i++){
      const check=checks[i];
      if(check.error)throw new Error(check.error.message);
      const result=check.data as {summary?:Record<string,unknown>;classification?:Record<string,unknown>}|null;
      if(!result?.summary)throw new Error("Ringkasan V8 tidak tersedia.");
      assertTotals(sum(partitions[i]),result.summary,year+" / "+["all","fashion","non_fashion"][i]);
      if(i===0){
        const c=result.classification;
        const u=sum(items.filter(r=>local.get(r.segmentKey!)!.segment==="Perlu Review"));
        for(const [value,key] of [[u.rows,"unknown_rows"],[u.units,"unknown_units"],[u.net,"unknown_net_sales"]] as [number,string][]){
          const n=c?.[key];if(n==null||!Number.isFinite(Number(n))||Math.abs(value-Number(n))>0.025)throw new Error("Rekonsiliasi Perlu Review gagal: "+year+" / "+key);
        }
      }
    }
  }
  return map;
}

const nf=new Intl.NumberFormat("id-ID",{
  maximumFractionDigits:0
});

const df=new Intl.NumberFormat("id-ID",{
  maximumFractionDigits:2
});

const compact=new Intl.NumberFormat("id-ID",{
  notation:"compact",maximumFractionDigits:1
});

const money=(v:number)=>"Rp "+nf.format(Math.abs(v)<0.5?0:v);
const displayName=(v:string)=>v.replace(/\s+\[[0-9a-f]{8}\]$/i,"");
const num=(v:number)=>nf.format(v);
const pct=(v:number|null)=>v===null?"N/A":df.format(v)+"%";
const unitValue=(a:Agg)=>a.units>0?money(a.net/a.units):"N/A";

const card="min-w-0 rounded-xl border border-slate-200 bg-white p-3 md:p-4 shadow-sm";
const button="shrink-0 rounded-xl border border-slate-200 px-3 py-2 text-sm font-semibold hover:bg-wms-cloud disabled:opacity-40";
const field="min-w-0 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm";
const selected="!bg-wms-teal !text-white !border-wms-teal";
const title="text-lg font-bold text-slate-900";
const colors=["#2a736f","#78969a","#5b9c8c","#506a80","#b58d68","#9a7281","#64748b","#a5b9a8"];

const modules=[
  {id:"overview",name:"Ringkasan",icon:"01",subs:["Eksekutif"]},
  {id:"trend",name:"Tren Penjualan",icon:"02",subs:["Tren","Perbandingan","Analisis Penurunan"]},
  {id:"channel",name:"Kanal & Akun",icon:"03",subs:["Ringkasan","Rincian Kanal","Akun","Pengguna Penjualan"]},
  {id:"product",name:"Produk & SKU",icon:"04",subs:["Ringkasan","Produk Master","SKU","Varian","Kategori","ABC & Pareto","Matriks Pertumbuhan"]},
  {id:"pricing",name:"Harga & Promosi",icon:"05",subs:["Ringkasan","Sebaran Harga","Promosi","Simulasi"]},
  {id:"returns",name:"Analisis Retur",icon:"06",subs:["Ringkasan","Tren Retur","SKU Retur","Kanal Retur"]},
  {id:"time",name:"Analisis Waktu",icon:"07",subs:["Peta Kepadatan","Hari","Jam","Kalender Kampanye"]},
  {id:"forecast",name:"Target & Proyeksi",icon:"08",subs:["Target & Laju","Simulasi Skenario"]},
  {id:"opportunity",name:"Peluang",icon:"09",subs:["Prioritas Tindakan","Kualitas Data"]}
];

type GroupKey=(r:ProRow)=>string;

function rank(
  current:ProRow[],
  prior:ProRow[],
  key:GroupKey,
  valid:boolean
):Rank[] {
  return baseRank(
    current,
    prior,
    (r:Row)=>key(r as ProRow),
    valid
  );
}
type Detail={name:string;rows:ProRow[];period?:Range};
type Trend=Agg & {
  name:string;first:string;last:string;
  covered:number;days:number;
};

const channelColor=(name:string,i:number)=>{
  if(name==="Shopee")return "#ea580c";
  if(name==="TikTok Shop")return "#27243e";
  if(name==="Offline Store")return "#0f766e";
  if(name==="Bazar")return "#7c3aed";
  if(name==="WhatsApp")return "#16a34a";
  if(name==="Tokopedia")return "#15803d";
  if(name==="Website")return "#2563eb";
  if(name.includes("Review"))return "#94a3b8";
  return colors[i%colors.length];
};

function saveCsv(filename:string,rows:unknown[][]) {
  const content="\uFEFF"+rows.map(
    r=>r.map(csvCell).join(",")
  ).join("\r\n");

  const url=URL.createObjectURL(
    new Blob([content],{type:"text/csv;charset=utf-8"})
  );

  const a=document.createElement("a");
  a.href=url;a.download=filename+".csv";
  a.click();
  setTimeout(()=>URL.revokeObjectURL(url),1000);
}


function workbookBytes(rows:unknown[][]):ArrayBuffer {
  if(!rows.length||rows.length>1048576||rows[0].length>16384)throw new Error("Ukuran Excel tidak valid.");
  const enc=new TextEncoder();
  const xml=(v:unknown)=>String(v??"").replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\uFFFE\uFFFF]/g,"").replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;");
  const col=(i:number)=>{let n=i+1,s="";while(n){n--;s=String.fromCharCode(65+n%26)+s;n=Math.floor(n/26);}return s;};
  const headers=rows[0].map(String);
  const widths=headers.map((h,i)=>Math.min(58,Math.max(/^(Gross|Discount|Promotion|Promo|Refund|Net|Prior Net|Delta|Net per Sold Unit)$/.test(h)?24:14,h.length+3,...rows.slice(1,201).map(r=>String(r[i]??"").length+3))));
  const cell=(v:unknown,i:number,j:number)=>{
    const ref=col(j)+(i+1); const h=headers[j]??"";
    if(v===null||v===undefined)return "";
    if(i>0&&typeof v==="number"&&Number.isFinite(v)){
      const st=h.includes("%")?3:/^(Units|Returns|Coverage|Days)$/.test(h)?4:2;
      return `<c r="${ref}" s="${st}"><v>${v}</v></c>`;
    }
    if(i>0&&typeof v==="boolean")return `<c r="${ref}" t="b"><v>${v?1:0}</v></c>`;
    return `<c r="${ref}" t="inlineStr" s="${i===0?1:0}"><is><t xml:space="preserve">${xml(String(v).slice(0,32767))}</t></is></c>`;
  };
  const end=col(headers.length-1)+rows.length;
  const sheet=`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><dimension ref="A1:${end}"/><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>${widths.map((w,i)=>`<col min="${i+1}" max="${i+1}" width="${w}" customWidth="1"/>`).join("")}</cols><sheetData>${rows.map((r,i)=>`<row r="${i+1}">${r.map((v,j)=>cell(v,i,j)).join("")}</row>`).join("")}</sheetData><autoFilter ref="A1:${end}"/></worksheet>`;
  const ns="http://schemas.openxmlformats.org/spreadsheetml/2006/main";
  const rel="http://schemas.openxmlformats.org/officeDocument/2006/relationships";
  const pkg="http://schemas.openxmlformats.org/package/2006/relationships";
  const files:Record<string,string>={
    "[Content_Types].xml":`<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`,
    "_rels/.rels":`<Relationships xmlns="${pkg}"><Relationship Id="rId1" Type="${rel}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    "xl/workbook.xml":`<workbook xmlns="${ns}" xmlns:r="${rel}"><sheets><sheet name="Sales Analytics" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    "xl/_rels/workbook.xml.rels":`<Relationships xmlns="${pkg}"><Relationship Id="rId1" Type="${rel}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${rel}/styles" Target="styles.xml"/></Relationships>`,
    "xl/styles.xml":`<styleSheet xmlns="${ns}"><numFmts count="1"><numFmt numFmtId="164" formatCode="0.00&quot;%&quot;"/></numFmts><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><color rgb="FFFFFFFF"/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF31205B"/><bgColor indexed="64"/></patternFill></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="5"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/><xf numFmtId="4" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="3" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`,
    "xl/worksheets/sheet1.xml":sheet
  };
  const crc=(data:Uint8Array)=>{let c=0xffffffff;for(const b of data){c^=b;for(let k=0;k<8;k++)c=(c>>>1)^((c&1)?0xedb88320:0);}return (c^0xffffffff)>>>0;};
  const chunks:Uint8Array[]=[];const central:Uint8Array[]=[];let offset=0;
  for(const [name,body] of Object.entries(files)){
    const n=enc.encode(name),d=enc.encode(body),c=crc(d);
    const l=new Uint8Array(30+n.length),v=new DataView(l.buffer);
    v.setUint32(0,0x04034b50,true);v.setUint16(4,20,true);v.setUint16(12,33,true);v.setUint32(14,c,true);v.setUint32(18,d.length,true);v.setUint32(22,d.length,true);v.setUint16(26,n.length,true);l.set(n,30);
    const z=new Uint8Array(46+n.length),w=new DataView(z.buffer);
    w.setUint32(0,0x02014b50,true);w.setUint16(4,20,true);w.setUint16(6,20,true);w.setUint16(14,33,true);w.setUint32(16,c,true);w.setUint32(20,d.length,true);w.setUint32(24,d.length,true);w.setUint16(28,n.length,true);w.setUint32(42,offset,true);z.set(n,46);
    chunks.push(l,d);central.push(z);offset+=l.length+d.length;
  }
  const size=central.reduce((n,x)=>n+x.length,0),e=new Uint8Array(22),v=new DataView(e.buffer);
  v.setUint32(0,0x06054b50,true);v.setUint16(8,central.length,true);v.setUint16(10,central.length,true);v.setUint32(12,size,true);v.setUint32(16,offset,true);
  const result=new ArrayBuffer(offset+size+22),out=new Uint8Array(result);let at=0;
  for(const part of [...chunks,...central,e]){out.set(part,at);at+=part.length;}
  return result;
}
function saveExcel(filename:string,rows:unknown[][]){
  try{const url=URL.createObjectURL(new Blob([workbookBytes(rows)],{type:"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"}));const a=document.createElement("a");a.href=url;a.download=filename.replace(/[\\/:*?"<>|]/g,"-")+".xlsx";a.click();setTimeout(()=>URL.revokeObjectURL(url),3000);}catch(e){window.alert("Ekspor Excel gagal: "+String(e));}
}

async function readAll(
  db:ReturnType<typeof createClient>,
  table:string,fields:string,verified=false
):Promise<Record<string,unknown>[]> {

  const rows:Record<string,unknown>[]=[];
  let expected:number|null=null;

  while(expected===null||rows.length<expected) {

    let query=db.from(table).select(fields,{count:"exact"});

    if(verified) query=query.eq("review_status","verified");

    const {data,error,count}=await query
      .order("id").range(rows.length,rows.length+499);

    if(error)throw new Error(table+": "+error.message);

    if(count===null||count>50000)
      throw new Error("Mapping count invalid: "+table);

    if(expected!==null&&expected!==count)
      throw new Error("Mapping berubah saat dibaca.");

    expected=count;

    const part=(data??[]) as unknown as Record<string,unknown>[];

    if(!part.length&&rows.length<expected)
      throw new Error("Mapping pagination incomplete.");

    rows.push(...part);
  }

  if(new Set(rows.map(r=>r.id)).size!==rows.length)
    throw new Error("Mapping identity duplicate.");

  return rows;
}

function Kpi({name,value,detail,tone="violet"}:{
  name:string;value:string;detail?:string;tone?:string
}) {

  const style:Record<string,string>={
    violet:"border-indigo-100 bg-indigo-50 text-indigo-900",
    teal:"border-emerald-100 bg-emerald-50 text-emerald-900",
    rose:"border-rose-100 bg-rose-50 text-rose-900",
    amber:"border-amber-100 bg-amber-50 text-amber-900",
    blue:"border-blue-100 bg-blue-50 text-blue-900"
  };

  return (
    <div className={"min-w-0 rounded-2xl border p-4 "+(style[tone]??style.violet)}>
      <p className="text-xs font-semibold opacity-80">{name}</p>
      <p className="mt-2 break-words text-xl font-bold">{value}</p>
      {detail&&<p className="mt-2 text-xs opacity-80">{detail}</p>}
    </div>
  );
}

function Panel({name,note,children}:{
  name:string;note?:string;children:ReactNode
}) {
  return (
    <div className={card}>
      <h3 className={title}>{name}</h3>
      {note&&<p className="mt-1 text-xs leading-5 text-slate-500">{note}</p>}
      <div className="mt-4">{children}</div>
    </div>
  );
}

function Notice({children}:{
  children:ReactNode
}) {
  return (
    <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs leading-5 text-amber-900">
      {children}
    </div>
  );
}

function BarList({rows,onPick,value="net",limit=12}:{
  rows:Rank[];
  onPick?:(name:string)=>void;
  value?:"net"|"units"|"returned"|"refund";
  limit?:number
}) {
  const sorted=[...rows].sort((a,b)=>b[value]-a[value]).slice(0,limit);
  const max=Math.max(1,...sorted.map(r=>Math.abs(r[value])));

  return (
    <div className="space-y-3">
      {sorted.map((r,i)=>(
        <button type="button" key={r.name}
          onClick={()=>onPick?.(r.name)}
          className="block w-full min-w-0 rounded-lg p-1 text-left hover:bg-slate-50">
          <div className="flex flex-wrap justify-between gap-2 text-xs">
            <span className="font-semibold break-words" title={r.name}>{displayName(r.name)}</span>
            <span>{
              value==="net"||value==="refund"
                ?money(r[value]):num(r[value])
            }</span>
          </div>
          <div className="mt-1 h-3 rounded-full bg-slate-100">
            <div className="h-3 rounded-full"
              style={{
                width:Math.abs(r[value])/max*100+"%",
                background:r[value]<0?"#e11d48":channelColor(r.name,i)
              }}/>
          </div>
        </button>
      ))}
      {!sorted.length&&<p className="text-sm text-slate-500">Tidak ada data.</p>}
    </div>
  );
}

function OrderedBars({rows,metric="net",onPick}:{rows:Rank[];metric?:"net"|"units"|"returned"|"refund";onPick?:(n:string)=>void}) {
  const max=Math.max(1,...rows.map(r=>Math.abs(r[metric])));
  return <div className="mt-4 overflow-x-auto"><div className="flex min-w-[520px] items-end gap-1 border-b border-slate-200">{rows.map(r=><button key={r.name} className="flex min-w-[38px] flex-1 flex-col items-center justify-end gap-1 text-xs" title={r.name+": "+(metric==="net"||metric==="refund"?money(r[metric]):num(r[metric]))} onClick={()=>onPick?.(r.name)}><span className="text-[10px]">{compact.format(r[metric])}</span><span className="w-3/4 rounded-t" style={{height:Math.max(2,Math.abs(r[metric])/max*110),background:r[metric]<0?"#e11d48":"#6366f1"}}/><span className="pb-1 text-[10px]">{r.name.replace(" ribu"," ").replace("Rp","")}</span></button>)}</div></div>;
}

function Donut({rows,onPick,value="net"}:{
  rows:Rank[];onPick?:(name:string)=>void;
  value?:"net"|"returned"
}) {
  const data=rows.filter(r=>r[value]>0);
  const total=data.reduce((a,r)=>a+r[value],0);
  let start=0;

  const gradient=data.map((r,i)=>{
    const a=start;
    start+=r[value]/total*100;
    return `${channelColor(r.name,i)} ${a}% ${start}%`;
  }).join(",");

  return (
    <div className="grid items-center gap-5 lg:grid-cols-[210px_1fr]">
      <div className="mx-auto grid h-48 w-48 place-items-center rounded-full"
        style={{background:total?`conic-gradient(${gradient})`:"#e2e8f0"}}>
        <div className="grid h-32 w-32 place-content-center rounded-full bg-white text-center">
          <p className="text-xs text-slate-500">{value==="net"?"Net positif":"Retur"}</p>
          <p className="text-lg font-bold">{compact.format(total)}</p>
        </div>
      </div>
      <div className="space-y-2">
        {data.map((r,i)=>(
          <button key={r.name} className="flex w-full flex-wrap items-center gap-2 rounded-lg p-2 text-left text-xs hover:bg-slate-50"
            onClick={()=>onPick?.(r.name)}>
            <span className="h-3 w-3 rounded-sm"
              style={{background:channelColor(r.name,i)}}/>
            <span className="min-w-0 flex-1 break-words">{r.name}</span>
            <b>{pct(ratio(r[value],total))}</b>
            <span>{value==="net"?money(r.net):num(r.returned)}</span>
          </button>
        ))}
      </div>
      {rows.some(r=>r[value]<0)&&
        <p className="text-xs text-slate-500 lg:col-span-2">
          Donut memakai nilai positif. Nilai negatif tetap ada pada tabel dan KPI.
        </p>}
    </div>
  );
}

function Waterfall({a}:{a:Agg}) {
  const calculated=a.gross-a.discount-a.promo-a.refund;
  const items=[
    {name:"Gross",low:0,high:a.gross,c:"#0f766e",v:a.gross},
    {name:"Diskon",low:a.gross-a.discount,high:a.gross,c:"#ca8a04",v:a.discount},
    {name:"Promosi",low:a.gross-a.discount-a.promo,high:a.gross-a.discount,c:"#78969a",v:a.promo},
    {name:"Dana Dikembalikan",low:calculated,high:calculated+a.refund,c:"#e11d48",v:a.refund},
    {name:"Net",low:0,high:a.net,c:"#0f766e",v:a.net}
  ];

  const max=Math.max(1,...items.flatMap(r=>[r.high,r.low]));
  const min=Math.min(0,...items.flatMap(r=>[r.high,r.low]));
  const y=(v:number)=>220-(v-min)/(max-min)*180;

  return (
    <div>
      <svg viewBox="0 0 600 270" className="mx-auto max-h-[280px] w-full" role="img"
        aria-label="Grafik penjualan kotor hingga bersih">
        <line x1="10" y1={y(0)} x2="590" y2={y(0)}
          stroke="#cbd5e1"/>
        {items.map((r,i)=>{
          const x=30+i*118;
          const top=Math.min(y(r.low),y(r.high));
          const h=Math.abs(y(r.low)-y(r.high));

          return (
            <g key={r.name}>
              <rect x={x} y={top} width="72" height={Math.max(1,h)}
                rx="6" fill={r.c}>
                <title>{r.name}: {money(r.v)}</title>
              </rect>
              <text x={x+36} y={Math.max(15,top-9)}
                textAnchor="middle" fontSize="11" fill="#334155">
                {compact.format(r.v)}
              </text>
              <text x={x+36} y="253" fontSize="11"
                textAnchor="middle" fill="#475569">{r.name}</text>
            </g>
          );
        })}
      </svg>
      <p className="text-xs text-slate-500">
        Selisih rekonsiliasi gross - diskon - promosi - refund - net:
        {" "}{money(calculated-a.net)}.
      </p>
    </div>
  );
}

function buildTrend(
  rows:ProRow[],range:Range,
  covered:Set<string>,mode:string
):Trend[] {

  const map=new Map<string,Trend>();

  for(const d of dateList(range.start,range.end)) {
    const k=periodKey(d,mode);

    if(!map.has(k))map.set(k,{
      name:k,first:d,last:d,covered:0,days:0,...zero()
    });

    const t=map.get(k)!;
    t.days++;t.last=d;
    if(covered.has(d))t.covered++;
  }

  for(const r of rows) {
    const t=map.get(periodKey(r.date,mode));
    if(t)add(t,r);
  }

  return Array.from(map.values());
}

function TrendChart({rows,metric="net",onPick}:{
  rows:Trend[];
  metric?:"net"|"units"|"returned"|"rate"|"refund";
  onPick?:(r:Trend)=>void;
}) {

  const [hover,setHover]=useState<number|null>(null);

  const values=rows.map(r=>
    r.covered===0?null:
    metric==="rate"?ratio(r.returned,r.units):r[metric]
  );

  const partialMonth=(r:Trend)=>/^\d{4}-\d{2}$/.test(r.name)&&(r.first!==r.name+"-01"||r.last!==monthEnd(r.first));
  const actual=values.filter((v):v is number=>v!==null);
  const lo=Math.min(0,...actual);
  const hi=Math.max(1,...actual);

  const x=(i:number)=>65+(rows.length===1?0:i*680/(rows.length-1));
  const y=(v:number)=>220-(v-lo)/(hi-lo)*185;

  const fmt=(v:number)=>
    metric==="net"||metric==="refund"?money(v):
    metric==="rate"?pct(v):num(v);

  return (
    <div>
      <div className="w-full overflow-x-auto">
        <svg viewBox="0 0 780 270" className="max-h-[300px] w-full min-w-[520px]"
          role="img" aria-label="Grafik tren penjualan interaktif">
          {[0,1,2,3,4].map(i=>{
            const v=lo+(hi-lo)*i/4;
            return (
              <g key={i}>
                <line x1="65" x2="750" y1={y(v)} y2={y(v)}
                  stroke="#e2e8f0"/>
                <text x="58" y={y(v)+4} textAnchor="end"
                  fontSize="11" fill="#64748b">
                  {compact.format(v)}{metric==="rate"?"%":""}
                </text>
              </g>
            );
          })}
          {metric==="rate"&&(()=>{const totals=rows.reduce((t,r)=>({returned:t.returned+r.returned,units:t.units+r.units}),{returned:0,units:0});const avg=ratio(totals.returned,totals.units);return avg===null?null:<g><line x1="65" x2="750" y1={y(avg)} y2={y(avg)} stroke="#b45309" strokeDasharray="5 4"/><text x="745" y={y(avg)-5} fontSize="10" textAnchor="end" fill="#92400e">Rata-rata {pct(avg)}</text></g>})()}
          {rows.map((r,i)=>{
            const v=values[i];
            const p=values[i-1];
            if(i===0||v===null||p===null)return null;

            return (
              <line key={"line"+r.name}
                x1={x(i-1)} y1={y(p)}
                x2={x(i)} y2={y(v)}
                stroke="#2a736f" strokeWidth="3"
                strokeDasharray={
                  r.covered<r.days||rows[i-1].covered<rows[i-1].days||partialMonth(r)||partialMonth(rows[i-1])
                    ?"5 5":undefined
                }/>
            );
          })}
          {rows.map((r,i)=>{
            const v=values[i];
            if(v===null)return null;

            return (
              <g key={r.name}
                tabIndex={0} role="button"
                aria-label={r.name+" "+fmt(v)}
                onMouseEnter={()=>setHover(i)}
                onFocus={()=>setHover(i)}
                onClick={()=>onPick?.(r)}
                onKeyDown={e=>{
                  if(e.key==="Enter"||e.key===" ") {
                    e.preventDefault();onPick?.(r);
                  }
                }}>
                <circle cx={x(i)} cy={y(v)}
                  r={hover===i?6:rows.length>100?2:4}
                  fill="#2a736f" stroke="white" strokeWidth="1"/>
                <title>{r.name}: {fmt(v)}</title>
              </g>
            );
          })}
          {rows.map((r,i)=>
            i%Math.max(1,Math.ceil(rows.length/12))===0
              ?<text key={r.name} x={x(i)} y="250"
                fontSize="10" textAnchor="middle" fill="#64748b">
                  {r.name.length>7?r.name.slice(5):r.name}{partialMonth(r)?"*":""}
                </text>:null
          )}
        </svg>
      </div>
      {rows.some(partialMonth)&&<p className="text-xs text-amber-800">* Bulan parsial, bukan perbandingan bulan penuh.</p>}
      {hover!==null&&rows[hover]&&values[hover]!==null&&
        <p aria-live="polite" className="rounded-lg bg-wms-cloud p-3 text-sm">
          <b>{rows[hover].name}</b>
          {" | "}{fmt(values[hover]!)}
          {" | Cakupan "}{rows[hover].covered}/{rows[hover].days}
        </p>}
    </div>
  );
}

const allColumns=[
  "Gross","Diskon","Promosi","Refund","Net","Unit","Retur",
  "Return %","Promo %","Net / Unit","Previous","Delta",
  "Growth","Share","Class"
];

function cellValue(r:Rank,c:string) {
  switch(c) {
    case "Gross":return money(r.gross);
    case "Diskon":return money(r.discount);
    case "Promosi":return money(r.promo);
    case "Refund":return money(r.refund);
    case "Net":return money(r.net);
    case "Unit":return num(r.units);
    case "Retur":return num(r.returned);
    case "Return %":return pct(ratio(r.returned,r.units));
    case "Promo %":return pct(ratio(r.discount+r.promo,r.gross));
    case "Net / Unit":return unitValue(r);
    case "Previous":return money(r.prior);
    case "Delta":return money(r.net-r.prior);
    case "Growth":return pct(r.growth);
    case "Share":return pct(r.share);
    default:return r.matrix??"-";
  }
}

// Suggestions only: never used by official classifier or filter.
function reviewSuggestion(title:string):string {
  const t=title.toLowerCase();
  const clothing=/\b(skirt|rok|outer|blazer|jacket|jaket|vest|rompi|culottes?|cullotes?|kulot|pants|celana|shirt|kemeja|blouse|tunic|tunik|dress|hijab|pashmina|turtleneck|gamis|cardigan|sweater)\b/.test(t);
  const packaging=/\b(shopping bag|paper bag|packaging|dus kemasan|plastik kemasan|hang tag|poly mailer)\b/.test(t);
  return clothing===packaging?"Cek manual":clothing?"Fashion (usulan judul)":"Non-Fashion (usulan judul)";
}
function reviewWorkbook(list:Rank[],source:ProRow[],key:GroupKey,period:Range,scope:string):unknown[][] {
  const groups=new Map<string,ProRow[]>();
  for(const r of source){const k=key(r);const arr=groups.get(k)??[];arr.push(r);groups.set(k,arr);}
  const output:unknown[][]=[["Period Start","Period End","Filter aktif","SKU sumber","Nama produk","Kategori sumber","Alasan review V8","Status mapping","Master SKU terbaca","Net","Gross","Units","Returns","Refund","Return %","Rekomendasi segmen","Segmen final","Kategori final","Master SKU final","Status review","Catatan"]];
  for(const r of list){
    const items=groups.get(r.name);if(!items?.length)throw new Error("Grup review tidak ditemukan: "+r.name);
    const first=items[0];
    if(items.some(x=>x.sku!==first.sku||x.title!==first.title||(x.rawCategory??"")!==(first.rawCategory??"")||(x.segmentReason??"")!==(first.segmentReason??"")||x.mapping!==first.mapping))throw new Error("Identitas grup review ambigu: "+r.name);
    const check=sum(items);if(check.rows!==r.rows||check.units!==r.units||check.returned!==r.returned||Math.abs(check.net-r.net)>0.025)throw new Error("Total export tidak cocok: "+r.name);
    const linked=[...new Set(items.filter(x=>["Verified Alias","Exact Master SKU"].includes(x.mapping)).map(x=>x.masterSku))];
    output.push([period.start,period.end,scope,first.sku,first.title,first.rawCategory||"",first.segmentReason||"",first.mapping,linked.length===1?linked[0]:"",r.net,r.gross,r.units,r.returned,r.refund,ratio(r.returned,r.units),reviewSuggestion(first.title),"","","","Pending",""]);
  }
  return output;
}

function DataTable({
  name,rows,onPick,range,compare,note,initialSort="net",
  initialColumns=["Net","Unit","Return %","Growth","Share"],
  comparable=true,externalClass,onClassChange,excelRows
}:{
  name:string;rows:Rank[];
  onPick?:(name:string)=>void;
  range:Range;compare:Range;
  note?:string;initialSort?:string;
  initialColumns?:string[];
  comparable?:boolean;externalClass?:string;onClassChange?:(v:string)=>void;
  excelRows?:(r:Rank[])=>unknown[][];
}) {

  const [search,setSearch]=useState("");
  const [sort,setSort]=useState(initialSort);
  const [size,setSize]=useState(25);
  const [pageState,setPageState]=useState<{filter:string|undefined;value:number}>({
    filter:externalClass,value:1
  });
  const page=pageState.filter===externalClass?pageState.value:1;
  const setPage=(value:number|((page:number)=>number))=>{
    setPageState(current=>({
      filter:externalClass,
      value:typeof value==="function"
        ?value(current.filter===externalClass?current.value:1)
        :value
    }));
  };
  const [cols,setCols]=useState(initialColumns);
  const [localClass,setLocalClass]=useState("");
  const cls=externalClass??localClass;
  const setCls=onClassChange??setLocalClass;
  const validCols=cols.filter(c=>
    comparable||!["Previous","Delta","Growth"].includes(c)
  );

  const filtered=useMemo(()=>{
    const value=(r:Rank)=>{
      if(sort==="units")return r.units;
      if(sort==="returned")return r.returned;
      if(sort==="refund")return r.refund;
      if(sort==="rate")return ratio(r.returned,r.units)??-Infinity;
      if(sort==="promo")return ratio(r.discount+r.promo,r.gross)??-Infinity;
      if(sort==="growth")return r.growth??-Infinity;
      if(sort==="decline")return r.prior-r.net;
      if(sort==="increase")return r.net-r.prior;
      return r.net;
    };

    return rows.filter(r=>
      (!cls||r.matrix===cls)&&
      norm(r.name+" "+(r.matrix??"")).includes(norm(search))
    ).sort((a,b)=>value(b)-value(a)||a.name.localeCompare(b.name));
  },[rows,search,sort,cls]);

  const pages=Math.max(1,Math.ceil(filtered.length/size));
  const current=Math.min(page,pages);
  const display=filtered.slice((current-1)*size,current*size);

  const classes=Array.from(new Set(
    rows.map(r=>r.matrix).filter((v):v is string=>!!v)
  ));

  function exportData(excel=false) {
    if(excel&&excelRows){try{saveExcel(name,excelRows(filtered));}catch(e){window.alert("Export review gagal: "+String(e));}return;}
    (excel?saveExcel:saveCsv)(name,[
      ["Period Start","Period End","Compare Start","Compare End",
       "Comparison Valid","Name","Gross","Discount","Promotion",
       "Refund","Net","Units","Returns","Return %",
       "Discount + Promo %","Net per Sold Unit",
       "Prior Net","Delta","Growth %","Share %","Class"],
      ...filtered.map(r=>[
        range.start,range.end,compare.start,compare.end,
        comparable,r.name,r.gross,r.discount,r.promo,
        r.refund,r.net,r.units,r.returned,
        ratio(r.returned,r.units),
        ratio(r.discount+r.promo,r.gross),
        r.units?r.net/r.units:null,
        comparable?r.prior:null,
        comparable?r.net-r.prior:null,
        comparable?r.growth:null,r.share,r.matrix??""
      ])
    ]);
  }

  return (
    <div className={card}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className={title}>{name}</h3>
          {note&&<p className="mt-1 text-xs text-slate-500">{note}</p>}
        </div>
        <div className="flex flex-wrap gap-2"><button className={button} onClick={()=>exportData()}>Download CSV</button><button className={button+" !bg-emerald-700 !text-white"} onClick={()=>exportData(true)}>Download Excel</button></div>
      </div>

      <div className="my-4 flex flex-wrap items-center gap-2">
        <WmsSearchField className={field} placeholder="Cari data..."
          value={search}
          onChange={e=>{setSearch(e.target.value);setPage(1);}} onClear={()=>{setSearch("");setPage(1);}}/>
        <select aria-label="Urutkan" className={field} value={sort}
          onChange={e=>{setSort(e.target.value);setPage(1);}}>
          <option value="net">Penjualan Bersih</option>
          <option value="units">Unit Terjual</option>
          <option value="returned">Unit Retur</option>
          <option value="refund">Nilai Refund</option>
          <option value="rate">Persentase Retur</option>
          <option value="promo">Discount + Promo %</option>
          {comparable&&<>
            <option value="growth">Growth</option>
            <option value="decline">Penurunan terbesar</option>
            <option value="increase">Kenaikan terbesar</option>
          </>}
        </select>

        {classes.length>0&&
          <select className={field} value={cls}
            onChange={e=>{setCls(e.target.value);setPage(1);}}>
            <option value="">Semua Kelas</option>
            {classes.map(c=><option key={c}>{c}</option>)}
          </select>}

        <select aria-label="Baris per halaman" className={field} value={size}
          onChange={e=>{setSize(Number(e.target.value));setPage(1);}}>
          {[10,25,50,100].map(n=><option key={n} value={n}>{n} baris</option>)}
        </select>

        <details className="relative">
          <summary className={button+" cursor-pointer"}>Kolom</summary>
          <div className="absolute right-0 z-30 mt-2 grid w-48 gap-2 rounded-xl border bg-white p-3 shadow-lg">
            {allColumns.map(c=>(
              <label key={c} className="flex gap-2 text-xs">
                <input type="checkbox" checked={cols.includes(c)}
                  onChange={()=>setCols(old=>old.includes(c)
                    ?old.filter(x=>x!==c):[...old,c])}/>
                {c}
              </label>
            ))}
          </div>
        </details>
      </div>

      <div className="max-h-[650px] w-full overflow-auto rounded-xl border border-slate-100">
        <table className="w-full min-w-[650px] text-left text-xs">
          <thead className="sticky top-0 z-10 bg-wms-cloud text-slate-600">
            <tr>
              <th className="p-3">Nama / Detail</th>
              {validCols.map(c=><th key={c} className="whitespace-nowrap p-3">{c}</th>)}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {display.map(r=>(
              <tr key={r.name} className="hover:bg-wms-cloud">
                <td className="max-w-[320px] p-3 font-semibold">
                  {onPick?
                    <button className="text-left text-wms-teal underline-offset-4 hover:underline" title={r.name}
                      onClick={()=>onPick(r.name)}>{displayName(r.name)}</button>:displayName(r.name)}
                </td>
                {validCols.map(c=>(
                  <td key={c} className={
                    "whitespace-nowrap p-3 "+
                    (c==="Growth"&&r.growth!==null
                      ?r.growth<0?"text-rose-700":"text-emerald-700":"")
                  }>
                    {cellValue(r,c)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
        {!display.length&&<p className="p-6 text-center text-sm">Tidak ada data.</p>}
      </div>

      <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs">
        <span>{num(filtered.length)} grup | Halaman {current}/{pages}</span>
        <div className="flex gap-2">
          <button className={button} disabled={current<=1}
            onClick={()=>setPage(current-1)}>Sebelumnya</button>
          <button className={button} disabled={current>=pages}
            onClick={()=>setPage(current+1)}>Berikutnya</button>
        </div>
      </div>
    </div>
  );
}


function StrategyScatter({rows,active,onPick}:{rows:Rank[];active:string;onPick:(n:string)=>void}){
  const [limit,setLimit]=useState(50);
  const [hover,setHover]=useState<string|null>(null);
  const classes=["Rising Star","Star Product","Low Performer","Cash Cow"];
  const palette:Record<string,string>={"Rising Star":"#2563eb","Star Product":"#047857","Low Performer":"#be123c","Cash Cow":"#b45309"};
  const pos=rows.filter(r=>r.net>0).map(r=>r.net).sort((a,b)=>a-b);
  const med=pos.length?(pos[Math.floor((pos.length-1)/2)]+pos[Math.floor(pos.length/2)])/2:0;
  const high=Math.max(med+1,...pos);
  const eligible=rows.filter(r=>r.growth!==null&&classes.includes(r.matrix??"")&&(!active||r.matrix===active));
  const zeroNet=eligible.filter(r=>r.net===0).length;
  const negativeNet=eligible.filter(r=>r.net<0).length;
  const candidates=eligible.filter(r=>r.net>0).sort((a,b)=>b.net-a.net);
  const shown=limit?candidates.slice(0,limit):candidates;
  const x=(v:number)=>v>=med?365+285*(v-med)/(high-med):80+285*v/Math.max(1,med);
  const y=(v:number)=>175-125*Math.tanh(v/100);
  const selectedRow=shown.find(r=>r.name===hover);
  return <div className="mt-3 space-y-3"><div className="flex flex-wrap items-center justify-between gap-2"><label className="text-sm">Jumlah titik <select className={field} value={limit} onChange={e=>{setLimit(Number(e.target.value));setHover(null);}}>{[10,25,50,0].map(n=><option key={n} value={n}>{n?`Top ${n} Net Sales`:"Semua SKU"}</option>)}</select></label><span className="text-xs text-slate-500">{num(shown.length)} / {num(candidates.length)} SKU · {active||"Semua kuadran"}</span></div><p className="rounded-lg bg-slate-50 p-2 text-xs text-slate-600">Masuk kuadran: {num(eligible.length)} SKU · Tidak diplot: {num(zeroNet+negativeNet)} SKU ({num(zeroNet)} net nol, {num(negativeNet)} net negatif). Seluruhnya tetap ada di tabel. Pilihan Top N membatasi titik saja.</p>
  <div className="overflow-x-auto"><svg viewBox="0 0 720 345" className="mx-auto max-h-[360px] min-w-[520px] w-full" role="group" aria-label="Peta strategi SKU berdasarkan omzet dan pertumbuhan">
  {[[80,50,"#eff6ff","Rising Star"],[365,50,"#ecfdf5","Star Product"],[80,175,"#fff1f2","Low Performer"],[365,175,"#fffbeb","Cash Cow"]].map(([xx,yy,fill,name])=><g key={String(name)}><rect x={Number(xx)} y={Number(yy)} width="285" height="125" fill={String(fill)}/><text x={Number(xx)+142.5} y={Number(yy)+16} textAnchor="middle" fontSize="12" fontWeight="bold" fill={palette[String(name)]}>{name}</text></g>)}
  {[-100,-50,0,50,100,200].map(v=><g key={v}><line x1="80" x2="650" y1={y(v)} y2={y(v)} stroke="#94a3b8" strokeDasharray={v===0?"4 3":"2 5"} opacity=".6"/><text x="72" y={y(v)+4} textAnchor="end" fontSize="10" fill="#475569">{v}%</text></g>)}
  <line x1="365" x2="365" y1="50" y2="300" stroke="#64748b" strokeDasharray="4 3"/>
  {[0,med,high].map((v,i)=><text key={i} x={x(v)} y="316" textAnchor="middle" fontSize="11" fill="#475569">{i===1?"Median ":""}{compact.format(v)}</text>)}
  <text x="365" y="337" textAnchor="middle" fontSize="11">Net Sales (Rp) → skala per sisi median</text><text x="19" y="175" transform="rotate(-90 19 175)" textAnchor="middle" fontSize="11">Growth (%) · skala kompresi</text>
  {shown.map(r=><circle key={r.name} cx={x(r.net)} cy={y(r.growth??0)} r={hover===r.name?6:3.6} fill={palette[r.matrix??""]??"#64748b"} opacity={hover===r.name?1:.72} stroke="white" strokeWidth=".6" tabIndex={0} role="button" aria-label={displayName(r.name)+" "+money(r.net)+" "+pct(r.growth)} onMouseEnter={()=>setHover(r.name)} onFocus={()=>setHover(r.name)} onClick={()=>onPick(r.name)} onKeyDown={e=>{if(e.key==="Enter"||e.key===" "){e.preventDefault();onPick(r.name);}}}><title>{displayName(r.name)} · {money(r.net)} · {pct(r.growth)}</title></circle>)}
  </svg></div><div className="flex flex-wrap gap-3 text-xs">{classes.map(c=><span key={c} style={{color:palette[c]}}>● {c}</span>)}</div><div aria-live="polite" className="rounded-lg bg-slate-50 p-3 text-sm">{selectedRow?<><b>{displayName(selectedRow.name)}</b> · {money(selectedRow.net)} · Growth {pct(selectedRow.growth)} · Pembanding {money(selectedRow.prior)}</>:"Arahkan kursor / fokus ke titik untuk melihat data. Klik untuk membuka detail."}</div><p className="text-xs text-slate-500">Omzet menggunakan skala terpisah di kedua sisi median; growth dikompresi (nilai ekstrem mendekati batas). Tabel menyimpan nilai asli. SKU tanpa omzet positif tidak diplot.</p></div>;
}

function FilterDrawer({children,onClose}:{children:ReactNode;onClose:()=>void}){
  const ref=useRef<HTMLDialogElement>(null);
  useEffect(()=>{const d=ref.current;if(d&&!d.open)d.showModal();return()=>{if(d?.open)d.close();};},[]);
  return <dialog ref={ref} onCancel={e=>{e.preventDefault();onClose();}} onClick={e=>{if(e.target===e.currentTarget)onClose();}} aria-label="Filter lanjutan" className="fixed inset-y-0 left-auto right-0 m-0 h-full max-h-none w-full max-w-xl border-0 bg-white p-0 text-slate-900 shadow-2xl backdrop:bg-black/40">
    <div className="flex h-full flex-col"><header className="flex items-center justify-between border-b p-4"><div><b>Global Analytics Filter</b><p className="text-xs text-slate-500">Pilihan langsung berlaku; tanggal custom perlu Apply.</p></div><button autoFocus className={button} onClick={onClose}><WmsActionIcon name="close"/>Tutup</button></header><div className="min-h-0 flex-1 overflow-y-auto p-4">{children}</div><footer className="border-t p-4"><button className={button+" w-full "+selected} onClick={onClose}>Selesai</button></footer></div>
  </dialog>;
}
function jumpTo(id:string){requestAnimationFrame(()=>requestAnimationFrame(()=>{const el=document.getElementById(id);if(!el)return;const nav=document.getElementById("si-sticky-nav");let parent=el.parentElement;while(parent){const style=getComputedStyle(parent);if(/auto|scroll/.test(style.overflowY)&&parent.scrollHeight>parent.clientHeight+1)break;parent=parent.parentElement;}const offset=id==="si-nav-anchor"?4:((nav?.getBoundingClientRect().height??0)+12);const top=el.getBoundingClientRect().top;const scrollParent=parent&&parent!==document.documentElement&&parent!==document.body?parent:null;if(scrollParent){scrollParent.scrollTo({top:Math.max(0,scrollParent.scrollTop+top-scrollParent.getBoundingClientRect().top-offset),behavior:"instant"});}else{window.scrollTo({top:Math.max(0,window.scrollY+top-offset),behavior:"instant"});}}));}
type EnrichmentProgress={masters:number;official:boolean};
type EnrichmentResult={official:Awaited<ReturnType<typeof loadOfficialSegments>>;aliases:Awaited<ReturnType<typeof readAll>>;variants:Awaited<ReturnType<typeof readAll>>;products:Awaited<ReturnType<typeof readAll>>};
type PendingEnrichment={promise:Promise<EnrichmentResult>;listeners:Set<(p:EnrichmentProgress)=>void>;progress:EnrichmentProgress};
const pendingEnrichment=new WeakMap<SnapshotView,PendingEnrichment>();
function subscribeEnrichment(db:ReturnType<typeof createClient>,snapshot:SnapshotView,onProgress:(p:EnrichmentProgress)=>void){
  let entry=pendingEnrichment.get(snapshot);
  if(!entry){
    const listeners=new Set<(p:EnrichmentProgress)=>void>();
    let progress:EnrichmentProgress={masters:0,official:false};
    const publish=(p:EnrichmentProgress)=>{progress=p;const current=pendingEnrichment.get(snapshot);if(current)current.progress=p;listeners.forEach(f=>f(p));};
    const master=async(p:Promise<Awaited<ReturnType<typeof readAll>>>)=>{const v=await p;publish({...progress,masters:progress.masters+1});return v;};
    const promise=Promise.all([
      loadOfficialSegments(db,snapshot).then(v=>{publish({...progress,official:true});return v;}),
      master(readAll(db,"iseller_sku_aliases","id,iseller_sku,variant_id,category",true)),
      master(readAll(db,"product_variants","id,sku,product_id,color,size")),
      master(readAll(db,"products","id,name"))
    ]).then(([official,aliases,variants,products])=>({official,aliases,variants,products}));
    entry={promise,listeners,progress};pendingEnrichment.set(snapshot,entry);
    const clear=()=>{if(pendingEnrichment.get(snapshot)?.promise===promise)pendingEnrichment.delete(snapshot);};
    void promise.then(clear,clear);
  }
  entry.listeners.add(onProgress);onProgress(entry.progress);
  const current=entry;
  return {promise:current.promise,unsubscribe:()=>{current.listeners.delete(onProgress);}};
}

export default function ProUI({snapshot}:{
  snapshot:SnapshotView
}) {

  const db=useMemo(()=>createClient(),[]);
  const latest=snapshot.latest;

  const [rows,setRows]=useState<ProRow[]>([]);

  const [mappingStatus,setMappingStatus]=useState("Memuat master read-only...");
  const [tab,setTab]=useState("overview");
  const [sub,setSub]=useState(0);

  const [range,setRange]=useState<Range>({
    start:latest.slice(0,4)+"-01-01",end:latest
  });

  const [draft,setDraft]=useState(range);
  const [preset,setPreset]=useState("YTD");
  const [compareMode,setCompareMode]=useState("yoy");
  const [customCompare,setCustomCompare]=useState<Range>({
    start:shift(latest,-59),end:shift(latest,-30)
  });

  const [channelFilter,setChannel]=useState("");
  const [account,setAccount]=useState("");
  const [category,setCategory]=useState("");
  const [segmentChoice,setSegmentChoice]=useState<string|null>(null);
  const segment=segmentChoice??(tab==="product"?"Fashion":"");
  function setSegment(value:string){setSegmentChoice(value);setAbcClass("");setMatrixClass("");}
  const [segmentsReady,setSegmentsReady]=useState(false);
  const [progress,setProgress]=useState<EnrichmentProgress>({masters:0,official:false});
  const [elapsed,setElapsed]=useState(0);
  const [search,setSearch]=useState("");

  const detailIdentity=useMemo(()=>[
    range.start,range.end,compareMode,customCompare.start,
    customCompare.end,preset,channelFilter,account,category,
    segment,search,tab,sub
  ],[
    range.start,range.end,compareMode,customCompare.start,
    customCompare.end,preset,channelFilter,account,category,
    segment,search,tab,sub
  ]);
  const targetIdentity=useMemo(()=>[
    range.start,range.end,preset,channelFilter,account,
    category,segment,search
  ],[
    range.start,range.end,preset,channelFilter,account,
    category,segment,search
  ]);
  const [detailState,setDetailState]=useState<{
    identity:object;value:Detail|null
  }|null>(null);
  const detail=detailState?.identity===detailIdentity
    ?detailState.value:null;
  const setDetail=(value:Detail|null)=>{
    setDetailState({identity:detailIdentity,value});
  };
  const [trendMode,setTrendMode]=useState("monthly");
  const [trendMetric,setTrendMetric]=useState<"net"|"units"|"refund"|"returned">("net");
  const [matrixDays,setMatrixDays]=useState(30);
  const [minUnits,setMinUnits]=useState(20);
  const [minReturn,setMinReturn]=useState(10);
  const [minPromo,setMinPromo]=useState(40);
  const [priceStep,setPriceStep]=useState(100000);

  const [targetState,setTargetState]=useState<{
    identity:object;value:string
  }|null>(null);
  const target=targetState?.identity===targetIdentity
    ?targetState.value:"";
  const setTarget=(value:string)=>{
    setTargetState({identity:targetIdentity,value});
  };
  const [monthTargetState,setMonthTargetState]=useState<{
    identity:object;value:string
  }|null>(null);
  const monthTarget=monthTargetState?.identity===targetIdentity
    ?monthTargetState.value:"";
  const setMonthTarget=(value:string)=>{
    setMonthTargetState({identity:targetIdentity,value});
  };
  const [scenario,setScenario]=useState(20);
  const [grossChange,setGrossChange]=useState(0);
  const [promoChange,setPromoChange]=useState(0);

  const [campaignName,setCampaignName]=useState("Campaign");
  const [campaign,setCampaign]=useState<Range>({
    start:range.start,end:range.start
  });

  const [rangeError,setRangeError]=useState("");
  const [advanced,setAdvanced]=useState(false);
  const [abcClass,setAbcClass]=useState("");
  const [matrixClass,setMatrixClass]=useState("");
  const [campaignAppliedState,setCampaignAppliedState]=useState<{
    identity:object;value:boolean
  }|null>(null);
  const campaignApplied=campaignAppliedState?.identity===targetIdentity
    ?campaignAppliedState.value:false;
  const setCampaignApplied=(value:boolean)=>{
    setCampaignAppliedState({identity:targetIdentity,value});
  };
  const [refundReduction,setRefundReduction]=useState(20);
  const [hourMetric,setHourMetric]=useState<"net"|"units"|"returned"|"refund">("net");

  useEffect(()=>{
    let active=true;

    const started=Date.now();
    const timer=window.setInterval(()=>{if(active)setElapsed(Math.floor((Date.now()-started)/1000));},1000);
    const subscription=subscribeEnrichment(db,snapshot,p=>{if(active)setProgress(p);});
    subscription.promise.then(({official,aliases,variants,products})=>{

      if(!active)return;

      const mapped=enrich(
        snapshot.rows,
        aliases as unknown as Parameters<typeof enrich>[1],
        variants as unknown as Parameters<typeof enrich>[2],
        products as unknown as Parameters<typeof enrich>[3]
      );

      const classified=mapped.map(r=>{
        const v=official.get(r.segmentKey!);
        if(!v)throw new Error("Segmen resmi tidak ditemukan.");
        return {...r,segment:v.segment,segmentReason:v.reason};
      });
      window.clearInterval(timer);
      setRows(classified);
      setSegmentsReady(true);
      setMappingStatus(
        "Master read-only loaded: "+num(aliases.length)+
        " verified aliases / "+num(variants.length)+" variants."
      );

    }).catch(e=>{
      if(!active)return;
      window.clearInterval(timer);
      setMappingStatus(
        "Validasi klasifikasi/master gagal. Gunakan Refresh Snapshot. "+
        (e instanceof Error?e.message:String(e))
      );
    });

    return ()=>{active=false;window.clearInterval(timer);subscription.unsubscribe();};
  },[db,snapshot]);

  useEffect(()=>{

    const sync=()=>{
      const [id,index]=window.location.hash.slice(1).split("/");
      if(modules.some(m=>m.id===id)) {
        setTab(id);
        setSub(Math.max(0,Math.floor(Number(index)||0)));
      } else {
        setTab("overview");setSub(0);
      }
    };

    sync();

    window.addEventListener("hashchange",sync);
    window.addEventListener("popstate",sync);

    return ()=>{
      window.removeEventListener("hashchange",sync);
      window.removeEventListener("popstate",sync);
    };

  },[]);

  function go(id:string,index=0) {
    setTab(id);setSub(index);setDetail(null);

    window.history.pushState(
      null,"",window.location.pathname+"#"+id+"/"+index
    );

    setAdvanced(false);
    jumpTo("si-nav-anchor");
  }

  const activeModule=modules.find(m=>m.id===tab)??modules[0];
  const activeSub=Math.min(sub,activeModule.subs.length-1);

  function applyRange(next:Range,label:string) {

    if(!validRange(next)||next.start<snapshot.lower||
       next.end>latest) {
      setRangeError("Periode invalid. Maksimal 366 hari dan tidak melewati cutoff.");
      return;
    }

    setRangeError("");setRange(next);setDraft(next);
    setPreset(label);setTarget("");setMonthTarget("");setDetail(null);setCampaignApplied(false);
    if(label==="Custom")setCompareMode("previous");
  }

  function quick(name:string) {

    if(name==="YTD") {
      applyRange({start:latest.slice(0,4)+"-01-01",end:latest},name);
      setCompareMode("yoy");
    }

    else if(name==="MTD") {
      applyRange({start:latest.slice(0,7)+"-01",end:latest},name);
      setCompareMode("month");
    }

    else if(name==="MoM") {

      const d=shift(latest.slice(0,7)+"-01",-1);

      applyRange({start:d.slice(0,7)+"-01",end:d},name);

      setCompareMode("month");
    }

    else if(name==="QoQ") {

      const m=Number(latest.slice(5,7));
      const qStart=latest.slice(0,4)+"-"+
        String(Math.floor((m-1)/3)*3+1).padStart(2,"0")+"-01";

      const end=shift(qStart,-1);
      const start=shiftMonth(qStart,-3);

      applyRange({start,end},name);

      setCompareMode("custom");
      setCustomCompare({
        start:shiftMonth(start,-3),
        end:shift(start,-1)
      });

    } else {

      const n=name==="WoW"?7:Number(name.split(" ")[0]);

      applyRange({
        start:shift(latest,1-n),end:latest
      },name);

      setCompareMode("previous");
    }
  }

  const compare=useMemo(()=>{
    if(compareMode==="custom")return customCompare;

    if(compareMode==="month"&&preset==="MoM") {
      const end=shift(range.start,-1);
      return {start:end.slice(0,7)+"-01",end};
    }

    return previousRange(range,compareMode);
  },[range,compareMode,customCompare,preset]);

  const options=useMemo(()=>{

    const distinct=(f:GroupKey,source=rows)=>
      Array.from(new Set(source.map(f))).sort();

    return {
      channels:distinct(r=>r.channel),
      accounts:distinct(r=>r.account,
        rows.filter(r=>!channelFilter||r.channel===channelFilter)),
      categories:distinct(r=>r.category),
      segments:segmentOptions.slice(1)
    };

  },[rows,channelFilter]);

  const dimensionBase=useMemo(()=>rows.filter(r=>
    (!channelFilter||r.channel===channelFilter)&&
    (!account||r.account===account)&&
    (!category||r.category===category)&&
    (!search||norm(
      r.sku+" "+r.masterSku+" "+r.title+" "+r.variant+" "+r.master
    ).includes(norm(search)))
  ),[rows,channelFilter,account,category,search]);
  const base=useMemo(()=>dimensionBase.filter(r=>!segment||r.segment===segment),[dimensionBase,segment]);
  const segmentScope=useMemo(()=>inRange(dimensionBase,range),[dimensionBase,range]);
  const segmentStats=useMemo(()=>segmentOptions.slice(1).map(name=>{
    const list=segmentScope.filter(r=>r.segment===name);
    return {name,...sum(list),skus:new Set(list.map(r=>r.sku)).size};
  }),[segmentScope]);
  const reviewRows=useMemo(()=>segmentScope.filter(r=>r.segment==="Perlu Review"),[segmentScope]);
  const reviewKey:GroupKey=r=>r.sku+" | "+r.title+" | "+(r.rawCategory||"Kategori kosong")+" | "+(r.segmentReason||"Tidak dikenali")+" | "+r.mapping;

  const report=useMemo(()=>{

    const cv=coverage(range,snapshot.covered);

    const cmp=validRange(compare);

    const pc=cmp?coverage(compare,snapshot.covered):
      {days:0,covered:0};

    const valid=cv.covered===cv.days&&
      cmp&&pc.days>0&&pc.covered===pc.days;

    const current=inRange(base,range);
    const prior=cmp?inRange(base,compare):[];

    return {
      current,rows:current,prior,cv,pc,valid,
      a:sum(current),b:sum(prior)
    };
  },[base,range,compare,snapshot]);

  const a=report.a;
  const b=report.b;

  const keyChannel:GroupKey=r=>r.channel;
  const keyAccount:GroupKey=r=>r.channel+" | "+r.account;
  const keyUser:GroupKey=r=>r.channel+" | "+r.user;
  const keyMaster:GroupKey=r=>r.master;
  const keySku:GroupKey=r=>r.masterSku;
  const keySourceSku:GroupKey=r=>r.sku;
  const keyVariant:GroupKey=r=>r.masterSku+" | "+variantKey(r.variant);
  const keyCategory:GroupKey=r=>r.category;

  function ranked(key:GroupKey) {
    return rank(report.current,report.prior,key,report.valid);
  }

  const groups=useMemo(()=>{

    const get=(key:GroupKey)=>
      rank(report.rows,report.prior,key,report.valid);

    return {
      channels:get(r=>r.channel),
      accounts:get(r=>r.channel+" | "+r.account),
      users:get(r=>r.channel+" | "+r.user),
      masters:get(r=>r.master),
      skus:get(r=>r.masterSku),
      sourceSkus:get(r=>r.sku),
      variants:get(r=>r.masterSku+" | "+variantKey(r.variant)),
      categories:get(r=>r.category)
    };

  },[report.rows,report.prior,report.valid]);

  const trend=useMemo(()=>
    buildTrend(report.rows,range,snapshot.covered,trendMode),
    [report.rows,range,snapshot,trendMode]
  );

  const abcData=useMemo(()=>abc(groups.skus.filter(r=>r.rows>0)),[groups.skus]);

  const matrixData=useMemo(()=>{

    const r={start:shift(range.end,1-matrixDays),end:range.end};
    const p=previousRange(r,"previous");

    const c=coverage(r,snapshot.covered);
    const cp=coverage(p,snapshot.covered);

    const valid=c.covered===c.days&&cp.covered===cp.days;

    const list=matrix(
      rank(inRange(base,r),inRange(base,p),
        x=>x.masterSku,valid),valid
    );

    return {r,p,valid,list};

  },[base,range.end,matrixDays,snapshot]);

  const highReturn=returnRank(groups.skus,minUnits,minReturn);

  const highPromo=groups.channels.filter(r=>
    (ratio(r.discount+r.promo,r.gross)??-1)>=minPromo
  );

  function pick(name:string,key:GroupKey,source=report.current,period=range) {
    setDetail({name,rows:source.filter(r=>key(r)===name),period});
  }

  function table(
    name:string,list:Rank[],key?:GroupKey,
    cols?:string[],sort="net",note?:string
  ) {
    return <DataTable key={name} name={name} rows={list}
      range={range} compare={compare} comparable={report.valid}
      initialSort={sort} initialColumns={cols}
      note={note}
      onPick={key?n=>pick(n,key):undefined}/>;
  }

  const mStart=range.end.slice(0,7)+"-01";
  const mEnd=monthEnd(mStart);
  const mRange={start:mStart,end:range.end};

  const mtd=useMemo(()=>sum(inRange(base,{start:mStart,end:range.end})),[base,mStart,range.end]);
  const mCoverage=coverage(mRange,snapshot.covered);

  const mValid=mCoverage.covered===mCoverage.days;
  const pace=mValid?mtd.net/mCoverage.days:null;
  const remaining=daysBetween(range.end,mEnd)-1;
  const mProjection=pace===null?null:mtd.net+pace*remaining;

  const monthlyGoal=Number(monthTarget);
  const periodGoal=Number(target);

  const completeDays=useMemo(()=>dateList(range.start,range.end).filter(d=>snapshot.covered.has(d)),[range,snapshot]);

  const weekdayStats=useMemo(()=>groupTime(report.rows,completeDays,weekday).sort((a,b)=>b.average-a.average),[report.rows,completeDays]);

  const calendarStats=useMemo(()=>groupTime(report.rows,completeDays,calendarGroup).sort((a,b)=>b.average-a.average),[report.rows,completeDays]);

  const validHours=useMemo(()=>report.rows.filter(r=>r.hour!==unknown),[report.rows]);

  const unknownHours=report.current.length-validHours.length;

  const topMonth=useMemo(()=>buildTrend(report.rows,range,snapshot.covered,"monthly").filter(r=>r.covered===r.days&&r.first.endsWith("-01")&&r.last===monthEnd(r.first)),[report.rows,range,snapshot]);

  const recentMonth=topMonth[topMonth.length-1];
  const precedingMonth=topMonth[topMonth.length-2];

  const monthlyChange=recentMonth&&precedingMonth
    ?growth(recentMonth.net,precedingMonth.net,true):null;

  const decomposition=decline(a,b,report.valid);

  if(!segmentsReady){const failed=mappingStatus.startsWith("Validasi");return <div className="rounded-2xl border border-wms-teal/20 bg-white p-5 shadow-sm" role={failed?"alert":"status"}><h2 className="text-base font-bold">{failed?"Validasi segmen belum berhasil":"Menyiapkan Sales Intelligence"}</h2><p className="mt-2 text-sm text-slate-600">{failed?mappingStatus:"Histori sudah dibaca. Memvalidasi klasifikasi resmi V8 dan master produk."}</p>{!failed&&<><div className="mt-4 h-2 overflow-hidden rounded-full bg-wms-mint"><div className="h-full w-1/3 animate-pulse rounded-full bg-wms-teal"/></div><div className="mt-4 grid gap-2 sm:grid-cols-2"><div className="rounded-xl bg-slate-50 p-3 text-sm"><b>Master produk: {progress.masters}/3</b><p className="text-xs text-slate-500">Alias, varian dan produk</p></div><div className="rounded-xl bg-slate-50 p-3 text-sm"><b>Segmen V8: {progress.official?"selesai":"sedang diperiksa"}</b><p className="text-xs text-slate-500">Rekonsiliasi periode dan pembagian segmen</p></div></div><p className="mt-3 text-xs text-slate-500">Waktu tahap ini: {elapsed} detik. Tidak perlu klik Refresh Snapshot berulang.</p></>}<p className="mt-2 text-xs text-slate-500">Analisis ditampilkan hanya setelah validasi resmi lulus. Tidak ada perubahan database.</p></div>;}

  const segmentPanel=<Panel name="Komposisi segmen produk" note="Basis periode dan filter dimensi aktif, sebelum filter segmen. Tiga segmen saling terpisah; klik untuk menganalisis.">
    <div className="grid gap-2 sm:grid-cols-3">{segmentStats.map(v=><button key={v.name} aria-pressed={segment===v.name} onClick={()=>setSegment(v.name)} className={"rounded-2xl text-left "+(segment===v.name?"ring-2 ring-wms-teal":"")}><Kpi name={v.name} value={money(v.net)} detail={num(v.rows)+" baris · "+num(v.units)+" unit · "+num(v.skus)+" SKU sumber"} tone={v.name==="Fashion"?"teal":v.name==="Perlu Review"?"amber":"blue"}/></button>)}</div>
    <p className="mt-3 text-xs text-slate-600">Semua segmen: {money(sum(segmentScope).net)} · {num(segmentScope.length)} baris. <button className="text-wms-teal underline" onClick={()=>setSegment("")}>Lihat Semua Produk</button></p>
  </Panel>;
  return (
    <div className="min-w-0 space-y-5">

      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-900">
        <div>
          <b>Snapshot &amp; segmen resmi direkonsiliasi dengan V8</b>
          <p className="mt-1">
            {num(snapshot.readRows)} baris | {snapshot.batches} batch completed |
            {" "}Cutoff {latest}
          </p>
        </div>
        <span>{snapshot.verifiedAt}</span>
      </div>

      <div id="si-nav-anchor"/>
      <div id="si-sticky-nav" className="sticky top-0 z-30 min-w-0 rounded-xl border border-slate-200 bg-white p-2 shadow-md">

        <nav aria-label="Menu analisis penjualan"
          className="hidden gap-1 overflow-x-auto pb-1 md:flex">
          {modules.map(m=>(
            <button key={m.id}
              aria-current={tab===m.id?"page":undefined}
              className={"shrink-0 whitespace-nowrap rounded-lg px-2.5 py-2 text-xs font-semibold border "+(tab===m.id?selected:"border-slate-200 hover:bg-wms-cloud")}
              onClick={()=>go(m.id)}>
              {m.name}
            </button>
          ))}
        </nav>
        <div className="grid grid-cols-2 gap-1 md:hidden">
          <select aria-label="Menu analisis" className={field+" w-full font-semibold"} value={tab} onChange={e=>go(e.target.value)}>{modules.map(m=><option key={m.id} value={m.id}>{m.name}</option>)}</select>
          <select aria-label="Periode cepat" className={field+" w-full"} value={preset} onChange={e=>quick(e.target.value)}>{["7 Hari","30 Hari","90 Hari","180 Hari","365 Hari","MTD","YTD","WoW","MoM","QoQ","Custom"].map(p=><option key={p} value={p} disabled={p==="Custom"}>{p}</option>)}</select>
          <select aria-label="Channel cepat" className={field+" w-full"} value={channelFilter} onChange={e=>{setChannel(e.target.value);setAccount("");}}>{["",...options.channels].map(v=><option key={v} value={v}>{v||"Semua channel"}</option>)}</select>
          <button className={button+" text-xs"} onClick={()=>setAdvanced(true)}>Filter lanjutan</button>
          <select aria-label="Segmen produk cepat" className={field+" col-span-2 w-full font-semibold"} value={segment} onChange={e=>setSegment(e.target.value)}>{segmentOptions.map(v=><option key={v} value={v}>{v||"Semua Produk"}</option>)}</select>
        </div>
        <div className="hidden min-w-0 items-center gap-2 md:flex"><div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto py-1" aria-label="Periode cepat">
          {['7 Hari','30 Hari','90 Hari','180 Hari','365 Hari','MTD','YTD','WoW','MoM','QoQ'].map(p=><button key={p} onClick={()=>quick(p)} aria-pressed={preset===p} className={"shrink-0 rounded-lg border border-slate-200 px-2 py-1.5 text-xs font-semibold "+(preset===p?selected:"")}>{p}</button>)}
        </div><button className={button+" whitespace-nowrap text-xs"} onClick={()=>setAdvanced(v=>!v)} aria-expanded={advanced}>{advanced?"Tutup filter":"Filter lanjutan"}</button></div>
        <div className="hidden items-center gap-1 overflow-x-auto py-1 md:flex" aria-label="Channel cepat">
          {["",...options.channels].map((v,i)=><button key={v} aria-pressed={channelFilter===v} className="shrink-0 rounded-lg border px-2 py-1.5 text-xs font-semibold" style={{borderColor:channelColor(v,i),background:channelFilter===v?channelColor(v,i):"white",color:channelFilter===v?"white":channelColor(v,i)}} onClick={()=>{setChannel(v);setAccount("");}}>{v||"Semua channel"}</button>)}
        </div>
        <div className="hidden items-center gap-1 overflow-x-auto py-1 md:flex" aria-label="Segmen produk cepat">
          <span className="mr-1 shrink-0 text-xs font-semibold text-slate-500">Segmen</span>{segmentOptions.map(v=><button key={v} aria-pressed={segment===v} onClick={()=>setSegment(v)} className={"shrink-0 rounded-lg border px-2.5 py-1.5 text-xs font-semibold "+(segment===v?selected:"border-slate-200 hover:bg-wms-cloud")}>{v||"Semua Produk"}</button>)}
        </div>
        <div className="flex flex-wrap items-center gap-2 py-1 text-xs text-slate-600">
          <b>{range.start} — {range.end}</b><span>• {report.cv.covered}/{report.cv.days} hari</span><span className="hidden lg:inline">vs {compare.start} — {compare.end}</span>
          <span className="hidden truncate md:inline">{account||"Semua akun"} · {category||"Semua kategori"} · {segment||"Semua produk"}</span>
          <WmsSearchField className={field+" hidden md:block flex-1 max-w-[240px] py-1"} aria-label="Cari produk atau SKU" placeholder="Cari produk / SKU" value={search} onChange={e=>setSearch(e.target.value)} onClear={()=>{setSearch("");}}/>
          <button className="text-wms-teal underline" onClick={()=>{quick("YTD");setChannel("");setAccount("");setCategory("");setSegmentChoice(null);setAbcClass("");setMatrixClass("");setSearch("");}}><WmsActionIcon name="reset"/>Reset</button>
          {!report.valid&&<span className="text-amber-800">Pembanding belum lengkap</span>}
        </div>
        {rangeError&&<p role="alert" className="text-xs text-rose-700">{rangeError}</p>}
      {advanced&&<FilterDrawer onClose={()=>setAdvanced(false)}>

        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          <label className="text-xs">Dari
            <input type="date" className={field+" mt-1 block w-full"}
              value={draft.start}
              onChange={e=>setDraft(d=>({...d,start:e.target.value}))}/>
          </label>
          <label className="text-xs">Sampai
            <input type="date" className={field+" mt-1 block w-full"}
              value={draft.end}
              onChange={e=>setDraft(d=>({...d,end:e.target.value}))}/>
          </label>
          <button className={button+" self-end"}
            onClick={()=>{if(validRange(draft)&&draft.start>=snapshot.lower&&draft.end<=latest){applyRange(draft,"Custom");setAdvanced(false);jumpTo("si-nav-anchor");}else{applyRange(draft,"Custom");}}}>Apply Custom</button>
          <label className="text-xs">Periode pembanding
            <select className={field+" mt-1 block w-full"}
              value={compareMode}
              onChange={e=>setCompareMode(e.target.value)}>
              <option value="previous">Durasi sama sebelumnya</option>
              <option value="month">Bulan sebelumnya - tanggal sejajar</option>
              <option value="yoy">Tahun sebelumnya - tanggal sejajar</option>
              <option value="custom">Custom Comparison</option>
            </select>
          </label>
        </div>

        {compareMode==="custom"&&
          <div className="mt-3 flex flex-wrap gap-2">
            <input aria-label="Awal pembanding" type="date" className={field}
              value={customCompare.start}
              onChange={e=>setCustomCompare(p=>({...p,start:e.target.value}))}/>
            <input aria-label="Akhir pembanding" type="date" className={field}
              value={customCompare.end}
              onChange={e=>setCustomCompare(p=>({...p,end:e.target.value}))}/>
          </div>}

        <div className="mt-3 grid gap-2 sm:grid-cols-2">
          <select className={field} aria-label="Channel"
            value={channelFilter}
            onChange={e=>{setChannel(e.target.value);setAccount("");}}>
            <option value="">Semua Channel</option>
            {options.channels.map(v=><option key={v}>{v}</option>)}
          </select>
          <select className={field} aria-label="Akun"
            value={account} onChange={e=>setAccount(e.target.value)}>
            <option value="">Semua Akun</option>
            {options.accounts.map(v=><option key={v}>{v}</option>)}
          </select>
          <select className={field} aria-label="Kategori sumber"
            value={category} onChange={e=>setCategory(e.target.value)}>
            <option value="">Semua Kategori</option>
            {options.categories.map(v=><option key={v}>{v}</option>)}
          </select>
          <select className={field} aria-label="Segmen produk resmi V8"
            value={segment} onChange={e=>setSegment(e.target.value)}>
            <option value="">Semua Produk</option>
            {options.segments.map(v=><option key={v}>{v}</option>)}
          </select>
          <WmsSearchField className={field} placeholder="Cari produk / SKU"
            value={search} onChange={e=>setSearch(e.target.value)} onClear={()=>{setSearch("");}}/>
        </div>

        <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
          <p className="text-xs leading-5 text-slate-600">
            Aktual: {range.start} - {range.end}
            {" | Cakupan "}{report.cv.covered}/{report.cv.days}
            <br/>
            Pembanding: {compare.start} - {compare.end}
            {" | Cakupan "}{report.pc.covered}/{report.pc.days}
          </p>
          <button className={button} onClick={()=>{
            setChannel("");setAccount("");setCategory("");
            setSegmentChoice(null);setAbcClass("");setMatrixClass("");setSearch("");
          }}>Reset Filter Produk & Channel</button>
        </div>

        {rangeError&&<p className="mt-2 text-sm text-rose-700">{rangeError}</p>}

        {!report.valid&&
          <div className="mt-3"><Notice>
            Growth tidak ditampilkan bila salah satu periode belum tercakup.
            Hari tanpa histori bukan bukti omzet nol.
          </Notice></div>}

        <p className="mt-2 text-xs text-slate-500">
          Segmen menggunakan klasifikasi resmi V8. Perlu Review berarti belum terklasifikasi; bukan otomatis kesalahan mapping. Default tab Product &amp; SKU adalah Fashion bila belum memilih segmen.
        </p>
      </FilterDrawer>}

      <div className="min-w-0 border-t border-slate-100 pt-2">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-base font-bold">{activeModule.name}</h2>
          <span className="text-xs text-slate-500">
            {num(report.current.length)} baris dalam filter
          </span>
        </div>

        {activeModule.subs.length>1&&<select aria-label="Submenu analisis" className={field+" mt-1 w-full md:hidden"} value={activeSub} onChange={e=>go(tab,Number(e.target.value))}>{activeModule.subs.map((s,i)=><option key={s} value={i}>{s}</option>)}</select>}
        {activeModule.subs.length>1&&<div className="mt-1 hidden gap-1 overflow-x-auto pb-1 md:flex">
          {activeModule.subs.map((s,i)=>(
            <button key={s}
              aria-pressed={activeSub===i}
              className={"shrink-0 whitespace-nowrap rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-semibold "+(activeSub===i?selected:"")}
              onClick={()=>go(tab,i)}>{s}</button>
          ))}
        </div>}
      </div>

      </div>

      {tab==="overview"&&(
        <section className="space-y-4">
          {segmentPanel}
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <Kpi name="Penjualan Bersih" value={money(a.net)} tone="teal"
              detail={"Growth: "+pct(growth(a.net,b.net,report.valid))}/>
            <Kpi name="Penjualan Kotor" value={money(a.gross)} tone="blue"/>
            <Kpi name="Unit Terjual" value={num(a.units)}/>
            <Kpi name="Laju Penjualan"
              value={report.cv.covered===report.cv.days
                ?df.format(a.units/report.cv.days)+" pcs/hari":"N/A"}/>
            <Kpi name="Bersih / Kotor" value={pct(ratio(a.net,a.gross))} tone="teal"/>
            <Kpi name="Penjualan Bersih / Unit" value={unitValue(a)} tone="blue"/>
            <Kpi name="Persentase Retur" value={pct(ratio(a.returned,a.units))} tone="rose"/>
            <Kpi name="Unit Retur" value={num(a.returned)} tone="rose"/>
            <Kpi name="Diskon" value={money(a.discount)} tone="amber"/>
            <Kpi name="Promosi" value={money(a.promo)}/>
            <Kpi name="Dana Dikembalikan" value={money(a.refund)} tone="rose"/>
            <Kpi name="Unit Setelah Retur" value={num(a.units-a.returned)}/>
          </div>

          <div className="grid min-w-0 gap-4 xl:grid-cols-2">
            <Panel name="Rincian Penjualan Kotor ke Bersih">
              <Waterfall a={a}/>
            </Panel>
            <Panel name="Kontribusi Kanal"
              note="Klik channel untuk melihat detail. Basis donut: net sales positif.">
              <Donut rows={groups.channels}
                onPick={n=>pick(n,keyChannel)}/>
            </Panel>
          </div>

          <Panel name="Penjualan Bulanan">
            <TrendChart rows={buildTrend(
              report.current,range,snapshot.covered,"monthly"
            )} onPick={r=>setDetail({
              name:r.name,
              period:{start:r.first,end:r.last},rows:inRange(report.current,{start:r.first,end:r.last})
            })}/>
          </Panel>

          <Panel name="Ringkasan Temuan">
            <div className="grid gap-3 md:grid-cols-3">
              <Kpi name="Channel terbesar"
                value={groups.channels[0]?.name??"-"}
                detail={money(groups.channels[0]?.net??0)}/>
              <Kpi name="Master / judul terbesar"
                value={displayName(groups.masters[0]?.name??"-")}
                detail={money(groups.masters[0]?.net??0)} tone="teal"/>
              <Kpi name="Growth bulan penuh terakhir"
                value={pct(monthlyChange)}
                detail={recentMonth&&precedingMonth
                  ?recentMonth.name+" vs "+precedingMonth.name:"Pembanding tidak lengkap"}
                tone={monthlyChange!==null&&monthlyChange<0?"rose":"blue"}/>
            </div>
          </Panel>
        </section>
      )}

      {tab==="trend"&&activeSub===0&&(
        <section className="space-y-4">
          <Panel name="Interactive Sales Trend">
            <div className="mb-3 flex flex-wrap gap-2">
              <select className={field} value={trendMode}
                onChange={e=>setTrendMode(e.target.value)}>
                <option value="daily">Harian</option>
                <option value="weekly">Mingguan</option>
                <option value="monthly">Bulanan</option>
                <option value="quarterly">Kuartalan</option>
              </select>
              <select className={field} value={trendMetric}
                onChange={e=>setTrendMetric(e.target.value as typeof trendMetric)}>
                <option value="net">Penjualan Bersih</option>
                <option value="units">Unit</option>
                <option value="refund">Dana Dikembalikan</option>
                <option value="returned">Retur</option>
              </select>
            </div>
            <TrendChart rows={trend} metric={trendMetric}
              onPick={r=>setDetail({
                name:r.name,
                period:{start:r.first,end:r.last},rows:inRange(report.current,{start:r.first,end:r.last})
              })}/>
          </Panel>

          <Panel name="Trend Detail" note="MoM hanya untuk dua bulan penuh yang tercakup.">
            <div className="max-h-[650px] overflow-auto">
              <table className="w-full min-w-[760px] text-left text-xs">
                <thead className="sticky top-0 bg-wms-cloud">
                  <tr>{["Periode","Cakupan","Net","Unit","Refund","MoM","Status"]
                    .map(x=><th key={x} className="p-3">{x}</th>)}</tr>
                </thead>
                <tbody>
                  {trend.map((r,i)=>{
                    const p=trend[i-1];
                    const full=(x:Trend)=>x.covered===x.days&&
                      x.first.endsWith("-01")&&x.last===monthEnd(x.first);

                    const mom=trendMode==="monthly"&&p&&full(p)&&full(r)
                      ?growth(r.net,p.net,true):null;

                    return (
                      <tr key={r.name} className="border-b">
                        <td className="p-3">{r.name}</td>
                        <td className="p-3">{r.covered}/{r.days}</td>
                        <td className="p-3">{r.covered?money(r.net):"N/A"}</td>
                        <td className="p-3">{r.covered?num(r.units):"N/A"}</td>
                        <td className="p-3">{r.covered?money(r.refund):"N/A"}</td>
                        <td className="p-3">{pct(mom)}</td>
                        <td className="p-3">{
                          r.covered<r.days?"Cakupan data belum lengkap":
                          trendMode==="monthly"&&!full(r)?"Bulan parsial":"Tercakup"
                        }</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <button className={button+" mt-3"}
              onClick={()=>saveCsv("Trend",[
                ["Period","First","Last","Coverage","Days","Net","Units","Refund"],
                ...trend.map(r=>[
                  r.name,r.first,r.last,r.covered,r.days,
                  r.covered?r.net:null,r.covered?r.units:null,
                  r.covered?r.refund:null
                ])
              ])}>Download Trend CSV</button>
            <button className={button+" mt-3 ml-2"}
              onClick={()=>saveExcel("Trend",[
                ["Period","First","Last","Coverage","Days","Net","Units","Refund"],
                ...trend.map(r=>[
                  r.name,r.first,r.last,r.covered,r.days,
                  r.covered?r.net:null,r.covered?r.units:null,
                  r.covered?r.refund:null
                ])
              ])}>Download Trend Excel</button>
          </Panel>
        </section>
      )}

      {tab==="trend"&&activeSub===1&&(
        <section className="space-y-4">
          {!report.valid?<Notice>
            Pilih periode pembanding yang telah tercakup.
            Gunakan WoW, MoM, QoQ atau custom.
          </Notice>:<>
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
              <Kpi name="Net Aktual" value={money(a.net)} tone="teal"/>
              <Kpi name="Net Pembanding" value={money(b.net)}/>
              <Kpi name="Perubahan Net" value={money(a.net-b.net)}
                tone={a.net<b.net?"rose":"teal"}/>
              <Kpi name="Growth" value={pct(growth(a.net,b.net,true))}/>
              <Kpi name="Aktual per hari" value={money(a.net/report.cv.days)}/>
              <Kpi name="Pembanding per hari" value={money(b.net/report.pc.days)}/>
              <Kpi name="Perubahan unit" value={num(a.units-b.units)}/>
              <Kpi name="Net per unit" value={unitValue(a)}
                detail={"Sebelumnya: "+unitValue(b)}/>
            </div>
            {table("Channel Comparison",groups.channels,keyChannel,
              ["Net","Previous","Delta","Growth","Unit"])}
          </>}
        </section>
      )}

      {tab==="trend"&&activeSub===2&&(
        <section className="space-y-4">
          {!report.valid?<Notice>
            Decline Analyzer memerlukan dua periode dengan histori lengkap.
          </Notice>:<>
            <div className="grid gap-3 md:grid-cols-3">
              <Kpi name="Perubahan Total Net" value={money(a.net-b.net)}
                tone={a.net<b.net?"rose":"teal"}/>
              <Kpi name="Kontribusi perubahan volume"
                value={decomposition?money(decomposition.volume):"N/A"}/>
              <Kpi name="Kontribusi net per unit / mix"
                value={decomposition?money(decomposition.value):"N/A"}/>
            </div>

            <Notice>
              Dekomposisi bersifat matematis, bukan bukti penyebab.
              Perubahan net per unit mencakup harga, promosi, refund dan product mix.
              Bandingkan durasi yang sama untuk mengurangi efek jumlah hari.
            </Notice>

            <Panel name="Perubahan rata-rata harian" note="Normalisasi jumlah hari; bukan bukti penyebab."><div className="grid gap-2 md:grid-cols-3"><Kpi name="Aktual / hari" value={money(a.net/report.cv.days)}/><Kpi name="Pembanding / hari" value={money(b.net/report.pc.days)}/><Kpi name="Growth harian" value={pct(growth(a.net/report.cv.days,b.net/report.pc.days,true))}/></div></Panel>
            <Panel name="Kontribusi perubahan channel">{[...groups.channels].sort((x,y)=>(x.net-x.prior)-(y.net-y.prior)).map(r=>{const d=r.net-r.prior;const max=Math.max(1,...groups.channels.map(x=>Math.abs(x.net-x.prior)));return <div key={r.name} className="mb-3"><div className="flex justify-between text-sm"><b>{r.name}</b><b className={d<0?"text-rose-700":"text-emerald-700"}>{money(d)}</b></div><div className="relative h-3 rounded bg-slate-100"><div className="absolute h-3 rounded" style={{left:(d<0?50-Math.abs(d)/max*50:50)+"%",width:Math.abs(d)/max*50+"%",background:d<0?"#e11d48":"#059669"}}/></div></div>})}</Panel>
            {table("Channel Contribution to Change",groups.channels,keyChannel,
              ["Net","Previous","Delta","Growth"],"decline")}
            {table("Product Contribution to Change",groups.masters,keyMaster,
              ["Net","Previous","Delta","Growth"],"decline")}
            {table("SKU Contribution to Change",groups.skus,keySku,
              ["Net","Previous","Delta","Growth"],"decline")}
          </>}
        </section>
      )}

      {tab==="channel"&&activeSub===0&&(
        <section className="space-y-4">
          <div className="grid gap-3 md:grid-cols-3">
            <Kpi name="Channel aktif"
              value={num(groups.channels.filter(r=>r.rows>0).length)}/>
            <Kpi name="Top Channel" value={groups.channels[0]?.name??"-"}/>
            <Kpi name="Top Channel Net Share"
              value={pct(groups.channels[0]?.share??null)}/>
          </div>
          <Panel name="Channel Net Contribution">
            <Donut rows={groups.channels}
              onPick={n=>pick(n,keyChannel)}/>
          </Panel>
          <Panel name="Channel Return Contribution">
            <Donut rows={groups.channels} value="returned"
              onPick={n=>pick(n,keyChannel)}/>
          </Panel>
        </section>
      )}

      {tab==="channel"&&activeSub===1&&(
        <section className="space-y-4">
          {table("Channel Performance",groups.channels,keyChannel,
            ["Gross","Net","Unit","Refund","Return %","Promo %","Net / Unit","Growth","Share"])}
          <Panel name="Monthly Channel Drilldown"
            note="Pilih nama channel untuk membuka tren bulanan dan produk terkait.">
            <BarList rows={groups.channels} onPick={n=>pick(n,keyChannel)}/>
          </Panel>
        </section>
      )}

      {tab==="channel"&&activeSub===2&&
        table("Account Performance",groups.accounts,keyAccount,
          ["Net","Unit","Return %","Promo %","Net / Unit","Growth","Share"])}

      {tab==="channel"&&activeSub===3&&(
        <section className="space-y-4">
          {table("Identified iSeller Users",
            groups.users.filter(r=>!r.name.endsWith(" | "+unknown)),
            keyUser,["Net","Unit","Retur","Return %","Growth"],
            "net","Akun pengguna bukan bukti kontribusi individual.")}
          {table("Unassigned / Unknown Users",
            groups.users.filter(r=>r.name.endsWith(" | "+unknown)),
            keyUser,["Net","Unit","Retur","Share"])}
        </section>
      )}

      {tab==="product"&&activeSub===0&&(
        <section className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <Kpi name="SKU sumber unik" value={num(new Set(
              report.current.map(r=>r.sku)
            ).size)}/>
            <Kpi name="SKU analitik unik" value={num(groups.skus.filter(r=>r.rows>0).length)}/>
            <Kpi name="SKU kelas A" value={num(
              abcData.rows.filter(r=>r.matrix==="A").length
            )} tone="teal"/>
            <Kpi name="SKU prioritas retur" value={num(highReturn.length)} tone="rose"/>
          </div>
          <div className="grid gap-4 xl:grid-cols-2">
            <Panel name="Best Selling Products">
              <BarList rows={groups.masters}
                onPick={n=>pick(n,keyMaster)}/>
            </Panel>
            <Panel name="Best Selling SKU by Units">
              <BarList rows={groups.skus} value="units"
                onPick={n=>pick(n,keySku)}/>
            </Panel>
          </div>
          <Notice>{mappingStatus}</Notice>
        </section>
      )}

      {tab==="product"&&activeSub===1&&
        table("Master Product Performance",groups.masters,keyMaster,
          ["Net","Unit","Refund","Return %","Net / Unit","Growth","Share"],
          "net","Verified alias atau exact master SKU unik. Produk tanpa hubungan tetap berlabel Sumber.")}

      {tab==="product"&&activeSub===2&&(
        <section className="space-y-4">
          {table("Analytical SKU Performance",groups.skus,keySku,
            ["Net","Unit","Retur","Return %","Growth","Share"])}
          {table("Original iSeller SKU",groups.sourceSkus,keySourceSku,
            ["Net","Unit","Retur","Return %","Share"])}
        </section>
      )}

      {tab==="product"&&activeSub===3&&(
        <section className="space-y-4">
          {table("Normalized Variant Performance",groups.variants,keyVariant,
            ["Net","Unit","Retur","Return %","Share"],"net",
            "Normalisasi kapitalisasi, whitespace, dan spasi koma; tidak menghapus perbedaan ukuran atau material.")}
          {table("Master Color Performance",ranked(r=>r.color),
            r=>r.color,["Net","Unit","Return %","Share"])}
          {table("Master Size Performance",ranked(r=>r.size),
            r=>r.size,["Net","Unit","Return %","Share"])}
        </section>
      )}

      {tab==="product"&&activeSub===4&&(
        <section className="space-y-4">
          <div className="grid gap-3 xl:grid-cols-2"><Panel name="Category Contribution"><Donut rows={groups.categories} onPick={n=>pick(n,keyCategory)}/></Panel><Panel name="Top Kategori"><BarList rows={groups.categories} limit={6} onPick={n=>pick(n,keyCategory)}/></Panel></div>
          {table("Product Type Performance",groups.categories,keyCategory,
            ["Gross","Net","Unit","Return %","Promo %","Share"])}
        </section>
      )}

      {tab==="product"&&activeSub===5&&(
        <section className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            {["A","B","C","Review"].map(c=>{
              const list=abcData.rows.filter(r=>r.matrix===c);
              const net=list.reduce((a,r)=>a+r.net,0);
              return <button key={c} aria-pressed={abcClass===c} className={"rounded-2xl text-left "+(abcClass===c?"ring-2 ring-wms-teal":"")} onClick={()=>{setAbcClass(old=>old===c?"":c);jumpTo("si-abc-table");}}><Kpi name={"ABC "+c} value={num(list.length)+" SKU"} detail={money(net)+(c!=="Review"?" · "+pct(ratio(net,abcData.total)):"")} tone={c==="A"?"teal":c==="Review"?"rose":"violet"}/></button>;
            })}
          </div>

          <Panel name="Cumulative Pareto"
            note="Basis: SKU dengan net sales positif. SKU yang melewati ambang tetap masuk kelas sebelumnya.">
            <svg viewBox="0 0 620 260" className="mx-auto max-h-[240px] w-full" role="img"
              aria-label="Cumulative Pareto">
              {[0,50,80,95,100].map(v=>(
                <g key={v}>
                  <line x1="45" x2="600"
                    y1={225-v*2} y2={225-v*2}
                    stroke={v===80?"#ca8a04":"#e2e8f0"}/>
                  <text x="38" y={229-v*2}
                    textAnchor="end" fontSize="11">{v}%</text>
                </g>
              ))}
              <polyline fill="none" stroke="#2a736f" strokeWidth="3"
                points={[
                  "45,225",
                  ...abcData.rows.filter(r=>r.cumulative!==null)
                    .map((r,i,arr)=>
                      `${45+(i+1)*555/arr.length},${225-(r.cumulative??0)*2}`
                    )
                ].join(" ")}/>
            </svg>
          </Panel>

          <div id="si-abc-table"><DataTable name="ABC SKU Classification" rows={abcData.rows} externalClass={abcClass} onClassChange={setAbcClass} range={range} compare={compare} comparable={report.valid} initialColumns={["Net","Unit","Return %","Share","Class"]} onPick={n=>pick(n,keySku)}/></div>
        </section>
      )}

      {tab==="product"&&activeSub===6&&(
        <section className="space-y-4">
          <Panel name="Product Strategy Center" note="Pilih kuadran untuk melihat SKU dan tindakan evaluasi.">
            <div className="flex flex-wrap gap-2">
              {[7,30,90].map(n=>(
                <button key={n}
                  className={button+" "+(n===matrixDays?selected:"")}
                  onClick={()=>setMatrixDays(n)}>{n} vs {n} hari</button>
              ))}
            </div>
            <p className="mt-3 text-xs text-slate-500">
              {matrixData.r.start} - {matrixData.r.end}
              {" vs "}{matrixData.p.start} - {matrixData.p.end}
            </p>

            {!matrixData.valid?<Notice>Pembanding belum lengkap.</Notice>:<>
              <div className="mt-4 grid gap-3 sm:grid-cols-2">
                {["Rising Star","Star Product","Low Performer","Cash Cow"].map(c=>(
                  <button key={c} aria-pressed={matrixClass===c} className={"rounded-2xl text-left "+(matrixClass===c?"ring-2 ring-wms-teal":"")} onClick={()=>{setMatrixClass(v=>v===c?"":c);jumpTo("si-matrix-table");}}><Kpi name={c} value={num(matrixData.list.filter(r=>r.matrix===c).length)+" SKU"} detail={c==="Star Product"?"Omzet tinggi, growth positif · pertahankan":c==="Rising Star"?"Omzet rendah, growth positif · evaluasi potensi":c==="Cash Cow"?"Omzet tinggi, growth nonpositif · jaga omzet":"Omzet rendah, growth nonpositif · cek stok dan demand"} tone={c==="Star Product"?"teal":c==="Low Performer"?"rose":"violet"}/></button>
                ))}
              </div>

              <p className="mt-3 text-xs text-slate-500">
                Matrix memakai periode independen di atas; peringatan pembanding global tidak mengubah periode ini. Matrix menggunakan median omzet positif dan growth.
                Istilah Cash Cow di sini bukan penilaian laba atau arus kas.
                SKU tanpa baseline tidak masuk kuadran.
              </p>

              <p className="mt-2 text-sm">Di luar kuadran: {num(matrixData.list.filter(r=>!["Star Product","Rising Star","Cash Cow","Low Performer"].includes(r.matrix??"")).length)} SKU. <button className="text-wms-teal underline" onClick={()=>setMatrixClass("")}>Semua SKU</button></p>
              <details className="mt-3"><summary className="cursor-pointer text-sm font-semibold">Grafik scatter lanjutan</summary>
              <StrategyScatter rows={matrixData.list} active={matrixClass} onPick={n=>pick(n,keySku,inRange(base,matrixData.r),matrixData.r)}/>
              </details>
            </>}
          </Panel>

          <div id="si-matrix-table"><DataTable name="Independent SKU Growth" rows={matrixData.list} externalClass={matrixClass} onClassChange={setMatrixClass}
            range={matrixData.r} compare={matrixData.p}
            comparable={matrixData.valid}
            initialColumns={["Net","Previous","Growth","Class"]}
            onPick={n=>pick(n,keySku,inRange(base,matrixData.r),matrixData.r)}/></div>
        </section>
      )}

      {tab==="pricing"&&activeSub===0&&(
        <section className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <Kpi name="Gross per Sold Unit"
              value={a.units?money(a.gross/a.units):"N/A"}/>
            <Kpi name="Net per Sold Unit" value={unitValue(a)} tone="teal"/>
            <Kpi name="Discount / Gross" value={pct(ratio(a.discount,a.gross))} tone="amber"/>
            <Kpi name="Promotion / Gross" value={pct(ratio(a.promo,a.gross))}/>
          </div>
          <div className="grid gap-3 xl:grid-cols-2"><Panel name="Price to Net Breakdown"><Waterfall a={a}/></Panel><Panel name="Rata-rata per unit terjual" note="Komponen laporan; bukan laba atau harga bayar pembeli.">{[["Gross",a.gross],["Diskon",a.discount],["Promosi",a.promo],["Refund",a.refund],["Net",a.net]].map(([n,v])=><div key={String(n)} className="flex justify-between border-b py-2 text-sm"><span>{n}</span><b>{a.units>0?money(Number(v)/a.units):"N/A"}</b></div>)}</Panel></div>
          <Notice>
            Harga sumber, gross per unit, dan net per unit bukan harga yang sama.
            Nilai promosi belum dapat dianggap seluruhnya biaya seller.
          </Notice>
        </section>
      )}

      {tab==="pricing"&&activeSub===1&&(
        <section className="space-y-4">
          <Panel name="Price Distribution"
            note="Berdasarkan unit price sumber iSeller, bukan harga pembayaran efektif.">
            <select className={field} value={priceStep}
              onChange={e=>setPriceStep(Number(e.target.value))}>
              {[50000,100000,200000,250000].map(n=>
                <option key={n} value={n}>Interval {money(n)}</option>
              )}
            </select>
            <select aria-label="Metrik harga" className={field+" ml-2"} value={hourMetric} onChange={e=>setHourMetric(e.target.value as typeof hourMetric)}><option value="net">Penjualan Bersih</option><option value="units">Unit</option><option value="returned">Retur</option><option value="refund">Dana Dikembalikan</option></select>
            <div className="mt-4">
              <OrderedBars rows={ranked(r=>band(r.price,priceStep)).filter(r=>r.rows>0).sort((a,b)=>(Number(a.name.match(/^Rp(\d+) -/)?.[1]??(a.name.startsWith("Rp1 juta")?1000:1000000)))-(Number(b.name.match(/^Rp(\d+) -/)?.[1]??(b.name.startsWith("Rp1 juta")?1000:1000000))))} metric={hourMetric} onPick={n=>pick(n,r=>band(r.price,priceStep))}/>
            </div>
          </Panel>
          {table("Price Band Performance",ranked(r=>band(r.price,priceStep)),
            r=>band(r.price,priceStep),
            ["Gross","Net","Unit","Net / Unit","Return %","Promo %","Share"])}
        </section>
      )}

      {tab==="pricing"&&activeSub===2&&(
        <section className="space-y-4">
          <Panel name="Batas Risiko Promo">
            <label className="text-sm">
              Ambang discount + promotion: {minPromo}%
              <input type="range" min="0" max="100" step="5"
                className="mt-3 block w-full"
                value={minPromo}
                onChange={e=>setMinPromo(Number(e.target.value))}/>
            </label>
          </Panel>
          <Panel name="Promotion Exposure" note="Diskon + promosi / gross; belum tentu seluruhnya biaya seller.">{[...highPromo].sort((x,y)=>(ratio(y.discount+y.promo,y.gross)??0)-(ratio(x.discount+x.promo,x.gross)??0)).map(r=><div key={r.name} className="mb-3"><div className="flex justify-between text-sm"><b>{r.name}</b><b>{pct(ratio(r.discount+r.promo,r.gross))}</b></div><div className="h-2 rounded bg-slate-100"><div className="h-2 rounded bg-amber-500" style={{width:Math.min(100,Math.max(0,ratio(r.discount+r.promo,r.gross)??0))+"%"}}/></div></div>)}</Panel>
          {table("High Promotion Channels",highPromo,keyChannel,
            ["Gross","Net","Diskon","Promosi","Promo %","Refund"],"promo")}
          {table("Promotion by Master Product",groups.masters,keyMaster,
            ["Gross","Net","Diskon","Promosi","Promo %"],"promo")}
        </section>
      )}

      {tab==="pricing"&&activeSub===3&&(
        <Panel name="Price & Promotion Scenario"
          note="Simulasi sensitivitas; unit dan refund diasumsikan tetap. Bukan prediksi perubahan permintaan.">
          <div className="grid gap-4 md:grid-cols-2">
            <label className="text-sm">Perubahan gross: {grossChange}%
              <input type="range" min="-30" max="30" value={grossChange}
                className="mt-3 block w-full"
                onChange={e=>setGrossChange(Number(e.target.value))}/>
            </label>
            <label className="text-sm">Perubahan nominal diskon + promo: {promoChange}%
              <input type="range" min="-50" max="50" value={promoChange}
                className="mt-3 block w-full"
                onChange={e=>setPromoChange(Number(e.target.value))}/>
            </label>
          </div>

          <div className="mt-4 grid gap-3 md:grid-cols-3">
            <Kpi name="Net aktual" value={money(a.net)}/>
            <Kpi name="Net simulasi" value={money(
              a.net+a.gross*grossChange/100-
              (a.discount+a.promo)*promoChange/100
            )} tone="teal"/>
            <Kpi name="Perubahan Net" value={money(
              a.gross*grossChange/100-
              (a.discount+a.promo)*promoChange/100
            )} detail={pct(ratio(a.gross*grossChange/100-(a.discount+a.promo)*promoChange/100,a.net))}/>
          </div><button className={button+" mt-3"} onClick={()=>{setGrossChange(0);setPromoChange(0);}}>Reset simulasi</button>
        </Panel>
      )}

      {tab==="returns"&&activeSub===0&&(
        <section className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <Kpi name="Unit Retur" value={num(a.returned)} tone="rose"/>
            <Kpi name="Persentase Retur" value={pct(ratio(a.returned,a.units))} tone="rose"/>
            <Kpi name="Nilai Refund" value={money(a.refund)} tone="rose"/>
            <Kpi name="Refund / Gross" value={pct(ratio(a.refund,a.gross))} tone="amber"/>
          </div>

          <Panel name="Return Rate per Channel" note="Rasio periode laporan, bukan cohort order.">{[...groups.channels].filter(r=>r.units>0).sort((x,y)=>(ratio(y.returned,y.units)??0)-(ratio(x.returned,x.units)??0)).map(r=><button key={r.name} className="mb-2 block w-full rounded-lg p-2 text-left hover:bg-wms-cloud" onClick={()=>pick(r.name,keyChannel)}><div className="flex justify-between text-sm"><b>{r.name}</b><b>{pct(ratio(r.returned,r.units))}</b></div><div className="mt-1 h-2 rounded bg-slate-100"><div className="h-2 rounded bg-rose-500" style={{width:Math.min(100,Math.max(0,ratio(r.returned,r.units)??0))+"%"}}/></div><p className="text-xs text-slate-500">Dana Dikembalikan {money(r.refund)}</p></button>)}</Panel>
          <Panel name="Return Contribution">
            <Donut rows={groups.channels} value="returned"
              onPick={n=>pick(n,keyChannel)}/>
          </Panel>
          <Panel name="Refund Reduction Simulator" note="Simulasi nominal refund pada filter aktif, bukan proyeksi laba."><label className="text-sm">Pengurangan {refundReduction}% <input type="range" min="0" max="50" step="5" className="block w-full" value={refundReduction} onChange={e=>setRefundReduction(Number(e.target.value))}/></label><div className="mt-3 grid gap-2 sm:grid-cols-2"><Kpi name="Potensi pengurangan" value={money(a.refund*refundReduction/100)} tone="teal"/><Kpi name="Sisa refund" value={money(a.refund*(1-refundReduction/100))}/></div></Panel>
          <Panel name="Top Refund Impact">
            <BarList rows={groups.skus} value="refund"
              onPick={n=>pick(n,keySku)}/>
          </Panel>
        </section>
      )}

      {tab==="returns"&&activeSub===1&&(
        <Panel name="Return Rate Trend">
          <TrendChart rows={buildTrend(
            report.current,range,snapshot.covered,"monthly"
          )} metric="rate"/>
        </Panel>
      )}

      {tab==="returns"&&activeSub===2&&(
        <section className="space-y-4">
          <Panel name="Return Review Filters">
            <div className="grid gap-3 md:grid-cols-2">
              <label className="text-sm">Minimal unit terjual: {minUnits}
                <input type="range" min="1" max="200"
                  value={minUnits} className="mt-2 block w-full"
                  onChange={e=>setMinUnits(Number(e.target.value))}/>
              </label>
              <label className="text-sm">Minimal return rate: {minReturn}%
                <input type="range" min="0" max="100"
                  value={minReturn} className="mt-2 block w-full"
                  onChange={e=>setMinReturn(Number(e.target.value))}/>
              </label>
            </div>
            <div className="mt-2 flex flex-wrap gap-2"><label className="text-xs">Min. unit <input type="number" min="1" max="200" className={field+" w-24"} value={minUnits} onChange={e=>setMinUnits(Math.max(1,Math.min(200,Number(e.target.value)||1)))}/></label><label className="text-xs">Min. retur (%) <input type="number" min="0" max="100" className={field+" w-24"} value={minReturn} onChange={e=>setMinReturn(Math.max(0,Math.min(100,Number(e.target.value)||0)))}/></label></div>
            <p className="mt-3 text-sm">{num(highReturn.length)} SKU memenuhi filter.</p>
          </Panel>
          {table("High Return SKU",highReturn,keySku,
            ["Net","Unit","Retur","Return %","Refund"],"refund",
            "Default ranking dampak refund. Retur periode laporan bukan cohort order asal.")}
          {table("Return by Master Product",groups.masters,keyMaster,
            ["Unit","Retur","Return %","Refund"],"returned")}
        </section>
      )}

      {tab==="returns"&&activeSub===3&&(
        <section className="space-y-4">
          {table("Return by Channel",groups.channels,keyChannel,
            ["Net","Unit","Retur","Return %","Refund"],"refund")}
          {table("Return by Account",groups.accounts,keyAccount,
            ["Unit","Retur","Return %","Refund"],"refund")}
          {table("Return by Category",groups.categories,keyCategory,
            ["Unit","Retur","Return %","Refund"],"refund")}
        </section>
      )}

      {tab==="time"&&activeSub===0&&(
        <Panel name="Day & Hour Sales Heatmap"
          note="Rata-rata net sales per kemunculan hari yang tercakup. Zona waktu jam sumber belum diverifikasi terpisah.">

          <p className="mb-3 text-xs text-slate-500">
            Jam valid: {num(validHours.length)} / {num(report.current.length)}
            {" | "}{pct(ratio(validHours.length,report.current.length))}
          </p>

          {!validHours.length?<Notice>
            Tidak ada format jam yang dapat dipastikan. Heatmap diblokir.
            Buka Opportunity - Data Quality untuk melihat format sumber.
          </Notice>:(()=>{

            const names=["Senin","Selasa","Rabu","Kamis","Jumat","Sabtu","Minggu"];
            const hours=Array.from({length:24},(_,i)=>String(i).padStart(2,"0")+":00");

            const map=new Map<string,number>();

            for(const r of validHours) {
              const k=weekday(r.date)+"|"+r.hour;
              map.set(k,(map.get(k)??0)+r.net);
            }

            const counts=new Map(weekdayStats.map(r=>[r.name,r.days]));

            const v=(day:string,h:string)=>
              (map.get(day+"|"+h)??0)/Math.max(1,counts.get(day)??0);

            const max=Math.max(1,...names.flatMap(
              d=>hours.map(h=>Math.abs(v(d,h)))
            ));

            const slots=names.filter(d=>(counts.get(d)??0)>0).flatMap(d=>hours.map(h=>({d,h,value:v(d,h)})));
            const top=[...slots].sort((a,b)=>b.value-a.value).slice(0,5);
            return (
              <div className="space-y-4">
                <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-5">{top.map((r,i)=><button key={r.d+r.h} className="rounded-xl border border-indigo-100 bg-indigo-50 p-3 text-left" onClick={()=>setDetail({name:r.d+" "+r.h,rows:validHours.filter(x=>weekday(x.date)===r.d&&x.hour===r.h)})}><p className="text-xs">#{i+1} · {r.d} {r.h}</p><b>{money(r.value)}</b><p className="text-xs text-slate-500">rata-rata per hari</p></button>)}</div>
                <div className="flex flex-wrap items-center gap-2 text-xs"><span>Rendah</span>{[0,.25,.5,.75,1].map(f=><span key={f} className="flex items-center gap-1"><i className="inline-block h-4 w-4 rounded" style={{background:"#2a736f",opacity:.08+.92*f}}/>{money(max*f)}</span>)}<span className="text-rose-700">Merah = net negatif</span></div>
                <div className="w-full overflow-x-auto"><div className="min-w-[870px]">
                  <div className="flex gap-1">
                    <div className="w-20 shrink-0"/>
                    {hours.map(h=><div key={h}
                      className="flex-1 text-center text-[9px]">{h.slice(0,2)}</div>)}
                  </div>
                  {names.map(d=>(
                    <div key={d} className="mt-1 flex gap-1">
                      <div className="w-20 shrink-0 text-xs">{d}</div>
                      {hours.map(h=>(
                        <button key={h}
                          className="h-8 flex-1 rounded-md border border-white focus:ring-2 focus:ring-wms-teal" disabled={!(counts.get(d)??0)}
                          style={{
                            background:!(counts.get(d)??0)?"#94a3b8":v(d,h)<0?"#e11d48":"#2a736f",
                            opacity:.08+.92*Math.abs(v(d,h))/max
                          }}
                          title={d+" "+h+" "+money(v(d,h))}
                          aria-label={d+" "+h+" "+money(v(d,h))}
                          onClick={()=>setDetail({
                            name:d+" "+h,
                            rows:validHours.filter(r=>
                              weekday(r.date)===d&&r.hour===h
                            )
                          })}/>
                      ))}
                    </div>
                  ))}
                </div></div>
                <p className="text-xs text-slate-500">Klik slot atau ranking untuk detail. Hari tanpa cakupan tidak memiliki rata-rata yang valid.</p>
              </div>
            );

          })()}

          {unknownHours>0&&
            <div className="mt-3"><Notice>
              {num(unknownHours)} baris jam tidak diketahui tidak masuk heatmap.
              Sel kosong menunjukkan tidak ada nilai jam valid yang tercatat,
              bukan jaminan tidak ada penjualan.
            </Notice></div>}
        </Panel>
      )}

      {tab==="time"&&activeSub===1&&(
        <Panel name="Average Sales by Weekday">
          {(()=>{const weekend=weekdayStats.filter(r=>r.name==="Sabtu"||r.name==="Minggu");const workday=weekdayStats.filter(r=>r.name!=="Sabtu"&&r.name!=="Minggu");const avg=(list:typeof weekdayStats)=>{const days=list.reduce((x,r)=>x+r.days,0);return days?list.reduce((x,r)=>x+r.net,0)/days:null};const w=avg(weekend),d=avg(workday);return <div className="mb-4 grid gap-2 md:grid-cols-3"><Kpi name="Weekend / hari" value={w===null?"N/A":money(w)} tone="teal"/><Kpi name="Weekday / hari" value={d===null?"N/A":money(d)}/><Kpi name="Weekend vs weekday" value={w!==null&&d!==null?pct(growth(w,d,true)):"N/A"}/></div>})()}
          <div className="space-y-3">
            {weekdayStats.map(r=>(
              <button key={r.name}
                className="block w-full rounded-xl bg-slate-50 p-3 text-left"
                onClick={()=>setDetail({
                  name:r.name,
                  rows:report.current.filter(x=>weekday(x.date)===r.name)
                })}>
                <div className="flex flex-wrap justify-between gap-2 text-sm">
                  <b>{r.name}</b>
                  <b>{money(r.average)}/hari</b>
                </div>
                <div className="mt-2 h-3 rounded-full bg-slate-200">
                  <div className="h-3 rounded-full bg-wms-teal"
                    style={{width:Math.abs(r.average)/
                      Math.max(1,...weekdayStats.map(x=>Math.abs(x.average)))*100+"%"}}/>
                </div>
                <p className="mt-1 text-xs text-slate-500">
                  {r.days} hari tercakup | Total {money(r.net)}
                </p>
              </button>
            ))}
          </div>
        </Panel>
      )}

      {tab==="time"&&activeSub===2&&<section className="space-y-4">
        <Panel name="Best Selling Hours" note="Ranking menurut metrik pilihan, bukan efektivitas sesi live.">
          <select className={field} value={hourMetric} onChange={e=>setHourMetric(e.target.value as typeof hourMetric)}><option value="net">Penjualan Bersih</option><option value="units">Unit</option><option value="returned">Retur</option><option value="refund">Dana Dikembalikan</option></select>
          <BarList rows={ranked(r=>r.hour).filter(r=>r.name!==unknown&&r.rows>0)} value={hourMetric} limit={5} onPick={n=>pick(n,r=>r.hour)}/>
          <OrderedBars rows={ranked(r=>r.hour).filter(r=>r.name!==unknown&&r.rows>0).sort((a,b)=>a.name.localeCompare(b.name))} metric={hourMetric} onPick={n=>pick(n,r=>r.hour)}/>
        </Panel>
        {table("Hour Performance",ranked(r=>r.hour),r=>r.hour,["Net","Unit","Retur","Refund","Return %","Share"],"net","Zona waktu sumber belum diverifikasi.")}
      </section>}

      {tab==="time"&&activeSub===3&&(
        <section className="space-y-4">
          <Panel name="Calendar Daily Average"
            note="Tanggal kembar: hari = bulan. Payday: tanggal 25 hingga akhir bulan. Bukan bukti campaign aktual.">
            <div className="grid gap-3 md:grid-cols-3">
              {calendarStats.map(r=><Kpi key={r.name} name={r.name}
                value={money(r.average)+"/hari"}
                detail={r.days+" hari | "+money(r.net)+(r.name!=="Hari Lain"?" | vs hari lain "+pct(growth(r.average,calendarStats.find(x=>x.name==="Hari Lain")?.average??0,true)):"")}/>)}
            </div>
          </Panel>

          <Panel name="Custom Campaign Comparison"
            note="Isi periode campaign aktual, Ramadan, Lebaran atau event lainnya secara manual.">
            <div className="grid gap-2 md:grid-cols-3">
              <input className={field} value={campaignName}
                onChange={e=>{setCampaignName(e.target.value);setCampaignApplied(false);}}/>
              <input type="date" className={field} value={campaign.start}
                onChange={e=>{setCampaign(p=>({...p,start:e.target.value}));setCampaignApplied(false);}}/>
              <input type="date" className={field} value={campaign.end}
                onChange={e=>{setCampaign(p=>({...p,end:e.target.value}));setCampaignApplied(false);}}/>
            </div>

            <div className="mt-3 flex gap-2"><button className={button} onClick={()=>setCampaignApplied(true)}>Analyze</button><button className={button} onClick={()=>{setCampaignApplied(false);setCampaignName("Campaign");setCampaign({start:range.start,end:range.start});}}><WmsActionIcon name="reset"/>Reset</button></div>
            {campaignApplied&&(validRange(campaign)&&campaign.start>=range.start&&campaign.end<=range.end
              ?(()=>{
                const inside=completeDays.filter(
                  d=>d>=campaign.start&&d<=campaign.end
                );

                const outside=completeDays.filter(
                  d=>d<campaign.start||d>campaign.end
                );

                const total=sum(inRange(report.current,campaign)).net;

                const rest=sum(report.current.filter(
                  r=>r.date<campaign.start||r.date>campaign.end
                )).net;

                return (
                  <div className="mt-4 grid gap-3 md:grid-cols-3">
                    <Kpi name={campaignName+" per hari"}
                      value={inside.length?money(total/inside.length):"N/A"}
                      detail={inside.length+" hari tercakup"}/>
                    <Kpi name="Di luar campaign per hari"
                      value={outside.length?money(rest/outside.length):"N/A"}
                      detail={outside.length+" hari tercakup"}/>
                    <Kpi name="Perbedaan rata-rata"
                      value={pct(inside.length&&outside.length
                        ?growth(total/inside.length,rest/outside.length,true):null)}/>
                  </div>
                );
              })():<Notice>Campaign harus berada di dalam periode filter.</Notice>)}
          </Panel>
        </section>
      )}

      {tab==="forecast"&&activeSub===0&&(
        <section className="space-y-4">
          <Panel name="Target Periode Terpilih">
            <input type="number" min="0" className={field}
              placeholder="Target net periode (Rp)"
              value={target} onChange={e=>setTarget(e.target.value)}/>
            {periodGoal>0&&<p className="mt-1 text-sm font-semibold">{money(periodGoal)} · simulasi periode terpilih</p>}
            {periodGoal>0&&report.cv.covered===report.cv.days&&<div className="mt-2 h-3 rounded-full bg-slate-100"><div className="h-3 rounded-full bg-emerald-600" style={{width:Math.max(0,Math.min(100,a.net/periodGoal*100))+"%"}}/></div>}
            <div className="mt-4 grid gap-3 md:grid-cols-3">
              <Kpi name="Aktual" value={money(a.net)}/>
              <Kpi name="Target Achievement"
                value={report.cv.covered===report.cv.days
                  ?pct(ratio(a.net,periodGoal)):"N/A"}/>
              <Kpi name="Target Gap" value={periodGoal>0
                ?money(Math.max(0,periodGoal-a.net)):"N/A"}/>
            </div>
          </Panel>

          <Panel name="Monthly Target & Run Rate"
            note={"MTD "+mStart+" sampai "+range.end+". Target ini terpisah dari target periode global."}>
            <input type="number" min="0" className={field}
              placeholder="Target bulanan (Rp)"
              value={monthTarget}
              onChange={e=>setMonthTarget(e.target.value)}/>
            {monthlyGoal>0&&<p className="mt-1 text-sm font-semibold">{money(monthlyGoal)} · simulasi bulan {mStart.slice(0,7)}</p>}
            {monthlyGoal>0&&mValid&&<div className="mt-2 h-3 rounded-full bg-slate-100"><div className="h-3 rounded-full bg-wms-teal" style={{width:Math.max(0,Math.min(100,mtd.net/monthlyGoal*100))+"%"}}/></div>}
            {monthlyGoal>0&&mValid&&pace!==null&&pace>0&&remaining>0&&<p className="mt-2 text-sm">Peningkatan pace yang diperlukan: <b>{pct((Math.max(0,monthlyGoal-mtd.net)/remaining/pace-1)*100)}</b></p>}
            {periodGoal>0&&monthlyGoal>0&&preset==="YTD"&&range.end.slice(5,7)==="12"&&mValid&&report.cv.covered===report.cv.days&&<Notice>Jika target Desember tercapai, proyeksi total tahun {money(a.net-mtd.net+monthlyGoal)}. Gap terhadap target tahun {money(periodGoal-(a.net-mtd.net+monthlyGoal))}.</Notice>}
            <div className="mt-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
              <Kpi name="Aktual MTD" value={money(mtd.net)}/>
              <Kpi name="Proyeksi bulanan"
                value={mProjection===null?"N/A":money(mProjection)} tone={monthlyGoal>0&&mProjection!==null&&mProjection<monthlyGoal?"amber":"blue"}/>
              <Kpi name="Pace aktual"
                value={pace===null?"N/A":money(pace)+"/hari"}/>
              <Kpi name="Hari tersisa" value={num(remaining)}/>
              <Kpi name="Target tercapai"
                value={mValid?pct(ratio(mtd.net,monthlyGoal)):"N/A"}/>
              <Kpi name="Target tersisa"
                value={monthlyGoal>0?money(Math.max(0,monthlyGoal-mtd.net)):"N/A"}/>
              <Kpi name="Pace diperlukan"
                value={monthlyGoal>0&&remaining>0&&mValid
                  ?money(Math.max(0,monthlyGoal-mtd.net)/remaining)+"/hari":"N/A"}/>
              <Kpi name="Projected Gap"
                value={monthlyGoal>0&&mProjection!==null
                  ?money(monthlyGoal-mProjection):"N/A"} tone="amber"/>
            </div>
          </Panel>
        </section>
      )}

      {tab==="forecast"&&activeSub===1&&(
        <Panel name="Monthly Sales Scenario Simulator"
          note={"Periode simulasi: "+mStart+" s/d "+range.end+" · "+remaining+" hari tersisa dalam bulan. Asumsi lokal, bukan forecast musiman."}>
          {!mValid?<Notice>Histori bulan belum lengkap. Simulasi tidak dihitung.</Notice>:remaining===0?<Notice>Bulan pada filter sudah selesai. Tidak ada hari tersisa, sehingga perubahan pace tidak mengubah omzet aktual. Pilih MTD untuk simulasi bulan berjalan.</Notice>:<p className="mb-3 text-xs text-slate-600">Aktual sampai cutoff filter: {money(mtd.net)} · pace {pace===null?"N/A":money(pace)+"/hari"}</p>}
          {(!mValid||remaining===0)&&<button className={button+" mb-3"} onClick={()=>quick("MTD")}>Pindah ke MTD terbaru</button>}
          <label className="text-sm">
            Perubahan pace sisa bulan: {scenario}%
            <input type="range" min="-30" max="100" step="5" disabled={!mValid||remaining===0}
              className="mt-3 block w-full disabled:opacity-40"
              value={scenario}
              onChange={e=>setScenario(Number(e.target.value))}/>
          </label>
          <div className="mt-2 flex flex-wrap gap-2">{[-20,0,20,40].map(v=><button key={v} className={button+" "+(scenario===v?selected:"")} disabled={!mValid||remaining===0} onClick={()=>setScenario(v)}>{v>0?"+":""}{v}%</button>)}</div>
          <div className="mt-4 grid gap-3 md:grid-cols-3">
            {[
              ["Pace saat ini",0],
              ["Skenario pilihan",scenario],
              ["Skenario tambahan",Math.max(-100,scenario*2)]
            ].map(([name,change])=>(
              <Kpi key={String(name)} name={String(name)}
                value={pace===null?"N/A":money(
                  mtd.net+pace*remaining*(1+Number(change)/100)
                )}
                detail={!mValid?"Histori tidak lengkap":remaining===0?"Bulan selesai · aktual final":"Perubahan pace "+change+"%"}/>
            ))}
          </div>
        </Panel>
      )}

      {tab==="opportunity"&&activeSub===0&&(
        <section className="grid gap-3 xl:grid-cols-2">
          {[
            {
              name:"Evaluasi pertumbuhan",
              value:pct(monthlyChange),
              note:recentMonth&&precedingMonth
                ?recentMonth.name+" vs "+precedingMonth.name+
                  ". Telusuri kontribusi produk dan channel."
                :"Belum ada dua bulan penuh dalam filter.",
              action:()=>{if(recentMonth&&precedingMonth){applyRange({start:recentMonth.first,end:recentMonth.last},"MoM");setCompareMode("month");}go("trend",2);}
            },
            {
              name:"Evaluasi retur",
              value:num(highReturn.length)+" SKU",
              note:"Prioritaskan nilai refund dan volume retur.",
              action:()=>go("returns",2)
            },
            {
              name:"Evaluasi promosi",
              value:num(highPromo.length)+" channel",
              note:"Rasio diskon + promosi di atas ambang pilihan.",
              action:()=>go("pricing",2)
            },
            {
              name:"Konsentrasi penjualan",
              value:num(abcData.rows.filter(r=>r.matrix==="A").length)+" SKU kelas A",
              note:"Evaluasi ketergantungan terhadap produk utama.",
              action:()=>go("product",5)
            },
            {
              name:"Segmen produk perlu review",
              value:num(reviewRows.length)+" baris",
              note:money(sum(reviewRows).net)+" net sales · identifikasi Fashion / Non-Fashion, bukan status retur.",
              action:()=>go("opportunity",1)
            },
            {
              name:"Data quality review",
              value:num(report.current.filter(r=>
                r.hour===unknown||r.category===unknown||
                r.channel.includes("Review")
              ).length)+" baris",
              note:"Jam, kategori atau channel yang perlu review; bukan hitungan kesalahan unik per jenis.",
              action:()=>go("opportunity",1)
            }
          ].map(item=>(
            <div key={item.name} className={card+" border-l-4 border-l-wms-indigo"}>
              <div className="flex flex-wrap justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-xs font-semibold text-slate-500">{item.name}</p>
                  <p className="mt-2 text-xl font-bold text-wms-ocean">{item.value}</p>
                  <p className="mt-2 text-sm text-slate-600">{item.note}</p>
                </div>
                <button className={button+" self-center"} onClick={item.action}>
                  Buka Analisis
                </button>
              </div>
            </div>
          ))}
        </section>
      )}

      {tab==="opportunity"&&activeSub===1&&(
        <section className="space-y-4">
          {segmentPanel}
          <DataTable name="Perlu Review Segmen Produk" rows={rank(reviewRows,[],reviewKey,false)} range={range} compare={compare} comparable={false} initialColumns={["Net","Unit","Return %","Share"]} note="Daftar unknown resmi V8. Download Excel memisahkan identitas, alasan, usulan dan kolom keputusan tim. Usulan dari judul bukan klasifikasi resmi; tidak ada perubahan mapping." excelRows={list=>reviewWorkbook(list,reviewRows,reviewKey,range,[channelFilter||"Semua channel",account||"Semua akun",category||"Semua kategori",search||"Tanpa pencarian global"].join(" | "))} onPick={n=>pick(n,reviewKey,reviewRows,range)}/>
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <Kpi name="Jam tidak dikenali" value={num(unknownHours)} tone="amber"/>
            <Kpi name="Kategori tidak diketahui" value={num(report.current.filter(
              r=>r.category===unknown
            ).length)} tone="amber"/>
            <Kpi name="Channel review" value={num(report.current.filter(
              r=>r.channel.includes("Review")
            ).length)} tone="amber"/>
            <Kpi name="SKU tanpa verified / exact link"
              value={num(new Set(report.current.filter(
                r=>!["Verified Alias","Exact Master SKU","Alias Non-Fashion"].includes(r.mapping)
              ).map(r=>r.sku)).size)}/>
          </div>
          <Notice>{mappingStatus}</Notice>
          <Panel name="Dampak data yang perlu review" note="Kelompok dapat tumpang tindih. Jangan jumlahkan nominal antar kelompok."><div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4">{[{n:"Jam",test:(r:ProRow)=>r.hour===unknown},{n:"Kategori",test:(r:ProRow)=>r.category===unknown},{n:"Channel",test:(r:ProRow)=>r.channel.includes("Review")},{n:"SKU link",test:(r:ProRow)=>!["Verified Alias","Exact Master SKU","Alias Non-Fashion"].includes(r.mapping)}].map(x=>{const list=report.current.filter(x.test);return <Kpi key={x.n} name={x.n} value={money(sum(list).net)} detail={num(list.length)+" baris · "+num(new Set(list.map(r=>r.sku)).size)+" SKU sumber"}/>})}</div></Panel>
          {table("Raw Hour Formats",ranked(r=>
            (r.rawHour||"(kosong)")+" => "+r.hour
          ),r=>(r.rawHour||"(kosong)")+" => "+r.hour,
            ["Net","Unit","Share"],"units",
            "Nilai asli sale_hour dipertahankan untuk diagnostik.")}
          {table("Source Category Formats",ranked(r=>
            (r.rawCategory||"(kosong)")+" => "+r.category
          ),r=>(r.rawCategory||"(kosong)")+" => "+r.category,
            ["Net","Unit","Share"])}
          {table("Mapping Status",ranked(r=>r.mapping),
            r=>r.mapping,["Net","Unit","Share"])}
          {table("POS / Marketplace Review",ranked(r=>
            r.channel+" | "+r.account+" | "+r.user
          ).filter(r=>r.name.includes("Review")),
            r=>r.channel+" | "+r.account+" | "+r.user,
            ["Net","Unit","Return %"])}
        </section>
      )}

      {detail&&(
        <div className="fixed inset-0 z-50 flex justify-end bg-black/40"
          onClick={()=>setDetail(null)}>
          <section role="dialog" aria-modal="true"
            aria-label="Detail analysis"
            className="h-full w-full max-w-3xl overflow-y-auto bg-slate-50 p-4 shadow-xl md:p-6"
            onClick={e=>e.stopPropagation()}
            onKeyDown={e=>{if(e.key==="Escape")setDetail(null);}}>
            <div className="sticky top-0 z-20 flex flex-wrap items-center justify-between gap-2 bg-slate-50 pb-4">
              <h2 className="max-w-[80%] break-words text-xl font-bold">{displayName(detail.name)}</h2>
              <button autoFocus className={button}
                onClick={()=>setDetail(null)}><WmsActionIcon name="close"/>Tutup</button>
            </div>

            <div className="space-y-4">
              <p className="rounded-lg bg-wms-cloud p-3 text-xs text-slate-700">Periode detail: {(detail.period??range).start} — {(detail.period??range).end} · {channelFilter||"Semua channel"} · {account||"Semua akun"} · {category||"Semua kategori"} · {segment||"Semua produk"}</p>
              <div className="grid gap-3 sm:grid-cols-2">
                <Kpi name="Penjualan Bersih" value={money(sum(detail.rows).net)} tone="teal"/>
                <Kpi name="Unit Terjual" value={num(sum(detail.rows).units)}/>
                <Kpi name="Dana Dikembalikan" value={money(sum(detail.rows).refund)} tone="rose"/>
                <Kpi name="Persentase Retur" value={pct(ratio(
                  sum(detail.rows).returned,sum(detail.rows).units
                ))} tone="rose"/>
              </div>

              <Panel name="Channel Mix">
                <Donut rows={rank(detail.rows,[],r=>r.channel,false)}/>
              </Panel>

              <Panel name={(detail.period??range).start.slice(0,7)===(detail.period??range).end.slice(0,7)?"Daily Trend":"Monthly Trend"} note="Tren subset sesuai periode detail dan filter aktif.">
                <TrendChart rows={buildTrend(detail.rows,detail.period??range,
                  snapshot.covered,(detail.period??range).start.slice(0,7)===(detail.period??range).end.slice(0,7)?"daily":"monthly")}/>
              </Panel>

              <DataTable name="Detail SKU" rows={rank(
                detail.rows,[],r=>r.masterSku,false
              )} range={detail.period??range} compare={detail.period??range} comparable={false}
                initialColumns={["Net","Unit","Retur","Return %","Refund"]}/>

              <button className={button} onClick={()=>saveCsv("Detail-Sales",[
                ["Date","Source SKU","Master SKU","Master","Channel",
                 "Account","Variant","Gross","Discount","Promo","Refund","Net","Units","Returns"],
                ...detail.rows.map(r=>[
                  r.date,r.sku,r.masterSku,r.master,r.channel,r.account,
                  r.variant,r.gross,r.discount,r.promo,r.refund,
                  r.net,r.units,r.returned
                ])
              ])}>Download Detail CSV</button>
              <button className={button} onClick={()=>saveExcel("Detail-Sales",[
                ["Date","Source SKU","Master SKU","Master","Channel",
                 "Account","Variant","Gross","Discount","Promo","Refund","Net","Units","Returns"],
                ...detail.rows.map(r=>[
                  r.date,r.sku,r.masterSku,r.master,r.channel,r.account,
                  r.variant,r.gross,r.discount,r.promo,r.refund,
                  r.net,r.units,r.returned
                ])
              ])}>Download Detail Excel</button>
            </div>
          </section>
        </div>
      )}

      <footer className="rounded-2xl border bg-white p-4 text-xs leading-6 text-slate-500">
        Sales Intelligence V5.1.6 | Read-only.
        Net sales bukan laba bersih. Tidak ada perubahan stok, harga, mapping,
        transaksi atau target pada database. Coverage adalah cakupan batch.
        Retur merupakan rasio periode laporan, bukan cohort order asal.
        Hasil mapping master menggunakan kondisi master saat snapshot dibaca.
      </footer>
    </div>
  );
}