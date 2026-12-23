"use client";
import {useActionCenter,ActionBadge} from "@/components/ActionCenterData";
import {Boxes,Maximize2,Minimize2,MoreHorizontal,Smile} from "lucide-react";
import {ActionLabel,PosIcon,type PosIconName} from "./ActionLabel";
type Header={mode:"Reguler"|"Event";context:string;terminalLabel?:string;name:string;shift:boolean;full:boolean;toggle:()=>void;panel:string;showMore:boolean;moreDisabled:boolean;onMore:()=>void;onStock?:()=>void};
export function CashierHeader({mode,context,terminalLabel,name,shift,full,toggle,panel,showMore,moreDisabled,onMore,onStock}:Header){
 const {items}=useActionCenter();const count=mode==="Reguler"?items.filter(x=>x.module==="Kasir Store").length:items.filter(x=>x.kind==="event-payment").length;
 return <header className="cashierHeader"><div className="cashierIdentity"><div className="cashierTitle"><small>POS {mode}{terminalLabel&&" · "+terminalLabel}<span className="cashierWarehouseLabel"> · {context}</span></small><h1>Kasir Store</h1></div>
  <p className="cashierMeta"><b>{name}</b><span className="shiftBadge" data-open={shift}>{shift?"Shift aktif":"Belum buka shift"}</span></p></div><div className="cashierActions">
  {onStock&&<button type="button" onClick={onStock} className="light cashierTool" title="Cek stok tanpa mengubah keranjang"><Boxes size={17} aria-hidden="true"/> Cek stok</button>}
  <button className="screenMode light cashierTool" type="button" aria-pressed={full} onClick={toggle}>{full?<Minimize2 size={16} aria-hidden="true"/>:<Maximize2 size={16} aria-hidden="true"/>}{full?"Keluar layar penuh":"Layar penuh"}</button>
  {showMore&&<button className="more" aria-expanded={!!panel} disabled={moreDisabled} onClick={onMore}>{panel?<ActionLabel icon="back">Ke kasir</ActionLabel>:<>Lainnya <MoreHorizontal size={17} aria-hidden="true"/><ActionBadge count={count}/></>}</button>}
  </div></header>;
}
export function CashierSteps({step,go,disabled}:{step:number;go:(n:number)=>void;disabled:(n:number)=>boolean}){
 return <nav className="steps" aria-label="Tahapan kasir">{["Produk","Keranjang","Bayar"].map((label,n)=><button key={label} aria-pressed={step===n} disabled={disabled(n)} onClick={()=>go(n)}><ActionLabel icon={n===0?"scan":n===1?"cart":"wallet"}>{label}</ActionLabel></button>)}</nav>;
}
export function WelcomeReminder(){
 return <div className="welcomeReminder"><span className="welcomeIcon"><Smile size={25} strokeWidth={1.8} aria-hidden="true" focusable="false"/></span><div><b>Make Every Customer Feel Welcome</b><p>Senyum · Sapa · Perkenalkan diri · Tanyakan nama pelanggan</p></div></div>;
}
const toolIcons:Record<string,PosIconName>={"Shift":"shift","Riwayat":"history","Laporan penjualan":"report","Persetujuan":"approval","Pembatalan tertunda":"cancel","Struk":"receipt","Pengaturan Printer":"print"};
export function CashierTool({title,hint}:{title:string;hint:string}){
 const {items}=useActionCenter();const count=items.filter(x=>title==="Persetujuan"?x.kind==="correction":title==="Pembatalan tertunda"?x.kind==="cancel":false).length;
 return <><span className="posToolEntry"><span className="posToolIcon"><PosIcon name={toolIcons[title]||"list"} size={21}/></span><span><b>{title}</b><small>{hint}</small></span></span><span className="inline-flex gap-2 items-center"><ActionBadge count={count}/><span aria-hidden="true">›</span></span></>;
}
