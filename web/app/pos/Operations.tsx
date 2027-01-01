"use client";
import {useEffect,useRef,useState} from "react";
import {createPortal} from "react-dom";

export type Style={logo:boolean;bits?:string;header:string;footer:string};
import SalesReport from "./SalesReport";
import {ActionLabel} from "./ActionLabel";
import {CashierTool} from "./CashierChrome";
import {WmsSearchField} from "@/components/wms/SearchControls";

export type Desk={cashier_name?:string|null;store:string;manager:boolean;supervisor:boolean;self_approval?:boolean;correction_only?:boolean;sc_correction?:boolean;shift:string|null;style:Style;sales:boolean;reversals:boolean};
type Rack={location:string;qc:string;rack:string};
type Detail={net?:number;discount?:number;movement:string;product:string;sku:string;color?:string;size?:string;qty:number;price:number;location:string;variant:string;rack:string;qc?:string;sale_qc?:string;destination?:string};
type Close={opened?:string;debit_edc?:Record<string,number>;expected:number;float:number;net:Record<string,number>;counted:number;difference:number};
type CorrectionStatus={id:string;kind:string;status:"Menunggu"|"Disetujui"|"Ditolak"|"Selesai"};
export type Ticket=Partial<Close>&{correction?:CorrectionStatus|null;remaining?:Record<string,number>;edc_bank?:"BCA"|"BNI"|null;receipt_no?:string;original_receipt_no?:string|null;cashier_name?:string|null;gross?:number;loyalty_revision?:number;loyalty_discount?:number;earned?:number;spent?:number;balance?:number;loyalty_return?:{restore:number;reverse_earn:number};promo?:{scope?:"sku"|"receipt";title:string;rev:number;saving:number};action:string;request:string;operator:string;time:string;style:Style;lines:Detail[];total:number;method:string;paid:number;change:number;kind?:string;delta:number;sale?:string;replacement?:Detail};
type Case={id:string;sale_id:string;receipt_no?:string|null;requested?:string;sale_time?:string|null;requester_name?:string|null;edc_bank?:"BCA"|"BNI"|null;kind:string;reason:string;mine:boolean;self_approval_role?:"owner"|"admin"|null;status:string;parts:Detail[];delta:number;method:string;replacement?:Detail};
type Task={op:string;p:Record<string,unknown>&{request:string}};
type ShiftReturn={tab:"Riwayat";receipt:string;filter:string}|{tab:"Persetujuan";receipt:string;caseId:string};
type Sample={method?:string;tender?:number|null;subtotal:number;saving:number;scope:string;total:number;linePromo:boolean;points:number;pilot:boolean;
 lines:Pick<Detail,"product"|"sku"|"color"|"size"|"qty"|"price"|"rack"|"discount">[]};
type Props={newTransaction?:()=>void;lastTicket?:Ticket;printable:boolean;continuePayment:()=>void;backToCart:()=>void;issue:string;sample?:Sample;tab:string;setTab:(name:string)=>void;desk:Desk;busy:boolean;pending:boolean;storage:string;refresh:()=>Promise<void>;run:(job:()=>Promise<unknown>)=>Promise<void>;rpc:(op:string,p:object)=>Promise<unknown>;block:(b:boolean)=>void};
const rp=(v:number)=>"Rp"+v.toLocaleString("id-ID");
const when=(time:string)=>new Date(time).toLocaleString("id-ID",{timeZone:"Asia/Jakarta"});
const trxDate=new Intl.DateTimeFormat("id-ID",{timeZone:"Asia/Jakarta",day:"2-digit",month:"2-digit",year:"numeric"});
const trxTime=new Intl.DateTimeFormat("id-ID",{timeZone:"Asia/Jakarta",hour:"2-digit",minute:"2-digit",second:"2-digit",hourCycle:"h23"});
const shiftDate=new Intl.DateTimeFormat("id-ID",{timeZone:"Asia/Jakarta",day:"numeric",month:"short"});
const shiftTime=new Intl.DateTimeFormat("id-ID",{timeZone:"Asia/Jakarta",hour:"2-digit",minute:"2-digit",hourCycle:"h23"});
const flow=(n:number)=>n<0?"Pengembalian "+rp(-n):n>0?"Tambahan "+rp(n):"Tanpa selisih";
const safeRefundRef=(v:string)=>!v.trim()||(/^[A-Z0-9 -]{1,32}$/.test(v.trim().toUpperCase())&&!/[0-9]{7}/.test(v.replace(/[ -]/g,"")));
const activeCorrection=(t:Ticket)=>t.correction?.status==="Menunggu"||t.correction?.status==="Disetujui";
const remainingQty=(t:Ticket,l:Detail)=>Math.max(0,Number(t.remaining?.[l.movement]??0));
const remainingTotal=(t:Ticket)=>t.lines.reduce((n,l)=>n+remainingQty(t,l),0);
function correctionLabel(t:Ticket){
 if(!t.remaining)return {text:"Status koreksi belum tersedia",tone:"neutral"};
 const c=t.correction;
 if(!c)return {text:"Belum ada koreksi",tone:"neutral"};
 if(c.status==="Menunggu")return {text:c.kind+" · Menunggu persetujuan",tone:"pending"};
 if(c.status==="Disetujui")return {text:c.kind+" · Siap diproses",tone:"approved"};
 if(c.status==="Ditolak")return {text:c.kind+" · Ditolak",tone:"rejected"};
 return {text:c.kind+" selesai"+(remainingTotal(t)>0?" · Sisa "+remainingTotal(t)+" pcs":""),tone:"done"};
}

