export async function downloadMovementExcel(summary: [string, string | number][], headers: string[], rows: (string | number)[][], date: string) {
  const { default: ExcelJS } = await import("exceljs");
  const book = new ExcelJS.Workbook();
  book.creator = "Hi.PRIMA WMS";
  const scope = book.addWorksheet("Ringkasan Filter");
  scope.columns = [{width:29},{width:80}];
  scope.addRow(["Cakupan ekspor","Nilai"]);
  scope.addRows(summary);
  const detail = book.addWorksheet("Pergerakan Stok");
  detail.addRow(headers);
  for (const row of rows) detail.addRow(row);
  [17,23,20,24,23,20,32,16,13,28,28,29,25,22,24,36].forEach((width,i) => {detail.getColumn(i+1).width=width;});
  detail.views = [{state:"frozen",ySplit:1}];
  detail.autoFilter = {from:{row:1,column:1},to:{row:rows.length+1,column:headers.length}};
  for (const sheet of [scope,detail]) {
    sheet.getRow(1).height = 22;
    sheet.getRow(1).eachCell(cell => {
      cell.fill = {type:"pattern",pattern:"solid",fgColor:{argb:"FF204447"}};
      cell.font = {bold:true,color:{argb:"FFFFFFFF"}};
      cell.alignment = {vertical:"middle"};
    });
  }
  // ExcelJS writes primitive strings as text, not formulas, including leading "=".
  const bytes = new Uint8Array(await book.xlsx.writeBuffer());
  const url = URL.createObjectURL(new Blob([bytes],{type:"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"}));
  const link = document.createElement("a");
  link.href=url; link.download=`Audit_Pergerakan_Stok_${date}.xlsx`;
  document.body.append(link);
  link.click(); link.remove();
  setTimeout(() => URL.revokeObjectURL(url),60000);
}
