const displayPattern=/^D1-(?:[TW](?:0[1-9]|[1-9][0-9]+)|DINDING|RAK-HITAM|P0[1-5])$/i;
export type RackRow={variant:string;location:string;rack:string;source:string;qty:number;price:number;qc?:string;impf_alias?:boolean};
export type RackLine=RackRow&{count:number};
export const rackKey=(r:RackRow)=>r.variant+":"+r.location;
export function isDisplayRack(r:RackRow){
 const code=r.rack?.trim()??"", label=r.source?.trim()??"";
 return displayPattern.test(code)||/^LEMARI HIJAB [A-E]$/i.test(code)||/^LEMARI HIJAB [A-E]$/i.test(label);
}
export function variantGroups<T extends RackRow>(rows:T[]){
 const groups=new Map<string,T[]>();
 for(const row of rows){
   if(!row.variant)continue;
   const groupKey=row.variant+':'+(row.qc||'NORMAL');
   const found=groups.get(groupKey);
   if(found)found.push(row);else groups.set(groupKey,[row]);
 }
 return [...groups.values()];
}
export function available(r:RackRow,cart:RackLine[]){
 if(!Number.isSafeInteger(r.qty)||r.qty<0||!Number.isSafeInteger(r.price)||r.price<=0||!r.location||!r.rack?.trim())return 0;
 const count=cart.find(line=>rackKey(line)===rackKey(r))?.count??0;
 return Math.max(0,Math.min(r.qty,9999)-count);
}
export function pickRack<T extends RackRow>(rows:T[],cart:RackLine[]){
 const eligible=rows.filter(r=>available(r,cart)>0);
 const stock=eligible.find(r=>!isDisplayRack(r));
 const display=eligible.find(isDisplayRack);
 return {primary:stock??display,display};
}
export function validateDisplay<T extends RackRow>(rows:T[],lines:RackLine[]){
 if(!lines.some(isDisplayRack))return true;
 return lines.every(x=>rows.some(r=>rackKey(r)===rackKey(x)&&r.price===x.price&&r.qty>=x.count));
}

// Exact scan may auto-add only when one physical eligible source remains. Unknown racks require a manual choice.
export function pickAutoAddRack<T extends RackRow>(rows:T[],cart:RackLine[]):T|undefined{
 if(!rows.length||rows.length>=60||new Set(rows.map(r=>r.variant)).size!==1||!rows[0]?.variant)return;
 if(new Set(rows.map(r=>r.qc||'NORMAL')).size!==1)return;
 const variant=rows[0].variant;
 if(rows[0].qc==='DEFECT'&&!rows.every(r=>r.impf_alias))return;
 if(cart.some(r=>r.variant===variant&&(r.qc||'NORMAL')===(rows[0].qc||'NORMAL')&&r.price!==rows[0].price))return;
 if(rows.some(r=>r.price!==rows[0].price||!r.location||!r.rack?.trim()))return;
 const choices=rows.filter(r=>available(r,cart)>0);
 if(choices.length!==1)return;
 const r=choices[0];
 if(isDisplayRack(r))return r;
 const code=r.rack.trim(),label=r.source?.trim().split(" / ",1)[0]??"";
 return /^S2-R\d{2}-[A-Z]$/i.test(code)||/^S2-R\d{2}-[A-Z]$/i.test(label)||/^(?:[1-9]|1[0-8])[A-E]$/i.test(code)?r:undefined;
}

