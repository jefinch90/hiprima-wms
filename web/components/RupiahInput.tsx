"use client";
import {useState,type ComponentPropsWithoutRef} from "react";
import {displayWholeRupiah,isWholeRupiah,wholeRupiahInput} from "@/utils/rupiah";
type Props=Omit<ComponentPropsWithoutRef<"input">,"value"|"onChange"|"type"|"inputMode"> & {value:string;onValue:(value:string)=>void};
export default function RupiahInput({value,onValue,...props}:Props){
 const [focused,setFocused]=useState(false);
 const invalid=value!==""&&!isWholeRupiah(value);
 return <input {...props} type="text" inputMode="numeric" aria-invalid={invalid||props["aria-invalid"]}
   value={focused?value:displayWholeRupiah(value)}
   onFocus={e=>{setFocused(true);props.onFocus?.(e);}}
   onBlur={e=>{setFocused(false);props.onBlur?.(e);}}
   onChange={e=>{const raw=e.target.value;onValue(wholeRupiahInput(raw)??raw);}}/>;
}
