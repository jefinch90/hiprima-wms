"use client";

// HP_SALES_INTELLIGENCE_V3
// HP_SALES_INTELLIGENCE_V4

import { useEffect, useMemo, useRef, useState } from "react";
import { createClient } from "@/utils/supabase/client";
import {WmsSearchField} from "@/components/wms/SearchControls";


type Amount = number | string | null;

type Row = {
  source_row_no: number;
  import_id?: string;
  sale_date: string;
  product_title: string | null;
  product_type: string | null;
  sku: string | null;
  variant_name: string | null;
  source_channel: string | null;
  source_account: string | null;
  source_user: string | null;
  sale_hour: string | null;
  unit_price: Amount;
  orders_count: Amount;
  units_sold: Amount;
  units_returned: Amount;
  gross_sales: Amount;
  refund_amount: Amount;
  discount_amount: Amount;
  promotion_amount: Amount;
  net_sales: Amount;
};

type Batch = {
  id: string;
  file_name: string;
  period_start: string | null;
  period_end: string | null;
  expected_rows: number | string;
  status: string;
};

type Status =
  | "MATCH"
  | "ROUNDING_MATCH"
  | "NEW_PERIOD"
  | "MISSING"
  | "CHANGED"
  | "AMBIGUOUS"
  | "DB_ONLY";

type Finding = {
  status: Status;
  row: Row;
  detail: string;
};

type Audit = {
  findings: Finding[];
  counts: Record<Status, number>;
  databaseRows: number;
  batches: number;
  latestCompleted?: string;
};

const fields = [
  "orders_count",
  "units_sold",
  "units_returned",
  "gross_sales",
  "refund_amount",
  "discount_amount",
  "promotion_amount",
  "net_sales"
] as const;

const labels: Record<Status, string> = {
  MATCH: "Sudah sama",
  ROUNDING_MATCH: "Sama setelah toleransi pembulatan DB",
  NEW_PERIOD: "Di luar periode impor",
  MISSING: "Belum ditemukan di periode lama",
  CHANGED: "Nilai berbeda",
  AMBIGUOUS: "Kunci database ganda",
  DB_ONLY: "Hanya ditemukan di database"
};

const norm = (v: unknown) =>
  String(v ?? "").trim().toLowerCase();

const num = (v: Amount) => Number(v ?? 0);

const integer = (v: number) =>
  v.toLocaleString("id-ID");

const money = (v: number) =>
  new Intl.NumberFormat("id-ID", {
    style: "currency",
    currency: "IDR",
    maximumFractionDigits: 0
  }).format(v);

function todayJakarta() {
  const p = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Jakarta",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).formatToParts(new Date());

  const get = (type: string) =>
    p.find(x => x.type === type)?.value ?? "";

  return `${get("year")}-${get("month")}-${get("day")}`;
}

