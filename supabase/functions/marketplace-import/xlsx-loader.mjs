// Lightweight universal XLSX reader: avoids ExcelJS filesystem/native dependencies on Edge.
import readXlsxFile from "npm:read-excel-file@9.3.12/universal";
import {unzipSync} from "npm:fflate@0.8.3";
export async function loadWorkbook(bytes){
 const xml=unzipSync(bytes,{filter:f=>/^xl\/worksheets\/[^/]+\.xml$/i.test(f.name)});
 for(const data of Object.values(xml)){
  if(/<(?:[\w.-]+:)?f(?:\s|\/|>)/i.test(new TextDecoder().decode(data)))throw Error("File berisi formula. Gunakan ekspor asli, bukan file edit.");
 }
 const raw=await readXlsxFile(bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength));
 const worksheets=raw.map(s=>({name:s.sheet,rowCount:s.data.length,columnCount:s.data.reduce((n,r)=>Math.max(n,r.length),0),getRow:i=>{
 const row=s.data[i-1]??[];return {getCell:j=>({value:row[j-1]??null}),values:[null,...row]};
 }}));
 return {worksheets,getWorksheet:name=>worksheets.find(s=>s.name===name)};
}
