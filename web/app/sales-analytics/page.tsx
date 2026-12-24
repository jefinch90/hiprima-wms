"use client";
import {skuCodeContains} from "@/utils/sku-search";


import Link from "next/link";
import { Circle, CircleCheck, CircleX, FileSpreadsheet, Upload } from "lucide-react";
import HistoricalSalesAudit from "./HistoricalSalesAudit";

// HP_SALES_INTELLIGENCE_V3
// HP_SALES_INTELLIGENCE_V4

import { useEffect, useMemo, useState } from "react";

import { readSheet } from "read-excel-file/browser";
import { readSafeXlsx } from "@/utils/xlsxSafety";

import Sidebar from "@/components/Sidebar";
import { createClient } from "@/utils/supabase/client";
import {WmsSearchField} from "@/components/wms/SearchControls";


type SaleRow = {
  import_id?: string;
  source_row_no: number;
  sale_date: string;
  product_title: string;
  product_type: string;
  sku: string;
  variant_name: string;
  source_channel: string;
  source_account: string;
  source_user: string;
  sale_hour: string;
  unit_price: number;
  orders_count: number;
  units_sold: number;
  gross_sales: number;
  refund_amount: number;
  units_returned: number;
  discount_amount: number;
  promotion_amount: number;
  net_sales: number;
};

type ImportBatch = {
  id: string;
  file_name: string;
  status: string;
  expected_rows: number;
  created_at: string;
  period_start: string | null;
  period_end: string | null;
};

type HeaderValidation = {
  headerIndex: number | null;
  headers: string[];
  found: string[];
  missing: string[];
  duplicates: string[];
  unrecognized: string[];
  ambiguous: boolean;
  isValid: boolean;
};

const REQUIRED_ISELLER_HEADERS = [
  "judul produk",
  "hari",
  "tipe produk",
  "nomor sku",
  "nama varian",
  "channel",
  "akun",
  "jam",
  "harga",
  "pesanan",
  "unit terjual",
  "penjualan kotor",
  "pengembalian dana",
  "unit dikembalikan",
  "diskon",
  "promosi",
  "penjualan bersih",
  "pengguna",
] as const;

function normalize(value: unknown): string {
  return String(value ?? "")
    .normalize("NFKC")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ");
}

function validateIsellerHeaders(rows: unknown[][]): HeaderValidation {
  const normalizedRows = rows.map((row) => row.map(normalize));
  const existingAnchors = [
    "judul produk",
    "nomor sku",
    "unit terjual",
    "penjualan bersih",
    "unit dikembalikan",
  ];
  let headerIndex = normalizedRows.findIndex((headers) =>
    existingAnchors.every((anchor) => headers.includes(anchor))
  );
  let ambiguous = false;

  if (headerIndex < 0) {
    const scores = normalizedRows.map((headers, index) => ({
      index,
      score: REQUIRED_ISELLER_HEADERS.filter((header) =>
        headers.includes(header)
      ).length,
    }));
    const highestScore = Math.max(0, ...scores.map((item) => item.score));
    const candidates = scores.filter(
      (item) => item.score === highestScore && item.score >= 2
    );
    if (candidates.length === 1) {
      headerIndex = candidates[0].index;
    } else {
      ambiguous = candidates.length > 1;
    }
  }

  const headers = headerIndex < 0 ? [] : normalizedRows[headerIndex];
  const counts = new Map<string, number>();
  for (const header of headers) {
    if (header) counts.set(header, (counts.get(header) ?? 0) + 1);
  }
  const found = REQUIRED_ISELLER_HEADERS.filter(
    (header) => (counts.get(header) ?? 0) > 0
  );
  const missing = REQUIRED_ISELLER_HEADERS.filter(
    (header) => !counts.has(header)
  );
  const duplicates = [...counts.entries()]
    .filter(([, count]) => count > 1)
    .map(([header]) => header);
  const requiredSet = new Set<string>(REQUIRED_ISELLER_HEADERS);
  const unrecognized = headers.filter(
    (header) => header && !requiredSet.has(header)
  );

  return {
    headerIndex: headerIndex < 0 ? null : headerIndex,
    headers,
    found,
    missing,
    duplicates,
    unrecognized,
    ambiguous,
    isValid:
      headerIndex >= 0 &&
      !ambiguous &&
      missing.length === 0 &&
      duplicates.length === 0,
  };
}

function headerValidationError(validation: HeaderValidation): string {
  const details = [
    validation.missing.length
      ? `Kolom wajib kurang/salah nama: ${validation.missing.join(", ")}.`
      : "",
    validation.duplicates.length
      ? `Header duplikat: ${validation.duplicates.join(", ")}.`
      : "",
    validation.ambiguous
      ? "Baris header tidak dapat dikenali dengan pasti."
      : "",
    validation.headerIndex === null && !validation.ambiguous
      ? "Baris header iSeller tidak ditemukan."
      : "",
  ].filter(Boolean);

  return details.join(" ") || "Header Excel tidak valid.";
}

function parseNumber(value: unknown): number {
  if (typeof value === "number") return value;

  const text = String(value ?? "").trim();

  if (!text) return 0;

  const cleaned = text.replace(/[^\d,.-]/g, "");

  if (
    /^-?\d{1,3}(\.\d{3})+$/.test(cleaned)
  ) {
    return Number(cleaned.replace(/\./g, ""));
  }

  if (
    /^-?\d{1,3}(,\d{3})+$/.test(cleaned)
  ) {
    return Number(cleaned.replace(/,/g, ""));
  }

  return Number(cleaned.replace(",", "."));
}

function parseDate(value: unknown): string | null {
  if (value instanceof Date) {
    const y = value.getFullYear();
    const m = String(value.getMonth() + 1).padStart(2, "0");
    const d = String(value.getDate()).padStart(2, "0");
    return `${y}-${m}-${d}`;
  }

  if (typeof value === "number") {
    const date = new Date(
      Date.UTC(1899, 11, 30) +
      Math.floor(value) * 86400000
    );
    return Number.isNaN(date.getTime())
      ? null
      : date.toISOString().slice(0, 10);
  }

  const text = String(value ?? "").trim();

  const matched = text.match(
    /^([A-Za-z]+)\s+(\d{1,2}),\s*(\d{4})$/
  );

  if (matched) {
    const months = [
      "january", "february", "march",
      "april", "may", "june",
      "july", "august", "september",
      "october", "november", "december"
    ];

    const month = months.indexOf(
      matched[1].toLowerCase()
    );

    const day = Number(matched[2]);
    const year = Number(matched[3]);

    if (month < 0) return null;

    const date = new Date(Date.UTC(year, month, day));

    if (
      date.getUTCFullYear() !== year ||
      date.getUTCMonth() !== month ||
      date.getUTCDate() !== day
    ) return null;

    return date.toISOString().slice(0, 10);
  }

  const iso = text.match(
    /^(\d{4})-(\d{2})-(\d{2})$/
  );

  if (!iso) return null;

  const date = new Date(`${text}T00:00:00Z`);

  return !Number.isNaN(date.getTime()) &&
    date.toISOString().slice(0, 10) === text
      ? text
      : null;
}

function rupiah(value: number): string {
  return new Intl.NumberFormat("id-ID", {
    style: "currency",
    currency: "IDR",
    maximumFractionDigits: 0,
  }).format(value);
}

