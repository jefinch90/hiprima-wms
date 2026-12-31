// Supabase Edge Function candidate. Never expose service key or private archive publicly.
import { createClient } from "npm:@supabase/supabase-js@2.116.0";
import { parseAds } from "./parse.mjs";
import { parseSettlement, checkXlsx } from "./settlement.mjs";
import { loadWorkbook } from "./xlsx-loader.mjs";
import { parseTikTokIncome, parseTikTokOnhold } from "./tiktok.mjs";
const allowedOrigin="https://wms.hiprima.id";
const headers={"Access-Control-Allow-Origin":allowedOrigin,"Access-Control-Allow-Headers":"authorization, apikey, x-client-info, content-type","Access-Control-Allow-Methods":"POST, OPTIONS","Content-Type":"application/json","Cache-Control":"no-store"};
const json=(x:unknown,status=200)=>new Response(JSON.stringify(x),{status,headers});
Deno.serve(async req=>{
 if(req.method==="OPTIONS")return new Response(null,{status:204,headers});
 if(req.method!=="POST"||req.headers.get("origin")!==allowedOrigin)return json({error:"Permintaan tidak diizinkan"},403);
 const auth=req.headers.get("authorization")??"";
 if(!auth.startsWith("Bearer "))return json({error:"Login diperlukan"},401);
 const url=Deno.env.get("SUPABASE_URL"),key=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY"),anon=Deno.env.get("SUPABASE_ANON_KEY");
 if(!url||!key||!anon)return json({error:"Layanan impor belum dikonfigurasi"},503);
 const db=createClient(url,key,{auth:{persistSession:false,autoRefreshToken:false}});
 // Use the caller JWT with the existing role-gated RPC. service_role intentionally has no direct profiles SELECT.
 const caller=createClient(url,anon,{global:{headers:{Authorization:auth}},auth:{persistSession:false,autoRefreshToken:false}});
 const u=await (caller.auth as {getUser(jwt:string):Promise<{data:{user:{id:string}|null};error:unknown}>}).getUser(auth.slice(7));
 if(u.error||!u.data.user)return json({error:"Sesi tidak valid"},401);
 const a=await caller.rpc("wms_native_import_access_v1");
 if(a.error||a.data?.allowed!==true)return json({error:"Akses impor ditolak"},403);
 const len=Number(req.headers.get("content-length")??0);if(len>6*1024*1024)return json({error:"File maksimal 5 MB"},413);
 try{
  if(!req.body)return json({error:"File tidak ditemukan"},422);
  const reader=req.body.getReader();const chunks:Uint8Array[]=[];let bodySize=0;
  for(;;){const {done,value}=await reader.read();if(done)break;bodySize+=value.byteLength;if(bodySize>6*1024*1024){await reader.cancel();return json({error:"File maksimal 5 MB"},413)}chunks.push(value);}
  const body=new Uint8Array(bodySize);let at=0;for(const chunk of chunks){body.set(chunk,at);at+=chunk.byteLength}
  const form=await new Response(body,{headers:{"Content-Type":req.headers.get("content-type")??""}}).formData();const file=form.get("file");
  if(!(file instanceof File)||file.size<1||file.size>5*1024*1024||! /\.(csv|xlsx)$/i.test(file.name))return json({error:"Pilih file CSV/XLSX asli, maksimal 5 MB."},422);
  const bytes=new Uint8Array(await file.arrayBuffer());
  const isCsv=file.name.toLowerCase().endsWith(".csv");
  let parsed:any;
  if(isCsv)parsed=parseAds(new TextDecoder("utf-8",{fatal:true}).decode(bytes));
  else {
   checkXlsx(bytes,16*1024*1024,16*1024*1024);
   const workbook=await loadWorkbook(bytes);
   if(workbook.getWorksheet("Detail pesanan")||workbook.getWorksheet("Unsettled order and adjustment")){
    if(form.get("tiktokAccount")!=="tiktok - hi.prima")return json({error:"Konfirmasi akun TikTok HI.PRIMA sebelum upload laporan tanpa username toko."},422);
    parsed=workbook.getWorksheet("Detail pesanan")?parseTikTokIncome(workbook):parseTikTokOnhold(workbook);
   }else parsed=await parseSettlement(bytes,async()=>workbook);
  }
  const sha=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",bytes))).map(b=>b.toString(16).padStart(2,"0")).join("");
  const path=parsed.platform+"/"+parsed.shopId+"/"+parsed.report+"/"+sha+(isCsv?".csv":".xlsx");
  const reserved=await db.rpc("wms_native_archive_reserve_v1",{p_path:path,p_bytes:bytes.length});
  if(reserved.error||reserved.data!==true)return json({error:"Kapasitas arsip belum tersedia (maks. 100 MB). Hubungi admin; data belum diposting."},507);
  const bucket=db.storage.from("marketplace-import-private");
  const sent=await bucket.upload(path,bytes,{upsert:false,contentType:isCsv?"text/csv":"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"});
  if(sent.error){
    // Confirm existing object has identical bytes; never overwrite.
    const old=await bucket.download(path);if(old.error||!old.data)throw Error("Arsip privat gagal. Data belum diposting.");
    const oldSha=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",await old.data.arrayBuffer()))).map(b=>b.toString(16).padStart(2,"0")).join("");
    if(oldSha!==sha)throw Error("Arsip berbeda; data belum diposting.");
  }
  const posted=await db.rpc(isCsv?"wms_native_import_post_v1":parsed.platform==="tiktok"?"wms_native_tiktok_post_v1":"wms_native_settlement_post_v1",{p_actor:u.data.user.id,p_sha:sha,p_name:file.name.replace(/[\x00-\x1f]/g,"").slice(0,240),p_archive:path,p:parsed});
  if(posted.error)return json({error:"Arsip tersimpan, transaksi impor tertahan; coba lagi atau hubungi admin."},409);
  return json({...posted.data,issues:parsed.errors.slice(0,100)});
 }catch(e){return json({error:e instanceof Error?e.message:"File tidak dapat diproses"},422);}
});
