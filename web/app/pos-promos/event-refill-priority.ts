export type RefillPriority={rank:number;label:string;reason:string;stock:number;velocity:number;display:number;sku:string;qc:string};
type PriorityRow={display:number;reserve?:number;main:number;today_sold?:number;daily_avg?:number|null;sku:string;qc:string};
type Status="empty"|"low"|"incoming"|"ready"|"out"|"check";
export function refillPriority(row:PriorityRow,status:Status,suggested:number,source:"l3"|"main",buffer:boolean):RefillPriority{
 const reserve=row.reserve??0,velocity=Math.max(0,row.today_sold??0,row.daily_avg??0);
 const base={stock:source==="l3"?reserve:row.main,velocity,display:row.display,sku:row.sku,qc:row.qc};
 if(suggested>0&&buffer)return {...base,rank:1,label:"1 · Isi cadangan",reason:"Tambahkan cadangan dari Gudang Utama"};
 if(suggested>0&&source==="l3"&&status==="empty")return {...base,rank:1,label:"1 · Segera",reason:"Display kosong; dahulukan cadangan Lt. 3 terbanyak"};
 if(suggested>0&&source==="l3"&&status==="low")return {...base,rank:2,label:"2 · Refill cepat",reason:"Display menipis; dahulukan laju penjualan"};
 if(suggested>0&&source==="main")return {...base,rank:3,label:"3 · Minta stok",reason:"Cadangan Lt. 3 habis; ambil dari Gudang Utama"};
 if(status==="check")return {...base,rank:4,label:"Periksa dahulu",reason:"Selesaikan kendala transfer sebelum refill"};
 if(status==="incoming")return {...base,rank:5,label:"Dalam proses",reason:"Tunggu stok yang dikirim atau diterima"};
 if(status==="out")return {...base,rank:7,label:"Habis total",reason:"Tidak ada stok tersedia"};
 return {...base,rank:6,label:"Belum perlu refill",reason:"Tidak ada saran tambahan saat ini"};
}
export function compareRefillPriority(a:RefillPriority,b:RefillPriority){
 return a.rank-b.rank
  || (a.rank===1?b.stock-a.stock||b.velocity-a.velocity:a.rank===2?b.velocity-a.velocity||a.display-b.display||b.stock-a.stock:a.rank===3?Number(a.display>0)-Number(b.display>0)||b.velocity-a.velocity||b.stock-a.stock:a.display-b.display)
  || a.sku.localeCompare(b.sku,undefined,{numeric:true}) || a.qc.localeCompare(b.qc);
}
