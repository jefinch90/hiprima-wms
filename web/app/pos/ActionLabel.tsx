import type {ReactNode} from "react";
import {
  ArrowLeft, ArrowRight, ArrowLeftRight, Banknote, BarChart3, Check, CheckCircle2,
  ChevronLeft, ClipboardCheck, Clock, CreditCard, Download, Eye, Flashlight, Gift,
  History, IdCard, ListChecks, LockKeyhole, LogIn, LogOut, Printer, QrCode,
  Receipt, RefreshCw, RotateCcw, Save, ScanLine, Search, Send, Settings,
  ShieldCheck, ShoppingBag, ShoppingCart, Trash2, Undo2, UserRound,
  UserRoundPlus, Users, Wallet, X, XCircle, ZoomIn, ZoomOut,
} from "lucide-react";

const icons={
  back:ArrowLeft,next:ArrowRight,transfer:ArrowLeftRight,cash:Banknote,report:BarChart3,
  check:Check,complete:CheckCircle2,previous:ChevronLeft,review:ClipboardCheck,
  shift:Clock,card:CreditCard,download:Download,view:Eye,torch:Flashlight,gift:Gift,
  history:History,edc:IdCard,list:ListChecks,lock:LockKeyhole,open:LogIn,close:LogOut,
  print:Printer,qris:QrCode,receipt:Receipt,refresh:RefreshCw,reset:RotateCcw,
  save:Save,scan:ScanLine,search:Search,send:Send,settings:Settings,approval:ShieldCheck,
  bag:ShoppingBag,cart:ShoppingCart,trash:Trash2,undo:Undo2,user:UserRound,
  addUser:UserRoundPlus,guest:Users,wallet:Wallet,x:X,cancel:XCircle,zoom:ZoomIn,unzoom:ZoomOut,
};
export type PosIconName=keyof typeof icons;
export function PosIcon({name,size=17}:{name:PosIconName;size?:number}){
  const Icon=icons[name];return <Icon size={size} strokeWidth={1.9} aria-hidden="true" focusable="false" className="posActionIcon"/>;
}
export function ActionLabel({icon,children}:{icon:PosIconName;children:ReactNode}){
  return <span className="posActionLabel"><PosIcon name={icon}/><span>{children}</span></span>;
}
export function paymentIcon(method:string):PosIconName {
  return method==="Tunai"?"cash":method==="QRIS"?"qris":method==="Debit"?"card":method==="Kredit"?"card":method==="Transfer"?"transfer":"gift";
}
