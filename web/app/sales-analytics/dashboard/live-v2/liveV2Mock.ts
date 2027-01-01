// SYNTHETIC preview fixture for Campaign Live V2 (UI only). Not business data, not stored anywhere.
// Campaign "Gamis Linen Sage" and "Hijab Voal" follow acceptance tests 1 and 3 of the V2 contract.
// The small helpers below only build fixture values; the real values come from the system selectors.
import type {Metric} from '../adsLiveModel';
import type {CampaignLiveV2View, CampaignV2, Funnel, HourPoint, Projection} from './liveV2Types';

const M = (spend: number | null, gmv: number | null, direct_gmv: number | null, conv: number | null, direct_conv: number | null, orders: number | null, units: number | null, impressions: number | null, clicks: number | null): Metric =>
  ({spend, gmv, direct_gmv, conv, direct_conv, orders, units, impressions, clicks});
const div = (a: number | null, b: number | null) => a == null || b == null || b <= 0 ? null : a / b;
const F = (m: Metric | null, approx = false): Funnel | null => !m ? null : {
  ctr_pct: div(m.clicks, m.impressions) == null ? null : div(m.clicks, m.impressions)! * 100,
  cpc_rp: div(m.spend, m.clicks), conversion_rate_pct: div(m.conv, m.clicks) == null ? null : div(m.conv, m.clicks)! * 100,
  value_per_conversion_rp: div(m.gmv, m.conv), aov_rp: div(m.gmv, m.orders), roas: div(m.gmv, m.spend), direct_roas: div(m.direct_gmv, m.spend),
  traffic_approx: approx,
};
const at = (h: number, min = 5, day = '2027-01-01') => `${day}T${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}:00+07:00`;
const iv = (delta: Metric | null, quality: CampaignV2['observed_interval']['quality'] = 'valid', revision_keys: string[] = []) =>
  ({start_at: at(12), end_at: at(13), duration_min: 60, quality, delta, revision_keys});
const noProj = (reason: string): Projection => ({available: false, reason, horizon_hours: null, interval_count: 1, spend_low_rp: null, spend_high_rp: null, gmv_low_rp: null, gmv_high_rp: null, roas_low: null, roas_high: null, as_of_at: at(13), assumptions: []});
const proj = (spend: [number, number], gmv: [number, number], cap = false): Projection => ({available: true, reason: null, horizon_hours: 10.9, interval_count: 2, spend_low_rp: spend[0], spend_high_rp: spend[1], gmv_low_rp: gmv[0], gmv_high_rp: gmv[1], roas_low: gmv[0] / spend[0], roas_high: gmv[1] / spend[1], as_of_at: at(13), assumptions: [], cap_scenario: cap});

