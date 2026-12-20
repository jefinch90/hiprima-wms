export type MovementRow = {
  movement_id: string;
  movement_no: number | string;
  movement_type: string;
  outbound_subtype?: string | null;
  created_at: string;
  variant_id: string;
  sku: string;
  product_code: string;
  product_name: string;
  quantity: number | string;
  from_location: string | null;
  to_location: string | null;
  reason: string | null;
  reference_no: string | null;
  sales_channel: string | null;
  notes: string | null;
  created_by: string | null;
  total_count: number | string;
};

const outboundLabels = {sale:"Penjualan",sample:"Sampel",giveaway:"Giveaway",internal_use:"Pemakaian internal",other:"Lainnya"} as const;
export function outboundGroup(row: MovementRow) {
  if (row.movement_type !== "outbound") return "";
  const subtype = row.outbound_subtype?.trim().toLowerCase() ?? "";
  if (subtype === "sale") return "sale";
  if (["sample","giveaway","internal_use","other"].includes(subtype)) return "non_sale";
  return "unknown";
}
export function outboundLabel(row: MovementRow) {
  const group = outboundGroup(row);
  if (!group) return "";
  if (group==="unknown") return "Belum terklasifikasi";
  return outboundLabels[row.outbound_subtype!.trim().toLowerCase() as keyof typeof outboundLabels];
}

export type MovementTab =
  | "operational"
  | "migration"
  | "archive"
  | "unclassified";

export type RuntimePhase =
  | "PREPARATION"
  | "IMPORTING"
  | "READY"
  | "LIVE";

export type ClassifiedMovements = Record<MovementTab, MovementRow[]> & {
  cutoverAt: number | null;
};

export function isCutoverMovement(movement: MovementRow) {
  return (
    (movement.reference_no === "V472-FINAL-OPEN" &&
      movement.movement_type === "opening" &&
      movement.reason === "V4.7.2 fresh Normal baseline") ||
    (movement.reference_no === "V472-FINAL-CLOSE" &&
      movement.movement_type === "adjustment_out" &&
      movement.reason === "V4.7.2 close old Normal baseline")
  );
}

export function isQtyRefreshMovement(movement: MovementRow) {
  return (
    /^V473-REFRESH-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      movement.reference_no ?? "",
    ) &&
    movement.reason === "V4.7.3 Final Qty Refresh" &&
    ["adjustment_in", "adjustment_out"].includes(movement.movement_type)
  );
}

export function classifyMovements(
  movements: MovementRow[],
  phase: RuntimePhase | null,
  goLiveAt: string | null,
): ClassifiedMovements {
  const cutoverTimestamps = movements
    .filter(isCutoverMovement)
    .map((movement) => Date.parse(movement.created_at))
    .filter(Number.isFinite);
  const cutoverAt =
    cutoverTimestamps.length > 0 ? Math.min(...cutoverTimestamps) : null;
  const result: ClassifiedMovements = {
    operational: [],
    migration: [],
    archive: [],
    unclassified: [],
    cutoverAt,
  };
  const goLiveTimestamp = goLiveAt ? Date.parse(goLiveAt) : Number.NaN;

  for (const movement of movements) {
    if (isCutoverMovement(movement) || isQtyRefreshMovement(movement)) {
      result.migration.push(movement);
    } else if (
      phase === "LIVE" &&
      Number.isFinite(goLiveTimestamp) &&
      Date.parse(movement.created_at) >= goLiveTimestamp
    ) {
      result.operational.push(movement);
    } else if (
      cutoverAt !== null &&
      Date.parse(movement.created_at) < cutoverAt
    ) {
      result.archive.push(movement);
    } else {
      result.unclassified.push(movement);
    }
  }

  return result;
}
