export function openMovementPrint(title: string, meta: string[], headers: string[], rows: string[][], landscape = false) {
  const win = window.open("", "_blank", "width=1050,height=740");
  if (!win) return false;
  win.opener = null;
  const d = win.document;
  d.title = title;
  const style = d.createElement("style");
  style.textContent = `@page{size:A4 ${landscape ? "landscape" : "portrait"};margin:12mm}
  body{font:12px/1.4 Arial,sans-serif;color:#142a2d;max-width:1200px;margin:auto}h1{font-size:22px;margin:5px 0 10px}
  p{margin:5px 0;white-space:pre-wrap;overflow-wrap:anywhere}table{width:100%;border-collapse:collapse;table-layout:fixed;margin:16px 0}
  th,td{border-bottom:1px solid #a7b9b7;padding:6px;text-align:left;vertical-align:top;overflow-wrap:anywhere;white-space:pre-wrap}
  td{font-size:11px}th{background:#edf5f3}thead{display:table-header-group}tr{break-inside:avoid}
  @media screen{body{padding:24px}button{padding:8px 12px;margin-bottom:16px}}@media print{button{display:none}}`;
  d.head.append(style);
  const action = d.createElement("button");
  action.type = "button";
  action.textContent = "Cetak / Simpan PDF";
  action.onclick = () => win.print();
  const h = d.createElement("h1"); h.textContent = title;
  d.body.append(action,h);
  for (const line of meta) {
    const p = d.createElement("p"); p.textContent = line; d.body.append(p);
  }
  const table = d.createElement("table"), head = table.createTHead().insertRow(), body = table.createTBody();
  for (const label of headers) {
    const th = d.createElement("th"); th.scope = "col"; th.textContent = label; head.append(th);
  }
  for (const row of rows) {
    const tr = body.insertRow();
    for (const value of row) tr.insertCell().textContent = value;
  }
  d.body.append(table);
  win.focus();
  return true;
}
