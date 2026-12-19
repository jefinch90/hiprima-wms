// User input is deliberately separate from stored NUMERIC data.
export const rupiahInputError = "Gunakan rupiah bulat, contoh 165000 atau 165.000. Jangan gunakan desimal.";
export function wholeRupiahInput(value:string):string|null {
 const trimmed=value.trim();
 if(!trimmed)return "";
 const text=trimmed.replace(/^Rp\s*/i,"");
 if(!text)return null;
 if(!/^(?:\d+|[1-9]\d{0,2}(?:\.\d{3})+)$/.test(text))return null;
 const digits=text.replaceAll(".","").replace(/^0+(?=\d)/,"");
 return Number.isSafeInteger(Number(digits))?digits:null;
}
export function isWholeRupiah(value:string,allowEmpty=false):boolean {
 return (allowEmpty&&value==="")||(/^\d+$/.test(value)&&Number.isSafeInteger(Number(value)));
}
// Trust this conversion only for values read from the database, never user-pasted text.
export function storedWholeRupiah(value:unknown):string {
 const s=String(value??"");
 if(!/^\d+(?:\.0+)?$/.test(s))return s;
 const digits=s.split(".")[0].replace(/^0+(?=\d)/,"");
 return isWholeRupiah(digits)?digits:s;
}
export function displayWholeRupiah(value:string):string {
 return isWholeRupiah(value)?value.replace(/\B(?=(\d{3})+(?!\d))/g,"."):value;
}
