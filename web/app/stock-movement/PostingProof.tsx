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

function proofFields(proof: PostingProofData): [string, string][] {
  const confirmedAt = proof.confirmedAt ? new Date(proof.confirmedAt) : null;
  return [
    ["No. dokumen", proof.reference || "Tidak tersedia"],
    [proof.quantityLabel ?? "Total Qty", typeof proof.quantity === "number" && Number.isFinite(proof.quantity) ? qty.format(proof.quantity) + " pcs" : "Tidak tersedia"],
    ["Dikonfirmasi di layar", confirmedAt && Number.isFinite(confirmedAt.getTime()) ? wib.format(confirmedAt) + " WIB" : "Tidak tersedia"],
  ];
}

/** Opens the posting proof in a print window. Returns false when the browser blocks the window. */
export function printPostingProof(proof: PostingProofData, title: string): boolean {
  const win = window.open("", "_blank", "width=720,height=600");
  if (!win) return false;
  const esc = (v: string) => v.replace(/[&<>"']/g, (c) => ({"&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"}[c] as string));
  const rows = proofFields(proof).map(([label, value]) => `<tr><th>${esc(label)}</th><td>${esc(value)}</td></tr>`).join("");
  win.document.title = title;
  win.document.body.innerHTML = `<h1>${esc(title)}</h1><p><b>${esc(proof.status)}</b></p><table border="1" cellpadding="8" cellspacing="0">${rows}</table>${proof.note ? `<p>${esc(proof.note)}</p>` : ""}`;
  win.opener = null; win.focus(); win.print();
  return true;
}

export function PostingProof({proof}: {proof: PostingProofData}) {
  const fields = proofFields(proof);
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
