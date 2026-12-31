/**
 * View model presentasional HI.PRIMA tahap 1.
 * BUKAN schema/API produksi. Optimus Prime memetakan data kanonis sistem ke bentuk ini.
 * Nilai `null` berarti data tidak tersedia dan harus tampil sebagai "—" / status, tidak boleh 0.
 */

export type Money = number | null; // IDR utuh
export type Pct = number | null; // persen, contoh 85.92

/** Status pemuatan setiap blok. Komponen menampilkan loading / empty / error / unavailable. */
export type LoadState = 'ready' | 'loading' | 'empty' | 'error' | 'unavailable';

/** Status keandalan data, ditampilkan sebagai badge pendek. */
export type DataQuality = 'verified' | 'estimated' | 'snapshot' | 'officialCsv' | 'stale' | 'unavailable' | 'pending';

export interface Permissions {
  view: boolean;
  editTarget: boolean;
  viewMargin: boolean;
  canImport: boolean;
}

export interface Meta {
  demo: boolean;
  notice: string;
  timezone: string;
  asOf: string; // ISO dengan offset
  currency: 'IDR';
}

/* ---------- A. Performa Penjualan ---------- */

export interface ChannelPerformance {
  channel: string;
  revenue: Money;
  target: Money; // null = belum ada target (bukan 0%)
  achievementPct: Pct; // dari sistem, tidak dihitung di UI
  sharePct: Pct; // kontribusi channel terhadap omzet total, dari sistem
  sourceLabel?: string; // contoh: "Seller sebelum fee", "Ledger POS · mulai 20 Des 2026"
  gapToTarget?: Money; // target - aktual dari sistem; negatif = di atas target
}

export interface TrendSeries { key: string; label: string; values: Money[] }

export interface TrendPoint {
  label: string;
  revenue: Money;
}

export interface SourceRule {
  label: string;
  detail: string;
}

export interface HistoryEntry {
  at: string;
  actor: string;
  action: string;
  detail: string;
}

export interface SalesPerformanceVM {
  from: string;
  to: string;
  revenue: Money;
  target: Money;
  achievementPct: Pct;
  remainingTarget: Money;
  matchedRevenue: Money;
  coverageDays: number | null;
  periodDays: number | null;
  achievementBasis: string;
  channels: ChannelPerformance[];
  trend: TrendPoint[];
  trendNote?: string;
  sourceRules: SourceRule[];
  history: HistoryEntry[];
  settlement: { received: Money; pending: Money; sellerRevenue: Money; pendingRows?: number | null; deductions?: Money; deductionPct?: Pct };
  /** Omzet KPI (channel bertarget, tanpa Bazar) dari sistem. Berbeda dari omzet gabungan tercatat. */
  kpiRevenue?: Money;
  isFinal?: boolean;
  combinedNote?: string;
  coverage?: { payoutDays: number | null; productReportDays: number | null; periodDays: number | null };
  reconciliation?: { title: string; detail: string } | null;
  regularTotal?: { label: string; revenue: Money; target: Money; achievementPct: Pct } | null;
  targetNote?: string;
  /** Tren per sumber (opsional). Bila ada, grafik menampilkan beberapa garis. */
  trendSeries?: TrendSeries[];
  sourceNote?: string;
}

/* ---------- B1. Ringkasan marketplace ---------- */

export interface FeeItem {
  type: string;
  amount: Money;
}

export interface MarketplaceSummaryVM {
  sellerRevenue: Money;
  settledSellerRevenue: Money;
  settlementReceived: Money;
  pendingSellerRevenue: Money;
  verifiedFees: Money;
  verifiedHpp: Money;
  verifiedProfitBeforeAds: Money;
  verifiedMarginPct: Pct;
  projectedProfitBeforeAds: Money;
  projectionMarginPct: Pct;
  coverageHppPct: Pct;
  closingStatus: string;
  feeBreakdown: FeeItem[];
  deductionPct?: Pct; // potongan efektif dari omzet yang sudah settle
  pendingRows?: number | null;
  hppUnits?: { valid: number; total: number } | null;
  accounts?: AccountRow[];
  monthly?: MonthlyRow[];
  profitability?: ProfitRow[];
  sourceNote?: string;
}

