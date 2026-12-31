"use client";
import {skuCodeContains} from "@/utils/sku-search";


import {
  FormEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  Activity,
  Archive,
  ArrowLeftRight,
  ArrowLeft,
  PackageSearch,
  ArrowDown,
  ArrowUp,
  CircleAlert,
  CircleCheck,
  Download,
  FileClock,
  PackageMinus,
  PackagePlus,
  Printer,
  RotateCcw,
  SlidersHorizontal,
  Warehouse,
} from "lucide-react";
import Sidebar from "@/components/Sidebar";
import {
  WmsEmptyState,
  WmsLoadingState,
  WmsMetricCard,
  WmsPageHeader,
} from "@/components/wms/DesignSystem";
import {
  WarehouseScope,
  type WarehousePageProps,
} from "@/components/WarehouseScope";
import { downloadMovementExcel, excelDateWib } from "./movementExport";
import { openMovementPrint } from "./postedPrint";
import {VendorRepairLine, VendorRepairQueue, vendorDefectMax, isVendorDefect, type VendorDocument} from "./VendorRepairTracking";
import { createClient } from "@/utils/supabase/client";
import {
  classifyMovements,
  outboundGroup,
  outboundLabel,
  type MovementRow,
  type MovementTab,
  type RuntimePhase,
} from "./movementHistory";
import {WmsSearchField,WmsActionIcon} from "@/components/wms/SearchControls";
import "./movement.css";
import "./stock-fx.css";
import { StockFx, useExitAnim } from "./StockFx";
import { CountMemory, useCountUp } from "@/components/hiprima/lib/motion";
import type { ComponentProps } from "react";

/* KPI card that counts up when it is really seen (tahap 1). The wrapper is the observed
   element and the glass card; WmsMetricCard itself is unchanged. */
function CountMetric({ n, loading, memKey, label, icon, accent }: {
  n: number; loading: boolean; memKey: string;
  label: string; icon: ComponentProps<typeof WmsMetricCard>["icon"]; accent: ComponentProps<typeof WmsMetricCard>["accent"];
}) {
  const ref = useRef<HTMLDivElement>(null);
  const shown = useCountUp(loading ? null : n, ref, 900, memKey);
  return (
    <div ref={ref} className="sfx-card sfx-lift mv-kpi" data-loading={loading || undefined}>
      <WmsMetricCard label={label} value={loading ? "…" : Math.round(shown ?? n).toLocaleString("id-ID")} icon={icon} accent={accent} />
    </div>
  );
}


type AppRole =
  | "owner"
  | "admin"
  | "warehouse_manager"
  | "operational_manager"
  | "sales_coordinator"
  | "warehouse_staff"
  | "viewer";

type VendorPrint = VendorDocument;
const isDefect = isVendorDefect;
const canTrackVendor = (role: AppRole | null) =>
  role !== null && ["owner","admin","warehouse_manager","warehouse_staff"].includes(role);

type MovementFilters = {
  search: string;
  type: string;
  reference: string;
  salesChannel: string;
  outbound: "" | "sale" | "non_sale" | "unknown";
  dateFrom: string;
  dateTo: string;
};

const movementLabels: Record<string, string> = {
  opening: "Stok Awal",
  inbound: "Barang Masuk",
  outbound: "Barang Keluar",
  transfer: "Transfer",
  adjustment_in: "Penyesuaian Masuk",
  adjustment_out: "Penyesuaian Keluar",
  return_in: "Retur Masuk",
  return_out: "Retur Keluar",
};

const qtyToneIn = new Set(["opening", "inbound", "adjustment_in", "return_in"]);
const qtyToneOut = new Set(["outbound", "adjustment_out", "return_out"]);
const qtyTone = (type: string) => qtyToneIn.has(type) ? "is-in" : qtyToneOut.has(type) ? "is-out" : "is-neutral";

const movementPageSize = 500;
const outboundFilterLabels = {sale:"Penjualan",non_sale:"Non-penjualan",unknown:"Belum terklasifikasi"} as const;
const tabLabels: Record<MovementTab, string> = {
  operational: "Operasional",
  migration: "Migrasi Stok",
  archive: "Arsip Lama",
  unclassified: "Perlu Verifikasi",
};

const officialSalesChannels = [
  "TikTok Shop",
  "Shopee",
  "Tokopedia",
  "Lazada",
  "Website",
  "WhatsApp",
  "Offline Store",
  "Bazaar/Event",
  "Wholesale/Reseller",
  "Other",
];

const emptyFilters: MovementFilters = {
  search: "",
  type: "",
  reference: "",
  salesChannel: "",
  outbound: "",
  dateFrom: "",
  dateTo: "",
};

function isAppRole(value: string): value is AppRole {
  return [
    "owner",
    "admin",
    "warehouse_manager",
    "operational_manager",
    "sales_coordinator",
    "warehouse_staff",
    "viewer",
  ].includes(value);
}

function localDate(value: string) {
  return new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Asia/Jakarta",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(value));
}

function subscribeToSearchQuery(onChange: () => void) {
  window.addEventListener("popstate", onChange);
  return () => window.removeEventListener("popstate", onChange);
}

function getSearchQuerySnapshot() {
  return new URLSearchParams(window.location.search).get("q")?.trim() ?? "";
}

export default function MovementWorkspace({vendorOnly=false}: {vendorOnly?:boolean}) {
  return (
    <WarehouseScope
      history
      render={(props) => (
        <ScopedPage key={props.warehouseId || "ALL"} vendorOnly={vendorOnly} {...props} />
      )}
    />
  );
}