function integer(value: number): string {
  return new Intl.NumberFormat("id-ID").format(value);
}

// HP_SALES_GRAND_TOTAL_V21

function findVerifiedGrandTotal(
  rows: unknown[][],
  validation: HeaderValidation
): number | null {
  if (!validation.isValid || validation.headerIndex === null) {
    return null;
  }

  const headerIndex = validation.headerIndex;
  const headers = validation.headers;

  const aggregateFields = [
    "pesanan",
    "unit terjual",
    "penjualan kotor",
    "pengembalian dana",
    "unit dikembalikan",
    "diskon",
    "promosi",
    "penjualan bersih"
  ];

  const integerFields = new Set([
    "pesanan",
    "unit terjual",
    "unit dikembalikan"
  ]);

  const aggregateColumns = aggregateFields.map(
    field => headers.indexOf(field)
  );

  if (aggregateColumns.some(index => index < 0)) {
    return null;
  }

  const aggregateSet = new Set(aggregateColumns);

  const blank = (value: unknown) =>
    value == null || String(value).trim() === "";

  const blankRow = (row: unknown[] | undefined) =>
    !row || row.every(blank);

  let last = rows.length - 1;

  while (last > headerIndex && blankRow(rows[last])) {
    last--;
  }

  if (last <= headerIndex + 1) {
    return null;
  }

  const candidate = rows[last];

  // Every non-aggregate column must be empty.
  for (let col = 0; col < candidate.length; col++) {
    if (!aggregateSet.has(col) && !blank(candidate[col])) {
      return null;
    }
  }

  // All eight aggregate cells must contain valid numbers.
  const totals: number[] = [];

  for (let j = 0; j < aggregateColumns.length; j++) {
    const raw = candidate[aggregateColumns[j]];

    if (blank(raw)) {
      return null;
    }

    if (
      typeof raw !== "number" &&
      !/^[+-]?\d[\d.,]*$/.test(String(raw).trim())
    ) {
      return null;
    }

    const value = parseNumber(raw);

    if (!Number.isFinite(value)) {
      return null;
    }

    if (
      integerFields.has(aggregateFields[j]) &&
      !Number.isInteger(value)
    ) {
      return null;
    }

    totals.push(value);
  }

  const calculated = aggregateFields.map(() => 0);

  const identityColumns = [
    "judul produk",
    "nomor sku",
    "hari",
    "jam"
  ].map(field => headers.indexOf(field));

  const titleColumn = headers.indexOf("judul produk");

  let transactionCount = 0;

  for (let i = headerIndex + 1; i < last; i++) {
    const row = rows[i];

    if (blankRow(row)) {
      continue;
    }

    if (
      ["total", "totals"].includes(
        normalize(row[titleColumn])
      )
    ) {
      continue;
    }

    // Never silently ignore unidentified numeric rows.
    if (!identityColumns.some(col => !blank(row[col]))) {
      return null;
    }

    transactionCount++;

    for (let j = 0; j < aggregateColumns.length; j++) {
      const amount = parseNumber(
        row[aggregateColumns[j]]
      );

      if (!Number.isFinite(amount)) {
        return null;
      }

      calculated[j] += amount;
    }
  }

  if (transactionCount === 0) {
    return null;
  }

  // Confirm all totals against the source transactions.
  const matches = totals.every((value, index) => {
    const expected = calculated[index];

    if (integerFields.has(aggregateFields[index])) {
      return value === expected;
    }

    return Math.abs(value - expected) <= 0.02;
  });

  return matches ? last : null;
}

// HP_SALES_ERROR_V2

type SalesRowIssue = {
  row: number;
  kind: "invalid" | "duplicate";
  field: string;
  cell: string;
  value: string;
  reason: string;
  fix: string;
  title: string;
  sku: string;
  channel: string;
  date: string;
  duplicateOf?: number;
};

type SalesValidationReport = {
  total: number;
  valid: number;
  invalid: number;
  duplicate: number;
  issues: SalesRowIssue[];
};

class SalesValidationError extends Error {
  constructor(public report: SalesValidationReport) {
    super(
      `${report.invalid + report.duplicate} baris tidak valid atau duplikat. ` +
      "Import dibatalkan. Periksa detail kesalahan di bawah."
    );
    this.name = "SalesValidationError";
  }
}

function hpExcelColumn(index: number): string {
  let result = "";
  let n = index + 1;

  while (n > 0) {
    n--;
    result = String.fromCharCode(65 + n % 26) + result;
    n = Math.floor(n / 26);
  }

  return result;
}