const campaigns: CampaignV2[] = [
  { // Acceptance test 1: valid 60-minute interval, orders null → AOV null.
    campaign_id: 'c1', name: 'GMV Max · Gamis Linen Sage', kind: 'individual', status: 'Berjalan', target_roas: 8,
    current: M(160000, 1720000, 1400000, 8, 6, null, 10, 14000, 700), previous: M(100000, 1000000, 800000, 4, 3, null, 5, 10000, 500),
    observed_interval: iv(M(60000, 720000, 600000, 4, 3, null, 5, 4000, 200)),
    funnel: {cumulative: F(M(160000, 1720000, 1400000, 8, 6, null, 10, 14000, 700))!, interval: F(M(60000, 720000, 600000, 4, 3, null, 5, 4000, 200))},
    budget: {daily_budget_rp: 600000, budget_unlimited: false, spend_rp: 160000, remaining_rp: 440000, used_pct: 26.7, spend_per_hour_rp: 60000, eta_hours: 5.9, required_next_2h_rp: 150000, ideal_budget_rp: 600000, ideal_increase_rp: 0, safe_step_rp: null, post_step_budget_rp: null, wallet_balance_rp: 450000, estimate_quality: 'estimate', note: 'Modal cukup untuk kebutuhan 2 jam ke depan.'},
    projection: proj([552000, 600000], [5930000, 6600000], true),
    action: {code: 'hold', label: 'Pertahankan', severity: 'monitor', reason: 'ROAS interval 12,0× di atas target 8×; modal cukup untuk 2 jam.', next_action: 'Jaga setting, cek lagi di snapshot berikutnya.', technical_need_rp: 0, permitted_step_rp: null, impact_estimate_rp: null, impact_basis: null, confidence: 'medium', check_again_at: at(14), guard_status: 'Tidak perlu perubahan'},
  },
  { // Acceptance test 3: cap 300.000, spend 260.000, rate 80.000/jam → ideal 460.000, +160.000, ETA 0,4 jam, step ≤ 60.000.
    campaign_id: 'c2', name: 'Hijab Voal Premium Navy', kind: 'individual', status: 'Berjalan', target_roas: 5,
    current: M(260000, 1612000, 1170000, 12, 9, 11, 13, 26000, 1040), previous: M(180000, 1116000, 810000, 8, 6, 7, 9, 19500, 780),
    observed_interval: iv(M(80000, 496000, 360000, 4, 3, 4, 4, 6500, 260)),
    funnel: {cumulative: F(M(260000, 1612000, 1170000, 12, 9, 11, 13, 26000, 1040))!, interval: F(M(80000, 496000, 360000, 4, 3, 4, 4, 6500, 260))},
    budget: {daily_budget_rp: 300000, budget_unlimited: false, spend_rp: 260000, remaining_rp: 40000, used_pct: 86.7, spend_per_hour_rp: 80000, eta_hours: 0.4, required_next_2h_rp: 200000, ideal_budget_rp: 460000, ideal_increase_rp: 160000, safe_step_rp: 60000, post_step_budget_rp: 360000, wallet_balance_rp: 450000, estimate_quality: 'estimate', note: 'Langkah aman dibatasi 20% dari plafon berjalan.'},
    projection: proj([300000, 300000], [1860000, 1870000], true),
    action: {code: 'scale_candidate', label: 'Calon tambah modal', severity: 'urgent', reason: 'Modal habis ±0,4 jam lagi; ROAS interval 6,2× di atas target 5×.', next_action: 'Ajukan kenaikan bertahap ke Owner, lalu cek lagi di snapshot berikutnya.', technical_need_rp: 160000, permitted_step_rp: 60000, impact_estimate_rp: 992000, impact_basis: 'Skenario GMV atribusi terpapar: (kebutuhan 2 jam − sisa modal) × ROAS interval', confidence: 'medium', check_again_at: at(14), guard_status: 'Semua guard v1 lulus'},
  },
  { // Zero spend with stock risk: the alert stays visible.
    campaign_id: 'c3', name: 'Outer Rajut Cream Oversize', kind: 'individual', status: 'Berjalan', target_roas: 7,
    current: M(0, 0, 0, 0, 0, 0, 0, 0, 0), previous: M(0, 0, 0, 0, 0, 0, 0, 0, 0),
    observed_interval: iv(M(0, 0, 0, 0, 0, 0, 0, 0, 0)),
    funnel: {cumulative: F(M(0, 0, 0, 0, 0, 0, 0, 0, 0))!, interval: F(M(0, 0, 0, 0, 0, 0, 0, 0, 0))},
    budget: {daily_budget_rp: 150000, budget_unlimited: false, spend_rp: 0, remaining_rp: 150000, used_pct: 0, spend_per_hour_rp: 0, eta_hours: null, required_next_2h_rp: 0, ideal_budget_rp: 150000, ideal_increase_rp: 0, safe_step_rp: null, post_step_budget_rp: null, wallet_balance_rp: 450000, estimate_quality: 'insufficient', note: 'Belum ada laju biaya.'},
    projection: noProj('Laju biaya nol; tidak diproyeksikan'),
    action: {code: 'risk', label: 'Tahan budget', severity: 'warning', reason: 'Stok saleable produk rendah.', next_action: 'Cek stok saleable dan harga promo sebelum menambah biaya.', technical_need_rp: null, permitted_step_rp: null, impact_estimate_rp: null, impact_basis: null, confidence: 'high', check_again_at: at(14), guard_status: 'Gate stok belum lulus'},
  },
  { // Unlimited auto pool: never summed as a cap.
    campaign_id: 'c4', name: 'Otomatis · Semua Produk', kind: 'auto_total', status: 'Berjalan', target_roas: 4,
    current: M(420000, 1932000, 1302000, 21, 14, null, 24, 61000, 2440), previous: M(384000, 1780800, 1200000, 19, 13, null, 22, 56000, 2240),
    observed_interval: iv(M(36000, 151200, 102000, 2, 1, null, 2, 5000, 200)),
    funnel: {cumulative: F(M(420000, 1932000, 1302000, 21, 14, null, 24, 61000, 2440), true)!, interval: F(M(36000, 151200, 102000, 2, 1, null, 2, 5000, 200), true)},
    budget: {daily_budget_rp: null, budget_unlimited: true, spend_rp: 420000, remaining_rp: null, used_pct: null, spend_per_hour_rp: 36000, eta_hours: null, required_next_2h_rp: 90000, ideal_budget_rp: null, ideal_increase_rp: null, safe_step_rp: null, post_step_budget_rp: null, wallet_balance_rp: 450000, estimate_quality: 'estimate', note: 'Tanpa batas; tidak dihitung sebagai plafon.'},
    projection: proj([812000, 1000000], [3480000, 4200000]),
    action: {code: 'hold', label: 'Pertahankan', severity: 'monitor', reason: 'ROAS 4,6× di atas target 4×. Trafik dibulatkan sumber.', next_action: 'Pantau saja; saldo iklan tetap dicek.', technical_need_rp: null, permitted_step_rp: null, impact_estimate_rp: null, impact_basis: null, confidence: 'medium', check_again_at: at(14), guard_status: 'Tanpa plafon'},
  },
  { // Target unknown with a genuine budget risk.
    campaign_id: 'c5', name: 'Grup Best Seller Kaos Basic', kind: 'group', status: 'Berjalan', target_roas: null,
    current: M(332000, 2058400, 1493000, 17, 12, 15, 19, 39000, 1560), previous: M(292000, 1810400, 1313000, 15, 11, 13, 17, 34500, 1380),
    observed_interval: iv(M(40000, 248000, 180000, 2, 1, 2, 2, 4500, 180)),
    funnel: {cumulative: F(M(332000, 2058400, 1493000, 17, 12, 15, 19, 39000, 1560))!, interval: F(M(40000, 248000, 180000, 2, 1, 2, 2, 4500, 180))},
    budget: {daily_budget_rp: 400000, budget_unlimited: false, spend_rp: 332000, remaining_rp: 68000, used_pct: 83, spend_per_hour_rp: 40000, eta_hours: 1.4, required_next_2h_rp: 100000, ideal_budget_rp: 435000, ideal_increase_rp: 35000, safe_step_rp: null, post_step_budget_rp: null, wallet_balance_rp: 450000, estimate_quality: 'estimate', note: 'Target ROAS belum terverifikasi; langkah aman tidak diusulkan.'},
    projection: proj([400000, 400000], [2480000, 2480000], true),
    action: {code: 'budget', label: 'Pantau modal', severity: 'warning', reason: '83% modal terpakai, habis ±1,4 jam lagi. Target ROAS tidak diketahui.', next_action: 'Ambil target ROAS di Seller Centre sebelum mengubah budget.', technical_need_rp: 35000, permitted_step_rp: null, impact_estimate_rp: null, impact_basis: 'Tidak dihitung: target ROAS tidak diketahui', confidence: 'low', check_again_at: at(14), guard_status: 'Target ROAS belum terverifikasi'},
  },
  { // Source revision: interval GMV null, no synthetic bar.
    campaign_id: 'c6', name: 'Khimar Jersey Dusty Pink Panjang', kind: 'individual', status: 'Berjalan', target_roas: 9,
    current: M(35000, 367500, 294000, 3, 2, 3, 3, 4200, 140), previous: M(28000, 390000, 310000, 3, 2, 3, 3, 3500, 118),
    observed_interval: iv(M(7000, null, null, 0, 0, 0, 0, 700, 22), 'revision', ['gmv', 'direct_gmv']),
    funnel: {cumulative: F(M(35000, 367500, 294000, 3, 2, 3, 3, 4200, 140))!, interval: F(M(7000, null, null, 0, 0, 0, 0, 700, 22))},
    budget: {daily_budget_rp: 100000, budget_unlimited: false, spend_rp: 35000, remaining_rp: 65000, used_pct: 35, spend_per_hour_rp: 7000, eta_hours: 7.4, required_next_2h_rp: 17500, ideal_budget_rp: 100000, ideal_increase_rp: 0, safe_step_rp: null, post_step_budget_rp: null, wallet_balance_rp: 450000, estimate_quality: 'insufficient', note: 'GMV sumber direvisi mundur; proyeksi ditunda.'},
    projection: noProj('Revisi GMV pada interval terakhir'),
    action: {code: 'review', label: 'Atribusi direvisi', severity: 'warning', reason: 'GMV kumulatif turun dari snapshot sebelumnya (revisi sumber).', next_action: 'Tunggu snapshot berikutnya; jangan ubah budget dari interval ini.', technical_need_rp: null, permitted_step_rp: null, impact_estimate_rp: null, impact_basis: 'Biaya teramati interval Rp7.000', confidence: 'low', check_again_at: at(14), guard_status: 'Revisi atribusi'},
  },
  { // Paused campaign.
    campaign_id: 'c7', name: 'Celana Kulot Mocca', kind: 'individual', status: 'Dijeda', target_roas: 6,
    current: M(48000, 211200, 160000, 2, 1, 2, 2, 6000, 240), previous: M(48000, 211200, 160000, 2, 1, 2, 2, 6000, 240),
    observed_interval: iv(M(0, 0, 0, 0, 0, 0, 0, 0, 0)),
    funnel: {cumulative: F(M(48000, 211200, 160000, 2, 1, 2, 2, 6000, 240))!, interval: null},
    budget: {daily_budget_rp: 80000, budget_unlimited: false, spend_rp: 48000, remaining_rp: 32000, used_pct: 60, spend_per_hour_rp: 0, eta_hours: null, required_next_2h_rp: null, ideal_budget_rp: null, ideal_increase_rp: null, safe_step_rp: null, post_step_budget_rp: null, wallet_balance_rp: 450000, estimate_quality: 'unknown', note: 'Campaign tidak berjalan; tidak masuk total plafon.'},
    projection: noProj('Campaign tidak berjalan'),
    action: {code: 'hold', label: 'Tidak aktif', severity: 'none', reason: 'Campaign tidak terverifikasi berjalan.', next_action: 'Jangan aktifkan ulang otomatis.', technical_need_rp: null, permitted_step_rp: null, impact_estimate_rp: null, impact_basis: null, confidence: 'high', check_again_at: null, guard_status: null},
  },
];