export interface AccountRow { account: string; sellerRevenue: Money; pending: Money; settled: Money; units: number | null }
export interface MonthlyRow { month: string; sellerRevenue: Money; pending: Money; settled: Money; units: number | null }
export interface ProfitRow {
  sku: string; name: string; account: string; pending: Money; unitsSettled: number | null; pricePerUnit: Money;
  fee: Money; feePct: Pct; settlement: Money; hpp: Money; profit: Money; marginPct: Pct;
}

/* ---------- B2. Strategi Harga ---------- */

export type PricingPriority = 'Uji' | 'Pantau' | 'Pertahankan' | 'Data kurang';

export interface PricingProduct {
  sku: string;
  name: string;
  account: string;
  currentPrice: Money; // harga setelah harga coret, sebelum fee
  suggestedPrice: Money;
  marginPct: Pct;
  unitsRecent14: number | null;
  unitsPrevious14: number | null;
  priority: PricingPriority;
  reason: string;
  histPriceRange?: [number, number] | null;
  suggestedRange?: [number, number] | null;
  maxChangePct?: Pct;
  demandChangePct?: Pct;
  marginAfterPct?: Pct;
  revenueSharePct?: Pct;
  variantCount?: number | null;
  risk?: string;
}

export interface PricingVM {
  portfolioTargetMarginPct: Pct;
  currentVerifiedMarginPct: Pct;
  projectedMarginPct: Pct;
  allSkuCount: number;
  note: string;
  scenarios: { volumeChangePct: number; projectedMarginPct: Pct; profitChange?: Money; revenueChange?: Money }[];
  products: PricingProduct[];
  extraProfitFixedVolume?: Money;
  gapToTargetRp?: Money;
  basisNote?: string;
  candidateCount?: number | null;
  testNote?: string;
  priceDefinitionNote?: string;
}

/* ---------- B3. Shopee Ads ---------- */

export type AdsPeriodId = 'daily' | 'weekly' | 'monthly' | 'rolling30' | 'all';

export interface AdsPeriodSummary {
  id: AdsPeriodId;
  label: string;
  from: string | null;
  to: string | null;
  spend: Money;
  gmv: Money;
  directGmv: Money;
  sellerRevenue: Money;
  roas: number | null;
  directRoas: number | null;
  adCostSellerPct: Pct;
  captureAt: string | null;
  source: string | null; // "CSV resmi" | "snapshot sementara" | "estimasi"
  complete: boolean;
  /** metrik tingkat-2; null bila tidak tersedia untuk periode ini */
  conversions?: number | null;
  cpa?: Money;
  acosPct?: Pct;
  impressions?: number | null;
  clicks?: number | null;
  hasCampaignDetail: boolean;
  state: LoadState;
  /** Perubahan vs periode pembanding (persen), dari sistem. */
  deltas?: { spend?: Pct; gmv?: Pct; roas?: Pct; sellerRevenueDaily?: Pct; basis: string } | null;
  insight?: string | null;
  directShareOfGmvPct?: Pct;
  directConversions?: number | null;
  ctrPct?: Pct;
  isClosed?: boolean;
}

export type CampaignKind = 'manual' | 'group' | 'autoPool';
export type CampaignStatus = 'active' | 'paused' | 'ended';

export interface ActionPlan {
  current: { label: string; value: string }[];
  proposed: { label: string; value: string }[];
  steps: string[];
  evaluationDays: string;
  monitor: string[];
  rollback: string;
  risk: string;
}

