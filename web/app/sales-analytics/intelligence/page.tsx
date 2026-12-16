"use client";

import {useEffect,useMemo,useState} from "react";
import Link from "next/link";
import ProUI from "./ProUI";
import {proChannel,proHour,categoryLabel} from "./pro";
import Sidebar from "@/components/Sidebar";
import {createClient} from "@/utils/supabase/client";
import { WmsPageHeader } from "@/components/wms/DesignSystem";
import {Row,dateList,jakartaDate,shift,sum} from "./analytics";

type Batch = {
  id:string;
  period_start:string;
  period_end:string;
  expected_rows:number;
  created_at:string;
};

type Snapshot = {
  rows:Row[];
  covered:Set<string>;
  latest:string;
  lower:string;
  batches:number;
  readRows:number;
  verifiedAt:string;
};

type Raw = Record<string,unknown>;

const nf = new Intl.NumberFormat("id-ID",{
  maximumFractionDigits:0
});
const number = (v:number) => nf.format(v);
const label = (v:unknown) =>
  String(v??"").trim() || "Tidak diketahui";

function requiredNumber(v:unknown) {
  if(v===null || v===undefined || v==="")
    throw new Error("Numeric field kosong");
  const n=Number(v);
  if(!Number.isFinite(n))
    throw new Error("Numeric field tidak valid");
  return n;
}

function mapRow(r:Raw):Row {
  return {
    date:String(r.sale_date),
    sku:label(r.sku).toUpperCase(),
    title:label(r.product_title),
    variant:label(r.variant_name),
    category:categoryLabel(r.product_type),
    rawCategory:String(r.product_type??""),
    segmentKey:JSON.stringify([r.sku==null?null:String(r.sku),r.product_title==null?null:String(r.product_title),r.product_type==null?null:String(r.product_type)]),
    rawHour:String(r.sale_hour??""),
    rawChannel:String(r.source_channel??""),
    channel:proChannel(r.source_channel,r.product_title,r.source_user,r.source_account),
    account:label(r.source_account),
    user:label(r.source_user),
    hour:proHour(r.sale_hour),
    price:r.unit_price===null
      ? null : requiredNumber(r.unit_price),
    orders:requiredNumber(r.orders_count),
    units:requiredNumber(r.units_sold),
    returned:requiredNumber(r.units_returned),
    gross:requiredNumber(r.gross_sales),
    refund:requiredNumber(r.refund_amount),
    discount:requiredNumber(r.discount_amount),
    promo:requiredNumber(r.promotion_amount),
    net:requiredNumber(r.net_sales)
  };
}

