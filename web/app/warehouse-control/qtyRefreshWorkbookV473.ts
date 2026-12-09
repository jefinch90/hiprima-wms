import type { Workbook as ExcelWorkbook } from "exceljs";
import { assertSafeXlsx } from "@/utils/xlsxSafety";

// ExcelJS needs unprefixed SpreadsheetML tags for some generated workbooks.
// Only normalize the known SpreadsheetML namespace, never cell values.
export async function loadQtyWorkbook(buffer: ArrayBuffer): Promise<ExcelWorkbook> {
  await assertSafeXlsx(buffer);
  const { Workbook } = await import("exceljs");
  try {
    const wb = new Workbook();
    await wb.xlsx.load(buffer);
    if (wb.getWorksheet("Qty Refresh") && wb.getWorksheet("Zero Tanpa Rak")) return wb;
  } catch { /* try compatibility path */ }
  const { default: JSZip } = await import("jszip");
  const zip = await JSZip.loadAsync(buffer);
  const workbook = zip.file("xl/workbook.xml");
  if (!workbook) throw Error("File Excel tidak memiliki workbook yang valid.");
  const ns = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
  const raw = await workbook.async("string");
  if (!raw.includes(`xmlns:x="${ns}"`)) throw Error("Format Excel tidak terbaca. Buka file di Microsoft Excel, simpan sebagai .xlsx, lalu unggah kembali.");
  // The original approved template has x: tags, with no default namespace.
  for (const path of Object.keys(zip.files)) {
    if (!/^xl\/(?:workbook\.xml|styles\.xml|sharedStrings\.xml|worksheets\/sheet\d+\.xml|tables\/table\d+\.xml)$/.test(path)) continue;
    const entry = zip.file(path); if (!entry) continue;
    const xml = await entry.async("string");
    if (!xml.includes(`xmlns:x="${ns}"`)) continue;
    if (/\sxmlns=/.test(xml)) throw Error("Namespace Excel tidak didukung. Simpan ulang sebagai .xlsx.");
    zip.file(path, xml.replace(`xmlns:x="${ns}"`, `xmlns="${ns}"`).replace(/(<\/?)(x:)(?=[A-Za-z_])/g, "$1"));
  }
  // Normalize only absolute internal relationships; retain external links unchanged.
  for (const path of Object.keys(zip.files)) {
    if (!/^xl\/(?:_rels\/workbook\.xml\.rels|worksheets\/_rels\/sheet\d+\.xml\.rels)$/.test(path)) continue;
    const entry=zip.file(path); if (!entry) continue;
    const xml=await entry.async("string");
    const prefix=path.startsWith("xl/worksheets/") ? "../" : "";
    zip.file(path,xml.replace(/\bTarget="\/xl\/([A-Za-z0-9_./-]+)"/g,(_,target:string)=>`Target="${prefix}${target}"`));
  }
  const bytes=await zip.generateAsync({type:"arraybuffer"});
  const wb=new Workbook();
  try { await wb.xlsx.load(bytes); } catch { throw Error("File Excel tidak dapat dibaca. Simpan ulang sebagai .xlsx dan coba lagi."); }
  if(!wb.getWorksheet("Qty Refresh")||!wb.getWorksheet("Zero Tanpa Rak")) throw Error("Lembar Qty Refresh atau Zero Tanpa Rak tidak ditemukan.");
  return wb;
}