function parseIseller(
  rows: unknown[][],
  headerValidation: HeaderValidation,
  verifiedFooterIndex: number | null =
    findVerifiedGrandTotal(rows, headerValidation)
): SaleRow[] {
  if (!headerValidation.isValid || headerValidation.headerIndex === null) {
    throw new Error(headerValidationError(headerValidation));
  }

  const headerIndex = headerValidation.headerIndex;
  const headers = headerValidation.headers;

  const column = (name: string) =>
    headers.indexOf(name);

  const get = (
    row: unknown[],
    name: string
  ): unknown => row[column(name)];

  const result: SaleRow[] = [];
  const keys = new Map<string, number>();

  let invalid = 0;
  const issues: SalesRowIssue[] = [];

  for (
    let i = headerIndex + 1;
    i < rows.length;
    i++
  ) {
    const row = rows[i];

    if (i === verifiedFooterIndex) continue;

    if (
      !row ||
      row.every(
        (v) =>
          v == null ||
          String(v).trim() === ""
      )
    ) continue;

    const title = String(
      get(row, "judul produk") ?? ""
    ).trim();

    if (
      ["total", "totals"].includes(normalize(title))
    ) continue;

    const sku = String(
      get(row, "nomor sku") ?? ""
    ).trim();

    const saleDate = parseDate(
      get(row, "hari")
    );

    const type = String(
      get(row, "tipe produk") ?? ""
    ).trim();

    const variant = String(
      get(row, "nama varian") ?? ""
    ).trim();

    const channel = String(
      get(row, "channel") ?? ""
    ).trim();

    const account = String(
      get(row, "akun") ?? ""
    ).trim();

    const sourceUser = String(
      get(row, "pengguna") ?? ""
    ).trim();

    const hour = String(
      get(row, "jam") ?? ""
    ).trim();

    const price = parseNumber(
      get(row, "harga")
    );

    const orders = parseNumber(
      get(row, "pesanan")
    );

    const units = parseNumber(
      get(row, "unit terjual")
    );

    const gross = parseNumber(
      get(row, "penjualan kotor")
    );

    const refund = parseNumber(
      get(row, "pengembalian dana")
    );

    const returned = parseNumber(
      get(row, "unit dikembalikan")
    );

    const discount = parseNumber(
      get(row, "diskon")
    );

    const promo = parseNumber(
      get(row, "promosi")
    );

    const net = parseNumber(
      get(row, "penjualan bersih")
    );

    const amounts = [
      price, orders, units, gross,
      refund, returned, discount,
      promo, net
    ];

    const invalidRow =
      !title ||
      !sku ||
      !saleDate ||
      !hour ||
      !amounts.every(Number.isFinite) ||
      ![orders, units, returned].every(
        Number.isInteger
      ) ||
      [
        price, orders, units, gross,
        refund, returned, discount, promo
      ].some((n) => n < 0) ||
      Math.abs(
        gross - refund - discount - promo - net
      ) > 0.02;

    if (invalidRow) {
      invalid++;

      const addIssue = (
        field: string,
        reason: string,
        fix: string
      ) => {
        issues.push({
          row: i + 1,
          kind: "invalid",
          field,
          cell: hpExcelColumn(column(field)) + (i + 1),
          value: String(get(row, field) ?? ""),
          reason,
          fix,
          title,
          sku,
          channel,
          date: saleDate ?? String(get(row, "hari") ?? "")
        });
      };

      if (!title) {
        addIssue(
          "judul produk",
          "Judul produk kosong",
          "Lengkapi nama produk sesuai laporan iSeller."
        );
      }

      if (!sku) {
        addIssue(
          "nomor sku",
          "SKU kosong",
          "Isi SKU iSeller yang benar sesuai produk dan varian."
        );
      }

      if (!saleDate) {
        addIssue(
          "hari",
          "Tanggal tidak valid",
          "Periksa tanggal pada laporan asli iSeller."
        );
      }

      if (!hour) {
        addIssue(
          "jam",
          "Jam penjualan kosong",
          "Lengkapi jam sesuai data asli iSeller."
        );
      }

      const numericFields = [
        { field: "harga", value: price },
        { field: "pesanan", value: orders },
        { field: "unit terjual", value: units },
        { field: "penjualan kotor", value: gross },
        { field: "pengembalian dana", value: refund },
        { field: "unit dikembalikan", value: returned },
        { field: "diskon", value: discount },
        { field: "promosi", value: promo },
        { field: "penjualan bersih", value: net }
      ];

      for (const item of numericFields) {
        if (!Number.isFinite(item.value)) {
          addIssue(
            item.field,
            "Angka tidak valid",
            "Periksa format angka pada sel Excel."
          );
          continue;
        }

        if (
          ["pesanan", "unit terjual", "unit dikembalikan"]
            .includes(item.field) &&
          !Number.isInteger(item.value)
        ) {
          addIssue(
            item.field,
            "Jumlah bukan bilangan bulat",
            "Cocokkan jumlah dengan data asli iSeller."
          );
        }

        if (
          item.field !== "penjualan bersih" &&
          item.value < 0
        ) {
          addIssue(
            item.field,
            "Nilai negatif tidak diperbolehkan",
            "Periksa nilai dan tanda angka pada laporan asli."
          );
        }
      }

      const expectedNet = gross - refund - discount - promo;

      if (Math.abs(expectedNet - net) > 0.02) {
        addIssue(
          "penjualan bersih",
          `Penjualan bersih tidak sesuai. Hasil perhitungan: ${expectedNet}; nilai laporan: ${net}.`,
          "Periksa penjualan kotor, refund, diskon, promosi dan penjualan bersih."
        );
      }

      continue;
    }

    const key = JSON.stringify([
      saleDate,
      sku.toLowerCase(),
      title.toLowerCase(),
      type.toLowerCase(),
      variant.toLowerCase(),
      channel.toLowerCase(),
      account.toLowerCase(),
      sourceUser.toLowerCase(),
      hour.toLowerCase(),
      price
    ]);

    if (keys.has(key)) {
      invalid++;

      const firstRow = keys.get(key)!;

      issues.push({
        row: i + 1,
        kind: "duplicate",
        field: "Kunci penjualan",
        cell: "A" + (i + 1),
        value: `${saleDate} | ${sku} | ${hour} | ${price}`,
        reason: `Kunci penjualan sama dengan baris ${firstRow}`,
        fix: "Bandingkan kedua baris dengan laporan asli. Jangan hapus sebelum dipastikan duplikat.",
        title,
        sku,
        channel,
        date: saleDate,
        duplicateOf: firstRow
      });

      continue;
    }

    keys.set(key, i + 1);

    result.push({
      source_row_no: i + 1,
      sale_date: saleDate,
      product_title: title,
      product_type: type,
      sku,
      variant_name: variant,
      source_channel: channel,
      source_account: account,
      source_user: sourceUser,
      sale_hour: hour,
      unit_price: price,
      orders_count: orders,
      units_sold: units,
      gross_sales: gross,
      refund_amount: refund,
      units_returned: returned,
      discount_amount: discount,
      promotion_amount: promo,
      net_sales: net
    });
  }

  if (invalid > 0) {
    const invalidRows = new Set(
      issues.filter(x => x.kind === "invalid").map(x => x.row)
    ).size;

    const duplicateRows = new Set(
      issues.filter(x => x.kind === "duplicate").map(x => x.row)
    ).size;

    throw new SalesValidationError({
      total: result.length + invalid,
      valid: result.length,
      invalid: invalidRows,
      duplicate: duplicateRows,
      issues
    });
  }

  if (!result.length) {
    throw new Error(
      "Tidak ada transaksi untuk diimpor."
    );
  }

  return result;
}

async function hashFile(file: File): Promise<string> {
  const buffer = await file.arrayBuffer();

  const digest = await crypto.subtle.digest(
    "SHA-256",
    buffer
  );

  return Array.from(new Uint8Array(digest))
    .map((value) => value.toString(16).padStart(2, "0"))
    .join("");
}