// Only a fixed 256 × 96 one-bit raster crosses the RPC boundary. No source file or metadata.
function dimensions(v:DataView,mime:string){
 const u=(n:number)=>v.getUint8(n),be=(n:number)=>v.getUint16(n),tag=(n:number)=>v.getUint32(n);
 if(mime==="image/png"&&tag(0)===0x89504e47&&tag(4)===0x0d0a1a0a&&tag(8)===13&&tag(12)===0x49484452){
   for(let i=8;i+12<=v.byteLength;i+=12+tag(i)){
     if(tag(i+4)===0x6163544c)throw Error();
     if(tag(i+4)===0x49454e44&&i+12===v.byteLength)return [tag(16),tag(20)];
   }
 }
 if(mime==="image/jpeg"&&be(0)===0xffd8&&be(v.byteLength-2)===0xffd9){
   let i=2;
   while(i+9<v.byteLength&&u(i)===255){
     const id=u(i+1),size=be(i+2);
     if(size<2||i+2+size>v.byteLength||id===218)break;
     if([192,193,194].includes(id))return [be(i+7),be(i+5)];
     i+=2+size;
   }
 }
 if(mime==="image/webp"&&tag(0)===0x52494646&&v.getUint32(4,true)+8===v.byteLength&&tag(8)===0x57454250){
   let width=0,height=0;
   for(let i=12;i+8<=v.byteLength;){
     const size=v.getUint32(i+4,true),kind=tag(i),start=i+8;
     if(start+size>v.byteLength||kind===0x414e494d||kind===0x414e4d46)throw Error();
     if(kind===0x56503858){
       if(i!==12||size!==10||(u(start)&2))throw Error();
       width=1+(v.getUint32(start+4,true)&0xffffff);
       height=1+(v.getUint32(start+6,true)>>>8);
     }
     if(kind===0x56503820||kind===0x5650384c){
       const lossless=kind===0x5650384c;
       const w=lossless?1+(v.getUint16(start+1,true)&16383):v.getUint16(start+6,true)&16383;
       const h=lossless?1+((v.getUint32(start+1,true)>>>14)&16383):v.getUint16(start+8,true)&16383;
       if(width&&(width!==w||height!==h))throw Error();
       return [w,h];
     }
     i=start+size+(size%2);
   }
 }
 throw Error();
}
async function encodeLogo(file:File){
 if(file.size<24||file.size>2000000)throw Error();
 const [w,h]=dimensions(new DataView(await file.arrayBuffer()),file.type);
 if(!w||!h||w>2048||h>2048)throw Error();
 const image=await createImageBitmap(file);
 try{
   if(image.width!==w||image.height!==h)throw Error();
   const canvas=document.createElement("canvas");canvas.width=256;canvas.height=96;
   const ctx=canvas.getContext("2d");if(!ctx)throw Error();
   ctx.fillStyle="white";ctx.fillRect(0,0,256,96);
   const scale=Math.min(256/w,96/h);
   ctx.drawImage(image,(256-w*scale)/2,(96-h*scale)/2,w*scale,h*scale);
   const pixels=ctx.getImageData(0,0,256,96).data;
   let bits="",n=0;
   for(let i=0;i<pixels.length;i+=4){
     n=2*n+Number(299*pixels[i]+587*pixels[i+1]+114*pixels[i+2]<160000);
     if(i%16===12){bits+=n.toString(16);n=0;}
   }
   if(/^0+$|^f+$/.test(bits))throw Error();
   return bits;
 }finally{image.close();}
}
export function Mark({bits}:{bits?:string}){
 const [failed,setFailed]=useState(false);
 if(!bits||bits.length!==6144||!/^[0-9a-f]+$/.test(bits)||failed)return <strong className="wordmark">HI.PRIMA</strong>;
 return <canvas width={256} height={96} role="img" aria-label="Logo STORE" ref={node=>{
   if(!node)return;
   const ctx=node.getContext("2d");if(!ctx){setFailed(true);return;}
   ctx.fillStyle="white";ctx.fillRect(0,0,256,96);ctx.fillStyle="black";
   for(let i=0;i<bits.length;i++){
     const n=parseInt(bits[i],16);
     for(let b=0;b<4;b++)if(n&(8>>b))ctx.fillRect((i%64)*4+b,Math.floor(i/64),1,1);
   }
 }}/>;
}

