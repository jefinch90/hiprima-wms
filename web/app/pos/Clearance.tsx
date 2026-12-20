"use client";
import {useEffect,useMemo,useRef,useState} from "react";
import {createPortal} from "react-dom";
import {createClient} from "@/utils/supabase/client";
import CameraScanner from "./CameraScanner";
import {wholeRupiahInput} from "@/utils/rupiah";
import {SearchPhoto,photoColorKey,photoPath,type Photo,type PhotoRow} from "./ProductPhoto";
import {Mark,type Style} from "./Operations";
import RupiahInput from "@/components/RupiahInput";
type Item={variant:string;location:string;barcode:string;sku:string;product:string;color:string;size:string;qc:string;rack:string;qty:number;price:number;master:number};
type Line=Item&{count:number};
type Receipt={receipt_no:string;event_name:string;cashier:string;actor?:string;request:string;time:string;items:Item[];total:number;payments:{kind:string;amount:number}[];change:number;void_status?:string};
type Attempt={request:string;state:"prepared"|"paid_pending"|"posted"|"cancelled";draft:{total:number;paid:number;method:string;edc?:string;lines:{variant:string;location:string;qty:number;price:number;qc:string;barcode:string}[]};result?:Receipt;error_code?:string};
type Summary={shift:string;opening:number;net:number;expected:number;methods:Record<string,number>};
type Desk={active:boolean;boss:boolean;shift:string|null;name:string;phase:string;cashier:string;summary:Summary|null;receipts:Receipt[];attempt?:Attempt};
const money=(n:number)=>"Rp"+Number(n).toLocaleString("id-ID");
const methods=["Tunai","QRIS","Debit","Kredit","Transfer"];
const key=(i:Item)=>i.variant+":"+i.location;
function lines(items:Line[]){return items.map(({variant,location,barcode,qc,count,price})=>({variant,location,barcode,qc,qty:count,price,label:true}));}
const fallbackStyle:Style={logo:true,header:"Hi.PRIMA",footer:"Clean lines. Timeless style. Thank you for choosing Hi.PRIMA."};
const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const cashOptions=(due:number)=>[...new Set([10000,50000,100000].map(n=>(Math.floor(due/n)+1)*n))].filter(n=>Number.isSafeInteger(n)&&n>due).slice(0,3);
function Paper({r,style,name,copy=false,test=false}:{r:Receipt;style:Style;name:string;copy?:boolean;test?:boolean}){
 return <div className="thermal58">
 {style.logo&&<Mark bits={style.bits}/>}<b>{style.header}</b><b>{r.event_name}</b><b>{test?"CONTOH CETAK · BUKAN BUKTI BAYAR":copy?"SALINAN · PENJUALAN EVENT":"STRUK PENJUALAN EVENT"}</b><hr/>
 No. struk <b>{r.receipt_no}</b><div>Tanggal <span>{new Date(r.time).toLocaleDateString("id-ID",{timeZone:"Asia/Jakarta"})}</span></div><div>Jam <span>{new Date(r.time).toLocaleTimeString("id-ID",{timeZone:"Asia/Jakarta",hourCycle:"h23"})} WIB</span></div>
 <div>Kasir <span>{name}</span></div><hr/>{r.items.map(i=><section key={key(i)}><b>{i.product}</b>{[i.color,i.size,i.sku,i.qc].filter(Boolean).join(" / ")}<div>{i.qty} × {money(i.price)} <b>{money(i.qty*i.price)}</b></div></section>)}<hr/>
 <div className="grand">TOTAL <span>{money(r.total)}</span></div>{r.payments.map(x=><div key={x.kind}>Metode pembayaran <span>{x.kind}</span></div>)}<div>Diterima <span>{money(r.payments.reduce((n,x)=>n+x.amount,0))}</span></div><div className="grand">KEMBALIAN <span>{money(r.change)}</span></div>{r.payments.some(x=>x.kind!=="Tunai")&&<small>Dicatat staf · bukan bukti settlement</small>}{r.void_status==="Selesai"&&<b>VOID · DIBATALKAN</b>}<hr/><b>{style.footer}</b></div>
}
export default function Clearance({id,store,identity,cashierName,style,toggle,full}:{id:string;store:string;identity:string;cashierName?:string|null;style?:Style;toggle:()=>void;full:boolean}){
 const db=useMemo(()=>createClient(),[]),storage="ce-r3:"+identity+":"+id;
 const [desk,setDesk]=useState<Desk>(),[cart,setCart]=useState<Line[]>([]),[rows,setRows]=useState<Item[]>([]),[query,setQuery]=useState("");
 const [step,setStep]=useState(0),[busy,setBusy]=useState(false),[msg,setMsg]=useState(""),[camera,setCamera]=useState(false);
 const [attempt,setAttempt]=useState<Attempt>(),[uncertain,setUncertain]=useState(""),[bill,setBill]=useState<Receipt>(),[method,setMethod]=useState("Tunai"),[edc,setEdc]=useState(""),[paidText,setPaid]=useState(""),[checked,setChecked]=useState(false),[localPaid,setLocalPaid]=useState(false),[openCash,setOpenCash]=useState(""),[countCash,setCountCash]=useState(""),[reason,setReason]=useState(""),[voidTarget,setVoidTarget]=useState("");
 const gate=useRef(false),scan=useRef<HTMLInputElement>(null),serial=useRef(0);
 const [panel,setPanel]=useState(""),[historyQuery,setHistoryQuery]=useState(""),[preview,setPreview]=useState<Receipt>(),[shiftChecked,setShiftChecked]=useState(false),[profileName,setProfileName]=useState(""),[photos,setPhotos]=useState<Record<string,Photo>>({}),[scanNotice,setScanNotice]=useState("");
 const actor=identity.split(":")[0],name=desk?.cashier&&!uuid.test(desk.cashier)?desk.cashier:cashierName&&!uuid.test(cashierName)?cashierName:profileName||"Nama akun belum diisi";
 const printStyle=style??fallbackStyle;
 const receiptName=(r:Receipt)=>r.cashier&&!uuid.test(r.cashier)?r.cashier:r.actor===actor||r.cashier===actor?name:"Nama kasir tidak tersedia";
 const openPanel=(v:string)=>{if(busy||attempt||uncertain)return;setPanel(v);setPreview(undefined);setVoidTarget("");setShiftChecked(false);setCamera(false);window.scrollTo(0,0);};
 useEffect(()=>{let live=true;void db.from("profiles").select("id,full_name").eq("id",actor).maybeSingle().then(r=>{if(live&&r.data?.id===actor&&typeof r.data.full_name==="string")setProfileName(r.data.full_name);});return()=>{live=false;};},[actor,db]);
 useEffect(()=>{let live=true;if(!rows.length)return;const cards=new Map(rows.map(r=>[r.variant,photoColorKey(r.color)]));const ids=[...cards.keys()];
  void (async()=>{const richer=await db.from("product_variants").select("id,color,products(image_path,color_image_paths)").in("id",ids);let data=richer.data as PhotoRow[]|null;
   if(richer.error&&["42703","PGRST204"].includes(richer.error.code)){const legacy=await db.from("product_variants").select("id,products(image_path)").in("id",ids);data=legacy.error?null:legacy.data as PhotoRow[]|null;}
   if(!live||!Array.isArray(data))return;const urls:Record<string,Photo>={};const bucket=db.storage.from("product-images"),asUrl=(p:string)=>p?bucket.getPublicUrl(p).data.publicUrl:"";
   for(const row of data){const product=Array.isArray(row.products)?row.products[0]:row.products;if(!product)continue;const cover=asUrl(photoPath(product.image_path)),color=cards.get(row.id),dict=product.color_image_paths;let path="";
    if(color&&photoColorKey(row.color)===color&&dict&&typeof dict==="object"&&!Array.isArray(dict)&&Object.prototype.hasOwnProperty.call(dict,color))path=photoPath((dict as Record<string,unknown>)[color]);
    const selected=asUrl(path);if(selected||cover)urls[row.id]={src:selected||cover,cover:selected&&cover&&selected!==cover?cover:undefined,reference:!selected||selected===cover};
   }setPhotos(old=>({...old,...urls}));
  })().catch(()=>{});return()=>{live=false;};},[db,rows]);

 const total=cart.reduce((n,x)=>n+x.price*x.count,0),paid=method==="Tunai"?Number(wholeRupiahInput(paidText)||0):total;
 const blocked=busy||!!attempt||!!uncertain;
 async function call(op:string,more:object={}){
  const u=await db.auth.getUser();if(u.data.user?.id+":"+store!==identity)throw Error("Sesi berubah. Muat ulang.");
  const r=await db.rpc("wms_clearance_v3",{op,p:{id,store,shift:desk?.shift,...more}});
  if(r.error||!r.data)throw Error(r.error?.message||"Status belum pasti. Jangan terima pembayaran ulang.");return r.data;
 }
 function remember(req:string){try{localStorage.setItem(storage,req);if(localStorage.getItem(storage)!==req)throw Error()}catch{throw Error("Penyimpanan transaksi tidak tersedia. Jangan terima pembayaran.")}}
 function clearRemember(){try{localStorage.removeItem(storage);localStorage.removeItem(storage+":paid")}catch{/* server remains authoritative */}setUncertain("");setLocalPaid(false);}
 function showReceipt(r:Receipt){setPanel("Struk transaksi");setBill(r);setCart([]);setRows([]);setQuery("");setChecked(false);setAttempt(undefined);setStep(2);clearRemember();}
 function accept(r:{attempt?:Attempt;receipt?:Receipt;unknown?:boolean}){
  if(r.receipt){showReceipt(r.receipt);return;}
  if(r.attempt){if(r.attempt.state==="cancelled"){setAttempt(undefined);if(localStorage.getItem(storage+":paid")===r.attempt.request){setUncertain(r.attempt.request);setMsg("Request dibatalkan tetapi konfirmasi pembayaran lokal ada. Hubungi PIC dan rekonsiliasi dana. Jangan tagih ulang.");return;}clearRemember();setMsg("Permintaan belum dibayar dibatalkan supervisor.");return;}setAttempt(r.attempt);remember(r.attempt.request);setLocalPaid(r.attempt.state==="paid_pending"||localStorage.getItem(storage+":paid")===r.attempt.request);setUncertain("");setStep(2);return;}
  if(r.unknown)setMsg("Belum ada request di server. Periksa status sebelum memulai transaksi baru.");
 }
 async function refresh(){const d=await call("desk") as Desk;setDesk(d);if(d.attempt)accept({attempt:d.attempt});return d;}
 async function run(job:()=>Promise<unknown>){if(gate.current)return;gate.current=true;setBusy(true);setMsg("");try{await job()}catch(e){setMsg(e instanceof Error?e.message:"Periksa status bersama PIC.")}finally{setBusy(false);gate.current=false;}}
 useEffect(()=>{void run(async()=>{const saved=localStorage.getItem(storage);if(saved)setUncertain(saved);const d=await refresh();if(!saved&&!d.attempt){try{const last=sessionStorage.getItem(storage+":panel")??"";if(["Lainnya","Shift","Riwayat","Struk"].includes(last)||d.boss&&["Laporan penjualan","Persetujuan"].includes(last))setPanel(last);}catch{}}if(saved&&!d.attempt){const r=await call("status",{request:saved});if(r.unknown){setMsg("Request belum tercatat. Hubungi PIC; pastikan tidak ada pembayaran.");}else accept(r);}});},[storage]);
 function search(raw:string,auto=false){
  if(!raw.trim()||blocked||gate.current||!desk?.active||!desk.shift||panel||step!==0&&auto)return;
  const q=raw.trim().toUpperCase(),token=++serial.current;setRows([]);setQuery(raw);setScanNotice("");
  void run(async()=>{if(!/^EV-[A-F0-9]{18}$/.test(q))throw Error("Gunakan barcode khusus EVENT. Barcode Reguler tidak berlaku.");
   const items=await call("search",{q}) as Item[];if(token!==serial.current)return;
   const exact=items.filter(i=>i.barcode===q&&["NORMAL","DEFECT"].includes(i.qc)&&Number.isSafeInteger(i.qty)&&i.qty>0&&Number.isSafeInteger(i.price)&&i.price>0);
   if(exact.length!==1||items.length!==1){setRows([]);throw Error(items.length?"Barcode EVENT ambigu atau tidak sesuai. Hubungi PIC; barang tidak ditambahkan.":"Barang tidak tersedia di rak EVENT.");}
   const item=exact[0];setRows(exact);
   if(auto){const old=cart.find(i=>key(i)===key(item));if((old?.count??0)>=item.qty)throw Error("Stok tidak cukup; cek keranjang.");
    setCart(prev=>{const existing=prev.find(i=>key(i)===key(item));const count=(existing?.count??0)+1;return count>item.qty||count>9999?prev:existing?prev.map(i=>key(i)===key(item)?{...item,count}:i):[...prev,{...item,count:1}];});
    setChecked(false);setBill(undefined);setQuery("");setScanNotice(item.sku+" · "+item.qc+" · +1 pcs masuk keranjang");
   }
  });
 }
 useEffect(()=>{if(!blocked&&!panel&&!bill&&step===0&&desk?.shift)scan.current?.focus();},[blocked,panel,bill,step,desk?.shift]);
 function add(item:Item,delta:number){if(blocked||!desk?.active||!desk.shift)return;const old=cart.find(i=>key(i)===key(item)),n=(old?.count??0)+delta;if(n<0||n>item.qty||n>9999)return;setCart(old?cart.map(x=>key(x)===key(item)?{...x,count:n}:x).filter(x=>x.count>0):[...cart,{...item,count:n}]);setChecked(false);setBill(undefined);}
 async function prepare(){if(blocked||!cart.length||!desk?.active||!desk.shift||!Number.isSafeInteger(total)||total<=0||!Number.isSafeInteger(paid)||paid<total||(method==="Debit"&&!edc))return;
  const request=crypto.randomUUID();remember(request);setUncertain(request);try{const r=await call("prepare",{request,lines:lines(cart),total,paid,method,...(method==="Debit"?{edc}:{})});accept(r);setMsg("Siap menerima pembayaran. Periksa bukti sebelum mengonfirmasi.");}
  catch(e){const st=await call("status",{request});if(st.unknown){clearRemember();}else accept(st);throw e;}
 }
 async function payment(){if(!attempt||(!checked&&!localPaid&&attempt.state==="prepared"))return;remember(attempt.request);localStorage.setItem(storage+":paid",attempt.request);if(localStorage.getItem(storage+":paid")!==attempt.request)throw Error("Jurnal pembayaran tidak tersedia. Hubungi PIC.");setLocalPaid(true);setChecked(false);setUncertain(attempt.request);const r=await call("commit_payment",{request:attempt.request,confirmed:true});accept(r);if(!r.receipt)setMsg("Pembayaran telah dikonfirmasi, struk belum terbit. Jangan tagih ulang. Cek status atau coba catat request yang sama.");else await refresh();}
 const moneyInput=(text:string,fn:(s:string)=>void)=>{const n=wholeRupiahInput(text);fn(n===null?text:n);};
 const validCash=!!paidText&&wholeRupiahInput(paidText)!==null&&paid>=total;
 const receipt=bill&&<Paper r={bill} style={printStyle} name={receiptName(bill)}/>;
 const shown=preview&&<Paper r={preview} style={printStyle} name={receiptName(preview)} copy/>;
 const test:Receipt={receipt_no:"CONTOH-0001",event_name:desk?.name||"EVENT",request:"test",cashier:name,time:new Date().toISOString(),items:[],total:0,payments:[{kind:"Tunai",amount:0}],change:0};
 const testPaper=<Paper r={test} style={printStyle} name={name} test/>;
 const inReview=step===2&&cart.length>0;
 useEffect(()=>{if(desk&&!attempt&&!uncertain)try{if(["Lainnya","Shift","Riwayat","Struk","Laporan penjualan","Persetujuan"].includes(panel))sessionStorage.setItem(storage+":panel",panel);else sessionStorage.removeItem(storage+":panel");}catch{}},[desk,panel,attempt,uncertain,storage]);
 function newSale(){setBill(undefined);setPanel("");setStep(0);setPaid("");setMethod("Tunai");setEdc("");setScanNotice("");setMsg("");window.scrollTo(0,0);requestAnimationFrame(()=>scan.current?.focus());}
 function navigate(n:number){if(blocked||n===2&&!cart.length)return;setCamera(false);setStep(n);setPanel(n===2?"Tinjau pesanan":"");window.scrollTo(0,0);}
 const history=(desk?.receipts??[]).filter(r=>!historyQuery.trim()||[r.receipt_no,r.request].some(v=>v.toLowerCase().includes(historyQuery.trim().toLowerCase())));
 return <main className="hp-pos hp-event" data-step={step} data-tools={!!panel||!!bill}>
 <header><div><h1>Kasir Store</h1><small>EVENT MODE · {desk?.name||"Clearance"}</small><p className="mt-1 text-sm break-words">Kasir: <b>{name}</b> · {desk?.shift?"Shift aktif":"Belum buka shift"}</p></div>
 <button className="screenMode light" type="button" aria-pressed={full} onClick={toggle}>{full?"Keluar layar penuh":"Layar penuh"}</button>
 {panel!=="Struk transaksi"&&!bill&&<button className="more" aria-expanded={!!panel} disabled={blocked} onClick={()=>openPanel(panel?"":"Lainnya")}>{panel?"← Ke kasir":"Lainnya ⋯"}</button>}</header>
 {!desk?.active&&<p className="banner">Penjualan baru EVENT terkunci. Selesaikan pembayaran atau shift yang masih terbuka.</p>}
 {msg&&<p role="status" className="banner">{msg}</p>}
 {uncertain&&!attempt&&<div className="banner"><b>Status request belum pasti. Jangan terima pembayaran baru.</b><button disabled={busy} onClick={()=>void run(async()=>accept(await call("status",{request:uncertain})))}>Cek status</button></div>}
 {attempt&&<section className="banner"><b>{(attempt.state==="paid_pending"||localPaid)?"Sudah dikonfirmasi · cek status struk":"Siap terima pembayaran"}</b><p>{attempt.draft.method} {attempt.draft.edc||""} · Tagihan {money(attempt.draft.total)} · Diterima {money(attempt.draft.paid)}</p>{attempt.state==="prepared"&&!localPaid&&<label><input type="checkbox" checked={checked} onChange={e=>setChecked(e.target.checked)} disabled={busy}/> Sudah periksa pembayaran berhasil sebesar {money(attempt.draft.paid)}.</label>}{(attempt.state==="paid_pending"||localPaid)&&<p>Jangan tagih ulang. Hanya lanjutkan request yang sama.</p>}<button className="pay" disabled={busy||(attempt.state==="prepared"&&!checked&&!localPaid)} onClick={()=>void run(payment)}>{(attempt.state==="paid_pending"||localPaid)?"Coba catat request yang sama":"Selesaikan transaksi"}</button><button className="light" disabled={busy} onClick={()=>void run(async()=>accept(await call("status",{request:attempt.request})))}>Cek status</button><p>Jika belum dibayar dan batal, minta Owner/Admin membatalkan reservasi melalui Harga Event.</p></section>}
 {bill&&<section className="desk receiptSuccessDesk"><div className="receiptSuccessHead" role="status"><h2>Transaksi berhasil</h2><b>{bill.receipt_no}</b><strong>{money(bill.total)} · {bill.payments.map(v=>v.kind).join(", ")}</strong></div><div className="receiptSuccessActions"><button onClick={()=>window.print()}>Cetak struk</button><button className="light" onClick={newSale}>Transaksi baru</button></div><div className="paperPreview">{receipt}</div>{createPortal(<div className="posPrint">{receipt}</div>,document.body)}</section>}
 {!bill&&!attempt&&!uncertain&&panel==="Lainnya"&&<section className="desk tools"><h2>Lainnya</h2>{[["Shift",desk?.shift?"Shift aktif · Rekonsiliasi":"Modal awal dan tutup shift"],["Riwayat","Cari transaksi Event dan cetak ulang"],...(desk?.boss?[["Laporan penjualan","Omzet dan rekonsiliasi Event"],["Persetujuan","Periksa pengajuan Void dan pembayaran tertunda"]]:[]),["Struk","Pratinjau dan cetak tes"]].map(([title,hint])=><button key={title} disabled={busy} onClick={()=>openPanel(title)}><span><b>{title}</b><small>{hint}</small></span><span aria-hidden="true">›</span></button>)}<button className="nativePrinterSettings" data-native-printer-settings="true" type="button" disabled={busy}><span><b>Pengaturan Printer</b><small>Pilih Bluetooth · Cetak tes 58 mm</small></span><span aria-hidden="true">›</span></button></section>}
 {!bill&&!attempt&&!uncertain&&panel&&panel!=="Lainnya"&&panel!=="Struk transaksi"&&<section className="desk"><div className="row"><h2>{panel}</h2><button className="light" disabled={busy} onClick={()=>{if(panel==="Tinjau pesanan"){setPanel("");setStep(1);}else openPanel("Lainnya");}}>{panel==="Tinjau pesanan"?"Kembali edit":"← Lainnya"}</button></div>
 {panel==="Tinjau pesanan"&&<><div className="paperPreview"><div className="thermal58">{printStyle.logo&&<Mark bits={printStyle.bits}/>}<b>{printStyle.header}</b><b>{desk?.name}</b><b>TINJAU PESANAN / BELUM DIBAYAR</b><hr/>{cart.map(i=><section key={key(i)}><b>{i.product}</b>{[i.color,i.size,i.sku,i.qc].filter(Boolean).join(" / ")}<div>{i.count} × {money(i.price)} <b>{money(i.count*i.price)}</b></div></section>)}<hr/><div className="grand">TOTAL <span>{money(total)}</span></div><small>Harga khusus EVENT · tanpa promo tambahan</small></div></div><button className="continuePay" disabled={blocked||!cart.length} onClick={()=>{setPanel("");setStep(2);window.scrollTo(0,0);}}>Lanjut ke pembayaran</button></>}
 {panel==="Shift"&&<><div className="my-3 rounded-xl bg-emerald-50 p-3"><p className="font-bold">{desk?.shift?"● Shift aktif":"Belum buka shift"}</p>{desk?.summary&&<><div className="row">Modal awal <b>{money(desk.summary.opening)}</b></div><div className="row">Kas seharusnya <b>{money(desk.summary.expected)}</b></div><div className="row">Omzet <b>{money(desk.summary.net)}</b></div></>}</div>
 <button className="light" disabled={busy} onClick={()=>void run(refresh)}>Muat ulang</button>
 {!desk?.shift?<form className="eventShiftForm" onSubmit={e=>{e.preventDefault();if(!openCash||wholeRupiahInput(openCash)===null||!desk?.active)return;void run(async()=>{await call("open",{request:crypto.randomUUID(),cash:Number(wholeRupiahInput(openCash))});await refresh();setOpenCash("");setPanel("");setStep(0);setMsg("Shift berhasil dibuka.");});}}><label>Modal awal <input value={openCash} inputMode="numeric" onChange={e=>moneyInput(e.target.value,setOpenCash)} required/></label><button disabled={blocked||!desk?.active||!openCash||wholeRupiahInput(openCash)===null}>Buka shift</button></form>:<>
 <p>Nominal non-tunai dicatat staf. Cocokkan dengan laporan bank, merchant dan EDC.</p>{Object.entries(desk.summary?.methods??{}).map(([k,v])=><div className="row" key={k}>{k}<b>{money(v)}</b></div>)}
 <form className="eventShiftForm" onSubmit={e=>{e.preventDefault();if(!shiftChecked||!desk.summary||!countCash||wholeRupiahInput(countCash)===null||cart.length)return;void run(async()=>{await call("close",{request:crypto.randomUUID(),summary:desk.summary,counted:Number(wholeRupiahInput(countCash)),confirmed:true});await refresh();setShiftChecked(false);setCountCash("");setMsg("Shift berhasil ditutup.");});}}>
 <label><input type="checkbox" checked={shiftChecked} onChange={e=>setShiftChecked(e.target.checked)}/> Saya sudah mencocokkan tiap metode dengan kas, merchant dan EDC</label><label>Kas terhitung <input value={countCash} inputMode="numeric" onChange={e=>{moneyInput(e.target.value,setCountCash);setShiftChecked(false);}} required/></label>
 {countCash&&wholeRupiahInput(countCash)!==null&&<p>Selisih {money(Number(wholeRupiahInput(countCash))-(desk.summary?.expected??0))}</p>}
 <button disabled={blocked||!!cart.length||!shiftChecked||!desk.summary||!countCash||wholeRupiahInput(countCash)===null}>Tutup shift</button></form></>}</>}
 {panel==="Riwayat"&&<><p>Cari nomor struk Event. Hanya transaksi akun ini.</p><form onSubmit={e=>{e.preventDefault();setPreview(undefined);void run(refresh);}}><input aria-label="Nomor struk atau ID lama" placeholder="POS-EVENT-YYYYMMDD-0001" value={historyQuery} onChange={e=>setHistoryQuery(e.target.value)} maxLength={64}/><button disabled={busy}>Cari</button></form>
 {!history.length&&<p>Belum ada hasil.</p>}{history.map(r=>{const inspecting=preview?.request===r.request,selected=voidTarget===r.request,voided=r.void_status==="Selesai";return <article className={"historyCardGroup"+(voided?" isVoided":"")+(inspecting||selected?" isSelected":"")} key={r.request}><div className={"correctionHistoryCard historyCardStatic"+(voided?" isVoided":"")}><span className="correctionHistoryHead"><b>{r.receipt_no}</b><b>{money(r.total)}</b></span><small>{new Date(r.time).toLocaleString("id-ID",{timeZone:"Asia/Jakarta"})} WIB · {r.payments.map(x=>x.kind).join(", ")}</small><span className={"correctionBadge "+(voided?"voided":r.void_status?"pending":"neutral")}>{voided?"Dibatalkan · Void selesai":r.void_status?"Void · "+r.void_status:"Selesai"}</span><div className="historyCardActions"><button className="light" disabled={blocked||!!cart.length} onClick={()=>{setVoidTarget("");setPreview(inspecting?undefined:r);}}>{inspecting?"Tutup struk":"Lihat struk"}</button>{desk?.shift&&!r.void_status&&<button disabled={blocked} onClick={()=>{setPreview(undefined);setVoidTarget(selected?"":r.request);setReason("");}}>{selected?"Tutup koreksi":"Ajukan Void"}</button>}</div></div>
 {inspecting&&<div className="historyInlinePreview"><div className="paperPreview">{shown}</div><button onClick={()=>window.print()}>Cetak ulang</button>{createPortal(<div className="posPrint">{shown}</div>,document.body)}</div>}
 {selected&&<fieldset className="correctionRequestForm" disabled={blocked}><legend>Ajukan Void · perlu Owner/Admin lain</legend><div className="correctionRequestTarget"><b>Struk terpilih: {r.receipt_no}</b><strong>{money(r.total)} · {r.payments.map(x=>x.kind).join(", ")}</strong></div><label>Alasan Void <input value={reason} onChange={e=>setReason(e.target.value)} maxLength={160}/></label><button disabled={reason.trim().length<4||blocked} onClick={()=>void run(async()=>{await call("ask",{request:crypto.randomUUID(),target:r.request,reason:reason.trim()});setVoidTarget("");await refresh();setMsg("Berhasil diajukan ke Owner/Admin.");})}>Ajukan</button></fieldset>}</article>})}</>}
 {panel==="Struk"&&<><p>Format struk STORE 58 mm. Gunakan pengaturan printer di Lainnya.</p><div className="paperPreview">{testPaper}</div>{createPortal(<div className="posPrint">{testPaper}</div>,document.body)}<button onClick={()=>window.print()}>Cetak tes · SIMULASI</button></>}
 {["Laporan penjualan","Persetujuan"].includes(panel)&&desk?.boss&&<><p>Gunakan halaman operasional khusus Event, bukan laporan atau persetujuan Reguler.</p><a className="eventAdminLink" href="/pos-promos/">Buka Manajemen Promo → Harga Event ›</a></>}
 </section>}
 {!bill&&!attempt&&!uncertain&&!panel&&<>
 {!desk?.shift&&<div className="banner">Buka shift di Lainnya → Shift. <button className="light" disabled={busy||!desk?.active} onClick={()=>openPanel("Shift")}>Buka shift</button></div>}
 <nav className="steps">{["Produk","Keranjang","Bayar"].map((v,i)=><button key={v} aria-pressed={step===i} disabled={busy||i===2&&!cart.length} onClick={()=>navigate(i)}>{v}</button>)}</nav>
 <div className="panels"><section><div className="row scanHeading"><h2>Scan label EVENT</h2><button type="button" className="light cameraTrigger" aria-haspopup="dialog" disabled={blocked||!desk?.active||!desk.shift} onClick={()=>{setStep(0);setCamera(true);}}>Scan kamera</button></div>
 {camera&&<CameraScanner onClose={()=>{setCamera(false);requestAnimationFrame(()=>scan.current?.focus());}} onScan={v=>{setCamera(false);search(v,true);}}/>}
 <form onSubmit={e=>{e.preventDefault();search(query);}}><input ref={scan} autoFocus aria-label="Barcode EVENT" placeholder="Barcode EVENT · EV-…" enterKeyHint="search" value={query} maxLength={40} disabled={blocked||!desk?.active||!desk?.shift} onKeyDown={e=>{if(e.key==="Enter"&&!e.nativeEvent.isComposing){e.preventDefault();if(!e.repeat)search(query,true);}}} onChange={e=>{serial.current++;setQuery(e.target.value);setRows([]);setScanNotice("");}}/><button disabled={blocked||!desk?.shift||!query.trim()}>Cari</button><button type="button" className="light resetSearch" disabled={blocked} onClick={()=>{serial.current++;setQuery("");setRows([]);setScanNotice("");scan.current?.focus();}}>Reset</button></form>
 {scanNotice&&<p role="status" className="rounded-lg bg-teal-50 p-2 font-semibold text-teal-900">{scanNotice}</p>}
 <p>Scan / Enter barcode EVENT: otomatis tambah 1 pcs jika cocok. Klik Cari untuk lihat saja. Periksa SKU dan QC fisik.</p>
 {!rows.length&&<div className="empty">Scan barcode EVENT untuk mulai.</div>}
 {rows.map(i=><article className="match" key={key(i)}><SearchPhoto key={JSON.stringify(photos[i.variant]||null)} photo={photos[i.variant]} label={i.sku+" · "+i.color}/><div><b>{i.product}</b><p>{[i.color,i.size,i.sku].filter(Boolean).join(" · ")}</p><small><strong>{i.qc}</strong> · {i.rack} · {Math.max(0,i.qty-(cart.find(x=>key(x)===key(i))?.count??0))} pcs tersedia untuk ditambah</small></div><div><b>{money(i.price)}</b><button disabled={blocked||(cart.find(x=>key(x)===key(i))?.count??0)>=i.qty} onClick={()=>add(i,1)}>+ Keranjang</button></div></article>)}
 </section><div className="rail"><div className="billTop"><div><small>Total tagihan</small><b>{money(total)}</b></div><button disabled={blocked||!cart.length} onClick={()=>navigate(2)}>Tinjau pesanan</button></div>
 <section className="cartPanel"><h2>Keranjang <small>{cart.reduce((n,x)=>n+x.count,0)} pcs</small></h2>{!cart.length&&<p>Belum ada barang.</p>}{cart.map(i=><article className="cartSku" key={key(i)}><div><b>{i.product}</b><p>{i.sku} · {i.color} {i.size} · {i.qc}</p><small>{i.rack}</small><p>{i.count} × {money(i.price)}</p></div><div><b>{money(i.count*i.price)}</b><button disabled={blocked} onClick={()=>add(i,-1)}>−</button> {i.count} <button disabled={blocked||i.count>=i.qty} onClick={()=>add(i,1)}>+</button><button className="remove" disabled={blocked} onClick={()=>add(i,-i.count)}>Hapus</button></div></article>)}
 <button className="light" disabled={blocked||!cart.length} onClick={()=>{if(confirm("Kosongkan keranjang sebelum menerima pembayaran?")){setCart([]);setStep(0);}}}>Batalkan keranjang</button></section>
 {inReview&&<section id="paymentPanel"><h2>Tinjau pesanan</h2>{cart.map(i=><p key={key(i)}>{i.sku} · {i.qc} · {i.count} × {money(i.price)}</p>)}<div className="amountDue"><span>Total tagihan</span><strong>{money(total)}</strong></div>
 <fieldset disabled={blocked}><legend>Pembayaran</legend><div className="row methods">{methods.map(v=><button key={v} type="button" className="eventChoice" aria-pressed={method===v} onClick={()=>{setMethod(v);setEdc("");setPaid("");}}>{v}</button>)}</div>
 {method==="Debit"&&<fieldset className="mt-2"><legend>Pilih mesin EDC</legend><div className="row" role="group" aria-label="Mesin EDC Debit">{["BCA","BNI"].map(v=><button key={v} type="button" className="eventChoice" aria-pressed={edc===v} onClick={()=>setEdc(v)}>EDC {v}</button>)}</div></fieldset>}
 {method==="Tunai"&&<><label>Uang diterima<RupiahInput className="cash" autoComplete="off" placeholder="Nominal tunai" value={paidText} onValue={setPaid}/></label><div className="quickCash">{[total,...cashOptions(total)].map((n,i)=><button key={n} type="button" className="light" onClick={()=>setPaid(String(n))}>{i===0?"Uang Pas":money(n)}</button>)}</div>
 {wholeRupiahInput(paidText)===null?<p role="alert">Gunakan rupiah bulat tanpa desimal.</p>:!paidText?<p>Masukkan nominal tunai.</p>:<div className="change" data-short={paid<total} role="status"><span>{paid<total?"Kurang bayar":paid===total?"Bayar pas":"Kembalian"}</span><strong>{money(Math.abs(paid-total))}</strong></div>}</>}
 {method!=="Tunai"&&<p>{method==="Transfer"?"Periksa dana masuk di rekening toko, bukan screenshot pelanggan.":method==="QRIS"?"Periksa status berhasil di aplikasi merchant.":"Periksa nominal dan status berhasil di terminal EDC."} POS hanya mencatat konfirmasi staf.</p>}
 <p>Jangan terima dana sebelum sistem menyatakan siap.</p><button className="pay" disabled={busy||!desk?.active||!desk.shift||method==="Debit"&&!edc||method==="Tunai"&&!validCash} onClick={()=>void run(prepare)}>Siap terima pembayaran</button></fieldset>
 </section>}</div></div><footer className="dock"><b>{money(total)}</b><button disabled={busy||step===1&&!cart.length} onClick={()=>navigate((step+1)%3)}>{["Keranjang","Tinjau pesanan","Scan lagi"][step]}</button></footer></>}
 </main>;
}
