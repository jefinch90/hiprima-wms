// Edge: no Workers or native filesystem dependencies. XLSX ZIP limits applied by settlement.mjs before this loader.
import {readXlsxSyncZip} from "./xlsx-reader.mjs";
export async function loadWorkbook(bytes){
 const raw=await readXlsxSyncZip(bytes);
 const worksheets=raw.map(s=>({name:s.sheet,rowCount:s.data.length,columnCount:s.data.reduce((n,r)=>Math.max(n,r.length),0),getRow:i=>{
 const row=s.data[i-1]??[];return {getCell:j=>({value:row[j-1]??null}),values:[null,...row]};
 }}));
 return {worksheets,getWorksheet:name=>worksheets.find(s=>s.name===name)};
}
