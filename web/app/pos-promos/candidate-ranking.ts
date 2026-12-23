export type Candidate={id:string;sku:string;color:string|null;size:string|null;name:string;brand?:string|null;qc:"NORMAL"|"DEFECT";qty:number;racks:{rack:string;qty:number}[];master:number;hpp:number|null;first_in:string|null;last_in:string|null;max_stock:number|null;sold30:number|null;sold60:number|null;sold90:number|null;potential_units:number|null;priority:string;reason:string};
export type Result={warehouse:"UTAMA";as_of:string;coverage:{days30:number;days60:number;days90:number;end:string;fresh:boolean;unmapped_rows:number};fast_threshold:number;excluded_reject:number;excluded_other:number;rows:Candidate[]};
export type Group="main"|"reserve"|"review";
export type Ranked=Candidate&{group:Group;cover:number|null;zero60:boolean;rankReason:string;rankLabel:string};
const valid=(n:number|null)=>n!=null&&Number.isSafeInteger(n)&&n>=0;
const day=(s:string|null)=>s&&/^\d{4}-\d{2}-\d{2}$/.test(s)?Date.parse(s+"T00:00:00Z"):NaN;
const days=(ms:number)=>ms/86400000;
export function rankCandidate(r:Candidate,x:Result):Ranked{
 let group:Group="review";let cover:number|null=null;let zero60=false;let rankReason="";
 if(r.qc==="DEFECT"){
  group=r.priority==="D1"?"main":r.priority==="D2"?"reserve":"review";
  rankReason=r.priority==="D1"?"Fast moving, stok DEFECT banyak":r.sold30!=null&&r.sold30>0?"Masih ada permintaan":r.qty>=5?"Stok DEFECT menumpuk":"Stok sedikit; periksa fisik";
  if(r.sold30==null)rankReason+=" · histori belum lengkap";
 }else{
  const coverage30=x.coverage.fresh&&x.coverage.days30===30&&valid(r.sold30);
  const coverage60=x.coverage.fresh&&x.coverage.days60===60&&valid(r.sold60);
  const olderEvidence=coverage30&&x.coverage.days90===90&&valid(r.sold90)&&r.sold90!>r.sold30!;
  const age=days(day(x.coverage.end)-day(r.first_in));
  const knownOld=Number.isFinite(age)?age>=29:olderEvidence;
  const known60=Number.isFinite(age)?age>=59:x.coverage.days90===90&&valid(r.sold90)&&valid(r.sold60)&&r.sold90!>r.sold60!;
  if(coverage30&&r.sold30!>0)cover=r.qty/r.sold30!;
  zero60=Boolean(coverage60&&r.sold60===0&&known60);
  if(!coverage30||!coverage60)rankReason="Histori penjualan belum lengkap";
  else if(!knownOld)rankReason=Number.isFinite(age)&&age<29?"Produk baru; tinjau manual":"Umur produk belum terverifikasi";
  else if(r.qty<5)rankReason="Stok kurang dari 5 pcs";
  else if(zero60){group="main";rankReason="Tidak ada penjualan tercatat 60 hari";}
  else if(cover!=null&&cover>=3){group="main";rankReason="Stok cukup ≥3 bulan";}
  else if(cover!=null&&cover>=1.5){group="reserve";rankReason="Stok cukup 1,5–<3 bulan";}
  else if(r.sold30===0){group="reserve";rankReason="Tidak ada penjualan tercatat 30 hari; cek 60 hari";}
  else rankReason="Stok relatif cepat bergerak; tinjau manual";
  if(!Number.isFinite(age)&&knownOld)rankReason+=" · terbukti ada penjualan >30 hari lalu";
 }
 return {...r,group,cover,zero60,rankReason,rankLabel:group==="main"?"Rekomendasi Utama":group==="reserve"?"Cadangan":r.qc==="DEFECT"?"Prioritas akhir":"Perlu Review"};
}
export function rankRows(x:Result):Ranked[]{
 const levels={main:0,reserve:1,review:2};
 return x.rows.map(r=>rankCandidate(r,x)).sort((a,b)=>{
  if(a.qc!==b.qc)return a.qc==="DEFECT"?-1:1;
  return levels[a.group]-levels[b.group]||(a.qc==="DEFECT"?((b.potential_units??-1)-(a.potential_units??-1)):Number(b.zero60)-Number(a.zero60)||(b.cover??-1)-(a.cover??-1))||b.qty-a.qty||a.sku.localeCompare(b.sku);
 });
}
export function coverLabel(r:Ranked):string{
 if(r.qc==="DEFECT")return r.potential_units==null?"—":r.potential_units+" pcs";
 if(r.zero60)return "0 jual 60h";
 if(r.cover!=null)return r.cover.toLocaleString("id-ID",{maximumFractionDigits:1})+" bulan";
 if(r.sold30===0)return "0 jual 30h";
 return "—";
}

/** Value of the currently displayed physical balance at master HPP, not the planned sale quantity. */
export function hppValue(r:Candidate):number|null{
 const v=r.hpp;
 if(typeof v!=="number"||!Number.isFinite(v)||v<=0||!Number.isSafeInteger(r.qty)||r.qty<=0)return null;
 const n=v*r.qty;
 return Number.isFinite(n)&&n<=Number.MAX_SAFE_INTEGER?n:null;
}
export function hppSummary(rows:Candidate[]){
 let value=0,knownRows=0,missingQty=0;
 for(const r of rows){const n=hppValue(r);if(n==null)missingQty+=r.qty;else{value+=n;knownRows++;}}
 return {value:knownRows||!rows.length?value:null,missingQty};
}
export type CandidateSort="recommendation"|"qty"|"hpp";
export function sortCandidates(rows:Ranked[],sort:CandidateSort):Ranked[]{
 if(sort==="recommendation")return rows;
 return [...rows].sort((a,b)=>sort==="qty"?b.qty-a.qty:(hppValue(b)??-1)-(hppValue(a)??-1)||b.qty-a.qty);
}