async function loadSnapshot(
  db:ReturnType<typeof createClient>,
  progress:(s:string)=>void,
  active:()=>boolean
):Promise<Snapshot> {

  const {data:{user},error:authError}=await db.auth.getUser();
  if(authError||!user) throw new Error("Login diperlukan.");

  const {data:profile,error:profileError}=await db
    .from("profiles").select("role,is_active")
    .eq("id",user.id).maybeSingle();

  if(profileError || !profile?.is_active ||
    !["owner","admin","operational_manager","sales_coordinator"].includes(String(profile.role)))
    throw new Error("Akses Sales Intelligence ditolak.");

  const batches:Batch[]=[];
  let total:number|null=null;

  while(total===null || batches.length<total) {

    const {data,error,count}=await db
      .from("iseller_import_batches")
      .select(
        "id,period_start,period_end,expected_rows,created_at",
        {count:"exact"}
      )
      .eq("status","completed")
      .order("id")
      .range(batches.length,batches.length+499);

    if(error) throw new Error(error.message);
    if(count===null) throw new Error("Batch count unavailable");
    if(total!==null && total!==count)
      throw new Error("Batch berubah. Refresh ulang.");
    total=count;

    const part=(data??[]) as unknown as Batch[];
    if(!part.length && batches.length<total)
      throw new Error("Batch pagination incomplete");

    batches.push(...part);
  }

  if(!batches.length) throw new Error("Belum ada histori.");

  batches.sort((a,b)=>
    a.period_start.localeCompare(b.period_start)
  );

  for(let i=0;i<batches.length;i++) {
    const b=batches[i];
    if(!b.period_start||!b.period_end||
       b.period_start>b.period_end||
       !Number.isInteger(b.expected_rows)||
       b.expected_rows<1)
      throw new Error("Metadata batch tidak valid.");

    if(i>0 && batches[i-1].period_end>=b.period_start)
      throw new Error("Periode batch tumpang tindih.");
  }

  const today=jakartaDate();
  const yesterday=shift(today,-1);
  const last=batches[batches.length-1].period_end;
  const end=last<yesterday?last:yesterday;
  const lower=shift(end,-731);

  const selected=batches.filter(
    b=>b.period_end>=lower && b.period_start<=end
  );

  const expected=selected.reduce(
    (a,b)=>a+b.expected_rows,0
  );

  if(expected>250000)
    throw new Error(
      "Snapshot melebihi batas 250.000 baris. Perlu agregasi server."
    );

  const fields=[
    "source_row_no","sale_date","sku","product_title",
    "variant_name","product_type","source_channel",
    "source_account","source_user","sale_hour","unit_price",
    "orders_count","units_sold","units_returned",
    "gross_sales","refund_amount","discount_amount",
    "promotion_amount","net_sales"
  ].join(",");

  const rows:Row[]=[];
  const covered=new Set<string>();
  let cursor=0, finished=0, readRows=0;

  async function worker() {

    while(cursor<selected.length) {

      if(!active()) throw new Error("Cancelled");

      const b=selected[cursor++];
      const seen=new Set<number>();
      let offset=0;
      const importDay=jakartaDate(new Date(b.created_at));
      const cap=shift(importDay,-1);
      const finalDay=[b.period_end,cap,end].sort()[0];
      const firstDay=b.period_start>lower
        ?b.period_start:lower;

      if(finalDay>=firstDay) {
        for(const d of dateList(firstDay,finalDay))
          covered.add(d);
      }

      while(offset<b.expected_rows) {

        if(!active()) throw new Error("Cancelled");

        const {data,error,count}=await db
          .from("iseller_sales_daily")
          .select(fields,{count:"exact"})
          .eq("import_id",b.id)
          .order("source_row_no")
          .range(offset,offset+999);

        if(error) throw new Error(error.message);
        if(count!==b.expected_rows)
          throw new Error("Jumlah baris batch tidak sesuai: "+b.id);

        const part=(data??[]) as unknown as Raw[];

        if(!part.length)
          throw new Error("Pagination sales terputus.");

        for(const raw of part) {

          const no=requiredNumber(raw.source_row_no);

          if(seen.has(no))
            throw new Error("Nomor baris batch ganda.");

          seen.add(no);

          const r=mapRow(raw);

          if(r.date<b.period_start||r.date>b.period_end)
            throw new Error("Tanggal baris di luar batch.");

          if(r.date>=firstDay && r.date<=finalDay)
            rows.push(r);
        }

        offset+=part.length;
        readRows+=part.length;

        progress(
          `Membaca ${number(readRows)} / ${number(expected)} baris`
        );
      }

      if(seen.size!==b.expected_rows)
        throw new Error("Batch row verification failed.");

      finished++;
    }
  }

  await Promise.all([worker(),worker(),worker()]);

  if(finished!==selected.length||readRows!==expected||!rows.length)
    throw new Error("Snapshot belum lengkap.");

  const latest=rows.reduce(
    (a,r)=>r.date>a?r.date:a,rows[0].date
  );

  // Cross-check actual raw totals against existing V8 RPC.
  const yearStart=latest.slice(0,4)+"-01-01";

  const baseline=sum(rows.filter(
    r=>r.date>=yearStart&&r.date<=latest
  ));

  progress("Rekonsiliasi data dengan RPC Dashboard V8...");

  const {data:rpc,error:rpcError}=await db.rpc(
    "get_iseller_sales_dashboard_v8",
    {
      p_days:30,
      p_top_limit:20,
      p_segment:"all",
      p_start:yearStart,
      p_end:latest
    }
  );

  if(rpcError) throw new Error(rpcError.message);

  const result=rpc as unknown as {
    summary?:Record<string,unknown>
  };

  const s=result?.summary;

  if(!s) throw new Error("RPC summary unavailable.");

  const checks:[string,number,number][]=[
    ["report_rows",baseline.rows,0],
    ["units_sold",baseline.units,0],
    ["units_returned",baseline.returned,0],
    ["gross_sales",baseline.gross,0.02],
    ["refund_amount",baseline.refund,0.02],
    ["discount_amount",baseline.discount,0.02],
    ["promotion_amount",baseline.promo,0.02],
    ["net_sales",baseline.net,0.02]
  ];

  for(const [k,v,tolerance] of checks) {
    if(Math.abs(requiredNumber(s[k])-v)>tolerance)
      throw new Error("Rekonsiliasi V8 gagal: "+k);
  }

  return {
    rows,covered,latest,lower,
    batches:selected.length,
    readRows,
    verifiedAt:new Date().toLocaleString("id-ID")
  };
}

