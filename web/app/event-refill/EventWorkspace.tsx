"use client";
import Link from "next/link";
import {ArrowRight,ChevronRight,AlertCircle,Layers,ScanLine} from "lucide-react";
import type {ReactNode} from "react";

export type WorkTab="home"|"refill"|"request"|"buffer"|"send"|"receive"|"display"|"count"|"cycle"|"cashier"|"analysis"|"daily"|"settings"|"pick"|"dispatch";
export type Desk="store"|"main"|"control";
export type Art="request"|"receive"|"display"|"count"|"pick"|"truck"|"history"|"approve"|"cashier"|"price"|"analysis"|"daily"|"settings";
type Tone="teal"|"gold"|"blue"|"purple";
const palette:Record<Tone,[string,string,string]>={teal:["#126b66","#ddf1e8","#7bbeaa"],gold:["#9c5f13","#f9efd5","#d7b86e"],blue:["#335b79","#ddebf3","#8eb2c5"],purple:["#655b91","#e8e4f1","#aca0cb"]};
const tones:Record<Art,Tone>={request:"teal",receive:"gold",display:"blue",count:"purple",pick:"blue",truck:"gold",history:"purple",approve:"gold",cashier:"blue",price:"teal",analysis:"purple",daily:"gold",settings:"teal"};
export function WorkArt({kind,className=""}:{kind:Art;className?:string}){
 const [ink,bg,mid]=palette[tones[kind]];
 const box=(x:number,y:number,scale=1)=><g transform={`translate(${x} ${y}) scale(${scale})`}><path d="M0 16 35 0 72 16 37 34Z" fill="white"/><path d="M0 16 37 34V73L0 54Z" fill={mid}/><path d="M37 34 72 16V55L37 73Z" fill={bg}/><path d="m35 0 0 18 21 10M8 40l16 8" fill="none"/></g>;
 const clip=(x:number,y:number)=><g transform={`translate(${x} ${y})`}><rect width="67" height="88" rx="8" fill="white"/><rect x="16" y="-7" width="35" height="18" rx="5" fill={mid}/>{[25,42,59].map(v=><g key={v}><rect x="9" y={v} width="10" height="10" rx="2" fill={bg}/><path d={`M27 ${v+5}H56`} stroke={mid}/></g>)}</g>;
 const rack=(x:number,y:number)=><g transform={`translate(${x} ${y})`}><path d="M0 0v93m85-93v93M0 8h85M0 37h85M0 65h85M0 91h85" strokeWidth="3.5"/>{[15,44].flatMap((yy,j)=>[6,32,58].map((xx,i)=><rect key={xx+":"+yy} x={xx} y={yy} width="22" height="19" rx="2" fill={(i+j)%2?mid:"white"}/>))}</g>;
 const check=(x:number,y:number)=><g transform={`translate(${x} ${y})`}><circle r="16" fill={ink} stroke="white"/><path d="m-8 0 5 6 10-12" stroke="white" strokeWidth="3" fill="none"/></g>;
 const phone=(x:number,y:number)=><g transform={`translate(${x} ${y})`}><rect width="42" height="76" rx="7" fill="white"/><rect x="6" y="8" width="30" height="51" rx="4" fill={bg} stroke="none"/>{[10,15,20,25,30].map(xx=><path key={xx} d={`M${xx} 24v20`} strokeWidth="1.7"/>)}<path d="M8 34h25" stroke="#c9826d"/><circle cx="21" cy="67" r="3" fill={mid}/></g>;
 let content:ReactNode;
 switch(kind){
  case "request":content=<>{clip(40,34)}{box(102,58,.92)}{check(156,39)}</>;break;
  case "receive":content=<>{box(39,61,.95)}{box(103,40,.86)}{check(163,105)}</>;break;
  case "display":content=<>{rack(44,29)}{phone(120,56)}</>;break;
  case "count":content=<>{rack(36,30)}{clip(104,40)}{check(164,121)}</>;break;
  case "pick":content=<>{rack(40,27)}{box(111,66,.68)}{check(157,41)}</>;break;
  case "truck":content=<><rect x="29" y="57" width="91" height="49" rx="5" fill={mid}/><path d="M120 69h28l27 23v14h-55Z" fill="white"/><path d="M138 75h9l15 14h-24Z" fill={bg}/><circle cx="54" cy="108" r="11" fill={ink} stroke="white"/><circle cx="150" cy="108" r="11" fill={ink} stroke="white"/><path d="M17 72h11M15 88h13"/></>;break;
  case "approve":content=<>{clip(69,29)}{check(146,109)}</>;break;
  case "cashier":content=<><rect x="44" y="30" width="105" height="66" rx="8" fill="white"/><rect x="53" y="39" width="87" height="45" rx="4" fill={bg}/><path d="M96 96v17m-25 0h50" strokeWidth="4"/><rect x="130" y="79" width="49" height="41" rx="6" fill={mid}/><path d="M138 91h33m-33 13h12" stroke="white"/>{check(42,109)}</>;break;
  case "price":content=<><path d="M43 64 100 27 169 42l5 52-58 36-73-66Z" fill="white"/><circle cx="150" cy="55" r="5" fill={bg}/><text x="70" y="91" fontSize="24" fill={ink} stroke="none" fontWeight="700">Rp</text><path d="M69 101h49" stroke={mid} strokeWidth="3"/></>;break;
  case "analysis":content=<><rect x="39" y="30" width="140" height="98" rx="10" fill="white"/>{[27,43,60,76].map((h,i)=><rect key={i} x={53+i*30} y={115-h} width="19" height={h} rx="3" fill={i===3?ink:mid} stroke="none"/>)}<path d="m50 82 30-13 28-11 38-30m-12 0h12v12" fill="none" strokeWidth="3"/></>;break;
  case "daily":case "history":content=<>{clip(57,24)}<circle cx="142" cy="98" r="32" fill={bg}/><path d="M142 77v22h17" strokeWidth="4" fill="none"/>{kind==="daily"&&check(167,121)}</>;break;
  case "settings":content=<>{[65,100,135].map((x,i)=><g key={x}><path d={`M${x} 28v97`} strokeWidth="4"/><circle cx={x} cy={[58,93,44][i]} r="12" fill="white"/></g>)}</>;break;
 }
 return <svg aria-hidden="true" focusable="false" className={className} viewBox="0 0 210 145" fill="none" stroke={ink} strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><ellipse cx="105" cy="72" rx="77" ry="60" fill={bg} stroke="none"/><ellipse cx="105" cy="134" rx="66" ry="5" fill="#d0ded7" stroke="none"/>{content}<circle cx="29" cy="44" r="2.4" fill={mid} stroke="none"/><circle cx="181" cy="46" r="2.4" fill={mid} stroke="none"/></svg>;
}
type Card={id:string;art:Art;title:string;sub:string;tab?:WorkTab;href?:string;action?:()=>void;priority?:boolean;disabled?:boolean};
export function WorkCard({card,locked=false,step}:{card:Card;locked?:boolean;step?:number}){
 const style="relative min-w-0 rounded-2xl border bg-white p-3 md:p-4 flex items-center gap-2 md:gap-3 min-h-[98px] md:min-h-[126px] transition-colors text-slate-900 text-left hover:border-teal-500 hover:bg-teal-50/30 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-700 disabled:opacity-45 disabled:cursor-not-allowed "+(card.priority?"border-amber-400 ring-1 ring-amber-100 ":"border-slate-200 ");
 const body=<><WorkArt kind={card.art} className="w-[78px] h-[66px] sm:w-24 sm:h-20 shrink-0"/><span className="flex-1 min-w-0">{step!==undefined&&<small className="block text-[10px] tracking-wide font-bold text-teal-700 mb-0.5">LANGKAH {step}</small>}<b className="block text-base md:text-lg leading-snug">{card.title}</b><small className="block text-xs sm:text-sm font-normal text-slate-500 mt-1 leading-snug">{card.sub}</small>{card.priority&&<span className="inline-flex rounded-full bg-amber-100 px-2 py-0.5 mt-1.5 text-[10px] font-bold text-amber-900">Perlu tindakan</span>}</span><ChevronRight size={20} className="text-teal-800 shrink-0"/></>;
 return card.href&&!locked&&!card.disabled?<Link href={card.href} className={style}>{body}</Link>:<button type="button" disabled={locked||card.disabled||!!card.href} onClick={card.action} className={style}>{body}</button>;
}
type Gates={control:boolean;store:boolean;main:boolean;request:boolean;receive:boolean;move:boolean;scan:boolean};
export function desksFor(g:Gates):Desk[]{return [...(g.control?["control" as const]:[]),...(g.store?["store" as const]:[]),...(g.main?["main" as const]:[])];}
export function buildWorkspaceCards(desk:Desk,g:Gates,priority:{receive:boolean;requests:boolean}){
 const card=(id:string,art:Art,title:string,sub:string,tab:WorkTab,disabled=false,urgent=false):Card=>({id,art,title,sub,tab,disabled,priority:urgent});
 if(desk==="control")return g.control?[
  {id:"approve",art:"approve",title:"Persetujuan",sub:"Stok, harga, kiriman",href:"/action-center/"} as Card,
  card("cashier","cashier","Pengawasan Kasir","Shift, pembayaran, void","cashier"),
  {id:"price",art:"price",title:"Harga & SKU",sub:"Harga saja / + display",href:"/kelola-event/?tindakan=harga"} as Card,
  card("analysis","analysis","Analisis & Audit","Omzet dan Finance","analysis"),
  card("daily","daily","Kontrol Akhir Hari","Hitung dan cek status","daily"),
  card("settings","settings","Pengaturan Event","Rak, kasir dan kesiapan","settings")
 ]:[];
 if(desk==="main")return g.main?[
  card("request","request","Ambil permintaan","Cek SKU, QC & qty","request",!g.request,priority.requests),
  card("picking","pick","Picking & Packing","Ambil barang sesuai rak","pick",!g.request),
  card("dispatch","truck","Konfirmasi kirim","Barang sudah berangkat","dispatch",!g.request),
  {id:"history",art:"history",title:"Monitoring",sub:"Status surat jalan",href:"/stock-movement/transfer/"} as Card,
 ]:[];
 return g.store?[
  card("request","request","Minta Stok","Ajukan ke Gudang Utama","request",!g.request),
  card("receive","receive","Terima & Alokasi","Scan dan QC","receive",!g.receive,priority.receive),
  card("display","display","Display & Refill","Scan ke tiang","display",!g.move),
  card("count","count","Hitung & Koreksi","Cek kondisi fisik","count")
 ]:[];
}
export function linkEvent(href:string,event?:string|null){if(!event||!href.startsWith("/kelola-event/"))return href;const [url,hash]=href.split("#");return url+(url.includes("?")?"&":"?")+"event="+encodeURIComponent(event)+(hash?"#"+hash:"");}
export default function EventWorkspace({gates,desk,setDesk,priority,open,locked=false,event}:{gates:Gates;desk:Desk;setDesk:(d:Desk)=>void;priority:{receive:boolean;requests:boolean};open:(t:WorkTab)=>void;locked?:boolean;event?:string|null}){
 const available=desksFor(gates);
 const actual=available.includes(desk)?desk:available[0];
 if(!actual)return null;
 const cards=buildWorkspaceCards(actual,gates,priority).map(c=>({...c,href:c.href?linkEvent(c.href,event):undefined,action:c.tab?()=>open(c.tab!):undefined}));
 const actionable=actual==="main"?priority.requests&&gates.request:actual==="store"?priority.receive&&gates.receive:false;
 const roleLabel=actual==="control"?"Owner / Admin":actual==="main"?"Gudang Utama":"Tim Store";
 const helper=actual==="main"?"Siapkan dan kirim permintaan dari Tim Store.":actual==="control"?"Persetujuan, kasir, harga, analisis dan kontrol.":"Pilih pekerjaan sesuai kondisi fisik.";
 return <section aria-label="Ruang kerja Event" className="space-y-4">
 <div className="flex flex-wrap justify-between items-start gap-2 border-b border-slate-200 pb-3"><div className="min-w-0"><div className="inline-flex items-center gap-2 text-xs font-bold text-teal-800 rounded-full px-2.5 py-1 bg-teal-100"><span className="block h-1.5 w-1.5 rounded-full bg-teal-700"/>{roleLabel}</div><p className="text-sm text-slate-600 mt-2">{helper}</p></div>{available.length>1&&<div className="flex flex-wrap gap-1 rounded-xl border bg-white p-1" aria-label="Pilih ruang kerja">{available.map(d=><button key={d} type="button" disabled={locked} aria-pressed={actual===d} onClick={()=>setDesk(d)} className={"rounded-lg px-3 py-2 text-xs sm:text-sm font-semibold "+(actual===d?"bg-teal-800 text-white":"text-slate-600 hover:bg-teal-50")}>{d==="control"?"Owner / Admin":d==="store"?"Tim Store":"Gudang Utama"}</button>)}</div>}</div>
 {actionable&&<section className="rounded-xl border border-amber-200 bg-amber-50 p-3 flex items-start gap-3 text-amber-900" aria-label="Prioritas hari ini"><AlertCircle size={20} className="shrink-0 mt-0.5"/><div><h3 className="text-sm font-bold">{actual==="main"?"Permintaan perlu disiapkan":"Barang perlu dialokasi"}</h3><p className="text-xs sm:text-sm mt-0.5">{actual==="main"?"Buka Ambil permintaan untuk memproses kebutuhan Store.":"Buka Terima & Alokasi. Stok cadangan yang tersedia tetap dapat direfill."}</p></div></section>}
 <div className="flex justify-between items-center"><h2 className="font-bold text-sm text-slate-600">{actual==="main"?"Alur kerja Gudang Utama":actual==="control"?"Pusat kontrol":"Pekerjaan Tim Store"}</h2></div>
 <div className={"grid gap-3 "+(actual==="control"?"grid-cols-1 md:grid-cols-2 xl:grid-cols-3":"grid-cols-1 md:grid-cols-2")}>{cards.map((card,i)=><WorkCard key={card.id} card={card} step={actual==="main"?i+1:undefined} locked={locked}/>)}</div>
 {actual==="main"&&<section className="rounded-xl border border-slate-200 bg-white p-3 md:p-4"><h3 className="font-semibold text-sm text-slate-700">Akses pendukung</h3><div className="grid gap-2 mt-2 md:grid-cols-2"><button type="button" disabled={locked} onClick={()=>open("refill")} className="rounded-lg border px-3 py-2.5 flex items-center gap-2 text-teal-900 font-semibold text-sm text-left disabled:opacity-40"><Layers size={17} className="shrink-0"/> <span className="flex-1">Lihat stok &amp; saran refill</span><ArrowRight size={16} className="shrink-0"/></button>{gates.scan&&<button type="button" disabled={locked} onClick={()=>open("send")} className="rounded-lg border px-3 py-2.5 flex items-center gap-2 text-teal-900 font-semibold text-sm text-left disabled:opacity-40"><ScanLine size={17} className="shrink-0"/><span className="flex-1">Transfer langsung · Scan / Impor</span><ArrowRight size={16} className="shrink-0"/></button>}</div>{gates.scan&&<p className="text-xs text-slate-500 mt-2">Transfer langsung untuk kebutuhan khusus. Jika ada permintaan Store, ikuti alur picking dan pengiriman permintaan tersebut.</p>}</section>}

 </section>;
}
