export type DisplayPick={key:string;variant:string;sku:string;source:string;qty:number};
export type DisplayBatch={v:1;id:string;actor:string;warehouse:"STORE"|"UTAMA";mode:"rack"|"dispatch";created:number;items:DisplayPick[]};
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
export const displayKey=(actor:string)=>"hiprima:display:handoff:"+actor;
export function validateDisplayBatch(x:unknown,actor:string,id:string):x is DisplayBatch{
 if(!x||typeof x!=="object")return false;const b=x as DisplayBatch;
 return b.v===1&&b.actor===actor&&b.id===id&&uuid.test(id)&&Number.isSafeInteger(b.created)&&Date.now()-b.created>=-5000&&Date.now()-b.created<=10*60*1000&&((b.warehouse==="STORE"&&b.mode==="rack")||(b.warehouse==="UTAMA"&&b.mode==="dispatch"))&&Array.isArray(b.items)&&b.items.length>0&&b.items.length<=30&&new Set(b.items.map(x=>x?.key)).size===b.items.length&&b.items.every(x=>x&&typeof x.key==="string"&&x.key.length<=180&&uuid.test(x.variant)&&uuid.test(x.source)&&typeof x.sku==="string"&&x.sku.length<=80&&Number.isSafeInteger(x.qty)&&x.qty>0&&x.qty<=999);
}