function previousDay(date: string) {
  const d = new Date(date + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}

function rowKey(row: Row) {
  return JSON.stringify([
    row.sale_date,
    norm(row.sku),
    norm(row.product_title),
    norm(row.product_type),
    norm(row.variant_name),
    norm(row.source_channel),
    norm(row.source_account),
    norm(row.source_user),
    norm(row.sale_hour),
    num(row.unit_price)
  ]);
}

function difference(a: Row, b: Row) {
  return fields.filter(field =>
    a[field] == null ||
    b[field] == null ||
    !Number.isFinite(num(a[field])) ||
    !Number.isFinite(num(b[field])) ||
    Math.abs(num(a[field]) - num(b[field])) > 0.000001
  );
}

function channelName(row: Row) {
  const channel = norm(row.source_channel);
  const account = norm(row.source_account);
  const user = norm(row.source_user);

  if (channel === "pos") {
    if (/^BAZAR(?:\s|$)/i.test(
      String(row.product_title ?? "").trim()
    )) return "Bazar";

    if (user === "admin online") return "WhatsApp";
    if (user === "kasir 1 store") return "Offline Store";

    return "POS Perlu Review";
  }

  return account || channel || "Belum terklasifikasi";
}

function compareRows(
  source: Row[],
  database: Row[],
  batches: Batch[]
): Audit {
  const db = new Map<string, Row[]>();

  for (const row of database) {
    const key = rowKey(row);
    const existing = db.get(key);

    if (existing) existing.push(row);
    else db.set(key, [row]);
  }

  const findings: Finding[] = [];

  const counts: Record<Status, number> = {
    MATCH: 0,
    ROUNDING_MATCH: 0,
    NEW_PERIOD: 0,
    MISSING: 0,
    CHANGED: 0,
    AMBIGUOUS: 0,
    DB_ONLY: 0
  };

  const seen = new Set<string>();

  const add = (
    status: Status,
    row: Row,
    detail: string
  ) => {
    counts[status]++;
    if (status !== "MATCH") {
      findings.push({status,row,detail});
    }
  };

  for (const row of source) {
    const key = rowKey(row);
    const matches = db.get(key) ?? [];

    seen.add(key);

    if (matches.length > 1) {
      add("AMBIGUOUS", row,
        `${matches.length} baris database memiliki kunci sama.`);
      continue;
    }

    if (matches.length === 1) {
      const changed = difference(row,matches[0]);

      const roundingOnly = changed.length > 0 && changed.every(field =>
        !["orders_count","units_sold","units_returned"].includes(field) &&
        row[field] != null && matches[0][field] != null &&
        Number.isFinite(num(row[field])) &&
        Number.isFinite(num(matches[0][field])) &&
        Math.abs(num(row[field])-num(matches[0][field])) <= 0.000050001
      );
      if (roundingOnly) {
        add("ROUNDING_MATCH",row,
          "Selisih dalam toleransi numeric(18,4): " +
          changed.map(field => `${field}: DB=${matches[0][field]}, Excel=${row[field]}`).join(" | "));
      } else if (changed.length) {
        add("CHANGED", row,
          changed.map(field =>
            `${field}: DB=${matches[0][field]}, Excel=${row[field]}`
          ).join(" | "));
      } else {
        add("MATCH",row,"Nilai sama");
      }

      continue;
    }

    const covered = batches.some(batch =>
      batch.period_start &&
      batch.period_end &&
      row.sale_date >= batch.period_start &&
      row.sale_date <= batch.period_end
    );

    add(
      covered ? "MISSING" : "NEW_PERIOD",
      row,
      covered
        ? "Tidak ditemukan kunci identik pada data periode impor lama."
        : "Tanggal berada di luar cakupan batch yang terbaca."
    );
  }

  for (const row of database) {
    if (!seen.has(rowKey(row))) {
      add("DB_ONLY", row,
        "Kunci ini tidak ditemukan dalam file Excel pada periode audit.");
    }
  }

  return {
    counts,
    findings,
    databaseRows: database.length,
    batches: batches.length
  };
}

type BackfillPlan = {
  groups: Row[][];
  count: number;
  net: number;
  newer: number;
  problem: string;
};

function buildBackfillPlan(source: Row[], audit: Audit | null): BackfillPlan {
  const result: BackfillPlan = {groups:[],count:0,net:0,newer:0,problem:""};
  if (!audit) return result;
  if (!audit.latestCompleted) {
    result.problem="Tanggal impor terakhir belum terverifikasi.";
    return result;
  }
  if (audit.counts.AMBIGUOUS > 0) {
    result.problem="Data ganda harus diperiksa sebelum melengkapi riwayat.";
    return result;
  }
  const candidates = audit.findings.filter(x=>x.status==="NEW_PERIOD");
  result.newer=candidates.filter(x=>x.row.sale_date>=audit.latestCompleted!).length;
  const byDate = new Map<string,Row[]>();
  const allByDate = new Map<string,number>();
  const dbOnlyDates = new Set(audit.findings.filter(x=>x.status==="DB_ONLY").map(x=>x.row.sale_date));
  for (const row of source) allByDate.set(row.sale_date,(allByDate.get(row.sale_date)??0)+1);
  for (const item of candidates) {
    const r=item.row;
    if (r.sale_date>=audit.latestCompleted) continue;
    const list=byDate.get(r.sale_date)??[];
    list.push(r);
    byDate.set(r.sale_date,list);
  }
  const dates=[...byDate.keys()].sort();
  let current:Row[]=[];
  let dayCount=0;
  let last="";
  for (const date of dates) {
    const list=byDate.get(date)!;
    if (list.length>2500 || list.length!==allByDate.get(date) ||
        dbOnlyDates.has(date) || new Set(list.map(rowKey)).size!==list.length) {
      return {...result,groups:[],count:0,net:0,
        problem:`Tanggal ${date} tidak memenuhi syarat batch aman; review dulu.`};
    }
    if (current.length && (previousDay(date)!==last || dayCount>=14 || current.length+list.length>2500)) {
      result.groups.push(current);
      current=[];
      dayCount=0;
    }
    current.push(...list);
    dayCount++;
    last=date;
    result.count+=list.length;
    result.net+=list.reduce((sum,row)=>sum+num(row.net_sales),0);
  }
  if (current.length) result.groups.push(current);
  return result;
}

function downloadCsv(
  filename: string,
  rows: unknown[][]
) {
  const cell = (v: unknown) => {
    let text = String(v ?? "");

    if (/^\s*[=+\-@]|^[\t\r\n]/.test(text)) {
      text = "'" + text;
    }

    return '"' + text.replace(/"/g,'""') + '"';
  };

  const csv = rows.map(row =>
    row.map(cell).join(";")
  ).join("\r\n");

  const url = URL.createObjectURL(new Blob(
    ["\uFEFF","sep=;\r\n",csv],
    {type:"text/csv;charset=utf-8;"}
  ));

  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();

  window.setTimeout(() => URL.revokeObjectURL(url),1000);
}

export default function HistoricalSalesAudit({
  rows, source
}: {
  rows: Row[];
  source: {name:string;hash:string};
}) {
  const supabase = useMemo(() => createClient(), []);

  const today = todayJakarta();

  const completeRows = useMemo(() =>
    rows.filter(row => row.sale_date < today),
    [rows,today]
  );

  const minDate = completeRows.reduce(
    (min,row) => !min || row.sale_date < min
      ? row.sale_date : min,
    ""
  );

  const maxDate = completeRows.reduce(
    (max,row) => row.sale_date > max
      ? row.sale_date : max,
    ""
  );

  const [start,setStart] = useState(minDate);
  const [end,setEnd] = useState(maxDate);

  const [audit,setAudit] = useState<Audit | null>(null);
  const [busy,setBusy] = useState(false);
  const [progress,setProgress] = useState("");
  const [writeResult,setWriteResult] = useState("");
  const [approved,setApproved] = useState(false);
  const alive=useRef(true);
  const writeLock=useRef(false);
  const production=typeof window!=="undefined" && window.location.hostname==="wms.hiprima.id";
  useEffect(()=>{
    alive.current=true;
    return ()=>{alive.current=false;};
  },[]);
  const [error,setError] = useState("");

  const [filter,setFilter] = useState("all");
  const [search,setSearch] = useState("");
  const [page,setPage] = useState(1);

  const selectedRows = useMemo(() =>
    completeRows.filter(row =>
      row.sale_date >= start &&
      row.sale_date <= end
    ),
    [completeRows,start,end]
  );

  function changeRange(a:string,b:string) {
    setApproved(false);
    setWriteResult("");
    setStart(a);
    setEnd(b);
    setAudit(null);
    setError("");
    setPage(1);
  }

  function preset(days:number) {
    if (!maxDate) return;

    const date = new Date(maxDate+"T00:00:00Z");
    date.setUTCDate(date.getUTCDate()-days+1);

    changeRange(
      date.toISOString().slice(0,10),
      maxDate
    );
  }

  const stats = useMemo(() => {
    const months = new Map<string,{
      key:string;
      units:number;
      returns:number;
      net:number;
      gross:number;
    }>();

    const channels = new Map<string,number>();

    const skus = new Map<string,{
      sku:string;
      title:string;
      units:number;
      net:number;
    }>();

    let gross=0, net=0, units=0, returns=0;
    let refunds=0, discount=0, promotion=0;

    for (const row of selectedRows) {
      gross += num(row.gross_sales);
      net += num(row.net_sales);
      units += num(row.units_sold);
      returns += num(row.units_returned);
      refunds += num(row.refund_amount);
      discount += num(row.discount_amount);
      promotion += num(row.promotion_amount);

      const month = row.sale_date.slice(0,7);

      const m = months.get(month) ?? {
        key:month,units:0,returns:0,net:0,gross:0
      };

      m.units += num(row.units_sold);
      m.returns += num(row.units_returned);
      m.net += num(row.net_sales);
      m.gross += num(row.gross_sales);

      months.set(month,m);

      const channel = channelName(row);

      channels.set(
        channel,
        (channels.get(channel) ?? 0) + num(row.net_sales)
      );

      const key = norm(row.sku);

      const sku = skus.get(key) ?? {
        sku:String(row.sku ?? ""),
        title:String(row.product_title ?? ""),
        units:0,
        net:0
      };

      sku.units += num(row.units_sold) -
        num(row.units_returned);

      sku.net += num(row.net_sales);

      skus.set(key,sku);
    }

    return {
      gross,net,units,returns,refunds,discount,promotion,
      skuCount:skus.size,
      months:[...months.values()].sort(
        (a,b) => a.key.localeCompare(b.key)
      ),
      channels:[...channels.entries()].sort(
        (a,b) => b[1]-a[1]
      ),
      skus:[...skus.values()].sort(
        (a,b) => b.units-a.units
      )
    };
  },[selectedRows]);

  const plan=useMemo(()=>buildBackfillPlan(selectedRows,audit),[selectedRows,audit]);

  async function runAudit() {
    if (busy || !selectedRows.length || start > end) return;
    setApproved(false);

    setBusy(true);
    setAudit(null);
    setError("");
    setPage(1);

    try {
      const {data:auth,error:authError} =
        await supabase.auth.getUser();

      if (authError || !auth.user) {
        throw new Error("Sesi login tidak ditemukan.");
      }

      const {data:profile,error:profileError} =
        await supabase
          .from("profiles")
          .select("role,is_active")
          .eq("id",auth.user.id)
          .maybeSingle();

      if (
        profileError ||
        !profile?.is_active ||
        !["owner","admin","operational_manager","sales_coordinator"].includes(String(profile.role))
      ) {
        throw new Error("Akses Audit Impor ditolak.");
      }

      setProgress("Memeriksa daftar batch histori...");

      const batches:Batch[] = [];
      const batchPageSize=250;

      let batchOffset=0;

      while (true) {
        const {data,error,count} = await supabase
          .from("iseller_import_batches")
          .select(
            "id,file_name,status,period_start,period_end,expected_rows",
            {count:"exact"}
          )
          .order("id")
          .range(
            batchOffset,
            batchOffset+batchPageSize-1
          );

        if (error) throw new Error(error.message);

        const part = (data ?? []) as unknown as Batch[];

        batches.push(...part);
        batchOffset += part.length;

        if (count === null) {
          throw new Error("Jumlah batch tidak dapat diverifikasi.");
        }

        if (batchOffset === count) break;

        if (!part.length || batchOffset > count) {
          throw new Error("Daftar batch tidak lengkap.");
        }
      }

      const relevant = batches.filter(batch =>
        !batch.period_start ||
        !batch.period_end ||
        (
          batch.period_start <= end &&
          batch.period_end >= start
        )
      );

      if (relevant.some(batch => batch.status !== "completed")) {
        throw new Error(
          "Ada kelompok impor yang belum selesai pada periode audit. " +
          "Periksa riwayat import terlebih dahulu."
        );
      }

      if (relevant.some(batch =>
        !batch.period_start || !batch.period_end
      )) {
        throw new Error(
          "Terdapat batch tanpa periode yang jelas. Audit dihentikan."
        );
      }

      const database:Row[] = [];

      const columns = [
        "import_id","source_row_no","sale_date",
        "product_title","product_type","sku",
        "variant_name","source_channel","source_account",
        "source_user","sale_hour","unit_price",
        ...fields
      ].join(",");

      for (let i=0;i<relevant.length;i++) {
        const batch = relevant[i];

        const expected=Number(batch.expected_rows);

        if (!Number.isInteger(expected) || expected < 0) {
          throw new Error("Jumlah expected_rows batch tidak valid.");
        }

        let offset=0;
        const seenRows=new Set<number>();

        while (true) {
          setProgress(
            `Batch ${i+1}/${relevant.length} | ` +
            `${integer(offset)}/${integer(expected)} baris`
          );

          const {data,error,count} = await supabase
            .from("iseller_sales_daily")
            .select(columns,{count:"exact"})
            .eq("import_id",batch.id)
            .order("source_row_no")
            .range(offset,offset+499);

          if (error) throw new Error(error.message);

          if (count !== expected) {
            throw new Error(
              `Jumlah batch ${batch.file_name} tidak cocok. ` +
              `Expected=${expected}; terbaca=${count}.`
            );
          }

          const part=(data ?? []) as unknown as Row[];

          for (const row of part) {
            const sourceNo=Number(row.source_row_no);

            if (seenRows.has(sourceNo)) {
              throw new Error("Nomor baris batch tidak unik.");
            }

            seenRows.add(sourceNo);

            if (
              row.sale_date >= start &&
              row.sale_date <= end
            ) {
              database.push(row);
            }
          }

          offset+=part.length;

          if (offset===expected) break;

          if (!part.length || offset>expected) {
            throw new Error("Pembacaan histori tidak lengkap.");
          }
        }
      }

      // Read-only audit. No insert, update, delete or RPC.
      setAudit({
        ...compareRows(selectedRows,database,relevant),
        latestCompleted:batches.filter(b=>b.status==="completed")
          .reduce((max,b)=>b.period_end && b.period_end>max?b.period_end:max,"")
      });

      setProgress("Audit selesai.");

    } catch(e) {
      setError(
        e instanceof Error ? e.message : "Audit gagal."
      );
    } finally {
      setBusy(false);
    }
  }

  async function runBackfill() {
    if (!production || busy || writeLock.current || !approved ||
        !audit || plan.problem || !plan.count || !/^[a-f0-9]{64}$/.test(source.hash)) return;
    if (!window.confirm(
      `Simpan ${integer(plan.count)} baris dalam ${plan.groups.length} batch histori? ` +
      "Data lama tidak ditimpa. Batch yang berhasil tetap tersimpan jika batch berikutnya gagal."
    )) return;
    writeLock.current=true;
    setBusy(true);
    setApproved(false);
    setAudit(null);
    setError("");
    setWriteResult("");
    let done=0;
    try {
      for (let i=0;i<plan.groups.length;i++) {
        if (!alive.current) return;
        const group=plan.groups[i];
        setProgress(`Mengimpor kelompok riwayat ${i+1}/${plan.groups.length}: ${integer(done)} baris tersimpan`);
        const {data,error}=await supabase.rpc("backfill_iseller_period_v4",{
          p_source_sha256:source.hash,
          p_file_name:source.name,
          p_rows:group
        });
        if (error) throw new Error(error.message);
        if (Number((data as {rows?:number}|null)?.rows)!==group.length)
          throw new Error("Respons jumlah baris tidak sesuai; audit ulang sebelum mencoba lagi.");
        done+=group.length;
      }
      if (alive.current) {
        setWriteResult(`${integer(done)} baris dilaporkan berhasil oleh RPC. Audit ulang otomatis dijalankan.`);
        await runAudit();
      }
    } catch(e) {
      if (alive.current) {
        setError(`Impor riwayat berhenti. ${integer(done)} baris telah dikonfirmasi. `+
          `Jalankan audit ulang sebelum retry. ${e instanceof Error?e.message:"RPC gagal."}`);
        setProgress("Impor riwayat dihentikan; jangan ulangi kelompok data tanpa pemeriksaan.");
      }
    } finally {
      writeLock.current=false;
      if (alive.current) setBusy(false);
    }
  }

  const filtered = useMemo(() => {
    const keyword=norm(search);

    return (audit?.findings ?? []).filter(item =>
      (filter==="all" || item.status===filter) &&
      (!keyword || norm([
        item.row.source_row_no,
        item.row.sale_date,
        item.row.sku,
        item.row.product_title,
        item.detail,
        labels[item.status]
      ].join(" ")).includes(keyword))
    );
  },[audit,filter,search]);

  const pages=Math.max(1,Math.ceil(filtered.length/25));
  const currentPage=Math.min(page,pages);

  const visible=filtered.slice(
    (currentPage-1)*25,currentPage*25
  );

  const buttonClass =
    "rounded-xl border border-slate-200 px-4 py-2 text-sm font-semibold disabled:opacity-40";

  function exportAudit() {
    if (!audit) return;

    downloadCsv("HiPRIMA-Historical-Audit.csv",[
      ["Status","Sumber","Baris","Batch","Tanggal","SKU","Produk",
        "Unit","Penjualan Bersih","Detail"],
      ...audit.findings.map(item => [
        labels[item.status],
        item.status==="DB_ONLY" ? "Database" : "Excel",
        item.row.source_row_no,
        item.row.import_id ?? "",
        item.row.sale_date,
        item.row.sku,
        item.row.product_title,
        item.row.units_sold,
        item.row.net_sales,
        item.detail
      ])
    ]);
  }

  return (
    <div className="mt-6 min-w-0 space-y-5">
      <section className="rounded-2xl bg-violet-950 p-5 text-white">
        <p className="text-xs text-violet-200">
          HI.PRIMA SALES INTELLIGENCE V4
        </p>

        <h2 className="mt-2 text-xl font-bold">
          Full Year Sales Analytics
        </h2>

        <p className="mt-2 text-sm text-violet-100">
          Analisis langsung dari file Excel yang telah divalidasi.
          Tidak mengubah stok maupun database.
        </p>

        <p className="mt-3 text-xs text-violet-200">
          Cakupan file: {minDate || "-"} s/d {maxDate || "-"}.
          {" "}{integer(rows.length-completeRows.length)}
          {" "}baris hari ini atau masa depan tidak dihitung.
        </p>
      </section>

      <nav aria-label="Navigasi analisis" className="sticky top-2 z-20 flex min-w-0 flex-wrap gap-2 rounded-xl border bg-white p-3 shadow-sm">
        <button type="button" disabled={busy || !selectedRows.length || start>end}
          onClick={()=>{
            document.getElementById("hp-v4-audit")?.scrollIntoView({behavior:"smooth"});
            void runAudit();
          }} className="rounded-xl bg-violet-700 px-4 py-2 text-sm font-semibold text-white disabled:opacity-40">
          {busy?"Memproses...":"Mulai Audit Histori"}
        </button>
        {[["Ringkasan","hp-v4-summary"],["Tren Bulanan","hp-v4-monthly"],
          ["Channel","hp-v4-channel"],["SKU Terlaris","hp-v4-sku"],["Audit dan Lengkapi Riwayat","hp-v4-audit"]].map(([label,id])=>(
          <a key={id} href={"#"+id} className="rounded-lg border px-3 py-2 text-sm">{label}</a>
        ))}
      </nav>

      <section className="min-w-0 rounded-2xl border p-4">
        <h3 className="font-bold">Periode Analisis</h3>

        <div className="mt-3 flex flex-wrap gap-2">
          {[7,30,90,180,365].map(days=>(
            <button key={days} type="button"
              disabled={busy}
              className={buttonClass}
              onClick={()=>preset(days)}>
              {days} Hari
            </button>
          ))}

          <button type="button" disabled={busy}
            className={buttonClass}
            onClick={()=>changeRange(today.slice(0,4)+"-01-01",
              maxDate || previousDay(today))}>
            YTD
          </button>

          <button type="button" disabled={busy}
            className={buttonClass}
            onClick={()=>changeRange(minDate,maxDate)}>
            Semua Data File
          </button>
        </div>

        <div className="mt-4 flex flex-wrap items-end gap-3">
          <label className="text-xs text-slate-500">
            Dari tanggal
            <input type="date" value={start}
              disabled={busy}
              max={end}
              className="mt-1 block rounded-lg border p-3"
              onChange={e=>changeRange(e.target.value,end)}/>
          </label>

          <label className="text-xs text-slate-500">
            Sampai tanggal
            <input type="date" value={end}
              disabled={busy}
              min={start}
              max={previousDay(today)}
              className="mt-1 block rounded-lg border p-3"
              onChange={e=>changeRange(start,e.target.value)}/>
          </label>
        </div>

        <p className="mt-3 text-xs text-slate-500">
          Hanya data yang tersedia di file pada periode pilihan.
          Seluruh jenis produk termasuk non-fashion dihitung.
          Tidak menggunakan klasifikasi Master SKU.
        </p>
      </section>

      <div id="hp-v4-summary" className="scroll-mt-24 grid grid-cols-2 gap-3 xl:grid-cols-4">
        {[
          ["Penjualan Bersih",money(stats.net)],
          ["Penjualan Kotor",money(stats.gross)],
          ["Unit Terjual",integer(stats.units)],
          ["Unit Retur",integer(stats.returns)],
          ["Pengembalian Dana",money(stats.refunds)],
          ["Diskon",money(stats.discount)],
          ["Promosi",money(stats.promotion)],
          ["SKU Unik",integer(stats.skuCount)],
          ["Net Unit",integer(stats.units-stats.returns)],
          ["Baris Data",integer(selectedRows.length)]
        ].map(([label,value])=>(
          <div key={label}
            className="min-w-0 rounded-xl border bg-slate-50 p-4">
            <p className="text-xs text-slate-500">{label}</p>
            <p className="mt-2 break-words text-lg font-bold">
              {value}
            </p>
          </div>
        ))}
      </div>

      <section id="hp-v4-monthly" className="scroll-mt-24 min-w-0 rounded-2xl border p-5">
        <h3 className="font-bold">Tren Penjualan Bulanan</h3>

        <div className="mt-4 space-y-3">
          {stats.months.map(month=>(
            <div key={month.key}>
              <div className="flex flex-wrap justify-between gap-2 text-xs">
                <span>{month.key}</span>
                <b>{money(month.net)}</b>
              </div>

              <div className="mt-1 h-3 overflow-hidden rounded-full bg-slate-100">
                <div
                  className={"h-full rounded-full "+
                    (month.net<0?"bg-red-500":"bg-violet-600")}
                  style={{
                    width:(Math.abs(month.net)/
                      Math.max(1,...stats.months.map(
                        x=>Math.abs(x.net)
                      ))*100)+"%"
                  }}/>
              </div>

              <p className="mt-1 text-xs text-slate-500">
                {integer(month.units)} unit |
                Retur {integer(month.returns)}
              </p>
            </div>
          ))}
        </div>

        <button type="button"
          className={buttonClass+" mt-4"}
          onClick={()=>downloadCsv("HiPRIMA-Monthly-Sales.csv",[
            ["Bulan","Unit Terjual","Retur","Gross","Net"],
            ...stats.months.map(x=>[
              x.key,x.units,x.returns,x.gross,x.net
            ])
          ])}>
          Download Rekap Bulanan
        </button>
      </section>

      <section id="hp-v4-channel" className="scroll-mt-24 min-w-0 rounded-2xl border p-5">
        <h3 className="font-bold">
          Penjualan per Channel / Akun
        </h3>

        <div className="mt-4 divide-y">
          {stats.channels.map(([name,value])=>(
            <div key={name}
              className="flex flex-wrap justify-between gap-2 py-3 text-sm">
              <span className="capitalize">{name}</span>
              <b>{money(value)}</b>
            </div>
          ))}
        </div>
      </section>

      <section id="hp-v4-sku" className="scroll-mt-24 min-w-0 overflow-hidden rounded-2xl border">
        <div className="p-4">
          <h3 className="font-bold">
            Top 20 SKU berdasarkan Net Unit
          </h3>

          <p className="mt-1 text-xs text-slate-500">
            Ranking berdasarkan file, termasuk non-fashion.
          </p>
        </div>

        <div className="w-full overflow-x-auto">
          <table className="w-full min-w-[600px] text-left text-sm">
            <thead className="bg-slate-50">
              <tr>
                <th className="p-3">SKU</th>
                <th className="p-3">Produk</th>
                <th className="p-3">Net Unit</th>
                <th className="p-3">Penjualan Bersih</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {stats.skus.slice(0,20).map(row=>(
                <tr key={row.sku}>
                  <td className="p-3 font-semibold">{row.sku}</td>
                  <td className="p-3">{row.title}</td>
                  <td className="p-3">{integer(row.units)}</td>
                  <td className="p-3">{money(row.net)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="border-t p-4">
          <button type="button" className={buttonClass}
            onClick={()=>downloadCsv("HiPRIMA-SKU-Sales.csv",[
              ["SKU","Produk","Net Unit","Net Sales"],
              ...stats.skus.map(x=>[
                x.sku,x.title,x.units,x.net
              ])
            ])}>
            Download Semua SKU
          </button>
        </div>
      </section>

      <section id="hp-v4-audit" className="scroll-mt-24 min-w-0 overflow-hidden rounded-2xl border border-violet-200">
        <div className="bg-violet-50 p-5">
          <h3 className="font-bold text-violet-950">
            Historical Database Audit
          </h3>

          <p className="mt-2 text-sm text-violet-900">
            Bandingkan seluruh baris Excel pada periode pilihan
            dengan histori database yang dapat dibaca.
            Audit bersifat read-only; backfill membutuhkan persetujuan terpisah di production.
          </p>

          <button type="button"
            disabled={busy || !selectedRows.length || start>end}
            onClick={()=>void runAudit()}
            className="mt-4 rounded-xl bg-violet-700 px-5 py-3 text-sm font-semibold text-white disabled:opacity-40">
            {busy?"Memeriksa histori...":"Mulai Audit Histori"}
          </button>

          <p aria-live="polite" className="mt-3 text-xs">
            {progress}
          </p>
        </div>

        {writeResult && <p role="status" className="bg-emerald-50 p-4 text-sm text-emerald-800">{writeResult}</p>}
        {error && (
          <p role="alert"
            className="bg-red-50 p-4 text-sm text-red-700">
            {error}
          </p>
        )}

        {audit && (
          <div className="space-y-4 p-4">
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-3">
              {(Object.keys(labels) as Status[]).map(status=>(
                <div key={status}
                  className="min-w-0 rounded-xl border bg-slate-50 p-3">
                  <p className="text-xs text-slate-500">
                    {labels[status]}
                  </p>
                  <p className="mt-2 text-xl font-bold">
                    {integer(audit.counts[status])}
                  </p>
                </div>
              ))}
            </div>

            <p className="text-xs text-slate-600">
              Database terbaca: {integer(audit.databaseRows)} baris
              dari {audit.batches} batch completed.
              Hasil bergantung pada akses RLS akun dan kondisi
              database saat dibaca. Kunci berbeda belum tentu
              merupakan transaksi baru.
            </p>

            <div className="flex flex-wrap gap-2">
              <WmsSearchField type="search" value={search}
                placeholder="Cari SKU, produk, tanggal..."
                className="min-w-0 flex-1 rounded-xl border p-3 text-sm"
                onChange={e=>{
                  setSearch(e.target.value);
                  setPage(1);
                }} onClear={()=>{
                  setSearch("");
                  setPage(1);
                }}/>

              <select value={filter}
                className="rounded-xl border p-3 text-sm"
                onChange={e=>{
                  setFilter(e.target.value);
                  setPage(1);
                }}>
                <option value="all">Semua Temuan</option>
                {(Object.keys(labels) as Status[])
                  .filter(x=>x!=="MATCH").map(x=>(
                  <option key={x} value={x}>{labels[x]}</option>
                ))}
              </select>

              <button type="button"
                className={buttonClass}
                onClick={exportAudit}>
                Download Audit CSV
              </button>
            </div>

            <div className="w-full overflow-x-auto">
              <table className="w-full min-w-[780px] text-left text-xs">
                <thead className="bg-slate-100">
                  <tr>
                    <th className="p-3">Status</th>
                    <th className="p-3">Baris / Tanggal</th>
                    <th className="p-3">SKU / Produk</th>
                    <th className="p-3">Temuan</th>
                  </tr>
                </thead>

                <tbody className="divide-y">
                  {visible.map((item,index)=>(
                    <tr key={index}>
                      <td className="p-3 font-semibold">
                        {labels[item.status]}
                      </td>
                      <td className="p-3">
                        {item.status==="DB_ONLY"?"DB":"Excel"}
                        {" "}{item.row.source_row_no}
                        <p>{item.row.sale_date}</p>
                      </td>
                      <td className="p-3">
                        {item.row.sku}
                        <p>{item.row.product_title}</p>
                      </td>
                      <td className="max-w-[350px] break-words p-3">
                        {item.detail}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs text-slate-500">
                {integer(filtered.length)} temuan |
                Halaman {currentPage}/{pages}
              </p>
              <div className="flex gap-2">
                <button type="button"
                  className={buttonClass}
                  disabled={currentPage<=1}
                  onClick={()=>setPage(currentPage-1)}>
                  Sebelumnya
                </button>
                <button type="button"
                  className={buttonClass}
                  disabled={currentPage>=pages}
                  onClick={()=>setPage(currentPage+1)}>
                  Berikutnya
                </button>
              </div>
            </div>

            <section className="rounded-xl border border-violet-200 bg-violet-50 p-4">
              <h3 className="font-bold">Lengkapi Riwayat Penjualan</h3>
              <div className="mt-3 grid grid-cols-2 gap-3 md:grid-cols-4">
                {[
                  ["Kandidat",integer(plan.count)],
                  ["Penjualan Bersih",money(plan.net)],
                  ["Kelompok impor",integer(plan.groups.length)],
                  ["Data terbaru (Reguler)",integer(plan.newer)]
                ].map(([label,value])=>(
                  <div key={label} className="min-w-0 rounded-xl border bg-white p-3">
                    <p className="text-xs text-slate-600">{label}</p>
                    <p className="mt-1 break-words font-bold">{value}</p>
                  </div>
                ))}
              </div>
              {plan.problem && <p role="alert" className="mt-3 text-sm text-red-700">{plan.problem}</p>}
              {!!plan.groups.length && (
                <details className="mt-4 rounded-xl border bg-white p-3">
                  <summary className="cursor-pointer font-semibold text-sm">Lihat semua kelompok data</summary>
                  <div className="mt-2 max-h-64 overflow-auto">
                    <table className="w-full text-left text-xs">
                      <thead><tr><th className="p-2">Periode</th><th className="p-2">Baris</th><th className="p-2">Net</th></tr></thead>
                      <tbody>{plan.groups.map((group,i)=>(
                        <tr key={i} className="border-t">
                          <td className="p-2">{group[0].sale_date} s/d {group[group.length-1].sale_date}</td>
                          <td className="p-2">{integer(group.length)}</td>
                          <td className="p-2">{money(group.reduce((sum,r)=>sum+num(r.net_sales),0))}</td>
                        </tr>
                      ))}</tbody>
                    </table>
                  </div>
                </details>
              )}
              <p className="mt-3 text-xs text-slate-700">
                Missing, changed, rounding match, dan DB-only tidak ditulis. Setiap batch atomik;
                bila gagal, audit ulang untuk melanjutkan. Pastikan file mencakup semua channel dan tanggal sehari penuh.
              </p>
              {!production && <p className="mt-3 text-sm font-semibold text-amber-800">Localhost: simulasi saja. Penyimpanan riwayat diblokir.</p>}
              {production && (
                <label className="mt-3 flex items-start gap-2 text-sm">
                  <input type="checkbox" checked={approved} disabled={busy||!plan.count||!!plan.problem}
                    onChange={e=>setApproved(e.target.checked)}/>
                  Saya memverifikasi cakupan file dan menyetujui backfill tanpa menimpa data lama.
                </label>
              )}
              <button type="button" disabled={!production||!approved||busy||!plan.count||!!plan.problem}
                onClick={()=>void runBackfill()} className="mt-3 rounded-xl bg-violet-700 px-4 py-3 text-sm font-semibold text-white disabled:opacity-40">
                Simpan Riwayat Penjualan
              </button>
            </section>
          </div>
        )}
      </section>
    </div>
  );
}