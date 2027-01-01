// Display helpers for the Pergerakan Stok table (UI only: the original note is never changed).

export type CycleSummary = { system: number; physical: number; diff: number; rest: string };

const OPNAME_NOTE = /^Stock Opname (.+?) \| System: (-?\d{1,10}) \| Physical: (-?\d{1,10})(?: \| ([\s\S]*))?$/;

/**
 * Reads a Cycle Count / Stock Opname note ("Stock Opname CODE | System: X | Physical: Y | ...").
 * Returns a summary only when the numbers agree with the movement itself (the difference equals the
 * moved quantity and its direction matches adjustment_in / adjustment_out); otherwise null, and the
 * table shows the note as it is. The session code is left out of `rest`, since the reference column
 * already shows it.
 */
export function cycleSummary(notes: string | null | undefined, movementType: string, quantity: number): CycleSummary | null {
  if (!notes) return null;
  const m = OPNAME_NOTE.exec(notes.trim());
  if (!m) return null;
  const system = Number(m[2]);
  const physical = Number(m[3]);
  if (!Number.isSafeInteger(system) || !Number.isSafeInteger(physical) || system < 0 || physical < 0) return null;
  const diff = physical - system;
  if (diff === 0 || Math.abs(diff) !== Math.abs(Number(quantity))) return null;
  if (movementType === "adjustment_in" ? diff < 0 : movementType === "adjustment_out" ? diff > 0 : true) return null;
  // Show the reason and the investigation note without their long labels; the full note is in the dialog.
  const rest = (m[4] ?? "").split(" | ")
    .map((part) => part.trim().replace(/^(Kategori Alasan Selisih|Catatan Investigasi):\s*/, ""))
    .filter(Boolean).join(" · ");
  return { system, physical, diff, rest };
}

/** True when a note is likely to need more than two lines in the table. */
export function isLongNote(notes: string | null | undefined): boolean {
  return !!notes && (notes.length > 70 || notes.includes("\n"));
}

/** Splits a code such as a SKU or reference after - _ / . so it wraps at those points first. */
export function breakParts(text: string): string[] {
  return text.split(/(?<=[-_/.])/);
}