const sum = (k: keyof Metric) => campaigns.reduce((a, c) => a + (c.current[k] ?? 0), 0);
const total = M(sum('spend'), sum('gmv'), sum('direct_gmv'), sum('conv'), sum('direct_conv'), null, sum('units'), sum('impressions'), sum('clicks'));
const minus = (a: Metric, b: Metric): Metric => Object.fromEntries(Object.entries(a).map(([k, v]) => [k, v == null || b[k as keyof Metric] == null ? null : v - (b[k as keyof Metric] as number)])) as Metric;
// Spend and traffic accrue a little faster late in the day than GMV, so interval ratios differ from cumulative ones.
const EXP: Record<keyof Metric, number> = {spend: 1.18, gmv: 1.0, direct_gmv: 1.02, conv: 1.0, direct_conv: 1.0, orders: 1.0, units: 1.0, impressions: 1.1, clicks: 1.12};
const shaped = (h: number, f: number): Metric => Object.fromEntries(Object.entries(total).map(([k, v]) => [k, v == null ? null : Math.round(v * f * Math.pow((h + 1) / 14, EXP[k as keyof Metric]))])) as Metric;
const cumAt = (h: number) => shaped(h, 1);
const cmpAt = (h: number) => shaped(h, 0.82);
const hourly: HourPoint[] = Array.from({length: 24}, (_, h) => {
  const observed = h <= 13 && h !== 3, partial = h === 9;
  const cumulative = observed ? cumAt(h) : null;
  const delta = observed && !partial && h > 0 && h !== 4 && h !== 10 ? minus(cumAt(h), cumAt(h - 1)) : null;
  const compare = cmpAt(h), compareDelta = h > 0 ? minus(cmpAt(h), cmpAt(h - 1)) : null;
  return {hour: h, captured_at: observed ? at(h) : null, quality: !observed ? (h <= 13 ? 'gap' : 'missing') : partial ? 'partial' : 'observed', cumulative, delta,
    funnel_cumulative: F(cumulative), funnel_interval: F(delta), compare, compare_delta: compareDelta, compare_funnel_cumulative: F(compare), compare_funnel_interval: F(compareDelta)};
});
const accountDelta = minus(cumAt(13), cumAt(12));

