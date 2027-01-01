export function openMovementPrint(
  title: string, meta: string[], headers: string[], rows: string[][],
  landscape = false, summary?: string, existingWindow?: Window,
) {
  const win = existingWindow ?? window.open("", "_blank", "width=1050,height=740");
  if (!win || win.closed) return false;
  win.opener = null;
  const d = win.document;
  if(existingWindow)d.body.replaceChildren();
  d.title = title;
  if (!landscape) {
    const viewport = d.createElement("meta");
    viewport.name = "viewport";
    viewport.content = "width=device-width, initial-scale=1";
    d.head.append(viewport);
    d.body.className = "vendor-portrait";
  }
  const widths = landscape ? [10,12,13,5,14,14,7,9,16] : [6,21,45,14,14];
  const qtyColumn = landscape ? 4 : 5;
  const style = d.createElement("style");
  style.textContent = `@page{size:A4 ${landscape ? "landscape" : "portrait"};margin:${landscape ? "12mm 11mm 17mm" : "14mm 13mm 17mm"};
    @bottom-left{content:"HI.PRIMA WMS";font:9px Arial;color:#486160}
    @bottom-right{content:"Halaman " counter(page) " / " counter(pages);font:9px Arial;color:#486160}}
  *{box-sizing:border-box}body{font:12px/1.37 Arial,sans-serif;color:#142a2d;max-width:1200px;margin:auto}
  h1{font-size:22px;margin:4px 0 8px;letter-spacing:-.02em}.info{padding:10px 12px;border-left:3px solid #377770;background:#f2f8f6;margin:0 0 13px}
  p{margin:2px 0;white-space:pre-wrap;overflow-wrap:anywhere}.info p:first-child{font-weight:bold;color:#294b48}
  table{width:100%;border-collapse:collapse;table-layout:fixed}th,td{border-bottom:1px solid #c7d4d2;padding:6px;text-align:left;vertical-align:top;overflow-wrap:anywhere;white-space:pre-wrap}
  td{font-size:11px}th{background:#e6f1ee;color:#193d3d;font-size:11px}
  tbody tr:nth-child(even){background:#f7faf9}thead{display:table-header-group}tr{break-inside:avoid}
  td:nth-child(${qtyColumn}),th:nth-child(${qtyColumn}){text-align:right;font-variant-numeric:tabular-nums}
  .summary{margin-top:9px;text-align:right;font-size:14px;font-weight:bold;break-inside:avoid;color:#193d3d}
  @media screen{body{padding:22px}button{padding:9px 13px;margin-bottom:16px;background:#245552;color:white;border:none;border-radius:6px;cursor:pointer;font-weight:bold}}
  @media print{body{print-color-adjust:exact;-webkit-print-color-adjust:exact}button{display:none}}
  .vendor-portrait .info{break-inside:avoid}
  .vendor-portrait h1{line-height:1.2}
  .vendor-portrait .summary{margin:0;padding:10px 6px;border-top:2px solid #377770}
  @media screen{
    body.vendor-portrait{max-width:none;padding:16px;background:#edf2f1}
    .vendor-portrait>button{display:block;width:max-content;max-width:100%;margin:0 auto 12px}
    .vendor-portrait .print-sheet{width:100%;max-width:210mm;min-height:297mm;margin:0 auto;padding:14mm 13mm 17mm;
      background:#fff;border:1px solid #dbe5e2;box-shadow:0 5px 20px #153b3610}
  }
  @media screen and (max-width:600px){
    body.vendor-portrait{padding:8px}
    .vendor-portrait .print-sheet{padding:16px 12px;min-height:0}
    .vendor-portrait h1{font-size:18px}
    .vendor-portrait th,.vendor-portrait td{padding:5px 3px}
  }`;
  d.head.append(style);
  const action = d.createElement("button");
  action.type = "button";
  action.textContent = "Cetak / Simpan PDF";
  action.onclick = () => win.print();
  const h = d.createElement("h1"); h.textContent = title;
  const info = d.createElement("div"); info.className = "info";
  for (const line of meta) {
    const p = d.createElement("p"); p.textContent = line; info.append(p);
  }
  const sheet = landscape ? d.body : d.createElement("main");
  d.body.append(action);
  if (!landscape) {
    sheet.className = "print-sheet";
    d.body.append(sheet);
  }
  sheet.append(h,info);
  const table = d.createElement("table");
  if (widths.length === headers.length) {
    const colgroup = d.createElement("colgroup");
    widths.forEach(width => { const col=d.createElement("col"); col.style.width=width+"%"; colgroup.append(col); });
    table.append(colgroup);
  }
  const head = table.createTHead().insertRow(), body = table.createTBody();
  for (const label of headers) {
    const th = d.createElement("th"); th.scope = "col"; th.textContent = label; head.append(th);
  }
  for (const row of rows) {
    const tr = body.insertRow();
    for (const value of row) tr.insertCell().textContent = value;
  }
  sheet.append(table);
  if (summary) {
    const p=d.createElement("p");p.className="summary";p.textContent=summary;sheet.append(p);
  }
  win.focus();
  return true;
}