export default function SalesIntelligencePage() {

  const db=useMemo(()=>createClient(),[]);
  const [reload,setReload]=useState(0);
  const [snapshotState,setSnapshotState]=useState<{
    attempt:number;data:Snapshot|null;error:string;status:string
  }|null>(null);
  const current=snapshotState?.attempt===reload?snapshotState:null;
  const data=current?.data??null;
  const error=current?.error??"";
  const status=current?.status??"Memeriksa akses dan membaca histori...";

  useEffect(()=>{

    let active=true;

    loadSnapshot(
      db,
      s=>{if(active)setSnapshotState({
        attempt:reload,data:null,error:"",status:s
      });},
      ()=>active
    ).then(snapshot=>{
      if(active)setSnapshotState({
        attempt:reload,data:snapshot,error:"",status:""
      });
    }).catch(e=>{
      if(active)setSnapshotState({
        attempt:reload,data:null,
        error:e instanceof Error?e.message:String(e),status:""
      });
    });

    return ()=>{active=false;};

  },[db,reload]);

  return (
    <div className="flex h-screen h-dvh w-full max-w-full min-w-0 overflow-hidden bg-slate-50">
      <Sidebar/>
      <main data-wms-module="intelligence" data-hp-v6="sales-intelligence" className="min-w-0 flex-1 overflow-x-hidden overflow-y-auto p-2 md:p-4">
        <div className="mx-auto max-w-[1600px] space-y-5">

          <WmsPageHeader
            eyebrow="Analitik penjualan · hanya baca"
            title="Intelijen Penjualan"
            description="Ringkasan penjualan terverifikasi."
            actions={
              <>
                <Link
                  href="/sales-analytics/dashboard/"
                  className="inline-flex min-h-10 items-center rounded-xl border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-wms-ocean hover:bg-wms-cloud"
                >
                  Dashboard Penjualan
                </Link>
                <Link
                  href="/sales-analytics/"
                  className="inline-flex min-h-10 items-center rounded-xl border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-wms-ocean hover:bg-wms-cloud"
                >
                  Impor & Audit
                </Link>
                <button
                  type="button"
                  className="inline-flex min-h-10 items-center rounded-xl bg-wms-teal px-4 py-2 text-sm font-semibold text-white hover:bg-wms-ocean"
                  onClick={() => setReload(value => value + 1)}
                >
                  Muat Ulang Snapshot
                </button>
              </>
            }
          />

          {error&&(
            <div className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-900">
              <b>Snapshot verification failed</b>
              <p className="mt-2">{error}</p>
              <p className="mt-2">Data parsial tidak digunakan.</p>
            </div>
          )}

          {!data&&!error&&(
            <div className="rounded-xl border bg-white p-5 text-sm">
              {status}
            </div>
          )}

          {data&&<ProUI key={data.verifiedAt} snapshot={data}/>}

        </div>
      </main>
    </div>
  );
}