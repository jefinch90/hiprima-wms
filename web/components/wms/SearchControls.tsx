"use client";
import {forwardRef,useRef,type InputHTMLAttributes,type ForwardedRef} from "react";
import {Search,X,RotateCcw,Plus,Save,Download,Upload,Printer,Eye,Pencil,Check,Trash2,ArrowLeft,ArrowRight,RefreshCw,Filter,ClipboardCheck,FileText,Settings2,Send,Tags,Package,Truck,Camera,ScanLine} from "lucide-react";

type Props=InputHTMLAttributes<HTMLInputElement>&{onClear:()=>void;clearDisabled?:boolean;forceClear?:boolean;hideSearchIcon?:boolean};
function assign(ref:ForwardedRef<HTMLInputElement>,value:HTMLInputElement|null){if(typeof ref==="function")ref(value);else if(ref)ref.current=value;}
const isLayout=(token:string)=>/^(?:(?:sm|md|lg|xl|2xl):)?(?:min-w-|max-w-|w-|flex-|basis-|shrink-|grow|m[trblxy]?-|self-|col-span-)/.test(token);
export const WmsSearchField=forwardRef<HTMLInputElement,Props>(function WmsSearchField({onClear,clearDisabled,forceClear,hideSearchIcon,className="",disabled,readOnly,value,...props},forwarded){
 const ref=useRef<HTMLInputElement|null>(null),parts=className.split(/\s+/).filter(Boolean);
 const layout=parts.filter(isLayout);
 const desktopOnly=parts.includes("hidden")&&parts.includes("md:block");
 const inner=parts.filter(x=>!isLayout(x)&&!["hidden","md:block"].includes(x)).join(" ");
 const show=Boolean(forceClear||String(value??"").length);
 return <span className={["wms-search-field",desktopOnly?"wms-search-desktop":"",hideSearchIcon?"wms-search-no-icon":"",...layout].join(" ")}>
  {!hideSearchIcon&&<Search className="wms-search-loupe" size={17} aria-hidden="true" focusable="false"/>}
  <input {...props} className={inner} type={props.type??"text"} ref={el=>{ref.current=el;assign(forwarded,el);}} value={value} disabled={disabled} readOnly={readOnly}/>
  {show&&<button type="button" className="wms-search-clear" aria-label="Hapus pencarian" title="Hapus pencarian" disabled={disabled||readOnly||clearDisabled} onPointerDown={e=>e.preventDefault()} onClick={e=>{e.preventDefault();e.stopPropagation();onClear();requestAnimationFrame(()=>{if(ref.current?.isConnected&&!ref.current.disabled)ref.current.focus();});}}><X size={18} aria-hidden="true" focusable="false"/></button>}
 </span>;
});
const actions={search:Search,reset:RotateCcw,add:Plus,save:Save,download:Download,upload:Upload,print:Printer,view:Eye,edit:Pencil,check:Check,trash:Trash2,back:ArrowLeft,next:ArrowRight,refresh:RefreshCw,filter:Filter,approval:ClipboardCheck,report:FileText,settings:Settings2,send:Send,promo:Tags,package:Package,truck:Truck,camera:Camera,scan:ScanLine,close:X} as const;
export function WmsActionIcon({name}:{name:keyof typeof actions}){const Icon=actions[name];return <Icon className="wms-plain-action-icon" size={16} strokeWidth={1.8} aria-hidden="true" focusable="false"/>;}
