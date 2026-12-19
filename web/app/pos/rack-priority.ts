const displayPattern=/^D1-(?:T(?:0[1-9]|1[0-8])|DINDING|RAK-HITAM|P0[1-5])$/i;
export type RackRow={variant:string;location:string;rack:string;source:string;qty:number;price:number};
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
   const found=groups.get(row.variant);
   if(found)found.push(row);else groups.set(row.variant,[row]);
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
 if(rows.some(r=>!isDisplayRack(r)&&available(r,lines)>0))return false;
 return lines.every(x=>rows.some(r=>rackKey(r)===rackKey(x)&&r.price===x.price&&r.qty>=x.count));
}
