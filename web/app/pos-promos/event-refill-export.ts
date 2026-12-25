import type {RefillRow} from "./EventRefillBoard";

export type RefillExportLine={row:RefillRow;qty:number;source:string;status:string;priority:string;reason:string};
type ExportContext={updated:string;phase:"prepared"|"active";selection:boolean;brand:string;qc:string;position:string;search:string;status:string;source:string;target:number;reserveTarget:number|null};
const teal="FF125B58",mint="FFEAF7F4",ink="FF183A3A";
export async function buildRefillWorkbook(lines:RefillExportLine[],meta:ExportContext){
 const {Workbook}=await import("exceljs");
 const book=new Workbook();
 book.creator="Hi.PRIMA WMS";
 const sheet=book.addWorksheet("Daftar Refill",{views:[{state:"frozen",ySplit:4,xSplit:1}]});
 const cols=[["SKU",22],["Barcode",23],["Produk",34],["Brand",23],["QC",13],["Tiang display",18],["Display Lt. 1 (pcs)",20],["Cadangan Lt. 3 (pcs)",22],["Gudang Utama (pcs)",22],["Dalam proses (pcs)",22],["Ambil dari",38],["Saran (pcs)",15],["Status",21],["Prioritas",23],["Alasan prioritas",46],["Jual hari ini (pcs)",19],["Rata-rata jual/hari",21]] as const;
 sheet.columns=cols.map(([,width])=>({width}));
 sheet.mergeCells("A1:Q1");sheet.getCell("A1").value="HI.PRIMA WMS | REFILL EVENT";sheet.getRow(1).height=32;sheet.getCell("A1").fill={type:"pattern",pattern:"solid",fgColor:{argb:teal}};sheet.getCell("A1").font={bold:true,color:{argb:"FFFFFFFF"},size:16};sheet.getCell("A1").alignment={vertical:"middle"};
 sheet.mergeCells("A2:Q2");sheet.getCell("A2").value=(meta.selection?"SKU dipilih":"Seluruh hasil filter")+" · "+lines.length+" SKU × QC · saldo "+meta.updated;
 sheet.getCell("A2").font={color:{argb:ink},bold:true};sheet.getRow(2).height=22;
 sheet.mergeCells("A3:Q3");sheet.getCell("A3").value="Snapshot WMS untuk panduan kerja fisik. Saran qty dapat disesuaikan; cek saldo terbaru sebelum refill.";
 const header=sheet.getRow(4);header.values=cols.map(([name])=>name);header.height=30;
 function styleHeader(row:typeof header){row.eachCell(c=>{c.fill={type:"pattern",pattern:"solid",fgColor:{argb:teal}};c.font={bold:true,color:{argb:"FFFFFFFF"}};c.alignment={vertical:"middle",wrapText:true}})}
 styleHeader(header);
 for(const [i,{row:r,qty,source,status,priority,reason}] of lines.entries()){
  const line=sheet.addRow([r.sku,r.barcode??"",r.product,r.brand,r.qc,r.display_position??"",r.display,r.reserve??0,r.main,r.shipping+r.receiving,source,qty,status,priority,reason,meta.phase==="active"?(r.today_sold??0):null,meta.phase==="active"?(r.daily_avg??null):null]);
  line.height=24;line.eachCell({includeEmpty:true},c=>{c.alignment={vertical:"middle"};if(i%2===0)c.fill={type:"pattern",pattern:"solid",fgColor:{argb:mint}}});
  for(const c of [1,2,6])line.getCell(c).numFmt="@";
  for(const c of [7,8,9,10,12,16])line.getCell(c).numFmt="#,##0";
  line.getCell(17).numFmt="#,##0.##";line.getCell(12).font={bold:true,color:{argb:teal}};
  if(r.qc==="DEFECT"){line.getCell(5).fill={type:"pattern",pattern:"solid",fgColor:{argb:"FFFFF2CC"}};line.getCell(5).font={color:{argb:"FF8A4A00"},bold:true}}
 }
 sheet.autoFilter={from:{row:4,column:1},to:{row:4+lines.length,column:17}};
 sheet.pageSetup={orientation:"landscape",fitToPage:true,fitToWidth:1,fitToHeight:0,paperSize:9,printTitlesRow:"1:4"};
 const summary=book.addWorksheet("Ringkasan");summary.columns=[{width:30},{width:65}];summary.mergeCells("A1:B1");summary.getCell("A1").value="RINGKASAN EXPORT REFILL EVENT";summary.getCell("A1").fill={type:"pattern",pattern:"solid",fgColor:{argb:teal}};summary.getCell("A1").font={bold:true,color:{argb:"FFFFFFFF"},size:14};summary.getRow(1).height=30;
 const total=(get:(l:RefillExportLine)=>number)=>lines.reduce((n,l)=>n+get(l),0);
 summary.addRows([["Cakupan",meta.selection?"SKU yang dipilih":"Semua SKU hasil filter"],["Saldo terakhir (WIB)",meta.updated],["Brand",meta.brand||"Semua brand"],["QC",meta.qc||"Semua QC"],["Tiang",meta.position||"Semua tiang"],["Pencarian",meta.search||"Semua SKU"],["Status",meta.status],["Sumber",meta.source],["Urutan kerja","1 Segera · cadangan Lt.3 terbanyak; 2 Refill cepat · laju jual; 3 Minta stok Utama"],["Target dasar display (pcs)",meta.target],["Target cadangan (pcs)",meta.reserveTarget??"—"],["SKU × QC",lines.length],["Display Lt. 1 (pcs)",total(l=>l.row.display)],["Cadangan Lt. 3 (pcs)",total(l=>l.row.reserve??0)],["Gudang Utama (pcs)",total(l=>l.row.main)],["Dalam proses (pcs)",total(l=>l.row.shipping+l.row.receiving)],["Saran refill (pcs)",total(l=>l.qty)]]);
 summary.getColumn(1).font={bold:true,color:{argb:ink}};summary.getColumn(2).alignment={vertical:"middle",wrapText:true};
 for(let i=2;i<=summary.rowCount;i++){summary.getRow(i).height=23;if(i%2===0)summary.getRow(i).eachCell({includeEmpty:true},c=>{c.fill={type:"pattern",pattern:"solid",fgColor:{argb:mint}}})}
 summary.getCell("A1").font={bold:true,color:{argb:"FFFFFFFF"},size:14};
 return book;
}
