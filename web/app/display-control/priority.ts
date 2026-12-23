export type PriorityRow={focus:boolean;fast?:boolean;potential?:boolean;demand_order?:number|null;status:string;display:number;store:number;main:number;code:string;color_group:string};
const actionable=(r:PriorityRow)=>r.status==="fill"||r.status==="main";
const qty=(r:PriorityRow)=>r.store+r.main;
const tie=(a:PriorityRow,b:PriorityRow)=>a.code.localeCompare(b.code)||a.color_group.localeCompare(b.color_group);
const source=(r:PriorityRow)=>r.status==="fill"?0:r.status==="main"?1:r.status==="transit"?2:r.status==="check"?3:4;
const mainRank=(a:PriorityRow,b:PriorityRow)=>Number(b.focus)-Number(a.focus)||Number(!!b.fast)-Number(!!a.fast)||(a.demand_order??Number.MAX_SAFE_INTEGER)-(b.demand_order??Number.MAX_SAFE_INTEGER)||qty(b)-qty(a)||source(a)-source(b)||tie(a,b);
export function rankDisplay<T extends PriorityRow>(rows:T[],sort:string):T[]{
 if(sort==="main")return [...rows].sort((a,b)=>b.main-a.main||tie(a,b));
 if(sort==="fast")return [...rows].sort((a,b)=>Number(actionable(b))-Number(actionable(a))||Number(!!b.fast)-Number(!!a.fast)||(a.demand_order??Number.MAX_SAFE_INTEGER)-(b.demand_order??Number.MAX_SAFE_INTEGER)||mainRank(a,b));
 if(sort==="potential")return [...rows].sort((a,b)=>Number(actionable(b))-Number(actionable(a))||Number(!!b.potential)-Number(!!a.potential)||qty(b)-qty(a)||mainRank(a,b));
 const urgent=rows.filter(r=>actionable(r)&&!r.potential).sort(mainRank);
 const hidden=rows.filter(r=>actionable(r)&&r.potential).sort((a,b)=>qty(b)-qty(a)||source(a)-source(b)||tie(a,b));
 const remaining=rows.filter(r=>!actionable(r)).sort((a,b)=>source(a)-source(b)||mainRank(a,b));
 const result:T[]=[];
 // Preserve focused/fast ranking within a batch; reserve 10 of 30 for high-stock exposure candidates.
 while(urgent.length||hidden.length){
  const top=urgent.splice(0,20),potential=hidden.splice(0,10);result.push(...top,...potential);
  const spare=30-top.length-potential.length;
  if(spare>0){const fill=urgent.splice(0,spare);result.push(...fill,...hidden.splice(0,spare-fill.length))}
 }
 return result.concat(remaining);
}
