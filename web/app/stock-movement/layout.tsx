"use client";
import {useEffect,useState,type ReactNode} from "react";
import {usePathname} from "next/navigation";
import {createClient} from "@/utils/supabase/client";
import History from "./page";

export default function MovementLayout({children}:{children:ReactNode}){
 const path=usePathname().replace(/\/$/,"");
 const [role,setRole]=useState("");
 useEffect(()=>{
  const db=createClient();
  let current=true;
  const {data}=db.auth.onAuthStateChange((event)=>{
   if(event==="SIGNED_OUT"||event==="USER_UPDATED")window.location.reload();
  });
  void (async()=>{
   const {data:{user}}=await db.auth.getUser();
   if(!user){if(current)setRole("guest");return}
   const {data}=await db.from("profiles").select("is_active,role").eq("id",user.id).single();
   if(data?.is_active&&["sales_coordinator","operational_manager"].includes(data.role)){
     const grant=await db.rpc("wms_sc_my_store");
     if(current)setRole(!grant.error&&grant.data===true?"store":"read");
   }else if(current)setRole(data?.is_active?data.role:"inactive");
  })();
  return ()=>{current=false;data.subscription.unsubscribe()};
 },[]);
 if(path.endsWith("/stock-movement"))return children;
 if(!role)return <p>Memeriksa akses…</p>;
 if(role==="inactive")return <p>Akun tidak aktif.</p>;
 if(role==="read"||(role==="store"&&path.endsWith("/adjustment")))
   return <History key={path}/>;
 return children;
}