export interface Campaign {
  id: string;
  productId?: string | null;
  name: string;
  kind: CampaignKind;
  status: CampaignStatus;
  spend: Money;
  gmv: Money;
  directGmv: Money;
  conversions: number | null;
  directConversions: number | null;
  impressions: number | null;
  clicks: number | null;
  targetRoas: number | null;
  dailyBudget: Money;
  budgetLabel?: string; // "Tanpa batas" bila sumber menyatakan
  action: string;
  actionGroup: 'scale' | 'optimize' | 'curate' | 'keep' | 'review';
  recommendation: string;
  roas: number | null;
  directRoas: number | null;
  cpa: Money;
  ctrPct: Pct;
  cvrPct: Pct;
  plan?: ActionPlan;
}

export interface AutoChild {
  id: string;
  name: string;
  spend: Money;
  gmv: Money;
  directGmv: Money;
  roas: number | null;
}

export interface AdsVM {
  platform: 'Shopee';
  defaultPeriod: AdsPeriodId;
  periods: AdsPeriodSummary[];
  archives: { id: string; label: string; available: boolean }[];
  campaigns: Campaign[];
  autoChildren: AutoChild[];
  autoNote: string;
  trend: { label: string; roas: number | null; directRoas: number | null; closed?: boolean }[];
  schedule: string;
  accountLabel?: string;
  costDistribution?: { id: 'manual' | 'auto'; label: string; spend: Money; sharePct: Pct; roas: number | null; count: number | null; unit: string }[];
  curation?: { threshold: number; lowRoasCount: number; spend: Money; gmv: Money; roas: number | null; noConversionCount: number; noConversionSpend: Money } | null;
}

/* ---------- B4. Audit ---------- */

export type AuditStatus = 'Matched' | 'Pending' | 'Review';

export interface AuditRow {
  ref: string;
  account: string;
  status: AuditStatus;
  sellerRevenue: Money;
  settlement: Money;
  note: string;
  detail?: { label: string; value: string }[];
}

export interface AuditVM {
  coverageStatus: string;
  rows: AuditRow[];
  importPreview: { safe: number; duplicates: number; quarantined: number; status: string };
  reconAccounts?: ReconAccount[];
  reconNote?: string;
  partialNotice?: { title: string; detail: string } | null;
  unitsPayout?: number | null;
  unitsReport?: number | null;
  auditValue?: Money;
  targetStatus?: string;
  deductionRows?: { type: string; account: string; amount: Money }[];
  productRows?: { sku: string; account: string; pcsPayout: number | null; pcsReport: number | null; amount: Money }[];
  mismatchRows?: { date: string; account: string; sku: string; pcsPayout: number | null; pcsReport: number | null; diff: number | null }[];
  mismatchNote?: string;
  importNote?: string;
  sourceNote?: string;
}

export interface ReconAccount {
  account: string; range: string; matchPct: Pct; ordersMatched: number | null; ordersTotal: number | null;
  pendingCount: number | null; pendingAmount: Money; missingCount: number | null; missingAmount: Money; netDiffHeld: Money; checkedAt: string | null;
}

/* ---------- Root ---------- */

export interface StageOneVM {
  meta: Meta;
  sales: SalesPerformanceVM;
  marketplace: MarketplaceSummaryVM;
  pricing: PricingVM;
  ads: AdsVM;
  audit: AuditVM;
}

/** Semua tindakan keluar lewat callback; komponen tidak melakukan mutation. */
export interface StageOneCallbacks {
  onSalesPeriodChange?: (p: { mode: 'month' | 'year' | 'custom'; from?: string; to?: string }) => void;
  onExportSales?: () => void;
  onSaveTargets?: (targets: Record<string, number | null>) => void;
  onOpenMarketplace?: () => void;
  onBackToSales?: () => void;
  onExportMarketplace?: () => void;
  onMarketplaceFilter?: (f: { account: string; from: string; to: string }) => void;
  onAdsPeriodChange?: (id: AdsPeriodId, archiveId?: string) => void;
  onOpenCampaign?: (id: string) => void;
  onImportPreview?: (file: File | null) => void;
  onImportConfirm?: () => void;
  onOpenAudit?: () => void;
  onOpenMarketplaceImport?: () => void;
  onReloadPricing?: () => void;
  onTargetMarginChange?: (pct: number) => void;
}