function ScopedPage({
  warehouseId,
  warehouseName,
  renderWarehousePicker,
  vendorOnly,
}: WarehousePageProps & {vendorOnly:boolean}) {
  const router = useRouter();
  const supabase = useMemo(() => createClient(), []);
  const searchQuery = useSyncExternalStore(
    subscribeToSearchQuery,
    getSearchQuerySnapshot,
    () => "",
  );
  const [actorNames, setActorNames] = useState<Record<string, string>>({});
  const [actorSnapshot, setActorSnapshot] = useState<{rows: MovementRow[]; role: AppRole | null} | null>(null);
  const [printNotice, setPrintNotice] = useState("");
  const [printAllTabs, setPrintAllTabs] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const filterExit = useExitAnim(filtersOpen);
  const [excelBusy, setExcelBusy] = useState(false);
  const [vendor, setVendor] = useState<VendorPrint | null>(null);
  const [vendorName, setVendorName] = useState("");
  const [vendorDefects, setVendorDefects] = useState<Record<number,string>>({});
  const [vendorBusy, setVendorBusy] = useState(false);
  const vendorDialog = useRef<HTMLDialogElement>(null);
  const vendorRun = useRef(0);
  const [vendorError, setVendorError] = useState("");
  const [vendorReference, setVendorReference] = useState("");
  const [vendorMovement, setVendorMovement] = useState("");
  const [vendorTracking, setVendorTracking] = useState(false);
  const [vendorRefresh, setVendorRefresh] = useState(0);
  const [storeWrite,setStoreWrite]=useState(false);
  const [userRole, setUserRole] = useState<AppRole | null>(null);
  const [phase, setPhase] = useState<RuntimePhase | null>(null);
  const [goLiveAt, setGoLiveAt] = useState<string | null>(null);
  const [movements, setMovements] = useState<MovementRow[]>([]);
  const actorsBusy = actorSnapshot?.rows !== movements || actorSnapshot?.role !== userRole;
  const [tab, setTab] = useState<MovementTab>("operational");
  const [pageSize, setPageSize] = useState(10);
  const [currentPage, setCurrentPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState("");
  const [searchInput, setSearchInput] = useState("");
  const [searchDirty, setSearchDirty] = useState(false);
  const [searchSubmitted, setSearchSubmitted] = useState(false);
  const [typeInput, setTypeInput] = useState("");
  useEffect(()=>{
    const key=location.pathname.split("/").filter(Boolean).at(-1)?.replaceAll("-","_")??"";
    if(Object.prototype.hasOwnProperty.call(movementLabels,key)||key==="adjustment"){
      setTypeInput(key);setFilters(old=>({...old,type:key}));
    }
  },[]);
  const [referenceInput, setReferenceInput] = useState("");
  const [channelInput, setChannelInput] = useState("");
  const [outboundInput, setOutboundInput] = useState<MovementFilters["outbound"]>("");
  const [dateFromInput, setDateFromInput] = useState("");
  const [dateToInput, setDateToInput] = useState("");
  const [filters, setFilters] = useState<MovementFilters>(emptyFilters);

  useEffect(() => {
    let valid = true;
    setActorNames({});
    const ids = [...new Set(movements.map(r => r.created_by).filter((id): id is string => !!id))];
    async function loadNames() {
      const names: Record<string,string> = Object.create(null);
      for (let i=0; i<ids.length && valid; i+=100) {
        const batch = ids.slice(i,i+100);
        if (userRole === "owner" || userRole === "admin") {
          const {data,error} = await supabase.rpc("wms_movement_audit_actor_names",{p_actor_ids:batch});
          if (!error && Array.isArray(data)) {
            for (const p of data) if (p.actor_name) names[p.actor_id] = p.actor_name;
            continue;
          }
        }
        const {data} = await supabase.from("profiles").select("id,full_name").in("id",batch);
        for (const p of data ?? []) if (p.full_name) names[p.id] = p.full_name;
      }
      if (valid) setActorNames(names);
    }
    void loadNames().catch(() => {}).finally(() => { if (valid) setActorSnapshot({rows:movements,role:userRole}); });
    return () => { valid = false; };
  }, [movements, supabase, userRole]);

  const loadMovements = useCallback(async () => {
    setLoading(true);
    setErrorMessage("");

    try {
      const {
        data: { user },
        error: authError,
      } = await supabase.auth.getUser();

      if (authError) throw Error(authError.message);
      if (!user) {
        router.replace("/login");
        return;
      }

      const { data: profile, error: profileError } = await supabase
        .from("profiles")
        .select("role, is_active")
        .eq("id", user.id)
        .single();

      if (profileError) throw Error(profileError.message);
      if (!profile) throw Error("Profile WMS tidak ditemukan.");
      if (!profile.is_active) throw Error("Akun WMS tidak aktif.");
      if (!isAppRole(profile.role)) {
        throw Error("Role akun WMS tidak dikenali.");
      }
      if (vendorOnly) {
        setUserRole(profile.role);
        return;
      }
      if(["sales_coordinator","operational_manager"].includes(profile.role)){
        const grant=await supabase.rpc("wms_sc_my_store");
        setStoreWrite(!grant.error&&grant.data===true);
      }
      setUserRole(profile.role);

      const { data: runtimeData, error: runtimeError } =
        profile.role==="sales_coordinator" ? await supabase.rpc("wms_scom_read_v1",{op:"runtime",wh:warehouseId||null}) : await supabase.rpc("wms_control_state");
      if (runtimeError) throw Error(runtimeError.message);

      const runtime = runtimeData as { phase?: RuntimePhase } | null;
      if (
        !runtime?.phase ||
        !["PREPARATION", "IMPORTING", "READY", "LIVE"].includes(
          runtime.phase,
        )
      ) {
        throw Error("Status runtime WMS tidak valid.");
      }
      setPhase(runtime.phase);

      let activationTime: string | null = null;
      if (runtime.phase === "LIVE") {
        const { data, error } = profile.role==="sales_coordinator" ? {data:runtimeData.activation,error:null} : await supabase.rpc(
          "wms_stock_movement_go_live_at",
        );
        if (error) {
          throw Error(
            `Timestamp Go Live resmi tidak dapat dibaca. Tinjau SQL terpisah V4.7.4 terlebih dahulu. Detail: ${error.message}`,
          );
        }
        if (typeof data !== "string" || Number.isNaN(Date.parse(data))) {
          throw Error("Timestamp Go Live resmi tidak valid.");
        }
        activationTime = data;
      }

      let loadedRows: MovementRow[] | null = null;
      let lastPagingError = "Jumlah histori berubah saat sedang dimuat.";

      for (let attempt = 0; attempt < 3 && !loadedRows; attempt += 1) {
        let expectedCount: number | null = null;
        let offset = 0;
        const pageRows: MovementRow[] = [];
        const movementIds = new Set<string>();
        let restart = false;

        while (expectedCount === null || offset < expectedCount) {
          const { data, error } = await supabase.rpc(
            profile.role==="sales_coordinator" ? "wms_scom_movement_tracking_v2" : "wms_stock_movements_tracking_v2",
            {p_warehouse_id:warehouseId||null,p_offset:offset},
          );
          if (error) throw Error(error.message);

          const page = (data ?? []) as MovementRow[];
          const pageCount = Number(page[0]?.total_count ?? 0);

          if (!Number.isSafeInteger(pageCount) || pageCount < 0) {
            throw Error("Jumlah histori movement dari server tidak valid.");
          }

          if (expectedCount === null) expectedCount = pageCount;
          if (pageCount !== expectedCount) {
            lastPagingError =
              "Jumlah histori berubah saat sedang dimuat; pemuatan akan dicoba ulang.";
            restart = true;
            break;
          }

          if (pageCount === 0) {
            if (page.length !== 0) {
              throw Error("Data histori kosong memiliki jumlah yang tidak valid.");
            }
            break;
          }

          if (page.length === 0 || page.length > movementPageSize) {
            lastPagingError =
              "Halaman histori tidak lengkap; pemuatan akan dicoba ulang.";
            restart = true;
            break;
          }

          if (page.some((row) => movementIds.has(row.movement_id))) {
            lastPagingError =
              "Paginasi histori tumpang tindih; pemuatan akan dicoba ulang.";
            restart = true;
            break;
          }

          for (const row of page) {
            movementIds.add(row.movement_id);
            pageRows.push(row);
          }
          offset += page.length;

          if (offset < expectedCount && page.length < movementPageSize) {
            lastPagingError =
              "Paginasi histori tidak mencakup seluruh data; pemuatan akan dicoba ulang.";
            restart = true;
            break;
          }
        }

        if (restart) continue;

        if (expectedCount === 0 || pageRows.length === expectedCount) {
          loadedRows = pageRows;
        } else {
          lastPagingError =
            "Rekonsiliasi histori tidak cocok; pemuatan akan dicoba ulang.";
        }
      }

      if (!loadedRows) {
        throw Error(`${lastPagingError} Silakan muat ulang halaman.`);
      }

      setMovements(loadedRows);
      setGoLiveAt(activationTime);
      setCurrentPage(1);
    } catch (error) {
      setMovements([]);
      setGoLiveAt(null);
      setPhase(null);
      setUserRole(null);
      setErrorMessage(
        error instanceof Error ? error.message : String(error),
      );
    } finally {
      setLoading(false);
    }
  }, [router, supabase, warehouseId, vendorOnly]);

  useEffect(() => {
    void Promise.resolve().then(loadMovements);
  }, [loadMovements]);

  const classified = useMemo(
    () => classifyMovements(movements, phase, goLiveAt),
    [goLiveAt, movements, phase],
  );

  const channels = useMemo(
    () => {
      const historicalChannels = movements
        .map((movement) => movement.sales_channel?.trim())
        .filter((channel): channel is string => Boolean(channel));
      const official = new Set(officialSalesChannels);
      const legacyChannels = Array.from(new Set(historicalChannels))
        .filter((channel) => !official.has(channel))
        .sort((left, right) => left.localeCompare(right, "id"));
      return [...officialSalesChannels, ...legacyChannels];
    },
    [movements],
  );

  const effectiveFilters = useMemo(
    () => ({
      ...filters,
      search: searchSubmitted ? filters.search : searchQuery,
    }),
    [filters, searchQuery, searchSubmitted],
  );

  const matchesFilters = useCallback((movement: MovementRow) => {
    const searchTerm = effectiveFilters.search.toLocaleLowerCase("id-ID");
    const referenceTerm = effectiveFilters.reference.toLocaleLowerCase("id-ID");
      const searchableText = [
        movement.sku,
        movement.product_code,
        movement.product_name,
        movement.from_location,
        movement.to_location,
        movement.reference_no,
        movement.reason,
        movement.notes,
        movement.sales_channel,
        movement.movement_no,
        outboundLabel(movement),
        movement.created_by ? actorNames[movement.created_by] : null,
      ]
        .filter(Boolean)
        .join(" ")
        .toLocaleLowerCase("id-ID");
      const date = (effectiveFilters.dateFrom || effectiveFilters.dateTo) ? localDate(movement.created_at) : "";

      return (
        (!searchTerm || skuCodeContains(movement.sku,searchTerm)||skuCodeContains(movement.product_code,searchTerm)||searchableText.includes(searchTerm)) &&
        (!effectiveFilters.type ||
          (effectiveFilters.type==="adjustment" && movement.movement_type.startsWith("adjustment_")) || movement.movement_type === effectiveFilters.type) &&
        (!referenceTerm ||
          (movement.reference_no ?? "")
            .toLocaleLowerCase("id-ID")
            .includes(referenceTerm)) &&
        (!effectiveFilters.outbound || outboundGroup(movement)===effectiveFilters.outbound) &&
        (!effectiveFilters.salesChannel ||
          movement.sales_channel === effectiveFilters.salesChannel) &&
        (!effectiveFilters.dateFrom ||
          date >= effectiveFilters.dateFrom) &&
        (!effectiveFilters.dateTo || date <= effectiveFilters.dateTo)
      );
  }, [effectiveFilters, actorNames]);
  const matchedCategories = useMemo(() => ({
    operational: classified.operational.filter(matchesFilters),
    migration: classified.migration.filter(matchesFilters),
    archive: classified.archive.filter(matchesFilters),
    unclassified: classified.unclassified.filter(matchesFilters),
  }),[classified,matchesFilters]);
  const auditRows = useMemo(() => {
    const keys = printAllTabs ? Object.keys(tabLabels) as MovementTab[] : [tab];
    const list=keys.flatMap(key => matchedCategories[key].map(row => ({ key,row })));
    return printAllTabs ? list.sort((a,b)=>Number(b.row.movement_no)-Number(a.row.movement_no)) : list;
  }, [matchedCategories, printAllTabs, tab]);
  const filteredRows = useMemo(() => auditRows.map(x=>x.row),[auditRows]);
  const selectedTabById = useMemo(() => new Map(auditRows.map(x=>[x.row.movement_id,x.key])),[auditRows]);
  const totalPages = Math.max(
    Math.ceil(filteredRows.length / pageSize),
    1,
  );
  const pageRows = filteredRows.slice(
    (currentPage - 1) * pageSize,
    currentPage * pageSize,
  );
  const canWarehouseTransaction =
    userRole === "owner" ||
    userRole === "admin" ||
    userRole === "warehouse_manager" ||
    storeWrite ||
    userRole === "warehouse_staff";
  const canAdjustment =
    userRole === "owner" ||
    userRole === "admin" ||
    userRole === "warehouse_manager";

  function formatNumber(value: number | string | null | undefined) {
    return Number(value ?? 0).toLocaleString("id-ID");
  }

  function formatDate(value: string) {
    return new Date(value).toLocaleString("id-ID", {
      timeZone: "Asia/Jakarta",
      day: "2-digit",
      month: "short",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  }

  function printAudit() {
    if (loading || actorsBusy || !auditRows.length) return;
    if (auditRows.length > 3000) {
      setPrintNotice("Lebih dari 3.000 baris. Bagi periode dengan filter tanggal agar laporan tidak terpotong.");
      return;
    }
    const selected = effectiveFilters;
    const missingNames = auditRows.filter(({row}) => row.created_by && !actorNames[row.created_by]).length;
    const withoutActor = auditRows.filter(({row}) => !row.created_by).length;
    const meta = [
      "INTERNAL · Lampiran audit | Semua halaman hasil filter",
      `Gudang: ${warehouseName || "Semua gudang dalam akses akun"} · Kategori: ${printAllTabs ? "Semua kategori" : tabLabels[tab]} · ${formatNumber(auditRows.length)} movement`,
      `Periode WIB: ${selected.dateFrom || "awal histori"} s.d. ${selected.dateTo || "terbaru"} · Dicetak: ${formatDate(new Date().toISOString())} WIB`,
      `Jenis: ${movementLabels[selected.type] || (selected.type === "adjustment" ? "Penyesuaian" : selected.type) || "Semua"} · Kanal: ${selected.salesChannel || "Semua"} · Barang Keluar: ${selected.outbound ? outboundFilterLabels[selected.outbound] : "Semua"} · Referensi: ${selected.reference || "Semua"} · Cari: ${selected.search || "—"}`,
      ...(missingNames || withoutActor ? [`Nama tidak tersedia: ${formatNumber(missingNames)} baris (ID ditampilkan). Petugas tidak tercatat/tidak ditampilkan untuk akses ini: ${formatNumber(withoutActor)} baris.`] : []),
    ];
    const rows = auditRows.map(({key,row: m}) => [
      `#${m.movement_no}
${formatDate(m.created_at)} WIB`, `${movementLabels[m.movement_type] ?? m.movement_type}
${tabLabels[key]}${outboundLabel(m) ? "\n"+outboundLabel(m) : ""}`,
      `${m.sku}
${m.product_name}
${m.product_code || ""}`, formatNumber(m.quantity),
      `Asal: ${m.from_location || "—"}
Tujuan: ${m.to_location || "—"}`,
      `${m.reference_no || "—"}
${m.reason || ""}`, m.sales_channel || "—",
      m.created_by ? actorNames[m.created_by] || `ID: ${m.created_by}` : "Tidak tersedia", m.notes || "—",
    ]);
    const ok = openMovementPrint("Hi.PRIMA | Laporan Pergerakan Stok", meta,
      ["Movement / Waktu", "Jenis / Kategori", "SKU / Produk", "Qty", "Asal / Tujuan", "Referensi / Alasan", "Kanal", "Petugas", "Catatan"], rows, true);
    setPrintNotice(ok ? "" : "Izinkan popup di browser untuk membuka pratinjau cetak.");
  }

  async function exportExcel() {
    if (excelBusy || actorsBusy || loading || !auditRows.length) return;
    setExcelBusy(true); setPrintNotice("");
    try {
      const f = effectiveFilters;
      const scope: [string,string|number][] = [
        ["Dokumen", "Internal · Audit Pergerakan Stok"],
        ["Waktu ekspor", formatDate(new Date().toISOString())+" WIB"],
        ["Gudang", warehouseName || "Semua gudang dalam akses akun"],
        ["Kategori", printAllTabs ? "Semua kategori histori" : tabLabels[tab]],
        ["Dari tanggal WIB", f.dateFrom || "Awal histori"],
        ["Sampai tanggal WIB", f.dateTo || "Terbaru"],
        ["Jenis", f.type ? (movementLabels[f.type] || "Penyesuaian") : "Semua"],
        ["Tipe Barang Keluar", f.outbound ? outboundFilterLabels[f.outbound] : "Semua"],
        ["Kanal penjualan", f.salesChannel || "Semua"],
        ["Referensi", f.reference || "Semua"],
        ["Kata pencarian", f.search || "—"],
        ["Jumlah movement", auditRows.length],
        ["Arti waktu", "Waktu movement tercatat di WMS, zona WIB."],
        ["Nama petugas", "Nama yang tersedia sesuai izin; bukan nama penyetuju."],
      ];
      const lines = auditRows.map(({key,row:m})=>[
        String(m.movement_no), excelDateWib(m.created_at), tabLabels[key],
        movementLabels[m.movement_type] ?? m.movement_type, outboundLabel(m),
        m.sku, m.product_name, m.product_code || "", Number(m.quantity),
        m.from_location || "", m.to_location || "", m.reference_no || "", m.reason || "",
        m.sales_channel || "", m.created_by ? actorNames[m.created_by] || "ID: "+m.created_by : "Tidak tersedia", m.notes || "",
      ]);
      const byType = new Map<string,{type:string;subtype:string;movementCount:number;qty:number}>();
      for (const {row} of auditRows) {
        const type=movementLabels[row.movement_type] ?? row.movement_type;
        const subtype=outboundLabel(row);
        const key=JSON.stringify([type,subtype]);
        const group=byType.get(key) ?? {type,subtype,movementCount:0,qty:0};
        group.movementCount+=1;group.qty+=Number(row.quantity);
        byType.set(key,group);
      }
      const rollups=[...byType.values()].sort((a,b)=>a.type.localeCompare(b.type,"id")||a.subtype.localeCompare(b.subtype,"id"));
      await downloadMovementExcel(scope,["No. movement","Waktu WIB","Kategori histori","Jenis","Subtipe Barang Keluar",
        "SKU","Produk","Kode produk","Qty","Gudang / rak asal","Gudang / rak tujuan","Referensi","Alasan",
        "Kanal penjualan","Petugas","Catatan"],lines,localDate(new Date().toISOString()),rollups);
    } catch {
      setPrintNotice("Excel belum bisa dibuat. Coba lagi atau persempit periode.");
    } finally { setExcelBusy(false); }
  }

  function resetVendorDialog() {
    vendorRun.current += 1;
    setVendorMovement(""); setVendorTracking(false);
    setVendorDefects({});
    setVendorBusy(false);
    setVendor(null);
    setVendorError("");
  }

  async function prepareVendor(movementId: string, reference: string, tracking=false) {
    if (vendorBusy) return;
    const dialog=vendorDialog.current;
    if (!dialog) return;
    if (!dialog.open) dialog.showModal();
    const run=++vendorRun.current;
    setVendorMovement(movementId); setVendorTracking(tracking);
    setVendorBusy(true); setVendor(null); setVendorName(""); setVendorDefects({}); setVendorError(""); setVendorReference(reference);
    try {
      const {data,error} = await supabase.rpc("wms_print_vendor_from_movement_v4",{p_movement_id:movementId});
      if (run!==vendorRun.current) return;
      if (error) throw Error(error.message);
      if (!data || !Array.isArray(data.lines) || !data.lines.length || data.reference!==reference) {
        throw Error("Dokumen retur belum terverifikasi. Tutup dan periksa baris yang dipilih.");
      }
      setVendor(data as VendorPrint);
      setVendorName(typeof data.vendor_name==="string" ? data.vendor_name : "");
    } catch(e) {
      if (run===vendorRun.current) setVendorError(e instanceof Error ? e.message : "Daftar retur belum bisa dibuka.");
    } finally { if (run===vendorRun.current) setVendorBusy(false); }
  }

  function printVendor() {
    if (!vendor) return;
    const rows = vendor.lines.map((line,i) => {
      const note = isDefect(line.qc) ? (vendor.defect_saved_at_post ? (line.defect_note ?? "") : (vendorDefects[i] ?? "")).trim().slice(0,vendorDefectMax) : "";
      return [String(i+1),line.sku,note ? line.product + "\nDefect: " + note : line.product,line.qc,formatNumber(line.quantity)];
    });
    const total = vendor.lines.reduce((sum,line) => sum+line.quantity,0);
    const ok = openMovementPrint("Hi.PRIMA | Daftar Barang Retur Vendor", [
      "Lampiran pengiriman · Sudah diposting di WMS",
      `Referensi retur: ${vendor.reference} · ${formatDate(vendor.posted_at)} WIB`,
      `Vendor: ${vendor.vendor_name || vendorName.trim() || "—"} · No. Surat Jalan / Retur Vendor: ${vendor.vendor_doc || "—"}`,
      `Total: ${formatNumber(total)} pcs · ${formatNumber(rows.length)} baris`,
    ],["No.","SKU","Nama barang","Kondisi","Qty retur"],rows,false,`Total retur: ${formatNumber(total)} pcs`);
    setVendorError(ok ? "" : "Izinkan popup di browser untuk membuka pratinjau cetak.");
  }

  function handleSearch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (dateFromInput && dateToInput && dateFromInput > dateToInput) {
      setErrorMessage("Tanggal awal tidak boleh melewati tanggal akhir.");
      return;
    }

    setErrorMessage("");
    setCurrentPage(1);
    const appliedSearch = searchDirty
      ? searchInput.trim()
      : searchQuery;
    setSearchDirty(true);
    setSearchSubmitted(true);
    setFilters({
      search: appliedSearch,
      type: typeInput,
      reference: referenceInput.trim(),
      salesChannel: (typeInput==="outbound" && (outboundInput==="non_sale" || outboundInput==="unknown")) ? "" : channelInput,
      outbound: typeInput==="outbound" ? outboundInput : "",
      dateFrom: dateFromInput,
      dateTo: dateToInput,
    });
  }

  function resetFilters() {
    setSearchInput("");
    setSearchDirty(true);
    setSearchSubmitted(true);
    setTypeInput("");
    setReferenceInput("");
    setChannelInput("");
    setOutboundInput("");
    setDateFromInput("");
    setDateToInput("");
    setFilters(emptyFilters);
    setCurrentPage(1);
    setErrorMessage("");
    router.replace("/stock-movement");
  }

  const activeFilters = Object.values(effectiveFilters).some(Boolean);
  const reconciledCount =
    classified.operational.length +
    classified.migration.length +
    classified.archive.length +
    classified.unclassified.length;

  const vendorDetails = (
<dialog ref={vendorDialog} id="posted-vendor-print-preview" aria-labelledby="posted-vendor-title"
                onClose={resetVendorDialog}
                className={"m-auto max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] overflow-y-auto rounded-2xl border border-slate-200 bg-white p-0 text-slate-900 shadow-2xl backdrop:bg-slate-900/40 "+(vendorTracking?"max-w-2xl":"max-w-lg")}>
                <div className="space-y-4 p-4 sm:p-6">
                  <div className="space-y-1">
                    <h2 id="posted-vendor-title" className="text-xl font-semibold text-wms-ocean">{vendorTracking?"Tracking Retur Vendor":"Daftar Retur untuk Vendor"}</h2>
                    <p className="break-words text-sm text-slate-600">Referensi: <strong>{vendor?.reference || vendorReference}</strong>{vendorTracking&&vendor?.vendor_name&&" · "+vendor.vendor_name}</p>
                  </div>
                  {vendorBusy && <p role="status" className="rounded-lg bg-slate-50 p-3 text-sm">Memuat daftar barang retur…</p>}
                  {vendor && <>
                    {!vendorTracking&&<div className="rounded-lg border border-teal-200 bg-teal-50 px-3 py-2 text-sm">
                      <b>{formatNumber(vendor.lines.reduce((n,item)=>n+item.quantity,0))} pcs</b> · {formatNumber(vendor.lines.length)} baris
                    </div>}
                    {vendor.lines.some(item=>isDefect(item.qc))&&<div className="flex flex-wrap gap-2" role="group" aria-label="Tampilan retur">
                      <button type="button" aria-pressed={!vendorTracking} onClick={()=>setVendorTracking(false)} className="rounded-lg border border-teal-700 px-2.5 py-1.5 text-xs aria-pressed:bg-teal-100">Lampiran vendor</button>
                      <button type="button" aria-pressed={vendorTracking} onClick={()=>setVendorTracking(true)} className="rounded-lg border border-teal-700 px-2.5 py-1.5 text-xs aria-pressed:bg-teal-100">Tracking internal</button>
                    </div>}
                    {!vendorTracking&&!vendor.defect_saved_at_post&&vendor.lines.some(item=>isDefect(item.qc))&&<p className="text-xs text-slate-600">
                      Isi jika perlu. Keterangan defect hanya ikut di PDF atau cetakan ini, tidak tersimpan di riwayat WMS.
                    </p>}
                    <ul className={"divide-y divide-slate-200 text-sm "+(vendorTracking?"":"max-h-[min(42dvh,24rem)] overflow-y-auto")} aria-label="Barang dalam retur">
                    {vendor.lines.map((item,i)=>vendorTracking&&!isDefect(item.qc)?null:<li key={i} className="space-y-2 py-2">
                      <div className="flex items-start justify-between gap-3">
                        <span className="min-w-0 break-words"><b>{item.sku}</b> · {item.product}<span className="block text-xs text-slate-600">{item.qc}{vendorTracking&&item.source_rack&&" · Rak asal "+item.source_rack}</span></span>
                        {!vendorTracking&&<b className="shrink-0">{formatNumber(item.quantity)} pcs</b>}
                      </div>
                      {isDefect(item.qc)&&vendorTracking&&vendorMovement&&
                        <VendorRepairLine client={supabase} line={item} index={i} movementId={vendorMovement}
                          canViewHpp={vendor.can_view_hpp===true} onSaved={doc=>{setVendor(current=>current?.reference===doc.reference?doc:current);if(vendorOnly)setVendorRefresh(n=>n+1);}}/>}
                      {!vendorTracking&&vendor.defect_saved_at_post&&item.defect_note&&<p className="break-words text-xs text-slate-700">Defect: {item.defect_note}</p>}
                      {!vendorTracking&&!vendor.defect_saved_at_post&&isDefect(item.qc)&&<label className="block text-xs font-medium text-slate-700">
                        Keterangan defect <span className="font-normal">(opsional)</span>
                        <textarea rows={2} maxLength={vendorDefectMax} value={vendorDefects[i] ?? ""}
                          aria-label={`Keterangan defect ${item.sku}, baris ${i+1}`}
                          onChange={e=>{const value=e.currentTarget.value;setVendorDefects(prev=>({...prev,[i]:value}));}}
                          placeholder="Contoh: 1 pcs noda kain, 1 pcs jahitan lepas"
                          className="mt-1 block w-full resize-y rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"/>
                      </label>}
                    </li>)}
                    </ul>
                    {!vendorTracking&&(vendor.vendor_name ? <p className="rounded-lg bg-slate-50 px-3 py-2 text-sm">Vendor: <b>{vendor.vendor_name}</b><span className="mt-1 block text-xs text-slate-600">Tersimpan saat retur diposting.</span></p> :
                    <label className="block text-sm">Nama vendor (opsional)
                      <input maxLength={120} value={vendorName} onChange={(e)=>setVendorName(e.target.value)}
                        className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2" placeholder="Isi hanya jika belum tercatat"/>
                    </label>)}
                  </>}
                  {vendorError && <p role="alert" className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900">{vendorError}</p>}
                  <div className="flex flex-wrap justify-end gap-2 border-t border-slate-100 pt-3">
                    <button type="button" onClick={()=>vendorDialog.current?.close()} className="rounded-lg border border-slate-300 px-3 py-2 text-sm"><WmsActionIcon name="close"/>Tutup</button>
                    {!vendorTracking&&<button type="button" onClick={printVendor} disabled={!vendor || vendorBusy}
                      className="inline-flex items-center gap-2 rounded-lg bg-wms-ocean px-3 py-2 text-sm font-semibold text-white disabled:opacity-45">
                      <Printer size={16} aria-hidden="true"/> Cetak Daftar Retur
                    </button>}
                  </div>
                </div>
              </dialog>
  );

  if (vendorOnly) return (
    <div className="flex min-h-screen w-full max-w-full bg-slate-50">
      <Sidebar />
      <main data-wms-module="movement" className="min-w-0 max-w-full flex-1 overflow-x-hidden p-4 sm:p-6 md:p-10">
        <div className="mx-auto w-full min-w-0 max-w-[1400px] space-y-4">
          <header className="rounded-[22px] bg-wms-ocean px-4 py-5 text-white sm:px-6">
            <Link href="/stock-movement/" className="inline-flex min-h-9 items-center gap-2 text-sm font-semibold !text-white hover:underline">
              <ArrowLeft size={16} aria-hidden="true" /> Pergerakan Stok
            </Link>
            <h1 className="my-2 flex items-center gap-2 text-2xl font-bold !text-white sm:text-3xl">
              <PackageSearch size={24} aria-hidden="true" className="shrink-0" /> Pantau Retur Vendor
            </h1>
            <p className="text-sm !text-teal-50">Cek barang yang masih di vendor dan mana yang perlu ditindaklanjuti.</p>
          </header>
          {loading ? <WmsLoadingState label="Memeriksa akses retur vendor…" /> :
            !canTrackVendor(userRole) ? <p role="alert" className="rounded-xl border bg-white p-4 text-sm text-slate-700">{errorMessage || "Akun ini tidak memiliki akses untuk memantau retur vendor."}</p> :
            <VendorRepairQueue client={supabase} warehouseId={warehouseId} refreshKey={vendorRefresh}
              warehouseFilter={renderWarehousePicker(false,true)} onOpen={(id,ref)=>void prepareVendor(id,ref,true)} />}
          {vendorDetails}
        </div>
      </main>
    </div>
  );

  return (
    <div className="min-h-screen w-full max-w-full overflow-x-clip bg-slate-50 text-slate-900">
      <div className="flex min-h-screen w-full max-w-full">
        <Sidebar />

        <main data-wms-module="movement" className="mv-root sfx-root min-w-0 max-w-full flex-1 overflow-x-hidden p-4 sm:p-6 md:p-10">
          <CountMemory><StockFx /><div className="mv-wrap sfx-stagger mx-auto w-full min-w-0 max-w-[1400px]">
            <WmsPageHeader
              eyebrow="PT Prima Berkah Mulia"
              title="Pergerakan Stok"
              description={`Histori pergerakan stok${warehouseName ? ` · ${warehouseName}` : ""}`}
              actions={
                phase ? (
                  <span
                    className={`inline-flex items-center gap-2 rounded-full px-3 py-2 text-xs font-semibold ${
                      phase === "LIVE"
                        ? "bg-wms-mint text-wms-ocean"
                        : "bg-wms-lemon text-wms-ocean"
                    }`}
                  >
                    <Activity aria-hidden="true" size={16} />
                    {phase}
                    {phase === "PREPARATION" && " · Go Live terkunci"}
                  </span>
                ) : undefined
              }
            >
              {(userRole==="sales_coordinator"||userRole==="operational_manager")&&<nav aria-label="Riwayat per jenis" className="flex flex-wrap gap-3 text-sm">
                 {Object.entries(movementLabels).filter(([key])=>!["opening","adjustment_out"].includes(key)).map(([key,label])=>{
                   const adjust=key==="adjustment_in";
                   if(storeWrite&&!adjust)return null;
                   return <a key={key} className="underline" href={location.pathname.split("/stock-movement")[0]+"/stock-movement/"+(adjust?"adjustment":key.replaceAll("_","-"))+"/"}>{adjust?"Penyesuaian":label} · riwayat</a>
                 })}
                </nav>}
                {canWarehouseTransaction && (
                <nav
                  aria-label="Aksi pergerakan stok"
                  className={"mv-quick grid grid-cols-2 gap-2 sm:grid-cols-3 " + (canTrackVendor(userRole) ? "xl:grid-cols-8" : "xl:grid-cols-7")}
                >
                  {[
                    {
                      href: "/stock-movement/inbound",
                      label: "Barang Masuk",
                      icon: PackagePlus,
                    },
                    {
                      href: "/stock-movement/outbound",
                      label: "Barang Keluar",
                      icon: PackageMinus,
                    },
                    {
                      href: "/stock-movement/transfer",
                      label: "Transfer",
                      icon: ArrowLeftRight,
                    },
                    {
                      href: "/warehouse-control",
                      label: "Kontrol Gudang",
                      icon: Warehouse,
                    },
                    ...(canAdjustment
                      ? [{
                          href: "/stock-movement/adjustment",
                          label: "Penyesuaian",
                          icon: SlidersHorizontal,
                        }]
                      : []),
                    {
                      href: "/stock-movement/return-in",
                      label: "Retur Masuk",
                      icon: ArrowDown,
                    },
                    {
                      href: "/stock-movement/return-out",
                      label: "Retur Keluar",
                      icon: ArrowUp,
                    },
                  ].map(({ href, label, icon: Icon }) => (
                    <Link
                      key={href}
                      href={href}
                      className="inline-flex min-w-0 items-center justify-center gap-2 rounded-xl border border-slate-200 bg-white px-3 py-3 text-center text-xs font-semibold text-wms-ocean transition hover:border-wms-teal hover:bg-wms-mint/40 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-wms-teal"
                    >
                      <Icon aria-hidden="true" className="shrink-0 text-wms-teal" size={17} />
                      <span className="min-w-0">{label}</span>
                    </Link>
                  ))}
                  {canTrackVendor(userRole) && <Link href="/stock-movement/pantau-retur-vendor/"
                    className="inline-flex min-h-11 min-w-0 items-center justify-center gap-2 rounded-xl border border-teal-300 bg-teal-50 px-2 py-2 text-center text-xs font-bold !text-teal-950 transition hover:bg-teal-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-300">
                    <PackageSearch size={17} aria-hidden="true" className="shrink-0 text-teal-800" />
                    <span>Pantau Retur Vendor</span>
                  </Link>}
                </nav>
              )}
            </WmsPageHeader>




            {errorMessage && (
              <div
                role="alert"
                className="my-5 rounded-2xl border border-red-200 bg-red-50 p-4 text-sm text-red-800"
              >
                {errorMessage}
              </div>
            )}

            <section
              aria-label="Ringkasan histori"
              className="mv-kpis sfx-kpis my-5 grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-5"
            >
              {[
                {
                  label: "Total histori",
                  value: movements.length,
                  icon: FileClock,
                  accent: "ocean" as const,
                },
                {
                  label: "Operasional",
                  value: classified.operational.length,
                  icon: Activity,
                  accent: "teal" as const,
                },
                {
                  label: "Migrasi stok",
                  value: classified.migration.length,
                  icon: PackagePlus,
                  accent: "indigo" as const,
                },
                {
                  label: "Arsip lama",
                  value: classified.archive.length,
                  icon: Archive,
                  accent: "ocean" as const,
                },
                {
                  label: "Perlu verifikasi",
                  value: classified.unclassified.length,
                  icon: CircleAlert,
                  accent: "lemon" as const,
                },
              ].map((card) => (
                <CountMetric
                  key={card.label}
                  memKey={"mv-kpi:" + card.label}
                  n={card.value}
                  loading={loading}
                  label={card.label}
                  icon={card.icon}
                  accent={card.accent}
                />
              ))}
            </section>
            <div
              role="status"
              className={`mv-recon mb-5 flex items-center gap-2 rounded-xl border px-3 py-2.5 text-sm ${
                reconciledCount === movements.length
                  ? "border-emerald-200 bg-emerald-50 text-emerald-900"
                  : "border-amber-200 bg-amber-50 text-amber-900"
              }`}
            >
              {reconciledCount === movements.length ? (
                <CircleCheck aria-hidden="true" className="shrink-0" size={18} />
              ) : (
                <CircleAlert aria-hidden="true" className="shrink-0" size={18} />
              )}
              <span>
                Rekonsiliasi: {formatNumber(reconciledCount)} dari{" "}
                {formatNumber(movements.length)} movement
                {reconciledCount === movements.length
                  ? " tercakup tanpa duplikasi."
                  : " belum cocok; periksa kembali data."}
              </span>
            </div>

            <section className={`mv-filterbox sfx-card mb-5 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5 ${filterExit.render ? "is-open" : ""} ${filterExit.closing ? "is-closing" : ""}`}>
              {/* HP: filter bisa dibuka-tutup; desktop selalu tampil sebagai satu bar ringkas. */}
              <button type="button" className="mv-filtertoggle" aria-expanded={filtersOpen} aria-controls="mv-filter-form" onClick={() => setFiltersOpen((v) => !v)}>
                <span>Filter{(() => { const n = [effectiveFilters.search, effectiveFilters.type, effectiveFilters.reference, effectiveFilters.salesChannel, effectiveFilters.outbound, effectiveFilters.dateFrom, effectiveFilters.dateTo].filter(Boolean).length + (warehouseId ? 1 : 0); return n ? ` · ${n} aktif` : ""; })()}</span>
                <span aria-hidden="true" className="mv-filtertoggle__caret">▾</span>
              </button>
              <form
                id="mv-filter-form"
                inert={filterExit.closing || undefined}
                onSubmit={handleSearch}
                className="mv-filter grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2 2xl:grid-cols-12"
              >
                <div className="mv-f mv-f--wh">{renderWarehousePicker(false)}</div>
                <label className="mv-f mv-f--search flex min-w-0 flex-col gap-1 text-xs text-slate-500 sm:col-span-2 2xl:col-span-3">
                  Cari histori
                  <WmsSearchField
                    value={searchDirty ? searchInput : searchQuery}
                    onChange={(event) => {
                      setSearchInput(event.target.value);
                      setSearchDirty(true);
                    }}
                    placeholder="SKU, produk, lokasi, catatan"
                    aria-label="Cari SKU, produk, lokasi, atau catatan"
                    className="h-11 w-full min-w-0 rounded-xl border border-slate-300 px-4 text-sm text-slate-900 outline-none focus:border-slate-500"
                   onClear={()=>{setSearchInput("");setSearchDirty(true);setSearchSubmitted(true);setCurrentPage(1);setFilters(old=>({...old,search:""}));}} forceClear={!!filters.search}/>
                </label>
                <label className="mv-f mv-f--type flex min-w-0 flex-col gap-1 text-xs text-slate-500 2xl:col-span-2">
                  Jenis Transaksi
                  <select
                    value={typeInput}
                    onChange={(event) => {
                      const value=event.target.value;setTypeInput(value);
                      if (value!=="outbound") setOutboundInput("");
                      if (value && value!=="outbound") setChannelInput("");
                    }}
                    aria-label="Jenis Transaksi"
                    className="h-11 w-full min-w-0 rounded-xl border border-slate-300 bg-white px-3 text-sm text-slate-900"
                  >
                    <option value="">Semua Jenis Transaksi</option>
                    <option value="adjustment">Semua Penyesuaian</option>
                    {Object.entries(movementLabels).map(([type, label]) => (
                      <option key={type} value={type}>
                        {label}
                      </option>
                    ))}
                  </select>
                </label>
                {typeInput==="outbound" && <label className="mv-f mv-f--sub flex min-w-0 flex-col gap-1 text-xs text-slate-500 2xl:col-span-2">
                  Tipe Barang Keluar
                  <select aria-label="Tipe Barang Keluar" value={outboundInput}
                    onChange={event=>{const v=event.target.value as MovementFilters["outbound"];setOutboundInput(v);if(v==="non_sale"||v==="unknown")setChannelInput("");}}
                    className="h-11 w-full min-w-0 rounded-xl border border-slate-300 bg-white px-3 text-sm text-slate-900">
                    <option value="">Semua Tipe</option>
                    {Object.entries(outboundFilterLabels).map(([key,label])=><option value={key} key={key}>{label}</option>)}
                  </select>
                </label>}
                <label className="mv-f flex min-w-0 flex-col gap-1 text-xs text-slate-500 2xl:col-span-2">
                  Referensi
                  <WmsSearchField
                    value={referenceInput}
                    onChange={(event) => setReferenceInput(event.target.value)}
                    placeholder="Cari referensi"
                    aria-label="Referensi"
                    className="h-11 w-full min-w-0 rounded-xl border border-slate-300 px-4 text-sm text-slate-900"
                   onClear={()=>{setReferenceInput("");setSearchSubmitted(true);setCurrentPage(1);setFilters(old=>({...old,reference:""}));}} forceClear={!!filters.reference}/>
                </label>
                <label className="mv-f flex min-w-0 flex-col gap-1 text-xs text-slate-500 2xl:col-span-2">
                  Kanal Penjualan
                  <select
                    value={channelInput}
                    onChange={(event) => setChannelInput(event.target.value)}
                    aria-label="Kanal Penjualan"
                    disabled={Boolean(typeInput && typeInput!=="outbound") || outboundInput==="non_sale" || outboundInput==="unknown"}
                    className="h-11 w-full min-w-0 rounded-xl border border-slate-300 bg-white px-3 text-sm text-slate-900"
                  >
                    <option value="">Semua Kanal Penjualan</option>
                    {channels.map((channel) => (
                      <option key={channel} value={channel}>
                        {channel}
                      </option>
                    ))}
                  </select>
                </label>
                <div className="mv-f mv-f--dates grid min-w-0 grid-cols-1 gap-3 sm:col-span-2 sm:grid-cols-2 2xl:col-span-3">
                  <label className="min-w-0 text-xs text-slate-500">
                    Dari Tanggal
                    <input
                      type="date"
                      value={dateFromInput}
                      onChange={(event) => setDateFromInput(event.target.value)}
                      aria-label="Dari Tanggal"
                      className="mt-1 h-11 w-full min-w-0 rounded-xl border border-slate-300 bg-white px-2 text-sm text-slate-900 sm:px-3"
                    />
                  </label>
                  <label className="min-w-0 text-xs text-slate-500">
                    Sampai Tanggal
                    <input
                      type="date"
                      value={dateToInput}
                      onChange={(event) => setDateToInput(event.target.value)}
                      aria-label="Sampai Tanggal"
                      className="mt-1 h-11 w-full min-w-0 rounded-xl border border-slate-300 bg-white px-2 text-sm text-slate-900 sm:px-3"
                    />
                  </label>
                </div>
                <div className="mv-f mv-f--actions flex min-w-0 flex-wrap gap-2 sm:col-span-2 2xl:col-span-12">
                  <button
                    type="submit"
                    className="min-h-11 rounded-xl bg-wms-teal px-5 py-2 text-sm font-semibold text-white transition hover:bg-wms-ocean"
                  >
                    Terapkan filter
                  </button>
                  {activeFilters && (
                    <button
                      type="button"
                      onClick={resetFilters}
                      className="rounded-xl border border-slate-300 bg-white px-5 py-3 text-sm"
                    >
                      Hapus filter
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => void loadMovements()}
                    disabled={loading}
                    className="rounded-xl border border-slate-300 bg-white px-5 py-3 text-sm disabled:opacity-50"
                  ><WmsActionIcon name="refresh"/>
                    Muat ulang
                  </button>
                </div>
              </form>
            </section>

            <section className="mv-results sfx-card min-w-0 overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
              <div
                role="tablist"
                aria-label="Kategori histori stock movement"
                className="mv-tabs flex min-w-0 flex-wrap gap-1 border-b border-slate-200 px-3 pt-3 sm:px-5"
              >
                {(Object.keys(tabLabels) as MovementTab[])
                  .filter(
                    (key) =>
                      key !== "unclassified" ||
                      classified.unclassified.length > 0,
                  )
                  .map((key) => (
                    <button
                      key={key}
                      type="button"
                      role="tab"
                      aria-selected={!printAllTabs && tab === key}
                      onClick={() => {
                        setTab(key);
                        setPrintAllTabs(false);
                        setCurrentPage(1);
                      }}
                      className={`shrink-0 rounded-t-xl border-b-2 px-4 py-3 text-sm font-semibold transition-colors ${
                        !printAllTabs && tab === key
                          ? "border-wms-teal bg-wms-mint/40 text-wms-ocean"
                          : "border-transparent text-slate-500 hover:bg-slate-50 hover:text-wms-ocean"
                      }`}
                    >
                      {tabLabels[key]}
                      <span className="ml-2 rounded-full bg-white px-2 py-0.5 text-xs text-slate-600">
                        {formatNumber(matchedCategories[key].length)}
                      </span>
                    </button>
                  ))}
              </div>

              <div className="mv-toolbar flex flex-col gap-3 border-b border-slate-200 p-4 sm:flex-row sm:items-center sm:justify-between sm:px-5">
                <div>
                  <h2 className="text-lg font-semibold">{printAllTabs ? "Semua kategori histori" : tabLabels[tab]}</h2>
                  <p className="text-sm text-slate-500">
                    {formatNumber(filteredRows.length)} movement sesuai filter
                    {warehouseName ? ` · ${warehouseName}` : ""}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-3 text-sm">
                  <p className="text-slate-500">Halaman {currentPage} dari {totalPages}</p>
                  <label className="flex items-center gap-2"><input type="checkbox" checked={printAllTabs}
                    onChange={(e) => {setPrintAllTabs(e.target.checked);setPrintNotice("");setCurrentPage(1);}}/> Semua kategori histori</label>
                  <button type="button" onClick={printAudit} disabled={loading || actorsBusy || !auditRows.length}
                    className="inline-flex items-center gap-2 rounded-lg bg-wms-ocean px-3 py-2 font-semibold text-white disabled:opacity-45">
                    <Printer size={16} aria-hidden="true"/> Cetak Laporan Audit ({formatNumber(auditRows.length)})
                  </button>
                  <button type="button" onClick={()=>void exportExcel()} disabled={loading || actorsBusy || excelBusy || !auditRows.length}
                    className="inline-flex items-center gap-2 rounded-lg border border-teal-700 px-3 py-2 font-semibold text-teal-900 disabled:opacity-45">
                    <Download size={16} aria-hidden="true"/> {excelBusy ? "Menyiapkan Excel…" : "Unduh Excel"}
                  </button>
                </div>
              </div>
              {printNotice && <p role="status" className="border-b border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">{printNotice}</p>}
              {vendorDetails}

              {classified.unclassified.length > 0 && !loading && (
                <div
                  role="status"
                  className="border-b border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900 sm:px-5"
                >
                  {formatNumber(classified.unclassified.length)} histori belum
                  terklasifikasi karena data persiapan awal atau waktu aktivasi WMS
                  resmi tidak cukup. Histori ini tetap tersedia terpisah pada
                  tab Perlu Verifikasi dan tidak dihitung sebagai Arsip Lama.
                </div>
              )}

              {loading ? (
                <div role="status" aria-live="polite" className="mv-loading">
                  <span className="sfx-skel" /><span className="sfx-skel" /><span className="sfx-skel" />
                  <span className="sr-only">Memuat riwayat pergerakan stok…</span>
                </div>
              ) : pageRows.length === 0 ? (
                <WmsEmptyState
                  icon={
                    tab === "operational"
                      ? Activity
                      : tab === "migration"
                        ? PackagePlus
                        : tab === "archive"
                          ? Archive
                          : RotateCcw
                  }
                  title={
                    tab === "operational" && phase === "PREPARATION"
                      ? "Belum ada transaksi operasional"
                      : activeFilters
                        ? "Tidak ada histori yang sesuai"
                        : "Belum ada histori pada kategori ini"
                  }
                  description={
                    tab === "operational" && phase === "PREPARATION"
                      ? "WMS masih dalam persiapan. Aktivitas akan tampil setelah operasional diaktifkan."
                      : "Histori database tetap utuh. Periksa filter gudang atau kriteria pencarian, atau muat ulang data."
                  }
                />
              ) : (
                <div className="w-full min-w-0 overflow-x-auto">
                  <table className="mv-table w-full min-w-[1240px] table-fixed text-left text-sm">
                    <colgroup>
                      <col className="w-[5%]" />
                      <col className="w-[11%]" />
                      <col className="w-[9%]" />
                      <col className="w-[10%]" />
                      <col className="w-[15%]" />
                      <col className="w-[6%]" />
                      <col className="w-[12%]" />
                      <col className="w-[12%]" />
                      <col className="w-[9%]" />
                      <col className="w-[10%]" />
                      <col className="w-[10%]" />
                    </colgroup>
                    <thead className="bg-slate-50 text-xs font-semibold uppercase tracking-wide text-slate-500">
                      <tr>
                        <th className="px-3 py-4">No.</th>
                        <th className="px-3 py-4">Tanggal</th>
                        <th className="px-3 py-4">Jenis</th>
                        <th className="px-3 py-4">SKU</th>
                        <th className="px-3 py-4">Produk</th>
                        <th className="px-3 py-4 text-right">Qty</th>
                        <th className="px-3 py-4">Pergerakan</th>
                        <th className="px-3 py-4">Referensi</th>
                        <th className="px-3 py-4">Kanal Penjualan</th>
                        <th className="px-3 py-4">Petugas</th>
                        <th className="px-3 py-4">Catatan</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {pageRows.map((movement) => {const category=selectedTabById.get(movement.movement_id) || tab; return (
                        <tr
                          key={movement.movement_id}
                          className="mv-row align-top hover:bg-slate-50"
                        >
                          <td className="mv-c-no break-all px-3 py-4 text-xs font-semibold">
                            #{movement.movement_no}
                          </td>
                          <td className="mv-c-date px-3 py-4">
                            {formatDate(movement.created_at)}
                          </td>
                          <td className="mv-c-type px-3 py-4">
                            <span className={`mv-badge mv-badge--${movement.movement_type} inline-flex rounded-lg bg-slate-100 px-2 py-1 text-xs font-medium`}>
                              {movementLabels[movement.movement_type] ??
                                movement.movement_type}
                            </span>
                            {!!outboundLabel(movement) && <span className="mt-1 block text-xs font-semibold text-teal-800">{outboundLabel(movement)}</span>}
                            {(printAllTabs || category === "archive" || category === "unclassified") && (
                              <span
                                className={`mt-1 block text-[11px] font-medium ${
                                  category === "unclassified"
                                    ? "text-amber-700"
                                    : "text-slate-500"
                                }`}
                              >
                                {tabLabels[category]}
                              </span>
                            )}
                          </td>
                          <td className="mv-c-sku break-all px-3 py-4 font-semibold">
                            {movement.sku}
                          </td>
                          <td className="mv-c-prod break-words px-3 py-4">
                            <div>{movement.product_name}</div>
                            <div className="mt-1 text-xs text-slate-400">
                              {movement.product_code}
                            </div>
                          </td>
                          <td className={`mv-c-qty px-3 py-4 text-right font-bold ${qtyTone(movement.movement_type)}`} data-l="Qty">
                            {formatNumber(movement.quantity)}
                          </td>
                          <td className="mv-c-move break-words px-3 py-4" data-l="Pergerakan">
                            {movement.from_location ?? "–"} →{" "}
                            {movement.to_location ?? "–"}
                          </td>
                          <td className="mv-c-ref break-words px-3 py-4" data-l="Referensi">
                            <div>{movement.reference_no ?? "–"}</div>
                            {movement.movement_type === "return_out" && movement.reference_no &&
                              (userRole === "owner" || userRole === "admin" || userRole === "warehouse_manager" || userRole === "warehouse_staff") && (
                              <button type="button" aria-haspopup="dialog" aria-controls="posted-vendor-print-preview" disabled={vendorBusy} onClick={() => void prepareVendor(movement.movement_id,movement.reference_no!)}
                                className="mt-1 inline-flex items-center gap-1 text-xs font-semibold text-teal-800 underline disabled:opacity-50">
                                <Printer size={12} aria-hidden="true"/> Daftar untuk Vendor
                              </button>
                            )}
                            {movement.reason && (
                              <div className="mt-1 text-xs text-slate-400">
                                {movement.reason}
                              </div>
                            )}
                          </td>
                          <td className="mv-c-ch break-words px-3 py-4" data-l="Kanal">
                            {movement.sales_channel ?? "–"}
                          </td>
                          <td className="mv-c-by break-words px-3 py-4 text-slate-600" data-l="Petugas">
                            {movement.created_by ? actorNames[movement.created_by] || (actorsBusy ? "Memuat…" : "Nama tidak tersedia") : "Tidak tersedia"}
                          </td>
                          <td className="mv-c-note break-words px-3 py-4 text-slate-500" data-l="Catatan">
                            {movement.notes ?? "–"}
                          </td>
                        </tr>
                      );})}
                    </tbody>
                  </table>
                </div>
              )}

              <div className="mv-pager flex flex-col gap-4 border-t border-slate-200 p-4 sm:flex-row sm:items-center sm:justify-between sm:px-5">
                <div className="flex flex-wrap items-center gap-3 text-sm text-slate-500">
                  <label htmlFor="movement-page-size">Tampilkan</label>
                  <select
                    id="movement-page-size"
                    aria-label="Jumlah movement per halaman"
                    value={pageSize}
                    onChange={(event) => {
                      setPageSize(Number(event.target.value));
                      setCurrentPage(1);
                    }}
                    className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"
                  >
                    <option value={10}>10</option>
                    <option value={20}>20</option>
                    <option value={50}>50</option>
                  </select>
                  <span>transaksi per halaman</span>
                </div>
                <div className="flex gap-2">
                  <button
                    type="button"
                    disabled={currentPage <= 1}
                    onClick={() =>
                      setCurrentPage((page) => Math.max(page - 1, 1))
                    }
                    className="rounded-lg border border-slate-300 px-4 py-2 text-sm disabled:border-slate-200 disabled:text-slate-300"
                  >
                    Sebelumnya
                  </button>
                  <button
                    type="button"
                    disabled={currentPage >= totalPages}
                    onClick={() =>
                      setCurrentPage((page) =>
                        Math.min(page + 1, totalPages),
                      )
                    }
                    className="rounded-lg border border-slate-300 px-4 py-2 text-sm disabled:border-slate-200 disabled:text-slate-300"
                  >
                    Berikutnya
                  </button>
                </div>
              </div>
            </section>
          </div></CountMemory>
        </main>
      </div>
    </div>
  );
}
