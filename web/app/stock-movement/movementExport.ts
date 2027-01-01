type CellValue = string | number | Date;
type Rollup = {type:string; subtype:string; movementCount:number; qty:number};

export function excelDateWib(iso: string): Date | string {
  const ms = Date.parse(iso);
  // Excel stores a floating local date/time. WIB is UTC+07 year-round.
  return Number.isFinite(ms) ? new Date(ms + 7 * 60 * 60 * 1000) : "";
}

export async function downloadMovementExcel(
  summary: [string, string | number][],
  headers: string[], rows: CellValue[][], date: string, rollups: Rollup[],
) {
  const { default: ExcelJS } = await import("exceljs");
  const book = new ExcelJS.Workbook();
  book.creator = "Hi.PRIMA WMS";
  const scope = book.addWorksheet("Ringkasan Filter");
  scope.columns = [{width:28},{width:76}];
  scope.addRow(["Cakupan ekspor","Nilai"]);
  scope.addRows(summary);
  scope.views = [{state:"frozen",ySplit:1}];
  scope.eachRow((row,i)=>{ if(i>1) row.height = Math.max(20,15*Math.ceil(String(row.getCell(2).value??"").length/68)); });
  const detail = book.addWorksheet("Pergerakan Stok");
  detail.addRow(headers);
  for (const row of rows) detail.addRow(row);
  const widths = [16,23,21,22,23,19,34,17,11,28,28,30,21,20,25,41,32];
  widths.forEach((width,i) => {detail.getColumn(i+1).width=width;});
  detail.getColumn(2).numFmt = "dd/mm/yyyy hh:mm";
  detail.getColumn(9).numFmt = "#,##0";
  detail.views = [{state:"frozen",xSplit:2,ySplit:1}];
  detail.autoFilter = {from:{row:1,column:1},to:{row:rows.length+1,column:headers.length}};
  for (let i=0;i<rows.length;i++) {
    const lineCount = rows[i].reduce<number>((max,cell,j)=>{
      if (typeof cell!=="string") return max;
      const estimate = cell.split("\n").reduce((total,part)=>total+Math.max(1,Math.ceil(part.length/Math.max(8,widths[j]-4))),0);
      return Math.max(max,estimate);
    },1);
    detail.getRow(i+2).height=Math.min(280,Math.max(20,lineCount*15+4));
  }
  const recap = book.addWorksheet("Rekap Jenis");
  recap.columns = [{width:27},{width:28},{width:18},{width:19}];
  recap.addRow(["Jenis","Subtipe Barang Keluar","Jumlah movement","Qty tercatat"]);
  for (const g of rollups) recap.addRow([g.type,g.subtype,g.movementCount,g.qty]);
  recap.getColumn(3).numFmt=recap.getColumn(4).numFmt="#,##0";
  recap.autoFilter={from:"A1",to:`D${rollups.length+1}`};
  recap.views=[{state:"frozen",ySplit:1}];
  const noteRow=rollups.length+3;
  recap.mergeCells(`A${noteRow}:D${noteRow}`);
  recap.getCell(`A${noteRow}`).value="Qty tercatat = jumlah qty movement per kelompok, bukan saldo atau perubahan stok bersih. Transfer kirim dan terima bisa sama-sama tercatat.";
  recap.getRow(noteRow).height=35;
  for (const sheet of [scope,detail,recap]) {
    sheet.eachRow((row,i)=>row.eachCell(cell=>{
      cell.font={name:"Calibri",size:11,color:{argb:"FF183434"}};
      cell.alignment={vertical:"top",wrapText:true};
      if(i>1 && i%2===0)cell.fill={type:"pattern",pattern:"solid",fgColor:{argb:"FFF2F7F6"}};
    }));
    sheet.getRow(1).height = 29;
    sheet.getRow(1).eachCell(cell => {
      cell.fill = {type:"pattern",pattern:"solid",fgColor:{argb:"FF204447"}};
      cell.font = {name:"Calibri",size:11,bold:true,color:{argb:"FFFFFFFF"}};
      cell.alignment = {vertical:"middle",wrapText:true};
    });
  }
  // Primitive strings are written as text, not formulas.
  const bytes = new Uint8Array(await book.xlsx.writeBuffer());
  const url = URL.createObjectURL(new Blob([bytes],{type:"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"}));
  const link = document.createElement("a");
  link.href=url; link.download=`Audit_Pergerakan_Stok_${date}.xlsx`;
  document.body.append(link);
  link.click(); link.remove();
  setTimeout(() => URL.revokeObjectURL(url),60000);
}