function Paper({ticket,style,sample,original=false}:{ticket?:Ticket;style:Style;sample?:Sample;original?:boolean}){
 if(!ticket&&sample)return <div className="thermal58">
   {style.logo&&<Mark bits={style.bits}/>}<b>{style.header}</b>
   <b>{sample.pilot?"SIMULASI / BUKAN BUKTI BAYAR":"TINJAU PESANAN / BELUM DIBAYAR"}</b><hr/>
   {sample.lines.map((line,i)=><section key={i}><b>{line.product}</b>{[line.color,line.size,line.sku,line.rack].filter(Boolean).join(" / ")}
    <div>{line.qty} × {rp(line.price)} <b>{rp(line.price*line.qty)}</b></div>
    {!!line.discount&&<><div>Promo SKU · {sample.scope} <b>−{rp(line.discount)}</b></div>
    <div>Neto <b>{rp(line.price*line.qty-line.discount)}</b></div></>}</section>)}
   <hr/><div>Subtotal <span>{rp(sample.subtotal)}</span></div>
   {sample.saving>0&&<div>{sample.linePromo?"Total diskon SKU":"Promo nota · "+sample.scope} <span>−{rp(sample.saving)}</span></div>}
   {sample.points>0&&<div>Poin <span>−{rp(sample.points)}</span></div>}
   <div className="grand">TOTAL <span>{rp(sample.total)}</span></div>
   {sample.method&&<div>Metode <span>{sample.method}</span></div>}
   {sample.tender!=null&&<><div>Uang simulasi <span>{rp(sample.tender)}</span></div>
   <div>{sample.tender<sample.total?"Kurang bayar":"Kembalian"} <b>{rp(Math.abs(sample.tender-sample.total))}</b></div></>}
 </div>;
 const t=ticket??{request:"DEMO-0001",receipt_no:"CONTOH-0001",cashier_name:"Kasir Demo",operator:"Kasir Demo",time:"2026-12-16T07:30:00Z",lines:[{product:"Shenna Skirt",color:"Khaki",size:"One Size",sku:"R19-KHAKI",qty:1,price:295000}],method:"Tunai",paid:300000,total:295000,change:5000};
 return <div className="thermal58">
 {style.logo&&<Mark key={style.bits?"custom":"word"} bits={style.bits}/>}<b>{style.header}</b>
 <b>{ticket?(original?"STRUK PENJUALAN":"SALINAN · "+(ticket.kind??"PENJUALAN")):"SIMULASI / BUKAN BUKTI BAYAR"}</b>
 <hr/>{ticket?.action==="execute"?"ID koreksi":"No. struk"} <b>{t.receipt_no||t.request}</b>{ticket?.sale&&<>Struk asal <b>{ticket.original_receipt_no||ticket.sale}</b></>}
 <div>Tanggal <span>{trxDate.format(new Date(t.time))}</span></div>
 <div>Jam <span>{trxTime.format(new Date(t.time))} WIB</span></div>
 <div>{t.cashier_name?"Kasir":"Kode kasir"} <span>{t.cashier_name||t.operator||"—"}</span></div><hr/>
 {t.lines.map((l,i)=><section key={i}><b>{l.product}{'sale_qc' in l&&l.sale_qc==='DEFECT'?' · IMPF':''}</b>{[l.color,l.size,l.sku].filter(Boolean).join(" / ")}
 <div>{l.qty} × {rp(l.price)} <b>{rp(ticket?.promo?.scope&&!ticket.kind?l.price*l.qty:("net" in l&&typeof l.net==="number")?l.net:l.price*l.qty)}</b></div>
 {ticket?.promo?.scope==="sku"&&!ticket.kind&&"discount" in l&&!!l.discount&&<><div>Promo SKU · {ticket.promo.title} <b>−{rp(l.discount)}</b></div><div>Neto <b>{rp(l.price*l.qty-l.discount)}</b></div></>}</section>)}
 {ticket?.promo?.scope&&!ticket.kind&&ticket.gross!=null&&<div>Subtotal <span>{rp(ticket.gross)}</span></div>}
 {ticket?.promo&&<div>{ticket.promo.scope==="sku"?"Total promo SKU":ticket.promo.scope==="receipt"?"Promo nota":"Promo"} {ticket.promo.title} v{ticket.promo.rev} {!ticket.kind&&<b>−{rp(ticket.promo.saving)}</b>}</div>}
 {ticket?.replacement&&<section>Pengganti <b>{ticket.replacement.sku} × {ticket.replacement.qty}</b>{rp(ticket.replacement.price*ticket.replacement.qty)}</section>}
 {ticket?.loyalty_revision!=null&&<><div>Poin ditukar <b>{ticket.spent??0} poin · −{rp(ticket.loyalty_discount??0)}</b></div><div>Poin diterima <b>{ticket.earned??0}</b></div><div>Saldo poin saat transaksi <b>{ticket.balance??0}</b></div></>}
 {ticket?.loyalty_return&&<div>Poin kembali {ticket.loyalty_return.restore} · Poin ditarik {ticket.loyalty_return.reverse_earn}</div>}
 <hr/>{ticket?.kind?<b>{flow(ticket.delta)}</b>:<div className="grand">TOTAL <span>{rp(t.total)}</span></div>}
 <div>Metode pembayaran <span>{t.method==="Gratis"?"Gratis · tanpa pembayaran":(t.method||"—")+(t.method==="Debit"&&ticket?.edc_bank?" · EDC "+ticket.edc_bank:"")}</span></div>
 {t.method!=="Gratis"&&<>
 {!ticket?.kind&&<><div>Diterima <span>{rp(t.paid)}</span></div><div className="grand">KEMBALIAN <span>{rp(t.change)}</span></div></>}
 {t.method!=="Tunai"&&<small>Dicatat staf · bukan bukti settlement</small>}</>}<hr/><b>{style.footer}</b>
 {!ticket&&<b>CONTOH CETAK · 58 mm</b>}</div>;
}
export function Operations({newTransaction,lastTicket,printable,continuePayment,backToCart,issue,sample,tab,setTab,desk,busy,pending,storage,refresh,run,rpc,block}:Props){
 const [encoding,setEncoding]=useState(false),[logoError,setLogoError]=useState("");
 const [style,setStyle]=useState(desk.style),[note,setNote]=useState("");
 const [cash,setCash]=useState(""),[summary,setSummary]=useState<Close>(),[checked,setChecked]=useState(false);
 const [copyShift,setCopyShift]=useState("");
 const shiftOpened=summary?.opened?new Date(summary.opened):null;
 const [history,setHistory]=useState<Ticket[]>([]),[ticket,setTicket]=useState<Ticket>(),[previewTicket,setPreviewTicket]=useState<Ticket>(),[id,setId]=useState("");
 const [focusedCase,setFocusedCase]=useState<{id:string;receipt:string}|null>(null);
 const [shiftReturn,setShiftReturn]=useState<ShiftReturn|null>(null);
 useEffect(()=>{if(tab!=="Shift")setShiftReturn(null);},[tab]);
 const [cases,setCases]=useState<Case[]>([]),[racks,setRacks]=useState<Rack[]>([]),[chosen,setChosen]=useState<Case>();
 const [kind,setKind]=useState("Retur"),[reason,setReason]=useState("Ukuran"),[index,setIndex]=useState(0),[qty,setQty]=useState("1"),[dest,setDest]=useState("");
 const [query,setQuery]=useState(""),[options,setOptions]=useState<Detail[]>([]),[swap,setSwap]=useState<Detail>();
 const [evidence,setEvidence]=useState(""),[physical,setPhysical]=useState(false);
 const key=storage+":ops";
 const [task,setTask]=useState<Task|null>(()=>{
   try{return JSON.parse(localStorage.getItem(key)??"null");}catch{return null;}
 });
 const locked=busy||pending||!!task;
 const line=ticket?.lines?.[index],rack=racks.find(r=>r.location===dest);
 function reset(){
   setCopyShift("");setChosen(undefined);setChecked(false);setPhysical(false);setEvidence("");setSwap(undefined);setIndex(0);setQty("1");setDest("");setTicket(undefined);setPreviewTicket(undefined);setRacks([]);setSummary(undefined);setCash("");setOptions([]);setQuery("");
 }
 async function load(name:string,filter=""){
   if(name==="Riwayat")setHistory(await rpc("history",{id:filter}) as Ticket[]);
   if(name==="Persetujuan")setCases(await rpc("queue",{}) as Case[]);
   if(name==="Shift"&&desk.shift)setSummary(await rpc("summary",{shift:desk.shift}) as Close);
 }
 // Initial mount may resume a safe submenu. Load fresh data, never a stale form.
 const resumedLoaded=useRef(false);
 useEffect(()=>{
   if(resumedLoaded.current)return;
   resumedLoaded.current=true;
   if(["Riwayat","Persetujuan","Shift"].includes(tab))void run(()=>load(tab));
 },[tab]);
 function open(name:string,focus?:{id:string;receipt:string},returnAfterShift?:ShiftReturn){
   setShiftReturn(name==="Shift"?returnAfterShift??null:null);reset();setFocusedCase(name==="Persetujuan"?focus??null:null);setNote("");setTab(name);setCases([]);setHistory([]);setId("");
   if(name!=="Lainnya")void run(async()=>{await refresh();await load(name);});
 }
 function send(op:string,fields:object={},mode:"new"|"retry"|"status"="new"){
   if(!navigator.locks){setNote("Perangkat ini belum mendukung kunci transaksi.");return;}
   if(pending||busy)return;
   void run(()=>navigator.locks.request(storage,async()=>{
     if(localStorage.getItem(storage)||localStorage.getItem(key)!==(task?JSON.stringify(task):null))throw Error("Periksa request di tab lain.");
     const t=task??{op,p:{store:desk.store,shift:desk.shift,request:crypto.randomUUID(),...fields}};
     if((mode==="new")!==!task)return;
     localStorage.setItem(key,JSON.stringify(t));setTask(t);block(true);
     const result=await (mode==="status"?rpc("status",{request:t.p.request,action:t.op,payload:t.p}):rpc(t.op,t.p).catch(e=>{
       if(e?.rollback&&localStorage.getItem(key)===JSON.stringify(t)){
         localStorage.removeItem(key);setTask(null);block(false);setChecked(false);setPhysical(false);
       }
       throw e;
     })) as {request?:string;action?:string;difference?:number;case?:string;self_approved?:boolean};
     if(result?.request!==t.p.request||result.action!==t.op)throw Error("Status belum pasti. Jangan buat ulang.");
     localStorage.removeItem(key);setTask(null);block(false);reset();
     if(t.op==="request"){
       if(result.self_approved===true){
         setNote("Koreksi "+String(t.p.kind)+" disetujui Owner/Admin. Periksa barang dan pengembalian dana sebelum menyelesaikan koreksi.");
         const source=history.find(x=>x.request===t.p.sale);
         if(result.case)setFocusedCase({id:result.case,receipt:source?.receipt_no||String(t.p.sale).slice(0,8)});
         setTab("Persetujuan");setCases([]);await load("Persetujuan");await refresh();
       }else{
         setNote("Pengajuan "+String(t.p.kind)+" berhasil. Menunggu persetujuan supervisor.");
         setTab("Riwayat");setHistory([]);await load("Riwayat",id.trim());await refresh();
       }
     }else if(["approve","decline","execute"].includes(t.op)){
       const decided=cases.find(c=>c.id===result.case);
       if(t.op==="approve"&&result.self_approved===true&&decided)setFocusedCase({id:decided.id,receipt:decided.receipt_no||decided.sale_id.slice(0,8)});
       else setFocusedCase(null);
       setNote(t.op==="approve"?"Pengajuan berhasil disetujui. Siap diproses.":t.op==="decline"?"Pengajuan berhasil ditolak.":"Koreksi berhasil diselesaikan.");
       setTab("Persetujuan");setCases([]);await load("Persetujuan");await refresh();
     }else if(t.op==="open"&&shiftReturn){
       const target=shiftReturn;setShiftReturn(null);await refresh();
       setNote("Shift berhasil dibuka. Lanjutkan "+(target.tab==="Riwayat"?"pengajuan":"proses")+" koreksi "+target.receipt+".");
       setTab(target.tab);
       if(target.tab==="Riwayat"){setId(target.filter);setHistory([]);await load("Riwayat",target.filter);}
       else{setFocusedCase({id:target.caseId,receipt:target.receipt});setCases([]);await load("Persetujuan");}
     }else{
       setTab("");setNote("Tercatat · "+t.p.request+(result.difference!=null?" · Selisih "+rp(result.difference):""));await refresh();
     }
   }));
 }
 const review=tab==="Tinjau pesanan";
 const original=tab==="Struk transaksi";
 const reprint=original?lastTicket:tab==="Riwayat"?previewTicket:undefined;
 const preview=tab==="Struk"||!!reprint||(review&&!!sample);
 const paper=preview?<Paper sample={review&&sample?{...sample,method:undefined,tender:null}:undefined} ticket={reprint} original={original} style={reprint?.style??style}/>:null;
 const validCash=/^\d{1,12}$/.test(cash);
 return <>
 {tab==="Lainnya"&&<section className="desk tools"><h2>Lainnya</h2>
 {[
   ["Shift",desk.shift?"Shift aktif · Rekonsiliasi":"Modal awal dan tutup shift"],
   ["Riwayat","Cari transaksi dan cetak ulang"],
   ...(desk.supervisor?[["Laporan penjualan","Omzet STORE dan ekspor detail"]]:[]),
   ["Persetujuan","Periksa pengajuan koreksi"],
   ...(desk.supervisor&&!desk.correction_only?[["Pembatalan tertunda","Periksa checkout yang belum tercatat"]]:[]),
   ["Struk",desk.manager?"Logo, header, footer dan cetak tes":"Pratinjau dan cetak tes"],
 ].filter(([name])=>!desk.correction_only||name==="Persetujuan").map(([name,hint])=><button key={name} disabled={busy} onClick={()=>open(name)}>
   <CashierTool title={name} hint={hint}/>
 </button>)}
 {desk.sc_correction&&!desk.correction_only&&<a className="block rounded-lg border border-teal-200 px-3 py-3 text-sm font-semibold text-teal-900" href="/pos/event-void/">Persetujuan Transaksi · Event</a>}
 {!desk.correction_only&&<button className="nativePrinterSettings" data-native-printer-settings="true" type="button" disabled={busy}>
   <CashierTool title="Pengaturan Printer" hint="Pilih Bluetooth · Cetak tes 58 mm"/>
 </button>}</section>}
 {note&&<p role="status" className={note.startsWith("Pengajuan ")||note.startsWith("Koreksi berhasil diselesaikan")?"correctionSuccess":undefined}>{note}</p>}
 {task&&<aside className="banner">Tertunda · {task.op} · {task.p.request}
 <button disabled={busy} onClick={()=>send(task.op,{},"status")}><ActionLabel icon="refresh">Cek status</ActionLabel></button>
 <button disabled={busy} onClick={()=>send(task.op,{},"retry")}><ActionLabel icon="refresh">Ulangi request sama</ActionLabel></button></aside>}
 {!tab&&printable&&sample&&createPortal(<div className="posPrint"><Paper sample={sample} style={style}/></div>,document.body)}
 {tab&&tab!=="Lainnya"&&<section className={tab==="Laporan penjualan"?"desk reportDesk":original?"desk receiptSuccessDesk":"desk"}>{original?<div className="receiptSuccessHead" role="status"><h2>{lastTicket?"Transaksi berhasil":"Struk belum tersedia"}</h2>{lastTicket&&<><b>{lastTicket.receipt_no||lastTicket.request}</b><strong>{rp(lastTicket.total)} · {lastTicket.method}{lastTicket.edc_bank?" EDC "+lastTicket.edc_bank:""}</strong></>}</div>:<div className="row"><h2>{tab}</h2><button className="light" disabled={busy} onClick={()=>review?backToCart():open("Lainnya")}><ActionLabel icon="back">{review?"Kembali edit":"Lainnya"}</ActionLabel></button></div>}
 {original&&<div className="receiptSuccessActions">{lastTicket&&<button type="button" disabled={busy||pending||encoding} onClick={()=>window.print()}><ActionLabel icon="print">Cetak struk</ActionLabel></button>}<button type="button" className="light" disabled={busy||pending||!!task} onClick={()=>newTransaction?newTransaction():setTab("")}><ActionLabel icon="cart">Transaksi baru</ActionLabel></button></div>}
 {tab==="Struk"&&<>
 {desk.manager&&<fieldset disabled={locked}>
 <label><input type="checkbox" checked={style.logo} onChange={e=>setStyle({...style,logo:e.target.checked})}/> Tampilkan logo</label>
 <label>Logo hitam putih · PNG, JPEG atau WebP, maks. 2 MB dan 2048 × 2048 px
 <input type="file" accept="image/png,image/jpeg,image/webp" disabled={encoding} onChange={async e=>{
   const f=e.currentTarget.files?.[0];e.currentTarget.value="";
   if(!f)return;
   setEncoding(true);setLogoError("");
   try{
     const bits=await encodeLogo(f);setStyle(prev=>({...prev,bits,logo:true}));
   }catch{setLogoError("Gambar tidak sesuai atau tanpa kontras. Logo sebelumnya tetap dipakai.");}
   finally{setEncoding(false);}
 }}/></label>
 {logoError&&<p role="alert">{logoError}</p>}
 <button className="light" disabled={encoding} onClick={()=>{setLogoError("");setStyle({...style,logo:true,bits:undefined});}}><ActionLabel icon="receipt">Gunakan teks HI.PRIMA</ActionLabel></button>
 <label>Header<input value={style.header} maxLength={48} onChange={e=>setStyle({...style,header:e.target.value})}/></label>
 <label>Footer<input value={style.footer} maxLength={100} onChange={e=>setStyle({...style,footer:e.target.value})}/></label>
 <button disabled={encoding||!style.header.trim()} onClick={()=>send("settings",{style})}><ActionLabel icon="save">Simpan pengaturan STORE</ActionLabel></button></fieldset>}
 <p>Hanya piksel monokrom yang disimpan. Pilih printer 58 mm di dialog perangkat. Matikan header dan footer browser.</p></>}
 {preview&&tab!=="Riwayat"&&<div className="paperPreview">{paper}</div>}
 {review&&(!sample?<p role="alert">{issue}</p>:<button className="continuePay" disabled={busy||pending} onClick={continuePayment}><ActionLabel icon="wallet">Lanjut ke pembayaran</ActionLabel></button>)}
 {preview&&!review&&<>{createPortal(<div className="posPrint">{paper}</div>,document.body)}
 {!original&&tab!=="Riwayat"&&<button disabled={encoding} onClick={()=>window.print()}><ActionLabel icon="print">{reprint?"Cetak ulang":"Cetak tes · SIMULASI"}</ActionLabel></button>}</>}
 {tab==="Shift"&&<>
 {shiftReturn&&!desk.shift&&<p className="correctionShiftHint" role="status">Buka shift dengan modal awal aktual untuk melanjutkan koreksi <b>{shiftReturn.receipt}</b>. Setelah berhasil, sistem kembali ke struk tersebut.</p>}
 <div className="my-3 rounded-xl bg-emerald-50 p-3">
  <p className="font-bold">{desk.shift?"● Shift aktif":"Belum buka shift"}</p>
  {desk.shift&&shiftOpened&&Number.isFinite(shiftOpened.getTime())&&<p>Dibuka: {shiftDate.format(shiftOpened)} · {shiftTime.format(shiftOpened)} WIB</p>}
  {summary&&<div className="mt-2"><div className="row">Modal awal <b>{rp(summary.float)}</b></div><div className="row">Kas seharusnya <b>{rp(summary.expected)}</b></div></div>}
 </div>
 {desk.manager&&desk.shift&&<details className="my-2">
  <summary>Detail shift</summary>
  <label>ID shift lengkap<input className="w-full" readOnly value={desk.shift} onFocus={e=>e.currentTarget.select()}/></label>
  <button type="button" className="light" onClick={async()=>{try{await navigator.clipboard.writeText(desk.shift!);setCopyShift("ID shift disalin.");}catch{setCopyShift("Clipboard tidak tersedia. Pilih dan salin ID di atas.");}}}><ActionLabel icon="receipt">Salin ID shift</ActionLabel></button>
  {copyShift&&<p role="status">{copyShift}</p>}
 </details>}
 <p>Nominal non-tunai dicatat oleh staf; cocokkan dengan laporan bank atau merchant.</p>
 {summary&&<>
 {Object.entries(summary.net).map(([k,v])=><div key={k} className="row">{k}<b>{rp(v)}</b></div>)}
 {summary.debit_edc&&<div><small>Rincian Debit per mesin EDC</small>
 {Object.entries(summary.debit_edc).map(([k,v])=><div key={k} className="row">{k==="Tidak tercatat"?"Debit lama · EDC tidak tercatat":"EDC "+k}<b>{rp(v)}</b></div>)}</div>}
 <label><input type="checkbox" checked={checked} onChange={e=>setChecked(e.target.checked)}/> Saya sudah mencocokkan tiap metode dengan kas, merchant dan EDC</label></>}
 <label>{desk.shift?"Kas terhitung":"Modal awal"}<input inputMode="numeric" value={cash} disabled={!desk.sales||locked} onChange={e=>{setCash(e.target.value);setChecked(false);}}/></label>
 {validCash&&<p>{summary?"Selisih "+rp(Number(cash)-summary.expected):rp(Number(cash))}</p>}
 <button disabled={locked||!desk.sales||!validCash||!!desk.shift&&(!checked||!summary)} onClick={()=>send(desk.shift?"close":"open",{cash:Number(cash),summary,confirmed:checked})}><ActionLabel icon={desk.shift?"close":"open"}>{desk.shift?"Tutup shift":"Buka shift"}</ActionLabel></button></>}
 {tab==="Laporan penjualan"&&desk.supervisor&&<SalesReport rpc={p=>rpc("report",p)}/>}
 {tab==="Riwayat"&&<>
 <p id="historyHelp">Cari nomor struk asal atau ID transaksi. Koreksi terkait ikut ditampilkan. Kosongkan untuk melihat 50 transaksi terbaru.</p>
 <form className="historySearch" onSubmit={e=>{e.preventDefault();reset();void run(()=>load(tab,id.trim()));}}><WmsSearchField aria-label="Nomor struk atau ID lama" aria-describedby="historyHelp" placeholder="POS-STORE-YYYYMMDD-0001" maxLength={64} value={id} onChange={e=>setId(e.target.value)} onClear={()=>{setId("");void run(()=>load(tab,""));}} clearDisabled={locked}/><button disabled={busy}><ActionLabel icon="search">Cari</ActionLabel></button></form>
 {!history.length&&<p>Belum ada hasil.</p>}
 {history.map(t=>{
 if(t.action==="close")return <p key={t.request}>{when(t.time)} · Tutup shift · Kas {rp(t.counted!)} · Selisih {rp(t.difference!)} · {Object.entries(t.net!).map(([k,v])=>k+" "+rp(v)).join(" / ")}</p>;
 const receiptNo=t.action==="execute"?(t.original_receipt_no||"Struk lama · "+(t.sale??t.request).slice(0,8)):t.receipt_no||t.request.slice(0,8);
 const eligible=t.action==="checkout"&&!!t.remaining&&!activeCorrection(t)&&remainingTotal(t)>0;
 const voided=t.action==="checkout"&&t.correction?.kind==="Void"&&t.correction.status==="Selesai";
 const selected=ticket?.request===t.request;
 const inspecting=previewTicket?.request===t.request;
 return <article key={t.request} className={"correctionHistoryGroup historyCardGroup"+(voided?" isVoided":"")+(selected||inspecting?" isSelected":"")}>
 <div className={"correctionHistoryCard historyCardStatic"+(t.action==="execute"?" isCorrection":voided?" isVoided":"")}>
 <span className="correctionHistoryHead"><b>{receiptNo}</b><b>{t.action==="execute"?flow(t.delta):rp(t.total??t.delta)}</b></span>
 {t.action==="execute"&&<span className="correctionBadge executed">{t.kind||"Koreksi"} · selesai</span>}
 <small>{when(t.time)} · {t.method}{t.edc_bank?" · EDC "+t.edc_bank:""}{t.promo&&" · "+t.promo.title}</small>
 {t.action==="checkout"&&<span className={"correctionBadge "+(voided?"voided":correctionLabel(t).tone)}>{voided?"Dibatalkan · Void selesai":correctionLabel(t).text}</span>}
 <div className="historyCardActions">
 <button type="button" className="light" aria-label={"Lihat struk "+receiptNo} aria-expanded={inspecting} disabled={busy||pending} onClick={()=>{reset();if(!inspecting)setPreviewTicket(t);}}><ActionLabel icon={inspecting?"x":"view"}>{inspecting?"Tutup struk":"Lihat struk"}</ActionLabel></button>
 {eligible&&<button type="button" aria-label={(!desk.shift&&desk.reversals?"Buka shift untuk koreksi ":"Ajukan koreksi ")+receiptNo} aria-expanded={selected} disabled={locked||!desk.reversals||(!desk.shift&&!desk.sales)} onClick={()=>{if(!desk.shift){open("Shift",undefined,{tab:"Riwayat",receipt:receiptNo,filter:t.receipt_no||t.request});return;}reset();if(selected)return;const first=t.lines.findIndex(l=>remainingQty(t,l)>0&&l.sale_qc!=='DEFECT');setKind(first<0?'Void':'Retur');setReason("Ukuran");setTicket(t);setIndex(Math.max(0,first));void run(async()=>setRacks(await rpc("racks",{}) as Rack[]));}}><ActionLabel icon={!desk.reversals?"lock":!desk.shift?"open":selected?"x":"undo"}>{!desk.reversals?"Koreksi nonaktif":!desk.shift?"Buka shift dulu":selected?"Tutup koreksi":"Ajukan koreksi"}</ActionLabel></button>}
 {t.action==="checkout"&&activeCorrection(t)&&t.correction&&<button type="button" className="light correctionHistoryLink" aria-label={"Lihat pengajuan "+receiptNo} disabled={locked} onClick={()=>open("Persetujuan",{id:t.correction!.id,receipt:receiptNo})}><ActionLabel icon="view">Lihat pengajuan ›</ActionLabel></button>}
 </div>
 {eligible&&(!desk.reversals||!desk.shift||locked)&&<p className="correctionShiftHint">{!desk.reversals?"Fitur koreksi belum aktif. Hubungi supervisor.":locked?"Selesaikan permintaan yang sedang diproses terlebih dahulu.":desk.sales?"Shift belum aktif. Buka shift untuk mengajukan koreksi.":"Shift belum aktif. Hubungi supervisor."}</p>}
 </div>
 {inspecting&&<div className="historyInlinePreview"><div className="paperPreview">{paper}</div><button type="button" disabled={busy||encoding} onClick={()=>window.print()}><ActionLabel icon="print">Cetak ulang</ActionLabel></button></div>}
 {ticket?.request===t.request&&eligible&&<fieldset className="correctionRequestForm" disabled={locked||!desk.reversals||!desk.shift}>
 <legend>{desk.self_approval===true?"Koreksi langsung · Owner/Admin":"Ajukan koreksi · perlu supervisor lain"}</legend>
 <div className="correctionRequestTarget"><b>Struk terpilih: {receiptNo}</b><strong>{rp(t.total)} · {t.method}{t.edc_bank?" EDC "+t.edc_bank:""}</strong></div>
 <div className="correctionRequestItems">{t.lines.map(l=><p key={l.movement}>{l.sku}{l.sale_qc==='DEFECT'?' · IMPF':''} × {l.qty} · {l.rack}</p>)}</div>
 <select aria-label="Jenis koreksi" value={kind} onChange={e=>setKind(e.target.value)}>{(ticket.method==="Gratis"||ticket.loyalty_revision!=null?["Retur","Void"]:["Retur","Tukar","Void"]).filter(k=>k==='Void'?ticket.lines.every(l=>remainingQty(ticket,l)===l.qty):ticket.lines.some(l=>l.sale_qc!=='DEFECT'&&remainingQty(ticket,l)>0)).map(k=><option key={k}>{k}</option>)}</select>
 {ticket.loyalty_revision!=null&&<p>Untuk tukar barang, lakukan Retur lalu buat transaksi baru.</p>}
 <select aria-label="Alasan" value={reason} onChange={e=>setReason(e.target.value)}>{["Ukuran","Kondisi","Salah transaksi","Berubah pikiran"].map(k=><option key={k}>{k}</option>)}</select>
 {kind==="Void"?<p>Seluruh struk kembali ke kondisi dan rak asal (Normal / IMPF). Hanya jika semua barang utuh.</p>:<>
 <select aria-label="Barang asal" value={index} onChange={e=>{setIndex(+e.target.value);setQty("1");setSwap(undefined);}}>{ticket.lines.map((l,i)=><option value={i} key={i} disabled={remainingQty(ticket,l)===0||l.sale_qc==='DEFECT'}>{l.sku}{l.sale_qc==='DEFECT'?' · IMPF':''} · {l.rack} · sisa {remainingQty(ticket,l)} pcs</option>)}</select>
 <label>Jumlah<input inputMode="numeric" value={qty} onChange={e=>setQty(e.target.value)}/></label>
 <select aria-label="QC dan rak" value={dest} onChange={e=>setDest(e.target.value)}><option value="">Pilih QC dan rak fisik</option>{racks.map(r=><option key={r.location} value={r.location}>{r.qc} · Rak {r.rack}</option>)}</select>
 {kind==="Tukar"&&<><form onSubmit={e=>{e.preventDefault();setSwap(undefined);void run(async()=>setOptions((await rpc("search",{q:query}) as Detail[]).filter(r=>r.qc!=='DEFECT')));}}><WmsSearchField value={query} onChange={e=>{setQuery(e.target.value);setSwap(undefined);setOptions([]);}} placeholder="SKU pengganti" onClear={()=>{setQuery("");setSwap(undefined);setOptions([]);}} clearDisabled={locked}/><button><ActionLabel icon="search">Cari</ActionLabel></button></form>
 {options.map(x=><button key={x.variant+x.location} aria-pressed={swap===x} disabled={x.variant===line?.variant||x.qty<Number(qty)} onClick={()=>setSwap(x)}>{x.sku} · {x.rack} · {rp(x.price)}</button>)}
 {swap&&line&&<p>{flow((swap.price-line.price)*Number(qty))}</p>}</>}
 </>}
 <button disabled={kind!=="Void"&&(!line||line.sale_qc==='DEFECT'||!rack||!/^\d+$/.test(qty)||+qty<1||+qty>remainingQty(ticket,line)||kind==="Tukar"&&(!swap||swap.qty<+qty))} onClick={()=>{const direct=desk.self_approval===true;if(direct&&!window.confirm("Buat dan setujui "+kind+" untuk "+receiptNo+"? Dana dan stok belum diproses."))return;send("request",{sale:t.request,kind,reason,parts:[{movement:line?.movement,qty:+qty,location:dest,qc:rack?.qc}],replacement:kind==="Tukar"?swap:null,...(direct?{self_approve:true}:{})});}}><ActionLabel icon={desk.self_approval===true?"check":"send"}>{desk.self_approval===true?"Buat & setujui ":"Ajukan "}{kind}</ActionLabel></button>
 </fieldset>}
 </article>;})}</>}

 {tab==="Persetujuan"&&<>
 <div className="grid grid-cols-2 gap-2 rounded-xl border border-teal-100 bg-white p-2" aria-label="Mode transaksi"><span className="rounded-lg bg-teal-800 p-2 text-center text-white text-sm font-semibold">Reguler · Void / Retur / Tukar</span><a href="/pos/event-void/" className="rounded-lg border border-teal-200 p-2 text-center text-teal-800 text-sm font-semibold" aria-disabled={locked} onClick={e=>{if(locked)e.preventDefault()}}>Event · Void</a></div><div className="approvalIntro">
 <div className="approvalIntroTitle"><b>Tinjau pengajuan koreksi</b><span className="correctionBadge pending">{cases.filter(c=>c.status==="Menunggu").length} menunggu</span>{cases.some(c=>c.status==="Disetujui")&&<span className="correctionBadge approved">{cases.filter(c=>c.status==="Disetujui").length} disetujui</span>}</div>
 <p>Tinjau barang, nominal dan bukti sebelum menyetujui.</p>
 <p className="approvalNotice">Persetujuan tidak otomatis mengembalikan dana atau stok. Tekan Proses koreksi untuk melanjutkan.</p>
 </div>
 {focusedCase&&<div className="approvalFocused"><b>Pengajuan terpilih: {focusedCase.receipt}</b><button className="light" disabled={busy} onClick={()=>{setFocusedCase(null);setChosen(undefined);}}><ActionLabel icon="list">Lihat semua pengajuan</ActionLabel></button></div>}
 {focusedCase&&!cases.some(c=>c.id===focusedCase.id)&&<p role="status">{busy?"Memuat pengajuan…":"Pengajuan terpilih tidak lagi aktif atau tidak tersedia untuk akun ini. Lihat semua pengajuan atau Riwayat."}</p>}
 {!focusedCase&&!cases.length&&<p>Tidak ada pengajuan aktif.</p>}
 {cases.filter(c=>!focusedCase||c.id===focusedCase.id).sort((a,b)=>Number(b.status==="Menunggu")-Number(a.status==="Menunggu")||(a.requested??"").localeCompare(b.requested??"")).map(c=>{
 const receipt=c.receipt_no||(c.sale_id.startsWith("POS-STORE-")?c.sale_id:"ID lama · "+c.sale_id.slice(0,8));
 const decide=(op:"approve"|"decline")=>{if(window.confirm((op==="approve"?"Setujui ":"Tolak ")+c.kind+" · "+receipt+" · "+flow(c.delta)+"? Persetujuan tidak memproses dana atau stok."))send(op,{case:c.id});};
 return <article key={c.id} className="approvalCard">
 <div className="approvalTop"><b>{c.kind.toUpperCase()}</b><span className={"correctionBadge "+(c.status==="Menunggu"?"pending":"approved")}>{c.status==="Menunggu"?"Menunggu persetujuan":"Siap diproses"}</span></div>
 <h3>{receipt}</h3>
 <div className="approvalMeta">{c.sale_time&&<span>Transaksi: {when(c.sale_time)} WIB</span>}{c.requested&&<span>Diajukan: {when(c.requested)} WIB</span>}</div>
 <p>Diajukan oleh: <b>{c.requester_name||"Nama tidak tercatat"}</b>{c.mine&&" (Anda)"}</p>
 <p>Alasan: <b>{c.reason}</b></p>
 <div className="approvalItems">{c.parts.map(l=><p key={l.movement}><b>{l.sku} × {l.qty}</b> → {l.qc} · Rak {l.destination}</p>)}
 {c.replacement&&<p>Pengganti <b>{c.replacement.sku} × {c.replacement.qty}</b> · Rak {c.replacement.rack}</p>}</div>
 <div className="approvalBottom"><div className="approvalMoney"><small>{c.delta<0?"Pengembalian":c.delta>0?"Tambahan":"Tanpa selisih"}</small><strong>{rp(Math.abs(c.delta))}</strong><span>{c.method}{c.edc_bank?" · EDC "+c.edc_bank:""}</span></div>
 {desk.supervisor&&desk.reversals&&(!c.mine||desk.self_approval===true)&&c.status==="Menunggu"&&<div className="approvalActions"><button className="light" disabled={locked} onClick={()=>decide("decline")}><ActionLabel icon="x">Tolak</ActionLabel></button><button disabled={locked} onClick={()=>decide("approve")}><ActionLabel icon="check">{c.mine?"Setujui sendiri":"Setujui"}</ActionLabel></button></div>}
 {c.mine&&c.status==="Menunggu"&&desk.self_approval!==true&&<small>Perlu supervisor lain</small>}
 {c.self_approval_role&&<small className="correctionBadge approved">Persetujuan sendiri · {c.self_approval_role==="owner"?"Owner":"Admin"}</small>}
 {!desk.correction_only&&c.mine&&c.status==="Disetujui"&&<><button disabled={locked||!desk.reversals||(!desk.shift&&!desk.sales)} aria-expanded={chosen?.id===c.id} onClick={()=>{if(!desk.shift){open("Shift",undefined,{tab:"Persetujuan",receipt,caseId:c.id});return;}setChosen(chosen?.id===c.id?undefined:c);setPhysical(false);setChecked(false);setEvidence("");}}> {!desk.reversals?"Koreksi nonaktif":!desk.shift?"Buka shift dulu":chosen?.id===c.id?"Tutup":"Proses koreksi"}</button>{(!desk.reversals||!desk.shift||locked)&&<p className="correctionShiftHint">{!desk.reversals?"Fitur koreksi belum aktif. Hubungi supervisor.":locked?"Selesaikan permintaan yang sedang diproses terlebih dahulu.":desk.sales?"Shift belum aktif. Buka shift untuk memproses koreksi.":"Shift belum aktif. Hubungi supervisor."}</p>}</>}
 </div><details className="approvalDetails"><summary>Detail referensi</summary><p>ID pengajuan: {c.id}</p><p>ID transaksi: {c.sale_id}</p></details>
 {chosen?.id===c.id&&c.mine&&c.status==="Disetujui"&&!desk.correction_only&&<fieldset className="correctionExecute" disabled={locked||!desk.shift||!desk.reversals}>
 <legend>Selesaikan koreksi</legend>
 <div className="executeReceipt"><b>{receipt}</b><strong>{flow(c.delta)}</strong><small>{c.method}{c.edc_bank?" · EDC "+c.edc_bank:""}</small></div>
 <p>{c.delta===0?"Tidak ada dana yang perlu diproses.":"Proses dana di luar POS melalui metode pembayaran asal. Simpan bukti asli."}</p>
 <label><input type="checkbox" checked={physical} onChange={e=>setPhysical(e.target.checked)}/> Barang, jumlah, QC dan rak sudah diperiksa</label>
 <label><input type="checkbox" checked={checked} onChange={e=>setChecked(e.target.checked)}/> {c.delta<0?"Pengembalian dana sudah berhasil":c.delta>0?"Pembayaran tambahan sudah berhasil":"Tidak ada selisih pembayaran"}</label>
 {!!c.delta&&c.method!=="Tunai"&&<details><summary>Nomor bukti (opsional)</summary><label>Nomor bukti asli, jika ada<input maxLength={32} placeholder="Boleh kosong" value={evidence} onChange={e=>{setEvidence(e.target.value);setChecked(false);}}/></label><small>Jangan masukkan nomor kartu, rekening atau data pribadi.</small>{!safeRefundRef(evidence)&&<p role="alert">Gunakan angka, huruf, spasi atau tanda hubung; tanpa deretan 7 angka atau lebih. Boleh dikosongkan.</p>}</details>}
 <button disabled={!physical||!checked||!safeRefundRef(evidence)} onClick={()=>send("execute",{case:c.id,physical,confirmed:checked,delta:c.delta,evidence:evidence.trim()||null})}><ActionLabel icon="complete">Selesaikan koreksi</ActionLabel></button>
 </fieldset>}
 </article>;})}
</>}
 </section>}</>;
}


