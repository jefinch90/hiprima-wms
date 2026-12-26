export type DisplayHistoryRow={variant:string;qc:"NORMAL"|"DEFECT";first_seen:string|null};
export type DisplayHistory={event:string;history:DisplayHistoryRow[]};
export const displayKey=(r:{variant:string;qc:string})=>r.variant+"|"+r.qc;
export function validDisplayHistory(x:unknown,event:string):x is DisplayHistory{
 if(!x||typeof x!=="object")return false;
 const h=x as DisplayHistory;
 return h.event===event&&Array.isArray(h.history)&&h.history.every(r=>typeof r.variant==="string"&&!!r.variant&&(r.qc==="NORMAL"||r.qc==="DEFECT")&&(r.first_seen===null||typeof r.first_seen==="string"&&Number.isFinite(Date.parse(r.first_seen))))&&new Set(h.history.map(displayKey)).size===h.history.length;
}
export function historyMap(h:DisplayHistory|undefined){return h?new Map(h.history.map(r=>[displayKey(r),r.first_seen])):undefined;}
export function everDisplayed(r:{variant:string;qc:string;display:number;eventSold?:number;display_position?:string;tiang?:string|null},h:Map<string,string|null>|undefined):boolean|undefined{
 if(r.display>0||(r.eventSold??0)>0||r.display_position||r.tiang)return true;
 return h?h.has(displayKey(r)):undefined;
}
export function neverDisplay(r:{variant:string;qc:string;display:number;reserve?:number;blocked:number;eventSold?:number;display_position?:string;tiang?:string|null},h:Map<string,string|null>|undefined){
 return r.display===0&&(r.reserve??0)>0&&r.blocked===0&&everDisplayed(r,h)===false;
}