export const liveV2Mock: CampaignLiveV2View = {
  header: {report_day: '2027-01-01', timezone: 'Asia/Jakarta', account: 'shopee - hi.prima', captured_at: at(13), selected_hour: 13, coverage: 'complete', freshness: 'fresh', compare_day: '2026-12-12', hours_observed: 13, next_snapshot_at: at(14)},
  account: {
    current: total, compare: cmpAt(13), compare_funnel: F(cmpAt(13)), observed_interval: {start_at: at(12), end_at: at(13), duration_min: 60, quality: 'valid', delta: accountDelta, revision_keys: []},
    funnel: {cumulative: F(total, true)!, interval: F(accountDelta, true)},
    capped_remaining_rp: 763000, capped_count: 5, covered_count: 5, unlimited_count: 1,
    wallet_balance_rp: 450000, wallet_alert: true, wallet_note: 'Indikasi dari Iklan Produk saja; iklan lain dapat ikut memakai saldo.',
    required_next_2h_rp: 557500, ideal_increase_total_rp: 195000,
    projection: {...proj([2050000, 2310000], [12300000, 14000000]), assumptions: ['Laju rendah/tinggi = dua interval valid terakhir, bukan interval kepercayaan statistik.', 'Campaign berplafon berhenti di plafon saat ini.', 'GMV memakai ROAS interval tiap skenario.', 'Campaign dengan revisi atau tanpa laju tidak diproyeksikan.']},
    evaluable: true,
  },
  actions: ['c2', 'c5', 'c3', 'c6', 'c1', 'c4', 'c7'].map(campaign_id => ({campaign_id})),
  hourly,
  markers: [
    {campaign_id: 'c2', observed_between_start: at(10), observed_between_end: at(11), budget_before_rp: 250000, budget_after_rp: 300000, target_before: 5, target_after: 5, status_before: 'Berjalan', status_after: 'Berjalan', learning: false, dynamic_budget: false, promo_automation: false, verification_status: 'observed_change'},
    {campaign_id: 'c5', observed_between_start: at(7), observed_between_end: at(8), budget_before_rp: 350000, budget_after_rp: 400000, target_before: null, target_after: null, status_before: 'Berjalan', status_after: 'Berjalan', learning: null, dynamic_budget: null, promo_automation: null, verification_status: 'unknown'},
  ],
  campaigns,
  provenance: {source: 'Seller Centre · snapshot kumulatif (wms_shopee_ads_intraday_v1)', scope: 'Akun hi.prima · Iklan Produk · WIB', note: 'Tidak termasuk Iklan Toko+/Live/CPAS. Nilai kosong = tidak tersedia, bukan nol.'},
};

