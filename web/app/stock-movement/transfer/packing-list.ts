type PackingLine={sku:string;qc:string;qty:number;remaining_qty?:number;received_qty?:number;from_rack:string;to_rack:string|null};
type PackingDoc={transfer_no:string;status:string;source_name:string;destination_name:string;dispatched_at:string;received_at:string|null;lines:PackingLine[]};
const fmt=(n:number)=>n.toLocaleString("id-ID");
const stamp=(s:string|null)=>s?new Date(s).toLocaleString("id-ID",{timeZone:"Asia/Jakarta"})+" WIB":"—";
function remaining(d:PackingDoc,l:PackingLine){return d.status==="IN_TRANSIT"?Math.max(0,l.remaining_qty??(l.qty-(l.received_qty??0))):0}
function received(d:PackingDoc,l:PackingLine){return l.received_qty??(d.status==="RECEIVED"?l.qty:l.remaining_qty!==undefined?Math.max(0,l.qty-l.remaining_qty):null)}
function status(d:PackingDoc){return d.status==="IN_TRANSIT"?(d.lines.some(l=>(received(d,l)??0)>0)?"Diterima sebagian":"Dalam perjalanan"):d.status==="RECEIVED"?"Diterima":d.status==="CLOSED_SHORT"?"Ditutup dengan selisih":d.status}
/** Original, posted document data only; printing never triggers a write. */
export function printPackingLists(docs:PackingDoc[]){
 if(!docs.length||docs.some(d=>!Array.isArray(d.lines)||!d.lines.length||d.lines.some(l=>!Number.isSafeInteger(l.qty)||l.qty<=0)))return false;
 const win=window.open("","_blank","width=1000,height=800");if(!win)return false;win.opener=null;const d=win.document;
 d.title=docs.length===1?"Packing List "+docs[0].transfer_no:"Packing List "+docs.length+" dokumen";
 const style=d.createElement("style");style.textContent="@page{size:A4;margin:12mm}body{font:11px Arial,sans-serif;color:#173238;margin:0}section+section{break-before:page}h1{font-size:20px;margin:6px 0}h2{font-size:15px;margin:5px 0}p{margin:4px 0 9px;line-height:1.4}.brand{font-size:13px;font-weight:bold;color:#16685f}.meta{display:grid;grid-template-columns:1fr 1fr;gap:3px 20px;margin:12px 0}.meta p{margin:0}.notice{border:1px solid #9db9b1;padding:8px;margin:9px 0;background:#f0f6f3}.total{font-weight:bold;margin:10px 0}table{border-collapse:collapse;width:100%;text-align:left}thead{display:table-header-group}th{background:#eaf1ef}th,td{border:1px solid #b7c8c3;padding:7px;vertical-align:top}tr{break-inside:avoid}.sig{display:flex;justify-content:space-between;gap:24px;margin-top:28px;break-inside:avoid}.sig div{width:31%;text-align:center;border-bottom:1px solid #555;padding-bottom:35px}.note{font-size:10px;color:#526762;margin-top:12px}@media print{body{-webkit-print-color-adjust:exact;print-color-adjust:exact}}";
 d.head.append(style);
 function add(parent:HTMLElement,tag:string,value:string,cls?:string){const node=d.createElement(tag);node.textContent=value;if(cls)node.className=cls;parent.append(node);return node}
 for(const doc of docs){
  const section=d.createElement("section");d.body.append(section);
  add(section,"div","HI.PRIMA WMS · PT Prima Berkah Mulia","brand");
  add(section,"h1","PACKING LIST · "+doc.transfer_no);
  const meta=d.createElement("div");meta.className="meta";section.append(meta);
  for(const line of ["Gudang asal: "+doc.source_name,"Gudang tujuan: "+doc.destination_name,"Dikirim: "+stamp(doc.dispatched_at),"Status: "+status(doc),"Diterima: "+stamp(doc.received_at),"Dicetak: "+stamp(new Date().toISOString())])add(meta,"p",line);
  add(section,"p","Daftar surat jalan sudah tercatat. Gunakan untuk mencocokkan barang fisik; jangan buat transfer baru dari list ini.","notice");
  const table=d.createElement("table"),head=table.createTHead().insertRow();
  ["No","SKU","QC","Rak asal","Qty kirim","Diterima","Sisa perjalanan","Cek fisik"].forEach(v=>add(head,"th",v));
  const body=table.createTBody(),lines=[...doc.lines].sort((a,b)=>a.from_rack.localeCompare(b.from_rack,undefined,{numeric:true})||a.sku.localeCompare(b.sku)||a.qc.localeCompare(b.qc));
  lines.forEach((l,i)=>{const tr=body.insertRow(),rec=received(doc,l);[String(i+1),l.sku,l.qc,l.from_rack,fmt(l.qty),rec===null?"—":fmt(rec),fmt(remaining(doc,l)),"□"].forEach(v=>add(tr,"td",v))});
  section.append(table);
  add(section,"p",lines.length+" baris · Qty kirim "+fmt(lines.reduce((n,l)=>n+l.qty,0))+" pcs · Sisa perjalanan "+fmt(lines.reduce((n,l)=>n+remaining(doc,l),0))+" pcs","total");
  const sig=d.createElement("div");sig.className="sig";section.append(sig);["Petugas Gudang Utama","Petugas pengiriman","Penerima Store"].forEach(v=>add(sig,"div",v));
  add(section,"p","Dokumen hasil cetak berdasarkan data monitoring WMS pada waktu tercatat. Bukan posting baru.","note");
 }
 win.focus();win.print();return true;
}
