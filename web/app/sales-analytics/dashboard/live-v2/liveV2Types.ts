// Campaign Live V2 view-model types, as written in docs/HiPRIMA_Campaign_Live_V2_Contract.md (section 3).
// UI only: these describe what the screen receives. Derivation, decisions and provenance belong to the
// system selectors (Optimus); the UI formats and arranges these values and never recomputes them.
import type {Metric} from '../adsLiveModel';

export type Freshness = 'fresh' | 'stale' | 'historical' | 'missing';
export type IntervalQuality = 'valid' | 'gap' | 'partial' | 'revision' | 'missing';
export type Severity = 'urgent' | 'warning' | 'monitor' | 'none' | 'unknown';
export type Confidence = 'low' | 'medium' | 'high' | 'unknown';

export type Funnel = {
  ctr_pct: number | null; cpc_rp: number | null; conversion_rate_pct: number | null;
  value_per_conversion_rp: number | null; aov_rp: number | null; roas: number | null; direct_roas: number | null;
  traffic_approx: boolean;
};

export type ObservedInterval = {
  start_at: string | null; end_at: string | null; duration_min: number | null;
  quality: IntervalQuality; delta: Metric | null; revision_keys: string[];
};

export type Budget = {
  daily_budget_rp: number | null; budget_unlimited: boolean | null; spend_rp: number | null; remaining_rp: number | null;
  used_pct: number | null; spend_per_hour_rp: number | null; eta_hours: number | null; required_next_2h_rp: number | null;
  ideal_budget_rp: number | null; ideal_increase_rp: number | null; safe_step_rp: number | null; post_step_budget_rp: number | null;
  wallet_balance_rp: number | null; estimate_quality: 'estimate' | 'insufficient' | 'unknown'; note: string | null;
};

export type Projection = {
  available: boolean; reason: string | null; horizon_hours: number | null; interval_count: number;
  spend_low_rp: number | null; spend_high_rp: number | null; gmv_low_rp: number | null; gmv_high_rp: number | null;
  roas_low: number | null; roas_high: number | null; as_of_at: string | null; assumptions: string[];
  cap_scenario?: boolean;
};

export type Action = {
  code: 'hold' | 'review' | 'budget' | 'scale_candidate' | 'risk' | 'no_data';
  label: string; severity: Severity; reason: string; next_action: string;
  technical_need_rp: number | null; permitted_step_rp: number | null;
  impact_estimate_rp: number | null; impact_basis: string | null;
  confidence: Confidence; check_again_at: string | null; guard_status: string | null;
};

export type ChangeMarker = {
  campaign_id: string; observed_between_start: string; observed_between_end: string;
  budget_before_rp: number | null; budget_after_rp: number | null;
  target_before: number | null; target_after: number | null;
  status_before: string | null; status_after: string | null;
  learning: boolean | null; dynamic_budget: boolean | null; promo_automation: boolean | null;
  verification_status: 'observed_change' | 'source_timestamp_verified' | 'unknown';
};

export type CampaignV2 = {
  campaign_id: string; name: string; kind: 'individual' | 'group' | 'auto_total'; status: string;
  target_roas: number | null;
  current: Metric; previous: Metric | null; observed_interval: ObservedInterval;
  funnel: {cumulative: Funnel; interval: Funnel | null};
  budget: Budget; projection: Projection; action: Action;
};

export type HourPoint = {
  hour: number; captured_at: string | null; quality: IntervalQuality | 'observed';
  cumulative: Metric | null; delta: Metric | null;
  funnel_cumulative: Funnel | null; funnel_interval: Funnel | null;
  compare: Metric | null; compare_delta: Metric | null;
  compare_funnel_cumulative: Funnel | null; compare_funnel_interval: Funnel | null;
};

export type CampaignLiveV2View = {
  header: {
    report_day: string; timezone: 'Asia/Jakarta'; account: string; captured_at: string | null; selected_hour: number | null;
    coverage: 'complete' | 'partial' | 'missing'; freshness: Freshness; compare_day: string | null; hours_observed: number;
    next_snapshot_at: string | null;
  };
  account: {
    current: Metric; compare: Metric | null; compare_funnel: Funnel | null; observed_interval: ObservedInterval;
    funnel: {cumulative: Funnel; interval: Funnel | null};
    capped_remaining_rp: number | null; capped_count: number; covered_count: number; unlimited_count: number;
    wallet_balance_rp: number | null; wallet_alert: boolean; wallet_note: string | null;
    required_next_2h_rp: number | null; ideal_increase_total_rp: number | null;
    projection: Projection;
    evaluable: boolean;
  };
  // Already sorted by the system selector (urgent → warning → monitor, then verified impact, ETA, id).
  actions: {campaign_id: string}[];
  hourly: HourPoint[];
  markers: ChangeMarker[];
  campaigns: CampaignV2[];
  provenance: {source: string; scope: string; note: string};
};

// Screen controls passed in by the host page (the integration owns data loading and hour derivation).
// UI only: the screen calls these and never fetches or recomputes anything itself.
export type LiveV2Controls = {
  date: string; maxDate: string; minDate?: string; onDateChange: (day: string) => void;
  onReload: () => void; reloading?: boolean;
  latestHour: number | null; onSelectHour: (hour: number | null) => void;
  // Day after a twin date (H+1): the host keeps v1's behaviour and passes its values here for display.
  postEvent?: {label: string; budgets: Record<string, {normal_budget_rp: number | null; proposed_budget_rp: number | null}>};
};