function SalesErrorPanel({
  report
}: {
  report: SalesValidationReport;
}) {
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState("all");
  const [page, setPage] = useState(1);
  const [copyStatus, setCopyStatus] = useState("");

  const filtered = useMemo(() => {
    const keyword = search.trim().toLowerCase();

    return report.issues.filter(issue =>
      (filter === "all" || issue.kind === filter) &&
      (!keyword || skuCodeContains(issue.sku,keyword)||[
        issue.row,
        issue.cell,
        issue.field,
        issue.title,
        issue.sku,
        issue.channel,
        issue.date,
        issue.value,
        issue.reason,
        issue.duplicateOf ?? ""
      ].join(" ").toLowerCase().includes(keyword))
    );
  }, [report, search, filter]);

  const pageSize = 25;
  const pages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const currentPage = Math.min(page, pages);

  const visible = filtered.slice(
    (currentPage - 1) * pageSize,
    currentPage * pageSize
  );

  function downloadReport() {
    const csvCell = (value: unknown) => {
      let text = String(value ?? "");

      // Prevent spreadsheet formula injection.
      if (/^\s*[=+\-@]|^[\t\r\n]/.test(text)) {
        text = "'" + text;
      }

      return '"' + text.replace(/"/g, '""') + '"';
    };

    const rows = [
      [
        "Sheet", "Baris Excel", "Sel", "Jenis",
        "Kolom", "Produk", "SKU", "Channel",
        "Tanggal", "Nilai asli", "Alasan",
        "Solusi", "Duplikat baris"
      ],
      ...report.issues.map(issue => [
        "Sheet pertama",
        issue.row,
        issue.cell,
        issue.kind === "duplicate" ? "Duplikat" : "Tidak valid",
        issue.field,
        issue.title,
        issue.sku,
        issue.channel,
        issue.date,
        issue.value,
        issue.reason,
        issue.fix,
        issue.duplicateOf ?? ""
      ])
    ];

    const csv = rows.map(row =>
      row.map(csvCell).join(";")
    ).join("\r\n");

    const blob = new Blob(
      ["\uFEFF", "sep=;\r\n", csv],
      { type: "text/csv;charset=utf-8;" }
    );

    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");

    link.href = url;
    link.download = "HiPRIMA-Sales-Import-Error-Report.csv";

    document.body.appendChild(link);
    link.click();
    link.remove();

    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function copyCell(cell: string) {
    try {
      await navigator.clipboard.writeText(cell);
      setCopyStatus(cell + " disalin. Gunakan Ctrl + G di Excel.");
    } catch {
      setCopyStatus("Salin manual posisi Excel: " + cell);
    }
  }

  return (
    <section
      id="sales-import-error-report"
      className="mt-6 min-w-0 overflow-hidden rounded-2xl border border-red-200 bg-white shadow-sm"
    >
      <div className="border-b border-red-100 bg-red-50 p-5">
        <p className="text-xs font-bold uppercase tracking-widest text-red-600">
          Smart Error Detection V2
        </p>
        <h3 className="mt-2 text-xl font-bold text-red-900">
          Validasi Import Gagal
        </h3>
        <p className="mt-2 text-sm text-red-700">
          Tidak ada data dari file ini yang diimpor.
          Perbaiki kesalahan di bawah lalu upload ulang.
        </p>
      </div>

      <div className="grid grid-cols-2 gap-3 p-4 lg:grid-cols-4">
        {[
          { label: "Total diperiksa", value: report.total, color: "text-slate-900" },
          { label: "Baris valid", value: report.valid, color: "text-emerald-700" },
          { label: "Baris tidak valid", value: report.invalid, color: "text-red-700" },
          { label: "Baris duplikat", value: report.duplicate, color: "text-amber-700" }
        ].map(item => (
          <div key={item.label} className="min-w-0 rounded-xl border bg-slate-50 p-4">
            <p className="text-xs text-slate-500">{item.label}</p>
            <p className={"mt-2 text-xl font-bold " + item.color}>
              {item.value.toLocaleString("id-ID")}
            </p>
          </div>
        ))}
      </div>

      <div className="px-4 pb-4 text-sm text-slate-600">
        {report.issues.length.toLocaleString("id-ID")} masalah ditemukan.
        Satu baris dapat memiliki beberapa kesalahan.
        Baris kosong dan total laporan tidak dihitung.
      </div>

      <div className="flex min-w-0 flex-wrap items-center gap-3 border-y p-4">
        <WmsSearchField
          type="search"
          aria-label="Cari kesalahan"
          value={search}
          onChange={event => {
            setSearch(event.target.value);
            setPage(1);
          }}
          placeholder="Cari baris, SKU, produk, atau error..."
          className="min-w-0 flex-1 rounded-xl border border-slate-300 px-4 py-3 text-sm"
         onClear={()=>{
            setSearch("");
            setPage(1);
          }}/>

        <select
          aria-label="Filter kesalahan"
          value={filter}
          onChange={event => {
            setFilter(event.target.value);
            setPage(1);
          }}
          className="rounded-xl border bg-white px-3 py-3 text-sm"
        >
          <option value="all">Semua Error</option>
          <option value="invalid">Data Tidak Valid</option>
          <option value="duplicate">Duplikat</option>
        </select>

        <button
          type="button"
          onClick={downloadReport}
          className="shrink-0 rounded-xl bg-emerald-700 px-4 py-3 text-sm font-semibold text-white hover:bg-emerald-800"
        >
          Download Error Report (CSV)
        </button>
      </div>

      <p aria-live="polite" className="px-4 pt-3 text-xs text-emerald-700">
        {copyStatus}
      </p>

      <div className="w-full overflow-x-auto">
        <table className="w-full min-w-[1050px] text-left text-sm">
          <thead className="bg-slate-100 text-xs text-slate-600">
            <tr>
              <th className="p-3">Baris Excel</th>
              <th className="p-3">Produk / SKU</th>
              <th className="p-3">Tanggal / Channel</th>
              <th className="p-3">Kolom / Nilai</th>
              <th className="p-3">Alasan & Solusi</th>
              <th className="p-3">Aksi</th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {visible.map((issue, index) => (
              <tr
                key={`${issue.row}-${issue.field}-${index}`}
                className="align-top hover:bg-slate-50"
              >
                <td className="whitespace-nowrap p-3">
                  <p className="font-bold text-red-700">
                    {issue.row}
                  </p>
                  <p className="mt-1 font-mono text-xs">
                    {issue.cell}
                  </p>
                  {issue.duplicateOf && (
                    <p className="mt-1 text-xs text-amber-700">
                      Referensi: {issue.duplicateOf}
                    </p>
                  )}
                </td>

                <td className="max-w-[230px] break-words p-3">
                  <p className="font-semibold">
                    {issue.title || "(Produk kosong)"}
                  </p>
                  <p className="mt-1 text-xs text-slate-500">
                    SKU: {issue.sku || "(Kosong)"}
                  </p>
                </td>

                <td className="p-3">
                  <p>{issue.date || "-"}</p>
                  <p className="mt-1 text-xs text-slate-500">
                    {issue.channel || "-"}
                  </p>
                </td>

                <td className="max-w-[200px] break-words p-3">
                  <p className="font-semibold capitalize">
                    {issue.field}
                  </p>
                  <p className="mt-1 font-mono text-xs text-red-700">
                    {issue.value || "(Kosong)"}
                  </p>
                </td>

                <td className="max-w-[320px] break-words p-3">
                  <p className="font-semibold text-red-700">
                    {issue.reason}
                  </p>
                  <p className="mt-2 text-xs leading-5 text-slate-600">
                    {issue.fix}
                  </p>
                </td>

                <td className="p-3">
                  <button
                    type="button"
                    onClick={() => void copyCell(issue.cell)}
                    className="whitespace-nowrap rounded-lg border border-slate-300 px-3 py-2 text-xs font-semibold hover:bg-slate-100"
                  >
                    Salin Sel
                  </button>
                </td>
              </tr>
            ))}

            {!visible.length && (
              <tr>
                <td colSpan={6} className="p-8 text-center text-slate-500">
                  Tidak ada error yang sesuai pencarian.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 border-t p-4 text-xs">
        <p className="text-slate-500">
          {filtered.length.toLocaleString("id-ID")} masalah |
          Halaman {currentPage} dari {pages}
        </p>

        <div className="flex gap-2">
          <button
            type="button"
            disabled={currentPage <= 1}
            onClick={() => setPage(currentPage - 1)}
            className="rounded-lg border px-3 py-2 disabled:opacity-30"
          >
            Sebelumnya
          </button>
          <button
            type="button"
            disabled={currentPage >= pages}
            onClick={() => setPage(currentPage + 1)}
            className="rounded-lg border px-3 py-2 disabled:opacity-30"
          >
            Berikutnya
          </button>
        </div>
      </div>

      <div className="border-t bg-slate-50 p-4 text-xs leading-6 text-slate-600">
        Cara memperbaiki: salin posisi sel, buka file asli di Excel,
        tekan Ctrl + G, paste posisi sel, lalu Enter.
        Validasi memakai sheet pertama sesuai proses import yang ada.
        Simpan file yang telah diperbaiki dan upload ulang.
      </div>
    </section>
  );
}

export default function SalesAnalyticsPage() {
  const supabase = useMemo(
    () => createClient(),
    []
  );

  const [file, setFile] = useState<File | null>(null);

  const [importMode,setImportMode] =
    useState<"regular"|"historical">("regular");

  const [historicalRows,setHistoricalRows] =
    useState<SaleRow[]|null>(null);
  const [historicalSource,setHistoricalSource] =
    useState<{name:string;hash:string}|null>(null);
  const [verifiedFooterRow, setVerifiedFooterRow] =
    useState<number | null>(null);
  const [validationReport, setValidationReport] =
    useState<SalesValidationReport | null>(null);
  const [preview, setPreview] = useState<SaleRow[]>([]);
  const [headerValidation, setHeaderValidation] =
    useState<HeaderValidation | null>(null);
  const [skippedExisting, setSkippedExisting] = useState(0);
  const [skippedToday, setSkippedToday] = useState(0);
  const [newestImportedDate, setNewestImportedDate] = useState<string | null>(null);

  const [parsing, setParsing] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [progress, setProgress] = useState(0);

  const [errorMessage, setErrorMessage] = useState("");
  const [successMessage, setSuccessMessage] = useState("");

  const [batches, setBatches] = useState<ImportBatch[]>([]);

  const [showAllHistory, setShowAllHistory] = useState(false);
  const [historyPage, setHistoryPage] = useState(1);
  const [historyTotal, setHistoryTotal] = useState(0);

  async function loadBatches() {
    const pageSize = showAllHistory ? 20 : 5;
    const currentPage = showAllHistory ? historyPage : 1;

    const from = (currentPage - 1) * pageSize;
    const to = from + pageSize - 1;

    const { data, error, count } = await supabase
      .from("iseller_import_batches")
      .select(
        "id,file_name,status,expected_rows,created_at,period_start,period_end",
        { count: "exact" }
      )
      .order("created_at", { ascending: false })
      .range(from, to);

    if (error) {
      setErrorMessage(error.message);
      return;
    }

    setBatches((data ?? []) as ImportBatch[]);
    setHistoryTotal(count ?? 0);
  }

  useEffect(() => {
    void Promise.resolve().then(loadBatches);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showAllHistory, historyPage]);

  async function handleFile(selected: File) {
    setHistoricalRows(null);
    setHistoricalSource(null);
    setVerifiedFooterRow(null);
    setValidationReport(null);
    setErrorMessage("");
    setSuccessMessage("");
    setPreview([]);
    setHeaderValidation(null);
    setSkippedExisting(0);
    setSkippedToday(0);
    setNewestImportedDate(null);
    setFile(null);
    setProgress(0);
    setParsing(true);

    try {
      if (!selected.name.toLowerCase().endsWith(".xlsx")) {
        throw new Error(
          "Gunakan file Excel .xlsx hasil export iSeller."
        );
      }

      const rows = (await readSheet(
        await readSafeXlsx(selected)
      )) as unknown as unknown[][];

      const validation = validateIsellerHeaders(rows);
      setHeaderValidation(validation);
      if (!validation.isValid) {
        throw new Error(headerValidationError(validation));
      }

      const footerIndex = findVerifiedGrandTotal(rows, validation);

      setVerifiedFooterRow(
        footerIndex === null ? null : footerIndex + 1
      );

      const parsed = parseIseller(
        rows,
        validation,
        footerIndex
      );

      if (importMode === "historical") {
        setHistoricalSource({name:selected.name,hash:await hashFile(selected)});
        setHistoricalRows(parsed);
        return;
      }

      const { data: latestBatch, error: latestError } = await supabase
        .from("iseller_import_batches")
        .select("period_end")
        .eq("status", "completed")
        .not("period_end", "is", null)
        .order("period_end", { ascending: false })
        .limit(1)
        .maybeSingle();

      if (latestError) throw new Error(latestError.message);

      const latestDate = latestBatch?.period_end ?? null;
      const jakartaParts = new Intl.DateTimeFormat("en-GB", {
        timeZone: "Asia/Jakarta",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
      }).formatToParts(new Date());
      const datePart = (type: string) =>
        jakartaParts.find((part) => part.type === type)?.value ?? "";
      const todayJakarta = `${datePart("year")}-${datePart("month")}-${datePart("day")}`;

      const newRows = parsed.filter(
        (row) => (!latestDate || row.sale_date > latestDate) &&
          row.sale_date < todayJakarta
      );

      const oldRows = parsed.filter(
        (row) => latestDate !== null && row.sale_date <= latestDate
      ).length;
      const todayRows = parsed.filter(
        (row) => row.sale_date >= todayJakarta
      ).length;

      if (newRows.length === 0) {
        throw new Error(
          `Tidak ada tanggal penjualan baru yang lengkap untuk diimport. ` +
          `Terakhir diimport: ${latestDate ?? "belum ada"}. ` +
          `${oldRows} baris lama dan ${todayRows} baris hari ini dilewati.`
        );
      }

      setFile(selected);
      setPreview(newRows);
      setSkippedExisting(oldRows);
      setSkippedToday(todayRows);
      setNewestImportedDate(latestDate);
    } catch (error) {
      if (error instanceof SalesValidationError) {
        setValidationReport(error.report);
      }

      setErrorMessage(
        error instanceof Error
          ? error.message
          : "Gagal membaca file Excel."
      );
    } finally {
      setParsing(false);
    }
  }


  const summary = useMemo(() => {
    if (!preview.length) return null;

    const dates = preview.map(
      (row) => row.sale_date
    );

    const sum = (
      getValue: (row: SaleRow) => number
    ) =>
      preview.reduce(
        (total, row) => total + getValue(row),
        0
      );

    return {
      rows: preview.length,

      sku: new Set(
        preview.map((row) => row.sku.toLowerCase())
      ).size,

      units: sum((row) => row.units_sold),

      returned: sum(
        (row) => row.units_returned
      ),

      orders: sum(
        (row) => row.orders_count
      ),

      gross: sum(
        (row) => row.gross_sales
      ),

      refunds: sum(
        (row) => row.refund_amount
      ),

      discount: sum(
        (row) => row.discount_amount
      ),

      promotion: sum(
        (row) => row.promotion_amount
      ),

      net: sum(
        (row) => row.net_sales
      ),

      types: new Set(
        preview.map(
          (row) => row.product_type
        ).filter(Boolean)
      ).size,

      hours: new Set(
        preview.map((row) => row.sale_hour)
      ).size,

      start: dates.reduce(
        (a, b) => a < b ? a : b
      ),

      end: dates.reduce(
        (a, b) => a > b ? a : b
      ),

      users: new Set(preview.map((row) => normalize(row.source_user)).filter(Boolean)).size,

      whatsapp: preview.filter((row) =>
        normalize(row.source_channel) === "pos" &&
        !/^BAZAR(?:\s|$)/i.test(row.product_title.trim()) &&
        normalize(row.source_user) === "admin online"
      ).length,

      offline: preview.filter((row) =>
        normalize(row.source_channel) === "pos" &&
        !/^BAZAR(?:\s|$)/i.test(row.product_title.trim()) &&
        normalize(row.source_user) === "kasir 1 store"
      ).length,

      unknownPos: preview.filter((row) =>
        normalize(row.source_channel) === "pos" &&
        !/^BAZAR(?:\s|$)/i.test(row.product_title.trim()) &&
        !["admin online", "kasir 1 store"].includes(normalize(row.source_user))
      ).length,

      bazar: preview.filter(
        (row) =>
          normalize(row.source_channel) === "pos" &&
          /^BAZAR(?:\s|$)/i.test(
            row.product_title.trim()
          )
      ).length
    };
  }, [preview]);

  async function handleImport() {
    if (importMode !== "regular") return;
    if (window.location.hostname !== "wms.hiprima.id") {
      setErrorMessage("Localhost hanya untuk validasi. Import data operasional melalui wms.hiprima.id.");
      return;
    }
    if (
      !file ||
      !summary ||
      !headerValidation?.isValid ||
      uploading
    ) return;

    setUploading(true);
    setProgress(0);
    setErrorMessage("");
    setSuccessMessage("");

    let createdBatchId: string | null = null;

    try {
      const {
        data: { user },
        error: authError,
      } = await supabase.auth.getUser();

      if (authError || !user) {
        throw new Error(
          "Sesi login tidak ditemukan."
        );
      }

      const fileHash = await hashFile(file);

      const { data: existing, error: checkError } =
        await supabase
          .from("iseller_import_batches")
          .select("id,status")
          .eq("file_sha256", fileHash)
          .maybeSingle();

      if (checkError) {
        throw new Error(checkError.message);
      }

      if (existing) {
        throw new Error(
          "File ini sudah pernah didaftarkan. " +
            "Import ulang dibatalkan untuk mencegah duplikasi."
        );
      }

      // Prevent importing overlapping reporting periods.
      // Existing completed imports remain untouched.
      const { data: overlapping, error: overlapError } =
        await supabase
          .from("iseller_import_batches")
          .select("file_name,period_start,period_end")
          .eq("status", "completed")
          .lte("period_start", summary.end)
          .gte("period_end", summary.start)
          .limit(1);

      if (overlapError) {
        throw new Error(overlapError.message);
      }

      if (overlapping && overlapping.length > 0) {
        const previous = overlapping[0];

        throw new Error(
          "Periode laporan bertumpang tindih dengan import sebelumnya: " +
          previous.file_name +
          " (" +
          previous.period_start +
          " s/d " +
          previous.period_end +
          "). Import dibatalkan untuk mencegah data ganda."
        );
      }

      const { data: batch, error: batchError } =
        await supabase
          .from("iseller_import_batches")
          .insert({
            file_name: file.name,
            file_sha256: fileHash,
            period_start: summary.start,
            period_end: summary.end,
            expected_rows: preview.length,
            status: "uploading",
            created_by: user.id,
          })
          .select("id")
          .single();

      if (batchError || !batch) {
        throw new Error(
          batchError?.message ??
            "Gagal membuat batch import."
        );
      }

      createdBatchId = batch.id;

      const chunkSize = 250;

      for (
        let offset = 0;
        offset < preview.length;
        offset += chunkSize
      ) {
        const chunk = preview
          .slice(offset, offset + chunkSize)
          .map((row) => ({
            ...row,
            import_id: createdBatchId,
          }));

        const { error } = await supabase
          .from("iseller_sales_daily")
          .insert(chunk);

        if (error) {
          throw new Error(error.message);
        }

        setProgress(
          Math.round(
            (Math.min(
              offset + chunkSize,
              preview.length
            ) /
              preview.length) *
              100
          )
        );
      }

      const { error: finalizeError } =
        await supabase.rpc("finalize_iseller_import", {
          p_import_id: createdBatchId,
        });

      if (finalizeError) {
        throw new Error(finalizeError.message);
      }

      createdBatchId = null;

      setSuccessMessage(
        `${integer(preview.length)} baris ` +
          "berhasil diimpor ke Sales Analytics."
      );

      setPreview([]);
      setFile(null);
      setSkippedExisting(0);
      setSkippedToday(0);
      setProgress(100);

      await loadBatches();
    } catch (error) {
      if (createdBatchId) {
        const { error: cleanupError } =
          await supabase
            .from("iseller_import_batches")
            .delete()
            .eq("id", createdBatchId)
            .eq("status", "uploading");

        if (cleanupError) {
          setErrorMessage(
            "Import gagal dan batch sementara belum " +
              "dapat dibersihkan: " +
              cleanupError.message
          );
          setUploading(false);
          return;
        }
      }

      setErrorMessage(
        error instanceof Error
          ? error.message
          : "Import gagal."
      );
    } finally {
      setUploading(false);
    }
  }

  return (
    <div className="min-h-screen w-full max-w-full overflow-x-clip bg-slate-50 text-slate-900">
      <div className="flex min-h-screen w-full max-w-full">
        <Sidebar />

        <main data-wms-module="sales" data-hp-v6="sales" className="min-w-0 max-w-full flex-1 overflow-x-hidden p-6 md:p-10">
          <div className="mx-auto w-full min-w-0 max-w-[1400px]">
            <div data-wms-sales-import-hero="" className="mb-8">
              <p className="text-sm text-slate-500">
                PT Prima Berkah Mulia
              </p>

              <h1 data-wms-page-title="" data-hp-v6-title="" className="mt-2 text-3xl font-bold">
                Analitik Penjualan
              </h1>

              <p className="mt-2 text-sm text-slate-500">
                Import data iSeller untuk analisis
                penjualan dan perencanaan produksi.
              </p>
              <div className="mt-5">
                <Link
                  href="/sales-analytics/dashboard"
                  className="inline-flex items-center rounded-xl bg-slate-900 px-5 py-3 text-sm font-semibold text-white hover:bg-slate-800"
                >
                  Buka Dashboard Analitik →
                </Link>
              </div>
            </div>

            {errorMessage && (
              <div className="mb-6 rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-700">
                {errorMessage}
              </div>
            )}

            {successMessage && (
              <div className="mb-6 rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-800">
                {successMessage}
              </div>
            )}

            <section className="mb-6 rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
              <h2 data-hp-v6-section="" className="text-lg font-semibold">
                Impor Excel iSeller
              </h2>

              <p className="mt-2 text-sm text-slate-500">
                Gunakan Export Root Table,
                format Excel 18 kolom (termasuk Pengguna) dan Semua Channel.
              </p>

              <div className="mt-5 grid grid-cols-1 gap-3 md:grid-cols-2">
                {([
                  ["regular","Impor Penjualan Harian","Impor penjualan harian seperti biasa."],
                  ["historical","Analisis Tahunan & Histori","Audit histori dan pratinjau backfill. Penulisan hanya setelah persetujuan."]
                ] as const).map(([mode,title,description])=>(
                  <button
                    key={mode}
                    type="button"
                    disabled={parsing || uploading}
                    aria-pressed={importMode===mode}
                    onClick={()=>{
                      if (importMode===mode) return;
                      setImportMode(mode);
                      setHistoricalRows(null);
                      setHistoricalSource(null);
                      setPreview([]);
                      setFile(null);
                      setHeaderValidation(null);
                      setValidationReport(null);
                      setVerifiedFooterRow(null);
                      setErrorMessage("");
                      setSuccessMessage("");
                      setSkippedExisting(0);
                      setSkippedToday(0);
                      setNewestImportedDate(null);
                      setProgress(0);
                    }}
                    className={
                      "min-w-0 rounded-2xl border p-4 text-left "+
                      (importMode===mode
                        ?"border-wms-teal bg-wms-mint/30"
                        :"border-slate-200 bg-white")
                    }
                  >
                    <p className="font-bold">{title}</p>
                    <p className="mt-2 text-xs text-slate-500">
                      {description}
                    </p>
                  </button>
                ))}
              </div>

              <div id="iseller-header-checklist" className="mt-4 rounded-xl border border-slate-200 bg-slate-50 p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 data-hp-v6-section="" className="text-sm font-bold">
                    18 Kolom Wajib iSeller
                  </h3>
                  <span className="rounded-lg bg-blue-100 px-3 py-1 text-xs font-semibold text-blue-800">
                    Urutan Kolom Bebas
                  </span>
                </div>

                <p className="mt-2 text-xs text-slate-500">
                  Pastikan semua nama kolom berikut dipilih saat export iSeller.
                </p>

                <ol className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
                  {REQUIRED_ISELLER_HEADERS.map((header, index) => {
                    const found = headerValidation?.found.includes(header);
                    const duplicate = headerValidation?.duplicates.includes(header);

                    const style = !headerValidation
                      ? "border-slate-200 bg-white text-slate-700"
                      : found && !duplicate
                        ? "border-emerald-200 bg-emerald-50 text-emerald-800"
                        : "border-red-200 bg-red-50 text-red-800";

                    return (
                      <li
                        key={header}
                        className={`flex min-w-0 items-center gap-2 rounded-lg border px-3 py-2 text-sm ${style}`}
                      >
                        <span className="shrink-0">
                          {!headerValidation ? (
                            <><Circle size={16} aria-hidden="true" className="text-slate-400" /><span className="sr-only">Belum diperiksa</span></>
                          ) : found && !duplicate ? (
                            <><CircleCheck size={16} aria-hidden="true" className="text-emerald-700" /><span className="sr-only">Valid</span></>
                          ) : (
                            <><CircleX size={16} aria-hidden="true" className="text-red-700" /><span className="sr-only">Tidak valid</span></>
                          )}
                        </span>
                        <span className="capitalize">
                          {index + 1}. {header}
                          {duplicate ? " (duplikat)" : ""}
                        </span>
                      </li>
                    );
                  })}
                </ol>

                <p className="mt-3 text-xs text-slate-500">
                  {headerValidation
                    ? `${headerValidation.found.length}/18 kolom ditemukan.`
                    : "Validasi otomatis setelah file Excel dipilih."}
                </p>
              </div>

              <div data-wms-sales-upload="" className="mt-5 min-w-0 rounded-2xl border border-dashed border-wms-teal/50 bg-wms-mint/15 p-5">
                <label htmlFor="iseller-sales-file" className={`flex min-w-0 flex-col items-center gap-2 text-center ${uploading || parsing ? "cursor-not-allowed opacity-60" : "cursor-pointer"}`}>
                  <span className="rounded-xl bg-wms-mint/70 p-3 text-wms-teal"><FileSpreadsheet size={28} aria-hidden="true" /></span>
                  <span className="font-semibold">Pilih file Excel iSeller</span>
                  <span className="max-w-full break-all text-xs text-slate-500">{file ? file.name : "Format .xlsx · validasi otomatis"}</span>
                  <span className="inline-flex items-center gap-2 rounded-xl bg-wms-teal px-4 py-3 text-sm font-semibold text-white"><Upload size={16} aria-hidden="true" />{parsing ? "Memvalidasi…" : uploading ? "Mengimpor…" : "Pilih File Excel"}</span>
                </label>
                <input
                  id="iseller-sales-file"
                  aria-label="Pilih file Excel iSeller"
                  type="file"
                  accept=".xlsx"
                  disabled={uploading || parsing}
                  onChange={(event) => {
                    const selected =
                      event.target.files?.[0];

                    if (selected) {
                      void handleFile(selected);
                    }

                    event.target.value = "";
                  }}
                  className="sr-only"
                />
              </div>

              {parsing && (
                <p className="mt-4 text-sm text-slate-500">
                  Membaca dan memvalidasi Excel...
                </p>
              )}

              {headerValidation && (
                <div
                  role="status"
                  className={`mt-4 rounded-xl border p-4 text-sm ${
                    headerValidation.isValid
                      ? "border-emerald-300 bg-emerald-50 text-emerald-900"
                      : "border-red-300 bg-red-50 text-red-900"
                  }`}
                >
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <h3 data-hp-v6-section="" className="font-bold">
                      Header {headerValidation.isValid ? "VALID" : "TIDAK VALID"}
                    </h3>
                    <p className="font-semibold">
                      {headerValidation.found.length}/{REQUIRED_ISELLER_HEADERS.length} kolom wajib ditemukan
                    </p>
                  </div>
                  {headerValidation.ambiguous && (
                    <p className="mt-2">
                      Baris header tidak dapat dikenali dengan pasti. Pastikan seluruh header berada pada satu baris.
                    </p>
                  )}
                  {headerValidation.headerIndex !== null && (
                    <p className="mt-1 text-xs">
                      Baris header Excel: {headerValidation.headerIndex + 1}. Posisi kolom pada file bebas; nama header harus cocok.
                    </p>
                  )}


                  {headerValidation.missing.length > 0 && (
                    <p className="mt-3">
                      <strong>Kurang atau salah nama:</strong>{" "}
                      {headerValidation.missing.join(", ")}
                    </p>
                  )}
                  {headerValidation.duplicates.length > 0 && (
                    <p className="mt-2">
                      <strong>Header duplikat:</strong>{" "}
                      {headerValidation.duplicates.join(", ")}
                    </p>
                  )}
                  {headerValidation.unrecognized.length > 0 && (
                    <p className="mt-2">
                      <strong>
                        {headerValidation.missing.length > 0
                          ? "Header lain / kemungkinan salah nama (atau kolom tambahan):"
                          : "Kolom tambahan yang tidak dipakai:"}
                      </strong>{" "}
                      {headerValidation.unrecognized.join(", ")}
                    </p>
                  )}
                </div>
              )}

              {verifiedFooterRow !== null && (
                <div
                  role="status"
                  className="mt-5 min-w-0 rounded-2xl border border-emerald-200 bg-emerald-50 p-4 text-emerald-900"
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="rounded-full bg-emerald-100 px-3 py-1 text-xs font-bold text-emerald-800">
                      VERIFIED
                    </span>
                    <h3 className="text-sm font-bold">
                      Grand Total iSeller Terdeteksi
                    </h3>
                  </div>

                  <p className="mt-2 text-sm leading-6">
                    Baris Excel {verifiedFooterRow.toLocaleString("id-ID")}
                    {" "}merupakan rekap total laporan dan
                    dilewati otomatis setelah seluruh delapan
                    nilai rekap cocok dengan data transaksi.
                  </p>

                  <p className="mt-1 text-xs text-emerald-700">
                    Tidak perlu menghapus baris total dari Excel.
                    Tidak ada transaksi penjualan yang dihapus.
                  </p>
                </div>
              )}

              {validationReport && (
                <SalesErrorPanel report={validationReport} />
              )}

              {importMode==="historical" && historicalRows && historicalSource && (
                <HistoricalSalesAudit rows={historicalRows} source={historicalSource}/>
              )}

              {importMode==="regular" && summary && (
                <div className="mt-6">
                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
                    {[
                      ["Baris Data", integer(summary.rows)],
                      ["SKU Unik", integer(summary.sku)],
                      ["Pengguna Unik", integer(summary.users)],
                      ["Baris WhatsApp", integer(summary.whatsapp)],
                      ["Baris Offline Store", integer(summary.offline)],
                      ["POS Perlu Review", integer(summary.unknownPos)],
                      ["Baris Lama Dilewati", integer(skippedExisting)],
                      ["Unit Terjual", integer(summary.units)],
                      [
                        "Penjualan Kotor",
                        rupiah(summary.gross),
                      ],
                      [
                        "Pengembalian Dana",
                        rupiah(summary.refunds),
                      ],
                      [
                        "Jumlah Pesanan (agregat)",
                        integer(summary.orders),
                      ],
                      [
                        "Unit Dikembalikan",
                        integer(summary.returned),
                      ],
                      ["Diskon", rupiah(summary.discount)],
                      ["Promosi", rupiah(summary.promotion)],
                      [
                        "Penjualan Bersih",
                        rupiah(summary.net),
                      ],
                      [
                        "Kategori Produk",
                        integer(summary.types),
                      ],
                      [
                        "Jam Penjualan",
                        integer(summary.hours),
                      ],
                      [
                        "Baris Bazar",
                        integer(summary.bazar),
                      ],
                      [
                        "Periode",
                        `${summary.start} s/d ${summary.end}`,
                      ],
                    ].map(([label, value]) => (
                      <div
                        key={label}
                        className="min-w-0 rounded-xl border border-slate-200 bg-slate-50 p-4"
                      >
                        <div className="text-xs text-slate-500">
                          {label}
                        </div>

                        <div className="mt-2 break-words text-lg font-bold">
                          {value}
                        </div>
                      </div>
                    ))}
                  </div>

                  <div className="mt-5 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
                    Data ini hanya untuk analitik.
                    Import tidak akan mengurangi stok.
                    BAZAR diprioritaskan, Admin Online = WhatsApp,
                    Kasir 1 Store = Offline Store.
                    POS dengan pengguna lain masih perlu review.
                    {newestImportedDate && (
                      <span className="mt-2 block">
                        Impor terakhir sampai {newestImportedDate}. Data tanggal sebelumnya
                        ({integer(skippedExisting)} baris) dilewati otomatis.
                      </span>
                    )}
                    {skippedToday > 0 && (
                      <span className="mt-2 block">
                        {integer(skippedToday)} baris hari ini dilewati karena belum sehari penuh.
                      </span>
                    )}
                  </div>

                  <button
                    type="button"
                    disabled={
                      uploading ||
                      parsing ||
                      !headerValidation?.isValid ||
                      !file
                    }
                    onClick={() => void handleImport()}
                    className="mt-5 rounded-xl bg-slate-900 px-6 py-3 text-sm font-semibold text-white disabled:opacity-50"
                  >
                    {uploading
                      ? `Mengimpor... ${progress}%`
                      : "Import Data ke WMS"}
                  </button>
                </div>
              )}
            </section>

            <section className="w-full min-w-0 overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
              <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 p-6">
                <div>
                  <h2 data-hp-v6-section="" className="text-lg font-semibold">
                    Riwayat Import
                  </h2>

                  <p className="mt-1 text-sm text-slate-500">
                    {showAllHistory
                      ? `${historyTotal} riwayat import`
                      : "5 import terbaru"}
                  </p>
                </div>

                <button
                  type="button"
                  onClick={() => {
                    setShowAllHistory(!showAllHistory);
                    setHistoryPage(1);
                  }}
                  className="shrink-0 rounded-xl border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
                >
                  {showAllHistory
                    ? "Tampilkan 5 Terbaru"
                    : "Lihat Semua Riwayat"}
                </button>
              </div>

              <div className="w-full overflow-x-auto">
                <table data-hp-v6-table="" className="w-full min-w-[780px] text-left text-sm">
                  <thead className="bg-slate-50 text-slate-500">
                    <tr>
                      <th className="p-4">Tanggal Import</th>
                      <th className="p-4">Nama File</th>
                      <th className="p-4">Periode Data</th>
                      <th className="p-4">Baris</th>
                      <th className="p-4">Status</th>
                    </tr>
                  </thead>

                  <tbody className="divide-y divide-slate-100">
                    {batches.map((batch) => (
                      <tr key={batch.id}>
                        <td className="whitespace-nowrap p-4">
                          {new Date(
                            batch.created_at
                          ).toLocaleString("id-ID")}
                        </td>

                        <td className="max-w-[280px] break-all p-4">
                          {batch.file_name}
                        </td>

                        <td className="whitespace-nowrap p-4">
                          {batch.period_start && batch.period_end
                            ? `${batch.period_start} s/d ${batch.period_end}`
                            : "-"}
                        </td>

                        <td className="whitespace-nowrap p-4">
                          {integer(batch.expected_rows)}
                        </td>

                        <td className="p-4">
                          <span className={
                            batch.status === "completed"
                              ? "rounded-lg bg-emerald-50 px-3 py-1 text-xs font-semibold text-emerald-700"
                              : batch.status === "failed"
                              ? "rounded-lg bg-red-50 px-3 py-1 text-xs font-semibold text-red-700"
                              : "rounded-lg bg-amber-50 px-3 py-1 text-xs font-semibold text-amber-700"
                          }>
                            {batch.status === "completed"
                              ? "Berhasil"
                              : batch.status === "failed"
                              ? "Gagal"
                              : "Diproses"}
                          </span>
                        </td>
                      </tr>
                    ))}

                    {batches.length === 0 && (
                      <tr>
                        <td
                          colSpan={5}
                          className="p-10 text-center text-slate-500"
                        >
                          Belum ada histori import.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>

              {showAllHistory && historyTotal > 20 && (
                <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 p-4">
                  <p className="text-sm text-slate-500">
                    Halaman {historyPage} dari{" "}
                    {Math.ceil(historyTotal / 20)}
                  </p>

                  <div className="flex gap-2">
                    <button
                      type="button"
                      disabled={historyPage <= 1}
                      onClick={() =>
                        setHistoryPage((page) =>
                          Math.max(1, page - 1)
                        )
                      }
                      className="rounded-lg border border-slate-300 px-4 py-2 text-sm disabled:opacity-40"
                    >
                      Previous
                    </button>

                    <button
                      type="button"
                      disabled={
                        historyPage >= Math.ceil(historyTotal / 20)
                      }
                      onClick={() =>
                        setHistoryPage((page) => page + 1)
                      }
                      className="rounded-lg border border-slate-300 px-4 py-2 text-sm disabled:opacity-40"
                    >
                      Next
                    </button>
                  </div>
                </div>
              )}
            </section>
          </div>
        </main>
      </div>
    </div>
  );
}
