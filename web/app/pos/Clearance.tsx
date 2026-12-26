"use client";
import {sameSkuCode,skuSearchKey} from "@/utils/sku-search";

import {useEffect,useMemo,useRef,useState} from "react";
import {createPortal} from "react-dom";
import {createClient} from "@/utils/supabase/client";
import CameraScanner from "./CameraScanner";
import {autoAddSingleEventQc} from "./event-auto-add";
import {Camera,ScanLine,ShoppingBag} from "lucide-react";
import {CashierHeader,CashierSteps,WelcomeReminder,CashierTool} from "./CashierChrome";
import {ActionLabel,paymentIcon} from "./ActionLabel";
import QuickStockView from "../quick-stock/QuickStockView";
import {wholeRupiahInput} from "@/utils/rupiah";
import {SearchPhoto,photoColorKey,photoPath,type Photo,type PhotoRow} from "./ProductPhoto";
import {Mark,type Style} from "./Operations";
import RupiahInput from "@/components/RupiahInput";
import {WmsSearchField,WmsActionIcon} from "@/components/wms/SearchControls";

type Item={variant:string;location:string;barcode:string;sku:string;product:string;color:string;size:string;qc:string;rack:string;qty:number;price:number;master:number;blocked?:boolean};
type Line=Item&{count:number};
type Receipt={receipt_no:string;event_name:string;cashier:string;actor?:string;request:string;time:string;items:Item[];total:number;payments:{kind:string;amount:number}[];change:number;void_status?:string};
type Attempt={request:string;state:"prepared"|"paid_pending"|"posted"|"cancelled";draft:{total:number;paid:number;method:string;edc?:string;lines:{variant:string;location:string;qty:number;price:number;qc:string;barcode:string}[]};result?:Receipt;error_code?:string};
type Summary={shift:string;opening:number;net:number;expected:number;methods:Record<string,number>};
type Desk={active:boolean;boss:boolean;shift:string|null;name:string;phase:string;cashier:string;summary:Summary|null;receipts:Receipt[];attempt?:Attempt;open_shifts?:number;shift_limit?:number};
const money=(n:number)=>"Rp"+Number(n).toLocaleString("id-ID");
const methods=["Tunai","QRIS","Debit","Kredit","Transfer"];
const key=(i:Item)=>i.variant+":"+i.location;
function stockText(qty:number,inCart:number){
 if(qty===0)return inCart?"Stok habis · periksa keranjang":"Stok habis";
 if(inCart>qty)return "Stok kurang · "+qty+" pcs tersedia";
 if(inCart===qty)return inCart+" pcs di keranjang · tidak bisa tambah";
 return (inCart?inCart+" pcs di keranjang · ":"")+"Bisa tambah "+(qty-inCart)+" pcs";
}
function lines(items:Line[]){return items.map(({variant,location,barcode,qc,count,price})=>({variant,location,barcode,qc,qty:count,price,label:true}));}
const fallbackStyle:Style={logo:true,header:"Hi.PRIMA",footer:"Clean lines. Timeless style. Thank you for choosing Hi.PRIMA."};
const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const cashOptions=(due:number)=>[...new Set([10000,50000,100000].map(n=>(Math.floor(due/n)+1)*n))].filter(n=>Number.isSafeInteger(n)&&n>due).slice(0,3);
function Paper({r,style,name,copy=false,test=false}:{r:Receipt;style:Style;name:string;copy?:boolean;test?:boolean}){
 return <div className="thermal58">
 {style.logo&&<Mark bits={style.bits}/>}<b>{style.header}</b><b>{r.event_name}</b><b>{test?"SIMULASI / BUKAN BUKTI BAYAR":copy?"SALINAN · PENJUALAN EVENT":"STRUK PENJUALAN"}</b>{test&&<b>CONTOH CETAK · 58 mm</b>}<hr/>
 No. struk <b>{r.receipt_no}</b><div>Tanggal <span>{new Date(r.time).toLocaleDateString("id-ID",{timeZone:"Asia/Jakarta"})}</span></div><div>Jam <span>{new Date(r.time).toLocaleTimeString("id-ID",{timeZone:"Asia/Jakarta",hourCycle:"h23"})} WIB</span></div>
 <div>Kasir <span>{name}</span></div><hr/>{r.items.map(i=><section key={key(i)}><b>{i.product}</b>{[i.color,i.size,i.sku,i.qc?.toUpperCase()==="DEFECT"?"IMPF":i.qc?.toUpperCase()==="NORMAL"?"":i.qc].filter(Boolean).join(" / ")}<div>{i.qty} × {money(i.price)} <b>{money(i.qty*i.price)}</b></div></section>)}<hr/>
 <div className="grand">TOTAL <span>{money(r.total)}</span></div>{r.payments.map(x=><div key={x.kind}>Metode pembayaran <span>{x.kind}</span></div>)}<div>Diterima <span>{money(r.payments.reduce((n,x)=>n+x.amount,0))}</span></div><div className="grand">KEMBALIAN <span>{money(r.change)}</span></div>{r.payments.some(x=>x.kind!=="Tunai")&&<small>Dicatat staf · bukan bukti settlement</small>}{r.void_status==="Selesai"&&<b>VOID · DIBATALKAN</b>}<hr/><b>{style.footer}</b></div>
}
export default function Clearance({id,store,identity,cashierName,style,toggle,full}:{id:string;store:string;identity:string;cashierName?:string|null;style?:Style;toggle:()=>void;full:boolean}){
 const db=useMemo(()=>createClient(),[]),storage="ce-r3:"+identity+":"+id;
 const [desk,setDesk]=useState<Desk>(),[cart,setCart]=useState<Line[]>([]),[rows,setRows]=useState<Item[]>([]),[query,setQuery]=useState(""),[searchError,setSearchError]=useState("");
 const [quickStock,setQuickStock]=useState(false),[removed,setRemoved]=useState<Line|null>(null);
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
 const slotsFull=desk?.open_shifts!==undefined&&desk.open_shifts>=(desk.shift_limit??2)&&!desk.shift;
 async function call(op:string,more:object={}){
  const u=await db.auth.getUser();if(u.data.user?.id+":"+store!==identity)throw Error("Sesi berubah. Muat ulang.");
  const p={id,store,shift:desk?.shift,...more};
  const r=op==="original"?await db.rpc("wms_clearance_original_v1",{p}):op==="manual_search"?await db.rpc("wms_clearance_manual_search_v1",{p}):op==="price_review"?await db.rpc("wms_clearance_reprice_v1",{op:"cart",p}):await db.rpc("wms_clearance_v3",{op,p});
  if(r.error||!r.data)throw Error(r.error?.message||"Status belum pasti. Jangan terima pembayaran ulang.");return r.data;
 }
 function remember(req:string){try{localStorage.setItem(storage,req);if(localStorage.getItem(storage)!==req)throw Error()}catch{throw Error("Penyimpanan transaksi tidak tersedia. Jangan terima pembayaran.")}}
 function clearRemember(){try{localStorage.removeItem(storage);localStorage.removeItem(storage+":paid")}catch{/* server remains authoritative */}setUncertain("");setLocalPaid(false);}
 function showReceipt(r:Receipt){setRemoved(null);setPanel("Struk transaksi");setBill(r);setCart([]);setRows([]);setQuery("");setChecked(false);setAttempt(undefined);setStep(2);clearRemember();}
 function accept(r:{attempt?:Attempt;receipt?:Receipt;unknown?:boolean}){
  if(r.receipt){showReceipt(r.receipt);return;}
  if(r.attempt){if(r.attempt.state==="cancelled"){setAttempt(undefined);if(localStorage.getItem(storage+":paid")===r.attempt.request){setUncertain(r.attempt.request);setMsg("Transaksi dibatalkan, tetapi pembayaran telah dikonfirmasi di perangkat. Hubungi PIC untuk memeriksa dana. Jangan tagih ulang.");return;}clearRemember();setMsg("Permintaan belum dibayar dibatalkan supervisor.");return;}setAttempt(r.attempt);remember(r.attempt.request);setLocalPaid(r.attempt.state==="paid_pending"||localStorage.getItem(storage+":paid")===r.attempt.request);setUncertain("");setStep(2);return;}
  if(r.unknown)setMsg("Transaksi belum tercatat. Periksa status sebelum memulai transaksi baru.");
 }
 async function refresh(){const d=await call("desk") as Desk;setDesk(d);if(d.attempt)accept({attempt:d.attempt});return d;}
 async function run(job:()=>Promise<unknown>){if(gate.current)return;gate.current=true;setBusy(true);setMsg("");try{await job()}catch(e){setMsg(e instanceof Error?e.message:"Periksa status bersama PIC.")}finally{setBusy(false);gate.current=false;}}
 useEffect(()=>{void run(async()=>{const saved=localStorage.getItem(storage);if(saved)setUncertain(saved);const d=await refresh();if(!saved&&!d.attempt){try{const last=sessionStorage.getItem(storage+":panel")??"";if(["Lainnya","Shift","Riwayat","Struk","Proses koreksi"].includes(last)||d.boss&&["Laporan penjualan","Persetujuan","Pembatalan tertunda"].includes(last))setPanel(last);}catch{}}if(saved&&!d.attempt){const r=await call("status",{request:saved});if(r.unknown){setMsg("Request belum tercatat. Hubungi PIC; pastikan tidak ada pembayaran.");}else accept(r);}});},[storage]);
 function search(raw:string,auto=false,fromCamera=false){
  if(!raw.trim()||blocked||gate.current||!desk?.active||!desk.shift||panel||step!==0&&auto)return;
  const q=skuSearchKey(raw).toUpperCase(),token=++serial.current;setRows([]);setQuery(raw);setScanNotice("");setSearchError("");
  void run(async()=>{try{if(!/^EV-[A-F0-9]{18}$/.test(q)){
   const result=await call(fromCamera?"original":"manual_search",{q:raw.trim()}) as {status:string;rows:Item[]};
   if(token!==serial.current)return;
   if(result.status!=="match"&&result.status!=="partial")throw Error(result.status==="ambiguous"?"Barcode cocok ke beberapa SKU. Minta PIC cek label.":result.status==="too_many"?"Hasil terlalu banyak. Tambahkan kode, nama, atau warna produk.":result.status==="too_short"?"Ketik minimal 2 karakter kode atau nama produk.":result.status==="unknown"?(fromCamera?"Barcode atau SKU tidak ditemukan.":"Produk Event tidak ditemukan. Coba kode atau nama lain."):"SKU tidak terdaftar di Event.");
   // Exact code from scanner/Enter can add one unit only when precisely one QC exists.
   // Cari button and partial matches remain manual; zero-stock alternate QC never disappears.
   const addition=auto?autoAddSingleEventQc(result.status,result.rows,cart):undefined;
   if(addition){
     setCart(prev=>autoAddSingleEventQc(result.status,result.rows,prev)?.next??prev);
     setRows([]);setQuery("");setChecked(false);setBill(undefined);
     setScanNotice(addition.item.sku+" · "+addition.item.qc+" · +1 pcs masuk keranjang");
     return;
   }
   setRows(result.rows);setScanNotice(result.status==="partial"?"Pencarian manual · pilih varian dan kondisi sesuai tag fisik.":result.rows.length>1?"Pilih kondisi Normal / Defect sesuai tag fisik.":"Baca kondisi di tag fisik sebelum memilih.");
   return;
  }
   const items=await call("search",{q}) as Item[];if(token!==serial.current)return;
   const exact=items.filter(i=>sameSkuCode(i.barcode,q)&&["NORMAL","DEFECT"].includes(i.qc)&&Number.isSafeInteger(i.qty)&&i.qty>0&&Number.isSafeInteger(i.price)&&i.price>0);
   if(exact.length!==1||items.length!==1){setRows([]);throw Error(items.length?"Barcode EVENT ambigu atau tidak sesuai. Hubungi PIC; barang tidak ditambahkan.":"Barang tidak tersedia di rak EVENT.");}
   const item=exact[0];setRows(exact);
   if(auto){const old=cart.find(i=>key(i)===key(item));if((old?.count??0)>=item.qty)throw Error("Stok tidak cukup; cek keranjang.");
    setCart(prev=>{const existing=prev.find(i=>key(i)===key(item));const count=(existing?.count??0)+1;return count>item.qty||count>9999?prev:existing?prev.map(i=>key(i)===key(item)?{...item,count}:i):[...prev,{...item,count:1}];});
    setChecked(false);setBill(undefined);setQuery("");setScanNotice(item.sku+" · "+item.qc+" · +1 pcs masuk keranjang");
   }
  }catch(e){if(token===serial.current)setSearchError(e instanceof Error?e.message:"Pencarian belum berhasil. Coba lagi.");}});
 }
 useEffect(()=>{if(!blocked&&!panel&&!bill&&step===0&&desk?.shift)scan.current?.focus();},[blocked,panel,bill,step,desk?.shift]);
 function add(item:Item,delta:number){if(blocked||!desk?.active||!desk.shift)return;const old=cart.find(i=>key(i)===key(item)),n=(old?.count??0)+delta;if(n<0||n>item.qty||n>9999)return;setCart(old?cart.map(x=>key(x)===key(item)?{...x,count:n}:x).filter(x=>x.count>0):[...cart,{...item,count:n}]);setChecked(false);setBill(undefined);}
 async function reviewPrices(){
  const changes=await call("price_review",{lines:lines(cart)}) as {variant:string;location:string;qc:string;previous:number;current:number}[];
  if(!changes.length)return false;
  let details:string[]=[];
  const next=cart.map(i=>{const c=changes.find(x=>x.variant===i.variant&&x.location===i.location&&x.qc===i.qc);
   if(!c)return i;details.push(i.sku+" · "+i.qc+": "+money(c.previous)+" → "+money(c.current));return {...i,price:c.current};});
  setCart(next);setPaid("");setChecked(false);setBill(undefined);
  setMsg("Harga Event berubah. "+details.join("; ")+". Cocokkan tag lalu tinjau kembali sebelum menerima pembayaran.");
  return true;
 }
 async function prepare(){if(blocked||!cart.length||!desk?.active||!desk.shift||!Number.isSafeInteger(total)||total<=0||!Number.isSafeInteger(paid)||paid<total||(method==="Debit"&&!edc))return;
  if(await reviewPrices())return;
  const request=crypto.randomUUID();remember(request);setUncertain(request);try{const r=await call("prepare",{request,lines:lines(cart),total,paid,method,...(method==="Debit"?{edc}:{})});accept(r);setMsg("Siap menerima pembayaran. Periksa bukti sebelum mengonfirmasi.");}
  catch(e){const st=await call("status",{request});if(st.unknown){clearRemember();if(await reviewPrices())return;}else accept(st);throw e;}
 }
 async function payment(){if(!attempt||(!checked&&!localPaid&&attempt.state==="prepared"))return;remember(attempt.request);localStorage.setItem(storage+":paid",attempt.request);if(localStorage.getItem(storage+":paid")!==attempt.request)throw Error("Jurnal pembayaran tidak tersedia. Hubungi PIC.");setLocalPaid(true);setChecked(false);setUncertain(attempt.request);const r=await call("commit_payment",{request:attempt.request,confirmed:true});accept(r);if(!r.receipt)setMsg("Pembayaran telah dikonfirmasi, struk belum terbit. Jangan tagih ulang. Cek status atau coba catat request yang sama.");else await refresh();}
 const moneyInput=(text:string,fn:(s:string)=>void)=>{const n=wholeRupiahInput(text);fn(n===null?text:n);};
 const validCash=!!paidText&&wholeRupiahInput(paidText)!==null&&paid>=total;
 const receipt=bill&&<Paper r={bill} style={printStyle} name={receiptName(bill)}/>;
 const shown=preview&&<Paper r={preview} style={printStyle} name={receiptName(preview)} copy/>;
 const test:Receipt={receipt_no:"CONTOH-0001",event_name:desk?.name||"EVENT",request:"test",cashier:name,time:new Date().toISOString(),items:[],total:0,payments:[{kind:"Tunai",amount:0}],change:0};
 const testPaper=<Paper r={test} style={printStyle} name={name} test/>;
 const inReview=step===2&&cart.length>0;
 useEffect(()=>{if(desk&&!attempt&&!uncertain)try{if(["Lainnya","Shift","Riwayat","Struk","Proses koreksi","Laporan penjualan","Persetujuan","Pembatalan tertunda"].includes(panel))sessionStorage.setItem(storage+":panel",panel);else sessionStorage.removeItem(storage+":panel");}catch{}},[desk,panel,attempt,uncertain,storage]);
 function newSale(){setRemoved(null);setBill(undefined);setPanel("");setStep(0);setPaid("");setMethod("Tunai");setEdc("");setScanNotice("");setSearchError("");setMsg("");window.scrollTo(0,0);requestAnimationFrame(()=>scan.current?.focus());}
 function navigate(n:number){if(blocked||n===2&&!cart.length)return;setCamera(false);setStep(n);setPanel(n===2?"Tinjau pesanan":"");window.scrollTo(0,0);}
 const history=(desk?.receipts??[]).filter(r=>!historyQuery.trim()||[r.receipt_no,r.request].some(v=>v.toLowerCase().includes(historyQuery.trim().toLowerCase())));
 if(quickStock&&!blocked&&!panel&&!bill&&step<2)return <QuickStockView eventContext onBack={()=>{setQuickStock(false);requestAnimationFrame(()=>scan.current?.focus());}}/>;
 return <main className="hp-pos hp-event hp-pos-workspace" data-step={step} data-tools={!!panel||!!bill||!!attempt||!!uncertain} data-reviewed={inReview}>
 <CashierHeader mode="Event" context={desk?.name||"Clearance"} name={name} shift={!!desk?.shift} full={full} toggle={toggle} panel={panel} showMore={panel!=="Struk transaksi"&&!bill} moreDisabled={blocked} onMore={()=>openPanel(panel?"":"Lainnya")} onStock={!blocked&&!panel&&!bill&&step<2?()=>{setCamera(false);setQuickStock(true);window.scrollTo(0,0);}:undefined}/>
 {!desk?.active&&<p className="banner">Penjualan baru EVENT terkunci. Selesaikan pembayaran atau shift yang masih terbuka.</p>}
 {msg&&<p role="status" className="banner">{msg}</p>}
 {uncertain&&!attempt&&<div className="banner"><b>Status request belum pasti. Jangan terima pembayaran baru.</b><button disabled={busy} onClick={()=>void run(async()=>accept(await call("status",{request:uncertain})))}><ActionLabel icon="refresh">Cek status</ActionLabel></button></div>}
 {attempt&&<section className="banner"><b>{(attempt.state==="paid_pending"||localPaid)?"Sudah dikonfirmasi · cek status struk":"Siap terima pembayaran"}</b><p>{attempt.draft.method} {attempt.draft.edc||""} · Tagihan {money(attempt.draft.total)} · Diterima {money(attempt.draft.paid)}</p>{attempt.state==="prepared"&&!localPaid&&<label><input type="checkbox" checked={checked} onChange={e=>setChecked(e.target.checked)} disabled={busy}/> {attempt.draft.method==="Tunai"?"Tunai sudah diterima":attempt.draft.method==="Transfer"?"Dana sudah masuk rekening toko":"Sudah periksa pembayaran berhasil"} sebesar {money(attempt.draft.paid)}.</label>}{(attempt.state==="paid_pending"||localPaid)&&<p>Jangan tagih ulang. Hanya lanjutkan request yang sama.</p>}<button className="pay" disabled={busy||(attempt.state==="prepared"&&!checked&&!localPaid)} onClick={()=>void run(payment)}><ActionLabel icon="complete">{(attempt.state==="paid_pending"||localPaid)?"Coba catat request yang sama":"Selesaikan transaksi"}</ActionLabel></button><button className="light" disabled={busy} onClick={()=>void run(async()=>accept(await call("status",{request:attempt.request})))}><ActionLabel icon="refresh">Cek status</ActionLabel></button><p>Jika belum dibayar dan batal, hubungi PIC. Owner/Admin menyelesaikan pembatalan melalui Kelola Event → Pembatalan tertunda. Jangan buat transaksi baru sebelum status jelas.</p></section>}
 {bill&&<section className="desk receiptSuccessDesk"><div className="receiptSuccessHead" role="status"><h2>Transaksi berhasil</h2><b>{bill.receipt_no}</b><strong>{money(bill.total)} · {bill.payments.map(v=>v.kind).join(", ")}</strong></div><div className="receiptSuccessActions"><button onClick={()=>window.print()}><ActionLabel icon="print">Cetak struk</ActionLabel></button><button className="light" onClick={newSale}><ActionLabel icon="cart">Transaksi baru</ActionLabel></button></div><div className="paperPreview">{receipt}</div>{createPortal(<div className="posPrint">{receipt}</div>,document.body)}</section>}
 {!bill&&!attempt&&!uncertain&&panel==="Lainnya"&&<section className="desk tools"><h2>Lainnya</h2>{[["Shift",desk?.shift?"Shift aktif · Rekonsiliasi":"Modal awal dan tutup shift"],["Riwayat","Cari transaksi Event dan cetak ulang"],["Proses koreksi","Void yang disetujui · kasir asal"],...(desk?.boss?[["Laporan penjualan","Omzet dan rekonsiliasi Event"],["Persetujuan","Periksa pengajuan Void"],["Pembatalan tertunda","Periksa pembayaran/reservasi Event yang belum tercatat"]]:[]),["Struk","Pratinjau dan cetak tes"]].map(([title,hint])=><button key={title} disabled={busy} onClick={()=>openPanel(title)}><CashierTool title={title} hint={hint}/></button>)}<button className="nativePrinterSettings" data-native-printer-settings="true" type="button" disabled={busy}><CashierTool title="Pengaturan Printer" hint="Pilih Bluetooth · Cetak tes 58 mm"/></button></section>}
 {!bill&&!attempt&&!uncertain&&panel&&panel!=="Lainnya"&&panel!=="Struk transaksi"&&<section className="desk"><div className="row"><h2>{panel}</h2><button className="light" disabled={busy} onClick={()=>{if(panel==="Tinjau pesanan"){setPanel("");setStep(1);}else openPanel("Lainnya");}}><ActionLabel icon="back">{panel==="Tinjau pesanan"?"Kembali edit":"Lainnya"}</ActionLabel></button></div>
 {panel==="Tinjau pesanan"&&<><div className="paperPreview"><div className="thermal58">{printStyle.logo&&<Mark bits={printStyle.bits}/>}<b>{printStyle.header}</b><b>{desk?.name}</b><b>TINJAU PESANAN / BELUM DIBAYAR</b><hr/>{cart.map(i=><section key={key(i)}><b>{i.product}</b>{[i.color,i.size,i.sku,i.qc?.toUpperCase()==="DEFECT"?"IMPF":i.qc?.toUpperCase()==="NORMAL"?"":i.qc].filter(Boolean).join(" / ")}<div>{i.count} × {money(i.price)} <b>{money(i.count*i.price)}</b></div></section>)}<hr/><div className="grand">TOTAL <span>{money(total)}</span></div><small>Harga khusus EVENT · tanpa promo tambahan</small></div></div><button className="continuePay" disabled={blocked||!cart.length} onClick={()=>{setPanel("");setStep(2);window.scrollTo(0,0);}}><ActionLabel icon="wallet">Lanjut ke pembayaran</ActionLabel></button></>}
 {panel==="Shift"&&<><div className="my-3 rounded-xl bg-emerald-50 p-3"><p className="font-bold">{desk?.shift?"● Shift aktif":"Belum buka shift"}</p>{desk?.summary&&<><div className="row">Modal awal <b>{money(desk.summary.opening)}</b></div><div className="row">Kas seharusnya <b>{money(desk.summary.expected)}</b></div><div className="row">Omzet <b>{money(desk.summary.net)}</b></div></>}</div>
 <button className="light" disabled={busy} onClick={()=>void run(refresh)}><ActionLabel icon="refresh">Muat ulang</ActionLabel></button>
 {!desk?.shift&&desk?.open_shifts!==undefined&&<p className="rounded-lg bg-emerald-50 p-3">{desk.open_shifts}/{desk.shift_limit??2} POS aktif. {slotsFull?"Tunggu kasir lama menutup shift lalu muat ulang.":"Slot POS tersedia."}</p>}
 {!desk?.shift?<form className="eventShiftForm" onSubmit={e=>{e.preventDefault();if(!openCash||wholeRupiahInput(openCash)===null||!desk?.active||slotsFull)return;void run(async()=>{await call("open",{request:crypto.randomUUID(),cash:Number(wholeRupiahInput(openCash))});await refresh();setOpenCash("");setPanel("");setStep(0);setMsg("Shift berhasil dibuka.");});}}><label>Modal awal <input value={openCash} inputMode="numeric" onChange={e=>moneyInput(e.target.value,setOpenCash)} required/></label><button disabled={blocked||!desk?.active||slotsFull||!openCash||wholeRupiahInput(openCash)===null}><ActionLabel icon="open">Buka shift</ActionLabel></button></form>:<>
 <p>Nominal non-tunai dicatat staf. Cocokkan dengan laporan bank, merchant dan EDC.</p>{Object.entries(desk.summary?.methods??{}).map(([k,v])=><div className="row" key={k}>{k}<b>{money(v)}</b></div>)}
 <form className="eventShiftForm" onSubmit={e=>{e.preventDefault();if(!shiftChecked||!desk.summary||!countCash||wholeRupiahInput(countCash)===null||cart.length)return;void run(async()=>{await call("close",{request:crypto.randomUUID(),summary:desk.summary,counted:Number(wholeRupiahInput(countCash)),confirmed:true});await refresh();setShiftChecked(false);setCountCash("");setMsg("Shift berhasil ditutup.");});}}>
 <label><input type="checkbox" checked={shiftChecked} onChange={e=>setShiftChecked(e.target.checked)}/> Saya sudah mencocokkan tiap metode dengan kas, merchant dan EDC</label><label>Kas terhitung <input value={countCash} inputMode="numeric" onChange={e=>{moneyInput(e.target.value,setCountCash);setShiftChecked(false);}} required/></label>
 {countCash&&wholeRupiahInput(countCash)!==null&&<p>Selisih {money(Number(wholeRupiahInput(countCash))-(desk.summary?.expected??0))}</p>}
 <button disabled={blocked||!!cart.length||!shiftChecked||!desk.summary||!countCash||wholeRupiahInput(countCash)===null}><ActionLabel icon="close">Tutup shift</ActionLabel></button></form></>}</>}
 {panel==="Riwayat"&&<><p>Cari nomor struk Event. Hanya transaksi akun ini.</p><form onSubmit={e=>{e.preventDefault();setPreview(undefined);void run(refresh);}}><WmsSearchField aria-label="Nomor struk atau ID lama" placeholder="POS-EVENT-YYYYMMDD-0001" value={historyQuery} onChange={e=>setHistoryQuery(e.target.value)} maxLength={64} onClear={()=>{setHistoryQuery("");}} clearDisabled={busy}/><button disabled={busy}><WmsActionIcon name="search"/>Cari</button></form>
 {!history.length&&<p>Belum ada hasil.</p>}{history.map(r=>{const inspecting=preview?.request===r.request,selected=voidTarget===r.request,voided=r.void_status==="Selesai";return <article className={"historyCardGroup"+(voided?" isVoided":"")+(inspecting||selected?" isSelected":"")} key={r.request}><div className={"correctionHistoryCard historyCardStatic"+(voided?" isVoided":"")}><span className="correctionHistoryHead"><b>{r.receipt_no}</b><b>{money(r.total)}</b></span><small>{new Date(r.time).toLocaleString("id-ID",{timeZone:"Asia/Jakarta"})} WIB · {r.payments.map(x=>x.kind).join(", ")}</small><span className={"correctionBadge "+(voided?"voided":r.void_status?"pending":"neutral")}>{voided?"Dibatalkan · Void selesai":r.void_status?"Void · "+r.void_status:"Selesai"}</span><div className="historyCardActions">{r.void_status==="Disetujui"&&<a className="eventAdminLink" href={"/pos/event-void/?sale="+encodeURIComponent(r.request)} aria-disabled={blocked||!!cart.length} onClick={e=>{if(blocked||cart.length)e.preventDefault()}}>Proses koreksi →</a>}<button className="light" disabled={blocked||!!cart.length} onClick={()=>{setVoidTarget("");setPreview(inspecting?undefined:r);}}><ActionLabel icon={inspecting?"x":"view"}>{inspecting?"Tutup struk":"Lihat struk"}</ActionLabel></button>{desk?.shift&&(!r.void_status||r.void_status==="Ditolak")&&<button disabled={blocked} onClick={()=>{setPreview(undefined);setVoidTarget(selected?"":r.request);setReason("");}}><ActionLabel icon={selected?"x":"cancel"}>{selected?"Tutup koreksi":"Ajukan Void"}</ActionLabel></button>}</div></div>
 {inspecting&&<div className="historyInlinePreview"><div className="paperPreview">{shown}</div><button onClick={()=>window.print()}><ActionLabel icon="print">Cetak ulang</ActionLabel></button>{createPortal(<div className="posPrint">{shown}</div>,document.body)}</div>}
 {selected&&<fieldset className="correctionRequestForm" disabled={blocked}><legend>Ajukan Void · perlu Sales Coordinator / Owner / Admin lain</legend><div className="correctionRequestTarget"><b>Struk terpilih: {r.receipt_no}</b><strong>{money(r.total)} · {r.payments.map(x=>x.kind).join(", ")}</strong></div><label>Alasan Void <input value={reason} onChange={e=>setReason(e.target.value)} maxLength={160}/></label><button disabled={reason.trim().length<4||blocked} onClick={()=>void run(async()=>{await call("ask",{request:crypto.randomUUID(),target:r.request,reason:reason.trim()});setVoidTarget("");await refresh();setMsg("Berhasil diajukan ke Sales Coordinator / Owner / Admin.");})}><ActionLabel icon="send">Ajukan</ActionLabel></button></fieldset>}</article>})}</>}
 {panel==="Proses koreksi"&&<><p>Proses hanya setelah disetujui. Selesaikan barang dan refund sesuai nota.</p><a className="eventAdminLink" href="/pos/event-void/" aria-disabled={blocked||!!cart.length} onClick={e=>{if(blocked||cart.length)e.preventDefault()}}>Buka Persetujuan Transaksi →</a></>}{panel==="Struk"&&<><p>Format struk STORE 58 mm. Gunakan pengaturan printer di Lainnya.</p><div className="paperPreview">{testPaper}</div>{createPortal(<div className="posPrint">{testPaper}</div>,document.body)}<button onClick={()=>window.print()}><ActionLabel icon="print">Cetak tes · SIMULASI</ActionLabel></button></>}
 {["Laporan penjualan","Persetujuan","Pembatalan tertunda"].includes(panel)&&desk?.boss&&<><p>Gunakan halaman operasional khusus Event, bukan laporan atau persetujuan Reguler.</p><a className="eventAdminLink" href={panel==="Persetujuan"?"/pos/event-void/":"/kelola-event/"}><ActionLabel icon={panel==="Laporan penjualan"?"report":"approval"}>{panel==="Laporan penjualan"?"Buka laporan Event":panel==="Pembatalan tertunda"?"Buka pembatalan Event":"Persetujuan Transaksi"}</ActionLabel> ›</a></>}
 </section>}
 {!bill&&!attempt&&!uncertain&&!panel&&<>
 {!desk?.shift&&<div className="banner shiftStart"><div><b>{slotsFull?"Dua POS Event sedang digunakan":"Shift belum dibuka"}</b><p>{slotsFull?"Tunggu kasir sebelumnya menutup shift. Cek ketersediaan sebelum buka shift.":"Buka shift Event dengan modal awal aktual sebelum menerima pembayaran."}</p></div>{slotsFull?<button type="button" disabled={busy} onClick={()=>void run(refresh)}><ActionLabel icon="refresh">Cek ketersediaan POS</ActionLabel></button>:<button type="button" disabled={busy||!desk?.active} onClick={()=>openPanel("Shift")}><ActionLabel icon="open">Buka shift</ActionLabel></button>}</div>}
 <CashierSteps step={step} go={navigate} disabled={i=>busy||i===2&&!cart.length}/>
 <div className="panels"><section>{!cart.length&&<div className="eventWelcome"><WelcomeReminder/></div>}<div className="row scanHeading"><h2>Scan atau cari produk</h2><button type="button" className="light cameraTrigger" aria-haspopup="dialog" disabled={blocked||!desk?.active||!desk.shift} onClick={()=>{setStep(0);setCamera(true);}}><Camera size={17} aria-hidden="true"/> Scan kamera</button></div>
 {camera&&<CameraScanner onClose={()=>{setCamera(false);requestAnimationFrame(()=>scan.current?.focus());}} onScan={v=>{setCamera(false);search(v,true,true);}}/>}
 <form onSubmit={e=>{e.preventDefault();search(query);}}><WmsSearchField ref={scan} autoFocus aria-label="Barcode atau SKU produk" placeholder="Barcode, SKU, kode atau nama produk" enterKeyHint="search" value={query} maxLength={80} disabled={blocked||!desk?.active||!desk?.shift} onKeyDown={e=>{if(e.key==="Enter"&&!e.nativeEvent.isComposing){e.preventDefault();if(!e.repeat)search(query,true);}}} onChange={e=>{serial.current++;setQuery(e.target.value);setRows([]);setScanNotice("");setSearchError("");}} onClear={()=>{serial.current++;setQuery("");setRows([]);setScanNotice("");setSearchError("");}}/><button disabled={blocked||!desk?.shift||!query.trim()}><ActionLabel icon="search">Cari</ActionLabel></button><button type="button" className="light resetSearch" disabled={blocked} onClick={()=>{serial.current++;setQuery("");setRows([]);setScanNotice("");setSearchError("");scan.current?.focus();}}><ActionLabel icon="reset">Reset</ActionLabel></button></form>
 {searchError&&<p role="alert" className="rounded-lg bg-amber-50 p-2 text-amber-900">{searchError}</p>}{scanNotice&&<p role="status" className="rounded-lg bg-teal-50 p-2 font-semibold text-teal-900">{scanNotice}</p>}
 <p>Scan barcode asli: satu QC langsung masuk; jika dua QC, pilih sesuai tag fisik. Tombol Cari untuk pilihan manual.</p>
 {!rows.length&&<div className="empty productEmpty"><ScanLine size={32} aria-hidden="true"/><b>{searchError?"Periksa pencarian":"Siap scan produk"}</b><span>{searchError?"Coba SKU lengkap, kode produk atau nama.":"Scan barcode asli atau cari kode/nama produk."}</span></div>}
 {rows.map(i=><article className="match" key={key(i)}><SearchPhoto key={JSON.stringify(photos[i.variant]||null)} photo={photos[i.variant]} label={i.sku+" · "+i.color}/><div><b>{i.product}</b><p>{[i.color,i.size,i.sku].filter(Boolean).join(" · ")}</p><small><strong>{i.qc}</strong> · Display Event · {stockText(i.qty,cart.find(x=>key(x)===key(i))?.count??0)}</small></div><div><b>{money(i.price)}</b><button disabled={blocked||i.blocked||(cart.find(x=>key(x)===key(i))?.count??0)>=i.qty} onClick={()=>{add(i,1);setRows([]);setQuery("");setScanNotice(i.sku+" · "+i.qc+" · +1 pcs masuk keranjang");scan.current?.focus();}}><ActionLabel icon="cart">{i.blocked?"Cek ke PIC":(cart.find(x=>key(x)===key(i))?.count??0)>=i.qty?`${i.qc} · Habis`:`Tambah ${i.qc}`}</ActionLabel></button></div></article>)}
 </section><div className="rail"><div className="billTop eventBillTop"><div><small>Total tagihan</small><b>{money(total)}</b></div><button className="reviewOrder" disabled={blocked||!cart.length} onClick={()=>navigate(2)}><ActionLabel icon="review">Tinjau pesanan</ActionLabel></button></div>
 <section className="cartPanel">{removed&&<div className="banner">{removed.sku} · {removed.count} pcs dihapus <button disabled={blocked} onClick={()=>{const old=cart.find(x=>key(x)===key(removed));const count=(old?.count??0)+removed.count;if(count>removed.qty){setMsg("Stok tidak cukup untuk mengembalikan barang.");return;}add(removed,removed.count);setRemoved(null);}}><ActionLabel icon="undo">Urungkan</ActionLabel></button></div>}<h2>Keranjang <small>{cart.reduce((n,x)=>n+x.count,0)} pcs</small></h2>{!cart.length&&<div className="cartEmpty"><ShoppingBag size={28} aria-hidden="true"/><b>Keranjang masih kosong</b><p>Barang yang dipilih akan tampil di sini.</p></div>}{cart.map(i=><article className="cartSku" key={key(i)}><div><b>{i.product}</b><p>{i.sku} · {i.color} {i.size} · {i.qc}</p></div><div className="cartRack"><div><small><b>Display Event · {i.qc}</b> · {stockText(i.qty,i.count)}</small><br/>{money(i.count*i.price)} <small>· {money(i.price)}/pcs</small></div><div><div className="row"><button disabled={blocked} aria-label={"Kurangi "+i.sku} onClick={()=>add(i,-1)}>−</button>{i.count}<button disabled={blocked||i.count>=i.qty} aria-label={"Tambah "+i.sku} onClick={()=>add(i,1)}>+</button></div><button className="remove" disabled={blocked} onClick={()=>{setRemoved(i);add(i,-i.count);}}><ActionLabel icon="trash">Hapus</ActionLabel></button></div></div></article>)}
 <button className="light" disabled={blocked||!cart.length} onClick={()=>{if(confirm("Kosongkan keranjang sebelum menerima pembayaran?")){setCart([]);setRemoved(null);setStep(0);}}}><ActionLabel icon="cancel">Batalkan keranjang</ActionLabel></button><small className="eventPriceNote">Harga Event · tanpa promo tambahan</small><div className="sum eventCartSum">Total tagihan <b>{money(total)}</b></div></section>
 {inReview&&<section id="paymentPanel" data-reviewed={true}><h2>Pembayaran</h2>{cart.map(i=><p key={key(i)}>{i.sku} · {i.qc} · {i.count} × {money(i.price)}</p>)}<div className="amountDue"><span>Total tagihan</span><strong>{money(total)}</strong></div>
 <fieldset disabled={blocked}><legend>Pembayaran</legend><div className="row methods">{methods.map(v=><button key={v} type="button" className="eventChoice" aria-pressed={method===v} onClick={()=>{setMethod(v);setEdc("");setPaid("");}}><ActionLabel icon={paymentIcon(v)}>{v}</ActionLabel></button>)}</div>
 {method==="Debit"&&<fieldset className="mt-2"><legend>Pilih mesin EDC</legend><div className="row" role="group" aria-label="Mesin EDC Debit">{["BCA","BNI"].map(v=><button key={v} type="button" className="eventChoice" aria-pressed={edc===v} onClick={()=>setEdc(v)}>EDC {v}</button>)}</div></fieldset>}
 {method==="Tunai"&&<><label>Uang diterima<RupiahInput className="cash" autoComplete="off" placeholder="Nominal tunai" value={paidText} onValue={setPaid}/></label><div className="quickCash">{[total,...cashOptions(total)].map((n,i)=><button key={n} type="button" className="light" onClick={()=>setPaid(String(n))}>{i===0?"Uang Pas":money(n)}</button>)}</div>
 {wholeRupiahInput(paidText)===null?<p role="alert">Gunakan rupiah bulat tanpa desimal.</p>:!paidText?<p>Masukkan nominal tunai.</p>:<div className="change" data-short={paid<total} role="status"><span>{paid<total?"Kurang bayar":paid===total?"Bayar pas":"Kembalian"}</span><strong>{money(Math.abs(paid-total))}</strong></div>}</>}
 {method!=="Tunai"&&<p>{method==="Transfer"?"Periksa dana masuk di rekening toko, bukan screenshot pelanggan.":method==="QRIS"?"Periksa status berhasil di aplikasi merchant.":"Periksa nominal dan status berhasil di terminal EDC."} POS hanya mencatat konfirmasi staf.</p>}
 <p>Jangan terima dana sebelum sistem menyatakan siap.</p><button className="pay" disabled={busy||!desk?.active||!desk.shift||method==="Debit"&&!edc||method==="Tunai"&&!validCash} onClick={()=>void run(prepare)}><ActionLabel icon="review">Siapkan pembayaran</ActionLabel></button></fieldset>
 </section>}</div></div><footer className="dock"><div><small>{cart.reduce((n,r)=>n+r.count,0)} pcs<span className="dockTotalLabel"> · Total</span></small><b>{money(total)}</b></div><button disabled={busy||step===1&&!cart.length} onClick={()=>navigate((step+1)%3)}><ActionLabel icon={step===0?"cart":step===1?"wallet":"scan"}>{["Keranjang","Lanjut bayar","Scan lagi"][step]}</ActionLabel></button></footer></>}
 </main>;
}
