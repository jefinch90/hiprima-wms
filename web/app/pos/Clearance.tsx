"use client";
import {useEffect,useMemo,useRef,useState} from "react";
import {createPortal} from "react-dom";
import {createClient} from "@/utils/supabase/client";

type Item={variant:string;location:string;barcode:string;sku:string;product:string;color:string;size:string;qc:string;rack:string;qty:number;price:number;master:number};
type Tender={kind:string;amount:number;ref?:string};
type Bill={items:Item[];total:number;payments:Tender[];request:string;time:string;change:number};
type Summary={shift:string;opening:number;net:number;expected:number;methods:Record<string,number>;actor:string;counted:number};
type Desk={boss:boolean;active:boolean;name:string;shift:string;holds:string[];summary:Summary;receipts:Bill[];pending:{sale:string;reason:string;amount:number;methods:Tender[]}[]};
type Report={omzet:number;target:number;shifts:Summary[];stock:{sku:string;rack:string;qc:string;qty:number}[]};
const money=(n:number)=>"Rp"+n.toLocaleString("id-ID");
const key=(i:Item)=>i.variant+":"+i.location;
const methods=["Tunai","QRIS","Debit","Kredit","Transfer"];
const lines=(items:Item[])=>items.map(({variant,location,barcode,qc,qty,price})=>({variant,location,barcode,qc,qty,price,label:true}));
async function excel(report:Report){
 const Excel=await import("exceljs"),book=new Excel.Workbook();
 const sh=book.addWorksheet("Shift");sh.addRow(["Kasir","Shift","Bersih","Modal","Ekspektasi","Hitung",...methods]);
 for(const s of report.shifts)sh.addRow([s.actor,s.shift,s.net,s.opening,s.expected,s.counted,...methods.map(k=>s.methods[k]??0)]);
 sh.addRow(["Omzet",report.omzet,"Target",report.target]);
 const stock=book.addWorksheet("Sisa");stock.addRow(["SKU","QC","Rak","Qty"]);
 for(const s of report.stock)stock.addRow([s.sku,s.qc,s.rack,s.qty]);
 const a=document.createElement("a");a.href=URL.createObjectURL(new Blob([await book.xlsx.writeBuffer() as ArrayBuffer]));a.download="Clearance.xlsx";a.click();setTimeout(()=>URL.revokeObjectURL(a.href),6000);
}
export default function Clearance({id,store,identity,toggle,full}:{id:string;store:string;identity:string;toggle:()=>void;full:boolean}){
 const db=useMemo(()=>createClient(),[]),storage="ce:"+identity+":"+id;
 const [desk,set]=useState<Desk>(),[step,go]=useState(0),[rows,results]=useState<Item[]>([]),[cart,edit]=useState<Item[]>([]),[q,query]=useState("");
 const [busy,lock]=useState(false),mutex=useRef(false),[msg,say]=useState(""),[pending,wait]=useState("");
 const [target,hold]=useState(""),[review,check]=useState(false),[bill,show]=useState<Bill>(),[report,stats]=useState<Report>();
 const form=useRef<HTMLFormElement>(null),scan=useRef<HTMLInputElement>(null);
 const total=cart.reduce((n,x)=>n+x.qty*x.price,0);
 async function call(op:string,extra:object={}){
  const {data}=await db.auth.getUser();
  if(data.user?.id+":"+store!==identity)throw Error("Sesi berubah. Muat ulang.");
  const {error,data:value}=await db.rpc("wms_clearance",{op,p:{id,store,shift:desk?.shift,...extra}});
  if(error||!value){
   if(error&&["P0001","P0002","23505","23514","22P02"].includes(error.code)&&error.message!=="request"){
    if(op!=="status"&&"request" in extra){localStorage.removeItem(storage);wait("")}
    throw Error("Ditolak. Periksa stok, jadwal, shift dan bukti. Jika dana masuk, hubungi PIC. Jangan tagih ulang.");
   }
   throw Error("Status belum pasti. Periksa bersama PIC sebelum melanjutkan.");
  }
  return value;
 }
 async function run(job:()=>Promise<void>){
  if(mutex.current)return;mutex.current=true;lock(true);say("");
  try{await job()}catch(e){say(e instanceof Error?e.message:"Cek bersama PIC.")}finally{mutex.current=false;lock(false)}
 }
 async function reload(){set(await call("desk"))}
 useEffect(()=>{void run(async()=>{wait(localStorage.getItem(storage)||"");await reload()})},[storage]);
 function reset(){edit([]);results([]);query("");check(false);hold("");form.current?.reset();go(0)}
 async function post(op:string,args:object){
  if(op!=="status"&&localStorage.getItem(storage))throw Error("Cek status dahulu.");
  const request=op==="status"?pending:crypto.randomUUID();
  localStorage.setItem(storage,request);wait(request);
  const r=await call(op,{...args,request});
  if(r.unknown)throw Error("Belum pasti. Jangan bayar lagi. Hubungi PIC dengan ID "+request);
  localStorage.removeItem(storage);wait("");stats(undefined);
  if(r.payments)show(r);
  if(["hold","checkout","cancel","status","close"].includes(op))reset();
  say("Tercatat · "+request+(r.difference!=null?" · Selisih "+money(r.difference):""));await reload()
 }
 const send=(op:string,args:object={})=>void run(()=>post(op,args));
 function change(x:Item,d:number){
  const prev=cart.find(i=>key(x)===key(i)),qty=(prev?.qty??0)+d;
  if(target||qty<0||qty>9999||(!prev&&cart.length>=100))return;
  edit(prev?cart.map(i=>key(x)===key(i)?{...i,qty}:i).filter(i=>i.qty):[...cart,{...x,qty}]);check(false);show(undefined);form.current?.reset();
 }
 function next(i:number){
  if(i!==2){go(i);return}
  if(!cart.length)return;
  void run(async()=>{const r=await call("quote",{lines:lines(cart)});if(r.total!==total)throw Error("Harga berubah.");check(true);go(2);setTimeout(()=>form.current?.scrollIntoView({block:"nearest"}),50)})
 }
 const disabled=busy||!!pending;
 const paper=bill&&<div className="paperPreview"><b>HI.PRIMA · SIMULASI CLEARANCE</b><p>{bill.request} · {bill.time}</p>{bill.items.map(i=><p key={key(i)}>{i.sku} {i.qc} · {i.rack} · {i.qty} × {money(i.price)}</p>)}<b>Total {money(bill.total)}</b>{bill.payments.map(t=><p key={t.kind}>{t.kind} {money(t.amount)}</p>)}Kembali {money(bill.change)}<p>Bukan bukti pembayaran riil</p></div>;
 return <main className="hp-pos" data-step={step} data-tools="false">
 <header><div><h1>Kasir Store</h1><small>Clearance · {desk?.name} · Simulasi</small></div><button className="screenMode light" onClick={toggle}>{full?"Keluar layar penuh":"Layar penuh"}</button></header>
 {msg&&<p role="status">{msg}</p>}{pending&&<button disabled={busy} onClick={()=>send("status")}>Cek status · {pending}</button>}
 <nav className="steps">{["Produk","Keranjang","Bayar"].map((v,i)=><button key={v} disabled={disabled} aria-pressed={step===i} onClick={()=>next(i)}>{v}</button>)}</nav>
 <div className="panels"><section>
 <h2>Scan barcode · cek label QC dan rak</h2>
 {!desk?.active&&<p>Penjualan event terkunci.</p>}
 <form onSubmit={e=>{e.preventDefault();results([]);void run(async()=>{const r=await call("search",{q});results(r);if(!r.length)say("Tidak tersedia. Periksa label bersama PIC.");scan.current?.select()})}}>
 <input ref={scan} aria-label="Barcode" placeholder="Barcode" value={q} onChange={e=>{results([]);query(e.target.value)}} disabled={disabled||!desk?.shift||!!target||!desk.active}/><button disabled={disabled||!q||!desk?.shift}>Cari</button><button type="button" className="light" onClick={()=>{results([]);query("");scan.current?.focus()}}>Reset</button></form>
 {rows.map(i=><article className="match" key={key(i)}><span>◇</span><div><b>{i.sku} · {i.color} {i.size}</b><p>{i.qc} · Rak {i.rack} · {i.qty} pcs</p></div><div>{money(i.price)}<button disabled={disabled||!!target||(cart.find(x=>key(x)===key(i))?.qty??0)>=i.qty} onClick={()=>{change(i,1);scan.current?.select()}}>Label cocok · {i.qc}</button></div></article>)}
 <details open={!desk?.shift}><summary>Shift · Hold · Riwayat · Persetujuan</summary>
 <fieldset disabled={disabled}>
 <button onClick={()=>void run(reload)}>Segarkan</button>
 {desk&&!desk.shift?<form onSubmit={e=>{e.preventDefault();send("open",{cash:Number(new FormData(e.currentTarget).get("cash"))})}}><input required name="cash" placeholder="Modal awal" inputMode="numeric" pattern="[0-9]+"/><button disabled={!desk.active}>Buka shift</button></form>:desk&&<>
 <p>Omzet {money(desk.summary.net)} · Kas {money(desk.summary.expected)}</p>
 {Object.entries(desk.summary.methods).map(([k,v])=><p key={k}>{k} {money(v)}</p>)}
 <form onSubmit={e=>{e.preventDefault();if(confirm("Kas dan semua metode sudah dicocokkan?"))send("close",{summary:desk.summary,counted:Number(new FormData(e.currentTarget).get("cash")),confirmed:true})}}><input name="cash" placeholder="Kas terhitung" required pattern="[0-9]+"/><button disabled={!!cart.length}>Tutup shift</button></form></>}
 {desk?.holds.map(t=><div key={t}><button disabled={!!cart.length} onClick={()=>void run(async()=>{const r=await call("resume",{target:t});edit(r.items);hold(t);show(undefined);go(1)})}>Lanjut hold {t.slice(0,8)}</button><button onClick={()=>send("cancel",{target:t})} disabled={!!cart.length}>Batalkan hold</button></div>)}
 {desk?.receipts.map(r=><div key={r.request}><button onClick={()=>{show(r);go(2)}}>Struk {r.request.slice(0,8)} · {money(r.total)}</button>{desk.shift&&<button onClick={()=>{const reason=prompt("Alasan koreksi sebelum tutup shift");if(reason)send("ask",{target:r.request,reason})}}>Ajukan batal</button>}</div>)}
 {desk?.pending.map(x=><p key={x.sale}>{x.sale} · {x.reason} · {money(x.amount)} {desk.boss&&<button onClick={()=>{const refs:Record<string,string>={};for(const k of x.methods)if(k.kind!=="Tunai"){const v=prompt("Referensi pembalikan "+k.kind);if(!v)return;refs[k.kind]=v}if(confirm("Barang utuh di rak asal dan pembalikan seluruh dana terverifikasi?"))send("void",{target:x.sale,confirmed:true,refs})}}>Setujui pembatalan</button>}</p>)}
 {desk?.boss&&<><button onClick={()=>void run(async()=>stats(await call("report")))}>Laporan terkini</button>{report&&<><p>{money(report.omzet)} / {money(report.target)}</p><button onClick={()=>void run(()=>excel(report))}>Unduh XLSX</button></>}</>}
 </fieldset></details></section>
 <div className="rail"><div className="billTop"><div>Total tagihan<b>{money(total)}</b></div><button disabled={disabled||!cart.length} onClick={()=>next(2)}>Tinjau pesanan</button></div>
 <section className="cartPanel"><h2>Keranjang</h2>
 {cart.map(i=><article key={key(i)}><div>{i.sku} · {i.qc} · {i.rack}<p>{i.qty} × {money(i.price)}</p></div><div><button disabled={disabled||!!target} onClick={()=>change(i,-1)}>−</button> {i.qty} <button disabled={disabled||!!target||(rows.find(x=>key(x)===key(i))?.qty??0)<=i.qty} onClick={()=>change(i,1)}>+</button></div></article>)}
 <button disabled={disabled||!cart.length||!!target} onClick={()=>send("hold",{lines:lines(cart)})}>Hold</button><button className="light" disabled={disabled||!cart.length} onClick={()=>send("cancel",{target:target||null,lines:lines(cart)})}>Batal sebelum bayar</button></section>
 <section>{paper&&<>{paper}{createPortal(<div className="posPrint">{paper}</div>,document.body)}<button onClick={()=>window.print()}>Cetak ulang</button><button onClick={()=>show(undefined)}>Tutup struk</button></>}
 {review&&!bill&&<><h2>Tinjau pesanan</h2>{cart.map(i=><p key={key(i)}>{i.sku} · {i.qc} · {i.rack} · {i.qty} × {money(i.price)}</p>)}<b>{money(total)}</b>
 <form ref={form} style={{display:"block"}} autoComplete="off" onSubmit={e=>{e.preventDefault();const f=new FormData(e.currentTarget);const payments=methods.filter(k=>f.get(k)).map(kind=>({kind,amount:Number(f.get(kind)),...(kind==="Tunai"?{}:{ref:f.get(kind+"Ref")})}));send("checkout",{target:target||null,lines:lines(cart),total,name:f.get("buyer"),phone:f.get("phone"),payments,confirmed:true})}}>
 <fieldset disabled={disabled}><input name="buyer" placeholder="Nama uji" required/><input name="phone" placeholder="WhatsApp uji" required inputMode="tel"/>
 {methods.map(k=><label key={k}>{k}<input name={k} inputMode="numeric" pattern="[0-9]+" placeholder="Rp"/>{k!=="Tunai"&&<input name={k+"Ref"} placeholder="ID bukti simulasi"/>}</label>)}
 <label><input type="checkbox" required/> Nominal dan bukti simulasi sudah diperiksa</label><button className="pay">Selesaikan transaksi</button></fieldset></form></>}
 </section></div></div><footer className="dock"><b>{money(total)}</b><button disabled={disabled} onClick={()=>next((step+1)%3)}>{["Keranjang","Tinjau pesanan","Scan lagi"][step]}</button></footer></main>
}
