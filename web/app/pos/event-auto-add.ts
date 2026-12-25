type Candidate={variant:string;location:string;sku:string;qc:string;qty:number;price:number;blocked?:boolean};
type CartLine<T>=T&{count:number};
const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
export function autoAddSingleEventQc<T extends Candidate>(status:string,rows:T[],cart:CartLine<T>[]){
 // Count all Event rows, including sold-out and blocked alternatives; never infer QC from stock.
 if(status!=="match"||!Array.isArray(rows)||rows.length!==1)return;
 const item=rows[0];
 if(!item||!uuid.test(item.variant)||!uuid.test(item.location)||!item.sku?.trim()||
  !["NORMAL","DEFECT"].includes(item.qc)||item.blocked!==false||
  !Number.isSafeInteger(item.qty)||item.qty<1||!Number.isSafeInteger(item.price)||item.price<1)return;
 const same=cart.filter(r=>r.variant===item.variant);
 if(same.some(r=>r.location!==item.location||r.qc!==item.qc||r.price!==item.price)||same.length>1)return;
 const prior=same[0],count=(prior?.count??0)+1;
 if(!Number.isSafeInteger(count)||count<1||count>item.qty||count>9999)return;
 const next=prior?cart.map(r=>r===prior?{...item,count}:r):[...cart,{...item,count}];
 return {item,next};
}
