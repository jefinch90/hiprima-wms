// Friendly names are purely presentation. The unique location code and UUID remain authoritative.
export function eventRackLabel(code:string):string|null {
 const m=/^EVENT-([0-9A-F]{8})-([ND])(-IN|-L3)?$/i.exec(code.trim());
 if(!m)return null;
 return `EVENT ${m[2].toUpperCase()==="N"?"NORMAL":"DEFECT"} – ${m[3]?.toUpperCase()==="-L3"?"CADANGAN LT. 3":m[3]?"TERIMA":"JUAL"}`;
}