// Same fixture, nothing can be judged yet (GMV missing, no alert): the screen must stay neutral.
export const liveV2MockNeutral: CampaignLiveV2View = {
  ...liveV2Mock,
  account: {...liveV2Mock.account, wallet_alert: false, evaluable: false, projection: {...noProj('Menunggu 2 interval valid'), interval_count: 0}, required_next_2h_rp: null, ideal_increase_total_rp: null},
  campaigns: campaigns.map(c => ({...c, current: {...c.current, gmv: null, direct_gmv: null}, funnel: {cumulative: {...c.funnel.cumulative, roas: null, direct_roas: null, value_per_conversion_rp: null, aov_rp: null}, interval: null}, observed_interval: {...c.observed_interval, quality: 'missing', delta: null}, projection: noProj('Menunggu 2 interval valid'),
    budget: {...c.budget, ideal_budget_rp: null, ideal_increase_rp: null, safe_step_rp: null, post_step_budget_rp: null, eta_hours: null, required_next_2h_rp: null},
    action: {...c.action, code: 'no_data', label: 'Data belum lengkap', severity: 'unknown', reason: 'GMV belum tersedia di snapshot ini.', next_action: 'Tunggu sinkronisasi berikutnya.', technical_need_rp: null, permitted_step_rp: null, impact_estimate_rp: null, impact_basis: null, confidence: 'unknown'}})),
  markers: [],
};
