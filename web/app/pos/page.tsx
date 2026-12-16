"use client";
import {useEffect,useMemo,useRef,useState} from "react";
import Sidebar from "@/components/Sidebar";
import {createClient} from "@/utils/supabase/client";
import "./pos.css";

type Row={variant:string;location:string;sku:string;product:string;color:string;size:string;source:string;rack:string;qty:number;price:number};
type Line=Row&{count:number};
type Access={store:string;sales:boolean;crm:boolean;loyalty:boolean;earn_step:number|null;redeem_value:number|null};
type Customer={id:string;name:string;balance:number|null};
type Order={redeem:number;earn_step:number|null;redeem_value:number|null;request:string;store:string;lines:{variant:string;location:string;qty:number;price:number}[];total:number;method:string;paid:number;confirmed:boolean;evidence:string|null;customer:string|null};
const money=(n:number)=>"Rp"+n.toLocaleString("id-ID");
const key=(r:Row)=>r.variant+":"+r.location;
const source=(r:Row)=>[r.source,r.rack].filter(Boolean).join(" · ");
const methods=["Tunai","QRIS","Kartu"];

export default function Store(){
 const db=useMemo(()=>createClient(),[]);
 const [access,setAccess]=useState<Access>(),[identity,setIdentity]=useState("");
 const [error,setError]=useState(""),[busy,setBusy]=useState(false),lock=useRef(false);
 const [query,setQuery]=useState(""),[items,setItems]=useState<Row[]>([]),[searched,setSearched]=useState(false);
 const [cart,setCart]=useState<Line[]>([]),[pending,setPending]=useState<Order|null>(null);
 const [customer,setCustomer]=useState<Customer|null>(null),[phone,setPhone]=useState(""),[name,setName]=useState("");
 const [birthday,setBirthday]=useState(""),[consent,setConsent]=useState(false),[adding,setAdding]=useState(false);
 const [method,setMethod]=useState("Tunai"),[cash,setCash]=useState(""),[proof,setProof]=useState(""),[confirmed,setConfirmed]=useState(false);
 const [receipt,setReceipt]=useState("");
 const [redemption,setRedemption]=useState(""),[optIn,setOptIn]=useState(false);
 const member=!!access?.loyalty&&customer?.balance!=null;
 const gross=cart.reduce((s,x)=>s+x.price*x.count,0);
 const redeem=member?Number(redemption):0;
 const limit=member?Math.min(customer?.balance??0,Math.floor(gross/(access?.redeem_value||Infinity))):0;
 const invalidPoints=!Number.isSafeInteger(redeem)||redeem<0||redeem>limit;
 const discount=invalidPoints?0:redeem*(access?.redeem_value??0);
 const total=gross-discount,paid=method==="Tunai"?Number(cash):total;
 const frozen=busy||!!pending;
 const storage="pos-v1:"+identity;
 useEffect(()=>{
   let live=true;
   (async()=>{
     const {data}=await db.auth.getUser();
     if(!data.user)throw Error();
     const a=await db.rpc("wms_pos_store_v1",{op:"access",p:{}});
     if(!live)return;
     if(a.error||!a.data?.store)throw Error();
     const id=data.user.id+":"+a.data.store;
     const saved=localStorage.getItem("pos-v1:"+id);
     if(saved){
       const prev=JSON.parse(saved);
       if(prev?.store!==a.data.store||!prev.request||!prev.lines?.length)throw Error();
       setPending(prev);
     }
     setIdentity(id);setAccess(a.data);
   })().catch(()=>{if(live)setError("POS terkunci. Periksa login, izin STORE dan koneksi.");});
   const {data}=db.auth.onAuthStateChange((event)=>{if(event==="SIGNED_OUT"||event==="USER_UPDATED")window.location.reload();});
   return()=>{live=false;data.subscription.unsubscribe();};
 },[db]);
 async function run(job:()=>Promise<unknown>){
   if(lock.current||!access)return;
   lock.current=true;setBusy(true);setError("");
   try{
     const auth=await db.auth.getUser();
     if(auth.data.user?.id+":"+access.store!==identity){setAccess(undefined);throw Error("Sesi berubah. Muat ulang.");}
     await job();
   }catch(e){setError(e instanceof Error?e.message:"Permintaan gagal. Periksa koneksi.");}
   finally{lock.current=false;setBusy(false);}
 }
 async function rpc(op:string,fields:object){
   const r=await db.rpc("wms_pos_store_v1",{op,p:{store:access?.store,...fields}});
   if(r.error)throw Error(op==="create"?"Profil belum tersimpan. Cari nomor dahulu.":"Tidak dapat memverifikasi respons. Periksa akses dan koneksi.");
   return r.data;
 }
 function change(r:Row,delta:number){
   if(frozen)return;
   setReceipt("");setConfirmed(false);setProof("");
   const found=cart.find(x=>key(x)===key(r));
   if(found&&found.price!==r.price){setError("Harga berubah. Hapus baris lama dahulu.");return;}
   const count=(found?.count??0)+delta;
   if(count>Math.min(r.qty,9999)||(!found&&cart.length>=100)){setError("Batas jumlah tercapai.");return;}
   setCart(found?cart.map(x=>key(x)===key(r)?{...x,count}:x).filter(x=>x.count>0):[...cart,{...r,count}]);
 }
 function clearRewards(){
   setRedemption("");setOptIn(false);setConfirmed(false);setProof("");
 }
 function join(){
   if(!customer||!optIn||!access?.loyalty||frozen)return;
   void run(async()=>{
     const r=await rpc("join",{customer:customer.id,opt_in:true});
     if(r?.id!==customer.id||!Number.isSafeInteger(r.balance))throw Error("Cek ulang keanggotaan.");
     setCustomer({...customer,balance:r.balance});clearRewards();
   });
 }
 function profile(op:"find"|"create"){
   void run(async()=>{
     const r=await rpc(op,{phone,...(op==="create"?{name,birthday,consent}:{})});
     if(!r?.id)throw Error("Nomor belum terdaftar.");
     clearRewards();setCustomer(r);setAdding(false);setConsent(false);setBirthday("");setName("");setPhone("");
   });
 }
 function checkout(){
   if(!access?.sales||!navigator.locks||(!pending&&invalidPoints))return;
   void run(()=>navigator.locks.request(storage,async()=>{
     const prior=localStorage.getItem(storage);
     if(prior!==(pending?JSON.stringify(pending):null))throw Error("Request berubah. Muat ulang.");
     const order=pending??{redeem,earn_step:access.earn_step,redeem_value:access.redeem_value,store:access.store,request:crypto.randomUUID(),total,paid,method,confirmed,
       customer:customer?.id??null,evidence:method==="Tunai"?null:proof.trim(),
       lines:cart.map(x=>({variant:x.variant,location:x.location,price:x.price,qty:x.count}))};
     localStorage.setItem(storage,JSON.stringify(order));setPending(order);
     const r=await rpc("checkout",order);
     if(r?.request!==order.request||r.total!==order.total||r.spent!==(order.redeem??0)||r.change!==order.paid-order.total||
       r.lines?.length!==order.lines.length||!r.lines.every((x:{movement:string})=>x.movement))throw Error("Bukti belum terverifikasi.");
     localStorage.removeItem(storage);setPending(null);setCart([]);setCash("");setProof("");setConfirmed(false);clearRewards();setCustomer(null);setItems([]);setSearched(false);
     setReceipt("Transaksi "+r.request+" · "+money(r.total)+" · Kembali "+money(r.change)+(r.balance!=null?" · Poin +"+r.earned+" / −"+r.spent+" · Saldo "+r.balance:""));
   }));
 }
 if(!access)return <div className="flex"><Sidebar/><main className="p-6" role="status">{error||"Memeriksa akses STORE…"}</main></div>;
 return <div className="flex min-h-screen"><Sidebar/><main className="hp-pos">
 <header><div><small>HI.PRIMA / GUDANG OFFLINE STORE</small><h1>Kasir Store</h1></div><strong>{access.sales?"STORE":"Pilot · Penjualan terkunci"}</strong></header>
 {!access.sales&&<p className="banner">Hanya peninjauan. Stok tidak dipesan, pembayaran dan penjualan belum aktif.</p>}
 {pending&&<p role="alert">Permintaan tertunda · {money(pending.total)}. Jangan buat ulang. Periksa bersama admin sebelum mencoba kembali.</p>}
 {error&&<p role="alert">{error}</p>}{receipt&&<p role="status">{receipt}</p>}
 <div className="panels"><section>
 <h2>Cari produk</h2>
 <form onSubmit={e=>{e.preventDefault();if(!query.trim()||frozen)return;void run(async()=>{
   setItems([]);setSearched(false);const rows=await rpc("search",{q:query.trim()});setItems(rows);setSearched(true);
 })}}><input autoFocus aria-label="SKU atau barcode" placeholder="Scan barcode, SKU atau nama produk" value={query} maxLength={80} disabled={frozen} onChange={e=>{setQuery(e.target.value);setSearched(false);setItems([]);}}/><button disabled={frozen||!query.trim()}>Cari</button></form>
 <p>Stok NORMAL · Pilih rak Display atau Stockroom sesuai sumber fisik.</p>
 {!items.length&&<div className="empty">{searched?"Tidak ada varian siap jual. Cek SKU, stok dan harga.":"Scan lalu tekan Enter untuk melihat varian dan rak."}</div>}
 {items.map(r=><article key={key(r)}><div><b>{r.product}</b><p>{r.sku} · {r.color} / {r.size}</p><small>{source(r)} · {r.qty} pcs</small></div><div><b>{money(r.price)}</b><button disabled={frozen} onClick={()=>change(r,1)}>+ Keranjang</button></div></article>)}
 </section><div className="rail"><section>
 <h2>Keranjang <small>{cart.reduce((n,r)=>n+r.count,0)} pcs</small></h2>
 {!cart.length&&<p>Belum ada barang.</p>}
 {cart.map(r=><article key={key(r)}><div><b>{r.sku}</b><p>{source(r)}</p>{money(r.price*r.count)}</div><div className="row"><button disabled={frozen} onClick={()=>change(r,-1)}>−</button>{r.count}<button disabled={frozen} onClick={()=>change(r,1)}>+</button></div></article>)}
 <div className="sum">Total <b>{money(pending?.total??total)}</b></div>
 </section><section>
 <h2>Pelanggan <small>{customer?.name??"Tamu"}</small></h2>
 <div className="row"><input aria-label="Nomor HP" type="tel" placeholder="08… atau +62…" disabled={!access.crm||frozen} value={phone} onChange={e=>{setPhone(e.target.value);setCustomer(null);clearRewards();setConsent(false);}}/><button disabled={!access.crm||frozen||!phone} onClick={()=>profile("find")}>Cari</button></div>
 <button className="light" disabled={frozen} onClick={()=>setAdding(!adding)}>{adding?"Tutup":"+ Pelanggan baru"}</button>
 {customer&&<button disabled={frozen} onClick={()=>{setCustomer(null);clearRewards();}}>Lepas</button>}
 {adding&&<fieldset disabled={!access.crm||frozen}><label>Nama<input value={name} maxLength={80} onChange={e=>setName(e.target.value)}/></label><label>Ulang tahun opsional · MM-DD<input placeholder="04-23" value={birthday} maxLength={5} onChange={e=>setBirthday(e.target.value)}/></label>
 <label><input type="checkbox" checked={consent} onChange={e=>setConsent(e.target.checked)}/> Setuju menerima WhatsApp</label>
 <button disabled={!phone||!name.trim()} onClick={()=>profile("create")}>Simpan dan pilih</button></fieldset>}
 <p>{!access.crm&&"CRM terkunci. "}Tamu diperbolehkan.</p>
 </section><section aria-label="Loyalty">
 <h2>Loyalty <small>{member?customer?.balance+" poin":access.loyalty?"Keanggotaan":"Belum aktif"}</small></h2>
 {!access.loyalty?<p>Perolehan dan penukaran poin terkunci.</p>:!customer?<p>Pilih pelanggan untuk melihat saldo.</p>:!member?
 <><label><input type="checkbox" disabled={frozen} checked={optIn} onChange={e=>setOptIn(e.target.checked)}/> Pelanggan setuju menjadi anggota loyalty</label>
 <button disabled={!optIn||frozen} onClick={join}>Daftar anggota</button></>:
 <><label>Tukar poin · Maks. {limit}<input type="number" min={0} max={limit} disabled={frozen||!access.sales} value={redemption} onChange={e=>{setRedemption(e.target.value);setConfirmed(false);setProof("");}}/></label>
 {invalidPoints?<p role="alert">Jumlah poin tidak valid.</p>:<p>Potongan {money(discount)} · Estimasi +{Math.floor(total/(access.earn_step||Infinity))} poin setelah transaksi berhasil.</p>}</>}
 </section>
 <section><h2>Pembayaran</h2><div className="row">{methods.map(x=><button key={x} disabled={frozen} aria-pressed={method===x} onClick={()=>{setMethod(x);setConfirmed(false);setProof("");}}>{x}</button>)}</div>
 {method==="Tunai"?<><input aria-label="Tunai diterima" type="number" min="0" placeholder="Nominal tunai" value={cash} disabled={frozen} onChange={e=>{setCash(e.target.value);setConfirmed(false);}}/><p>{paid<total?"Kurang ":"Kembali "}{money(Math.abs(paid-total))}</p>
 {access.sales&&<label><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/> Tunai sudah diterima</label>}</>:<><p>Menunggu bukti terverifikasi. Belum ada integrasi penyedia pembayaran.</p>{access.sales&&<input placeholder="Referensi bukti" value={proof} onChange={e=>setProof(e.target.value)}/>}</>}
 <button className="pay" onClick={checkout} disabled={!access.sales||busy||(!pending&&(invalidPoints||!cart.length||(method==="Tunai"?(!confirmed||paid<total||!Number.isSafeInteger(paid)):!proof.trim())))}>{!access.sales?"Penjualan belum aktif":pending?"Coba ulang request yang sama":"Selesaikan transaksi"}</button>
 </section></div></div></main></div>;
}


