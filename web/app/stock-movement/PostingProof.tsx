export type PostingProofData = {
  status: string;
  reference: string;
  confirmedAt?: string;
  quantity?: number;
  quantityLabel?: string;
  note?: string;
};

const wib = new Intl.DateTimeFormat("id-ID", {
  timeZone: "Asia/Jakarta", dateStyle: "medium", timeStyle: "short",
});
const qty = new Intl.NumberFormat("id-ID");

export function PostingProof({proof}: {proof: PostingProofData}) {
  const confirmedAt = proof.confirmedAt ? new Date(proof.confirmedAt) : null;
  const fields = [
    ["No. dokumen", proof.reference || "Tidak tersedia"],
    [proof.quantityLabel ?? "Total Qty", typeof proof.quantity === "number" && Number.isFinite(proof.quantity) ? qty.format(proof.quantity) + " pcs" : "Tidak tersedia"],
    ["Dikonfirmasi di layar", confirmedAt && Number.isFinite(confirmedAt.getTime()) ? wib.format(confirmedAt) + " WIB" : "Tidak tersedia"],
  ];
  return <section role="status" aria-label="Bukti posting" className="rounded-xl border border-teal-200 bg-teal-50 p-3 text-sm text-teal-950 sm:p-4">
    <div className="mb-2 flex items-center gap-2">
      <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="shrink-0"><circle cx="12" cy="12" r="9"/><path d="m8 12 2.5 2.5L16 9"/></svg>
      <h2 className="font-semibold">{proof.status}</h2>
    </div>
    <dl className="grid gap-2 sm:grid-cols-3">{fields.map(([label,value])=><div className="min-w-0" key={label}>
      <dt className="text-xs">{label}</dt><dd className="break-all font-semibold">{value}</dd>
    </div>)}</dl>
    {proof.note&&<p className="mt-2 border-t border-teal-200 pt-2">{proof.note}</p>}
  </section>;
}
