// Run against disposable PGlite only. Example:
// PGLITE_NODE_MODULE=/path/to/node_modules/@electric-sql/pglite node --test supabase/tests/tiktok-onhold-coverage-guard.test.mjs
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {createRequire} from "node:module";
import test from "node:test";
const require=createRequire(import.meta.url);
const {PGlite}=require(process.env.PGLITE_NODE_MODULE||"@electric-sql/pglite");
const migration=await readFile(new URL("../migrations/20270102023600_wms_tiktok_onhold_coverage_guard_v2.sql",import.meta.url),"utf8");
const originalHistory=(await readFile(new URL("../migrations/20270101022500_wms_native_import_autoreconcile_v1.sql",import.meta.url),"utf8")).split("CREATE OR REPLACE FUNCTION public.wms_native_settlement_post_v1")[0];
const schema="CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;\nCREATE SCHEMA auth;\nCREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('app.test_user',true),'')::uuid $$;\nCREATE SCHEMA wms_native_import_private;\nCREATE TABLE public.profiles(id uuid PRIMARY KEY,role text,is_active boolean);\nINSERT INTO public.profiles VALUES('00000000-0000-4000-8000-000000000001','owner',true),('00000000-0000-4000-8000-000000000002','finance',true),('00000000-0000-4000-8000-000000000003','viewer',true);\nCREATE FUNCTION public.wms_native_import_access_v1() RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO '' AS $$ SELECT jsonb_build_object('allowed',coalesce((SELECT role IN ('owner','admin','finance') FROM public.profiles WHERE id=auth.uid() AND is_active),false)) $$;\nCREATE TABLE wms_native_import_private.batch(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),actor uuid,account text,report text,period_type text,period_from date,period_to date,generated_at timestamptz,source_sha256 text,source_file text,archive_path text,source_count int,accepted int,duplicate_count int,exception_count int,status text,imported_at timestamptz DEFAULT clock_timestamp(),UNIQUE(account,report,source_sha256));\nCREATE TABLE wms_native_import_private.row_item(batch_id uuid REFERENCES wms_native_import_private.batch(id),row_no int,row_key text,payload jsonb,PRIMARY KEY(batch_id,row_no));\nCREATE TABLE wms_native_import_private.issue(batch_id uuid REFERENCES wms_native_import_private.batch(id),line_no int,reason text,PRIMARY KEY(batch_id,line_no));\nCREATE TABLE wms_native_import_private.tiktok_bank_row(batch_id uuid REFERENCES wms_native_import_private.batch(id),row_no int,payload jsonb,PRIMARY KEY(batch_id,row_no));\nCREATE TABLE wms_native_import_private.tiktok_pending_active(account text PRIMARY KEY,batch_id uuid REFERENCES wms_native_import_private.batch(id),captured_at timestamptz,event_hash text);\nCREATE TABLE wms_native_import_private.tiktok_release_day(account text,release_day date,batch_id uuid REFERENCES wms_native_import_private.batch(id),event_hash text,total numeric,PRIMARY KEY(account,release_day));\nCREATE TABLE wms_native_import_private.settlement_queue(batch_id uuid,line_no int,payload jsonb,status text,reason text);\nCREATE TABLE public.wms_marketplace_payout_batch_v1(id uuid,order_day date,source_generated_at timestamptz);\nCREATE TABLE public.wms_marketplace_payout_line_v1(batch_id uuid,order_ref text,paid numeric,status text,account text);\n";
const originalPost="CREATE OR REPLACE FUNCTION public.wms_native_tiktok_post_v1(p_actor uuid, p_sha text, p_name text, p_archive text, p jsonb)\n RETURNS jsonb\n LANGUAGE plpgsql\n SECURITY DEFINER\n SET search_path TO ''\nAS $function$\nDECLARE actor_role text; acct text:=p->>'account'; report0 text:=p->>'report'; lo date:=(p->>'from')::date;hi date:=(p->>'to')::date;gen timestamptz:=(p->>'generated')::timestamptz;\n n int:=(p->>'actual')::int; k int; e int; rid uuid; duplicate_rows int:=0; conflict_rows int:=0; accepted_rows int:=0; st text; full0 boolean; d0 date; prior record; dayhash text;total0 numeric;rowcount0 int;rowid int; bankerr int:=0; evt jsonb; err text; um bigint;\nBEGIN\n SELECT role::text INTO actor_role FROM public.profiles WHERE id=p_actor AND is_active;\n IF actor_role IS NULL OR actor_role NOT IN ('owner','admin','finance') THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Akses impor ditolak';END IF;\n IF acct IS DISTINCT FROM 'tiktok - hi.prima' OR report0 NOT IN ('tiktok_income','tiktok_onhold') OR lo IS NULL OR hi IS NULL OR lo>hi OR hi-lo>90 OR hi>(now() AT TIME ZONE 'Asia/Jakarta')::date OR gen IS NULL OR gen>now()+interval '5 minutes' OR p_sha !~ '^[a-f0-9]{64}$' OR p_archive IS DISTINCT FROM ('tiktok/hi.prima/'||report0||'/'||p_sha||'.xlsx') OR length(p_name) NOT BETWEEN 1 AND 240 OR jsonb_typeof(p->'rows')<>'array' OR jsonb_typeof(p->'errors')<>'array' THEN RAISE EXCEPTION 'Metadata TikTok tidak valid';END IF;\n IF report0='tiktok_onhold' AND (lo<>hi OR lo<>(gen AT TIME ZONE 'Asia/Jakarta')::date OR p->>'periodType'<>'snapshot') OR report0='tiktok_income' AND p->>'periodType'<>'release' THEN RAISE EXCEPTION 'Jenis periode TikTok tidak valid';END IF;\n k:=jsonb_array_length(p->'rows');e:=jsonb_array_length(p->'errors');IF n NOT BETWEEN 1 AND 10000 OR n<>k+e THEN RAISE EXCEPTION 'Jumlah baris tidak balance';END IF;\n IF EXISTS(SELECT 1 FROM jsonb_to_recordset(p->'errors') z(line int,reason text) WHERE line IS NULL OR line<1 OR reason IS NULL OR length(reason)>500) THEN RAISE EXCEPTION 'Pengecualian tidak valid';END IF;\n IF EXISTS(SELECT 1 FROM jsonb_to_recordset(p->'rows') z(n int,id text,kind text,order_date date,release_date date,source text,amount numeric,revenue numeric,fee numeric,adjustment numeric,subtotal numeric,refund numeric,zero_refund boolean,fees jsonb)\n WHERE z.n IS NULL OR z.n<1 OR z.id IS NULL OR z.id!~'^[0-9]{12,25}$' OR z.kind IS NULL OR length(z.kind) NOT BETWEEN 1 AND 200 OR z.order_date IS NULL OR (report0='tiktok_onhold' AND z.order_date>hi) OR z.amount IS NULL OR abs(z.amount)>1e12 OR z.revenue IS NULL OR z.fee IS NULL OR z.adjustment IS NULL OR z.amount<>z.revenue+z.fee+z.adjustment OR jsonb_typeof(z.fees)<>'object'\n OR (report0='tiktok_income' AND (z.release_date IS NULL OR z.release_date NOT BETWEEN lo AND hi OR z.source IS NULL OR z.source NOT IN ('TikTok Shop','Tokopedia') OR z.revenue<>z.subtotal+z.refund OR z.subtotal IS NULL OR z.refund IS NULL OR (z.order_date>z.release_date AND NOT(coalesce(z.zero_refund,false) AND z.amount=0 AND z.revenue=0 AND z.fee=0 AND z.adjustment=0 AND z.subtotal>0 AND z.refund= -z.subtotal)))) OR (report0='tiktok_onhold' AND z.source IS NOT NULL AND z.source NOT IN ('TikTok Shop','Tokopedia'))) THEN RAISE EXCEPTION 'Baris TikTok tidak valid di server';END IF;\n IF (SELECT count(DISTINCT (v->>'n')::int) FROM jsonb_array_elements(p->'rows') v)<>k THEN RAISE EXCEPTION 'Nomor baris berulang';END IF;\n PERFORM pg_advisory_xact_lock(hashtextextended(acct||':'||report0,0));\n SELECT id INTO rid FROM wms_native_import_private.batch WHERE account=acct AND report=report0 AND source_sha256=p_sha;\n IF rid IS NOT NULL THEN RETURN jsonb_build_object('status','duplicate','batch_id',rid,'accepted',0,'duplicates',n,'exceptions',0);END IF;\n full0:=e=0;\n IF report0='tiktok_income' THEN\n  IF jsonb_typeof(p->'bankRows')<>'array' OR jsonb_typeof(p->'bankErrors')<>'array' THEN RAISE EXCEPTION 'Riwayat penarikan tidak valid';END IF;\n  bankerr:=jsonb_array_length(p->'bankErrors');\n  IF EXISTS(SELECT 1 FROM jsonb_to_recordset(p->'bankRows') z(n int,kind text,date date,amount numeric,status text,id text) WHERE z.n IS NULL OR z.n<1 OR z.date IS NULL OR z.date NOT BETWEEN lo AND hi OR z.amount IS NULL OR abs(z.amount)>1e12 OR z.id IS NULL OR z.id !~ '^[0-9]{12,25}$' OR z.kind NOT IN ('Penyelesaian pembayaran pesanan','Bayaran')) THEN RAISE EXCEPTION 'Riwayat penarikan tidak valid';END IF;\n  full0:=full0 AND bankerr=0 AND (p->'summary'->>'expected')::numeric IS NOT NULL AND (SELECT coalesce(sum((v->>'amount')::numeric),0) FROM jsonb_array_elements(p->'rows')v)=(p->'summary'->>'expected')::numeric AND NOT EXISTS(\n   WITH a AS (SELECT (v->>'release_date')::date dy,sum((v->>'amount')::numeric) total FROM jsonb_array_elements(p->'rows')v GROUP BY 1),\n   b AS (SELECT (v->>'date')::date dy,sum((v->>'amount')::numeric) total FROM jsonb_array_elements(p->'bankRows')v WHERE v->>'kind'='Penyelesaian pembayaran pesanan' AND v->>'status'='Selesai' GROUP BY 1)\n   SELECT 1 FROM a FULL JOIN b USING(dy) WHERE coalesce(a.total,0)<>coalesce(b.total,0));\n ELSE\n  full0:=full0 AND (p->'summary'->>'expected')::int=n;\n END IF;\n INSERT INTO wms_native_import_private.batch(actor,account,report,period_type,period_from,period_to,generated_at,source_sha256,source_file,archive_path,source_count,accepted,duplicate_count,exception_count,status)\n VALUES(p_actor,acct,report0,p->>'periodType',lo,hi,gen,p_sha,p_name,p_archive,n,0,0,e,'partial') RETURNING id INTO rid;\n INSERT INTO wms_native_import_private.row_item(batch_id,row_no,row_key,payload) SELECT rid,(v->>'n')::int,v->>'n',v FROM jsonb_array_elements(p->'rows')v;\n INSERT INTO wms_native_import_private.issue(batch_id,line_no,reason) SELECT rid,line,reason FROM jsonb_to_recordset(p->'errors') z(line int,reason text);\n IF report0='tiktok_income' THEN\n  INSERT INTO wms_native_import_private.tiktok_bank_row(batch_id,row_no,payload) SELECT rid,(v->>'n')::int,v FROM jsonb_array_elements(p->'bankRows')v;\n  INSERT INTO wms_native_import_private.issue(batch_id,line_no,reason) SELECT rid,line,reason FROM jsonb_to_recordset(p->'bankErrors') z(line int,reason text) ON CONFLICT DO NOTHING;\n  IF full0 THEN\n   FOR d0 IN SELECT generate_series(lo,hi,interval '1 day')::date LOOP\n    -- Preserve multiplicity even when two genuine ledger events have identical values.\n    SELECT encode(sha256(convert_to(coalesce(jsonb_agg(payload-'n' ORDER BY (payload-'n')::text),'[]')::text,'UTF8')),'hex'),coalesce(sum((payload->>'amount')::numeric),0),count(*)::int INTO dayhash,total0,rowcount0 FROM wms_native_import_private.row_item WHERE batch_id=rid AND (payload->>'release_date')::date=d0;\n    SELECT encode(sha256(convert_to(dayhash||coalesce(jsonb_agg(payload-'n' ORDER BY (payload-'n')::text),'[]')::text,'UTF8')),'hex') INTO dayhash FROM wms_native_import_private.tiktok_bank_row WHERE batch_id=rid AND (payload->>'date')::date=d0;\n    SELECT * INTO prior FROM wms_native_import_private.tiktok_release_day WHERE account=acct AND release_day=d0;\n    IF NOT FOUND THEN INSERT INTO wms_native_import_private.tiktok_release_day VALUES(acct,d0,rid,dayhash,total0);accepted_rows:=accepted_rows+rowcount0;\n    ELSIF prior.event_hash=dayhash THEN duplicate_rows:=duplicate_rows+rowcount0;\n    ELSE conflict_rows:=conflict_rows+rowcount0;INSERT INTO wms_native_import_private.issue VALUES(rid,200000+(d0-lo),('Versi pencairan berbeda untuk '||d0||'; data lama tidak ditimpa')); END IF;\n   END LOOP;\n  ELSE\n   -- Store every structurally valid row, but don't publish a false \"complete\" release total.\n   accepted_rows:=k; INSERT INTO wms_native_import_private.issue VALUES(rid,300000,'Validasi total/hari belum lengkap. Baris valid tersimpan dan belum menjadi rekap final.');\n  END IF;\n ELSE\n  SELECT encode(sha256(convert_to(coalesce(jsonb_agg(payload-'n' ORDER BY (payload-'n')::text),'[]')::text,'UTF8')),'hex') INTO dayhash FROM wms_native_import_private.row_item WHERE batch_id=rid;\n  SELECT * INTO prior FROM wms_native_import_private.tiktok_pending_active WHERE account=acct;\n  IF full0 THEN\n   IF NOT FOUND OR gen>prior.captured_at THEN INSERT INTO wms_native_import_private.tiktok_pending_active VALUES(acct,rid,gen,dayhash) ON CONFLICT(account) DO UPDATE SET batch_id=excluded.batch_id,captured_at=excluded.captured_at,event_hash=excluded.event_hash;accepted_rows:=k;\n   ELSIF prior.event_hash=dayhash THEN duplicate_rows:=k;\n   ELSE conflict_rows:=k;INSERT INTO wms_native_import_private.issue VALUES(rid,200000,'Snapshot lebih lama / waktu sama dengan isi berbeda; snapshot aktif tidak ditimpa.'); END IF;\n  ELSE accepted_rows:=k;INSERT INTO wms_native_import_private.issue VALUES(rid,300000,'Snapshot parsial tersimpan; snapshot lengkap sebelumnya tetap aktif.');END IF;\n END IF;\n st:=CASE WHEN NOT full0 OR conflict_rows>0 OR EXISTS(SELECT 1 FROM wms_native_import_private.issue WHERE batch_id=rid) THEN 'partial' WHEN accepted_rows=0 AND duplicate_rows>0 THEN 'unchanged' ELSE 'complete' END;\n UPDATE wms_native_import_private.batch SET accepted=accepted_rows,duplicate_count=duplicate_rows,exception_count=e+conflict_rows+bankerr,status=st WHERE id=rid;\n RETURN jsonb_build_object('status',st,'batch_id',rid,'accepted',accepted_rows,'duplicates',duplicate_rows,'exceptions',e+conflict_rows+bankerr,'from',lo,'to',hi,'summary',p->'summary');\nEND $function$;";
const originalSummary="CREATE OR REPLACE FUNCTION public.wms_native_tiktok_finance_summary_v1(lo date, hi date)\n RETURNS jsonb\n LANGUAGE plpgsql\n STABLE SECURITY DEFINER\n SET search_path TO ''\nAS $function$\nDECLARE result jsonb;\nBEGIN\n IF coalesce(public.wms_native_import_access_v1()->>'allowed','false')<>'true' THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Akses ditolak';END IF;\n IF lo IS NULL OR hi IS NULL OR lo>hi OR hi-lo>366 THEN RAISE EXCEPTION 'Periode tidak valid'; END IF;\n WITH days AS (SELECT * FROM wms_native_import_private.tiktok_release_day WHERE release_day BETWEEN lo AND hi AND account='tiktok - hi.prima'),\n ledger AS (SELECT i.payload x FROM days d JOIN wms_native_import_private.row_item i ON i.batch_id=d.batch_id AND (i.payload->>'release_date')::date=d.release_day),\n wd AS (SELECT z.payload x FROM days d JOIN wms_native_import_private.tiktok_bank_row z ON z.batch_id=d.batch_id AND (z.payload->>'date')::date=d.release_day WHERE z.payload->>'kind'='Bayaran' AND z.payload->>'status'='Ditransfer'),\n pend AS (SELECT * FROM wms_native_import_private.tiktok_pending_active WHERE account='tiktok - hi.prima'),\n p_rows AS (SELECT i.payload x FROM pend p JOIN wms_native_import_private.row_item i ON i.batch_id=p.batch_id),\n native_orders AS (SELECT x->>'id' ref,(x->>'order_date')::date od,sum((x->>'amount')::numeric) amt FROM ledger WHERE x->>'source'='TikTok Shop' AND x->>'kind'='Pesanan' GROUP BY 1,2),\n latest_payout AS (SELECT DISTINCT ON(order_day) id,order_day FROM public.wms_marketplace_payout_batch_v1 WHERE order_day IN (SELECT od FROM native_orders) ORDER BY order_day,source_generated_at DESC,id DESC),\n iseller AS (SELECT l.order_ref ref,b.order_day od,sum(l.paid) paid,bool_and(l.status='complete') done,bool_or(l.status='pending') pending FROM latest_payout b JOIN public.wms_marketplace_payout_line_v1 l ON l.batch_id=b.id WHERE l.account='tiktok - hi.prima' GROUP BY 1,2),\n rec AS (SELECT CASE WHEN i.ref IS NULL THEN 'not_found' WHEN i.done AND abs(i.paid-n.amt)<=1 THEN 'matched' WHEN i.done THEN 'differs' WHEN i.pending THEN 'pending' ELSE 'other' END status,count(*) orders,sum(n.amt) amount FROM native_orders n LEFT JOIN iseller i USING(ref,od) GROUP BY 1),\n shopee_source AS (SELECT b.account,q.payload x,q.status FROM wms_native_import_private.settlement_queue q JOIN wms_native_import_private.batch b ON b.id=q.batch_id WHERE b.report='settlement' AND b.account IN ('shopee - hi.prima','shopee - prima hijab outfit')),\n shopee_group AS (SELECT account,x->>'order_ref' ref,min((x->>'release_date')::date) release_day,min((x->>'paid')::numeric) paid,count(DISTINCT jsonb_build_array(x->>'order_date',x->>'release_date',x->>'paid',x->'fees')) versions,bool_or(status IN ('posted','duplicate')) matched FROM shopee_source GROUP BY 1,2 HAVING bool_or((x->>'release_date')::date BETWEEN lo AND hi)),\n shopee_accounts AS (SELECT acct.account,(SELECT count(DISTINCT day::date) FROM wms_native_import_private.batch b CROSS JOIN LATERAL generate_series(greatest(b.period_from,lo),least(b.period_to,hi),'1 day') day WHERE b.account=acct.account AND b.report='settlement' AND NOT EXISTS(SELECT 1 FROM wms_native_import_private.issue i WHERE i.batch_id=b.id)) covered,\n (SELECT sum(paid) FROM shopee_group WHERE account=acct.account AND versions=1) released,\n (SELECT count(*) FROM shopee_group WHERE account=acct.account AND versions=1 AND NOT matched) unmatched,\n (SELECT count(*) FROM shopee_group WHERE account=acct.account AND versions>1) conflicts\n FROM (VALUES ('shopee - hi.prima'),('shopee - prima hijab outfit')) acct(account))\n SELECT jsonb_build_object('from',lo,'to',hi,'covered',(SELECT count(*) FROM days),'expected_days',hi-lo+1,'released',(SELECT sum(total) FROM days),\n 'tiktok',(SELECT sum((x->>'amount')::numeric) FROM ledger WHERE x->>'source'='TikTok Shop'),'tokopedia',(SELECT sum((x->>'amount')::numeric) FROM ledger WHERE x->>'source'='Tokopedia'),\n 'fee',(SELECT sum((x->>'fee')::numeric) FROM ledger),'refund',(SELECT sum((x->>'refund')::numeric) FROM ledger),'withdrawn',(SELECT -sum((x->>'amount')::numeric) FROM wd),\n 'shopee',(SELECT jsonb_agg(to_jsonb(shopee_accounts)) FROM shopee_accounts),'reconciliation',(SELECT coalesce(jsonb_agg(to_jsonb(rec)),'[]') FROM rec),'pending_at',(SELECT captured_at FROM pend),'pending_estimate',(SELECT sum((x->>'amount')::numeric) FROM p_rows),'pending_orders',(SELECT count(DISTINCT x->>'id') FROM p_rows),'pending_lines',(SELECT count(*) FROM p_rows))\n INTO result;\n RETURN result;\nEND $function$;";
const acct="tiktok - hi.prima",owner="00000000-0000-4000-8000-000000000001",finance="00000000-0000-4000-8000-000000000002",viewer="00000000-0000-4000-8000-000000000003";
const id=(i)=>String(1000000000000000n+BigInt(i));
const sha=(i)=>i.toString(16).padStart(64,"0");
const amt=(rows)=>rows.reduce((s,x)=>s+x.amount,0);
const parts=(total,n)=>Array.from({length:n},(_,i)=>Math.trunc(total/n)+(i<total-Math.trunc(total/n)*n?1:0));
const day=(i)=>new Date(Date.parse("2025-07-01T00:00:00Z")+(i%36)*86400000).toISOString().slice(0,10);
const row=(i,amount,extra={})=>({n:1,id:id(i),kind:"Pesanan",order_date:day(i),release_date:null,source:null,amount,revenue:amount,fee:0,adjustment:0,subtotal:null,refund:null,zero_refund:false,fees:{},...extra});
const numbered=rows=>rows.map((x,i)=>({...x,n:i+1}));
const split=(rows,n)=>rows.flatMap((x,i)=>i<n?[{...x,amount:Math.trunc(x.amount/2),revenue:Math.trunc(x.amount/2)},{...x,amount:x.amount-Math.trunc(x.amount/2),revenue:x.amount-Math.trunc(x.amount/2)}]:[x]);
const mkOnhold=(rows,gen,{errors=[],expected=rows.length+errors.length}={})=>({account:acct,report:"tiktok_onhold",periodType:"snapshot",from:gen.slice(0,10),to:gen.slice(0,10),generated:gen,actual:rows.length+errors.length,rows:numbered(rows),errors,summary:{expected}});
const mkIncome=(rows,gen,releaseDay)=>({account:acct,report:"tiktok_income",periodType:"release",from:releaseDay,to:releaseDay,generated:gen,actual:rows.length,rows:numbered(rows),errors:[],bankRows:[{n:1,id:id(99999),kind:"Penyelesaian pembayaran pesanan",date:releaseDay,amount:amt(rows),status:"Selesai"}],bankErrors:[],summary:{expected:amt(rows)}});
const release=(x,extra={})=>({...x,source:"TikTok Shop",release_date:"2025-08-07",subtotal:x.amount,refund:0,...extra});
async function init(){
 const db=new PGlite();await db.exec(schema);await db.exec(originalPost);await db.exec(originalSummary);await db.exec(originalHistory);
 await db.exec("REVOKE ALL ON FUNCTION public.wms_native_tiktok_post_v1(uuid,text,text,text,jsonb) FROM PUBLIC,anon,authenticated;GRANT EXECUTE ON FUNCTION public.wms_native_tiktok_post_v1(uuid,text,text,text,jsonb) TO service_role;REVOKE ALL ON FUNCTION public.wms_native_tiktok_finance_summary_v1(date,date),public.wms_native_import_history_v1() FROM PUBLIC,anon;GRANT EXECUTE ON FUNCTION public.wms_native_tiktok_finance_summary_v1(date,date),public.wms_native_import_history_v1() TO authenticated;SET app.test_user='"+owner+"'");
 return db;
}
async function post(db,p,i,actor=owner){return (await db.query("SELECT public.wms_native_tiktok_post_v1($1::uuid,$2,$3,$4,$5::jsonb) r",[actor,sha(i),"fixture.xlsx","tiktok/hi.prima/"+p.report+"/"+sha(i)+".xlsx",JSON.stringify(p)])).rows[0].r;}
async function summary(db){return (await db.query("SELECT public.wms_native_tiktok_finance_summary_v1('2025-08-05','2025-08-08') r")).rows[0].r;}
async function history(db){return (await db.query("SELECT public.wms_native_import_history_v1() r")).rows[0].r;}
async function active(db){return (await db.query("SELECT batch_id FROM wms_native_import_private.tiktok_pending_active WHERE account=$1",[acct])).rows[0]?.batch_id;}
async function count(db,table){return Number((await db.query("SELECT count(*) n FROM wms_native_import_private."+table)).rows[0].n);}
const referenceGroups=[
 ...parts(170000,17).map((v,i)=>row(i+1,v)),
 row(18,700,{kind:"Subsidi kepuasan"}),
 row(19,-300),
 row(20,-200),
 ...parts(800000,80).map((v,i)=>row(21+i,v))
];
const priorRows=split(referenceGroups,27);
const newestGroups=parts(110000,11).map((v,i)=>row(900+i,v,{order_date:"2025-08-07"}));
const newestRows=split(newestGroups,2);
const releaseRows=referenceGroups.slice(0,20).map(x=>x.id===id(19)?release(x,{subtotal:100,refund:-400}):release(x));

test("synthetic large fixture: historical reference guarded; exact evidence separated, present partial data retained, no additive pending",async()=>{
 const db=await init();try{
  assert.equal(priorRows.length,127);assert.equal(amt(priorRows),970200);assert.equal(newestRows.length,13);assert.equal(amt(newestRows),110000);
  const prev=await post(db,mkOnhold(priorRows,"2025-08-05T03:00:00Z"),1);
  const latest=await post(db,mkOnhold(newestRows,"2025-08-08T03:00:00Z"),2);
  assert.equal(prev.status,"complete");assert.equal(latest.status,"complete");assert.equal(await active(db),latest.batch_id);
  // Original importer incorrectly published only the 40 new rows.
  assert.equal((await summary(db)).pending_estimate,110000);
  const income=await post(db,mkIncome(releaseRows,"2025-08-08T03:05:00Z","2025-08-07"),3);
  assert.equal(income.status,"complete");
  await db.exec(migration);
  assert.equal(await active(db),latest.batch_id,"migration must not rewrite old active pointer");
  assert.equal((await db.query("SELECT status FROM wms_native_import_private.batch WHERE id=$1",[latest.batch_id])).rows[0].status,"complete","legacy audit row untouched");
  const out=await summary(db),g=out.pending_coverage;
  assert.equal(out.pending_estimate,null);assert.equal(out.pending_orders,null);assert.equal(out.pending_at,null);
  assert.equal(g.state,"partial");assert.equal(g.latest_batch_id,latest.batch_id);assert.equal(g.latest_amount,110000);assert.equal(g.latest_rows,13);assert.equal(g.latest_refs,11);
  assert.equal(g.reference_batch_id,prev.batch_id);assert.equal(g.reference_amount,970200);assert.equal(g.reference_rows,127);assert.equal(g.reference_refs,100);
  assert.equal(g.exact_match_refs,20);assert.equal(g.exact_match_amount,170200);
  assert.equal(g.safe_released_refs,17);assert.equal(g.safe_released_amount,170000);
  assert.equal(g.unresolved_refs,83);assert.equal(g.unresolved_amount,800200);
  assert.equal(out.released,170200,"native income unchanged");
  const h=(await history(db)).find(x=>x.id===latest.batch_id);
  assert.equal(h.status,"partial");assert.equal(h.accepted,13);assert.equal(h.exception_count,0);assert.equal(h.coverage.state,"coverage_partial");assert.match(h.issues[0].reason,/83 referensi/);
  console.log("synthetic fixture metrics",JSON.stringify(g));
  const beforeLegacyReplay=await count(db,"batch");
  const legacyReplay=await post(db,mkOnhold(newestRows,"2025-08-08T03:00:00Z"),2);
  assert.equal(legacyReplay.status,"duplicate");assert.equal(legacyReplay.coverage.state,"coverage_partial");assert.equal(legacyReplay.coverage.unresolved_refs,83);assert.equal(await count(db,"batch"),beforeLegacyReplay);
  // An otherwise full-looking replacement must also cover the 11 valid newer partial references.
  const omission=await post(db,mkOnhold(referenceGroups.slice(17),"2025-08-08T03:10:00Z"),4);
  assert.equal(omission.status,"partial");assert.equal(omission.accepted,83);assert.equal(omission.coverage.unresolved_refs,11);assert.equal(omission.coverage.unresolved_amount,110000);assert.equal(await active(db),latest.batch_id);
  const beforeGuardReplay=await count(db,"batch");
  const guardReplay=await post(db,mkOnhold(referenceGroups.slice(17),"2025-08-08T03:10:00Z"),4);
  assert.equal(guardReplay.status,"duplicate");assert.equal(guardReplay.coverage.state,"coverage_partial");assert.equal(guardReplay.coverage.unresolved_refs,11);assert.equal(await count(db,"batch"),beforeGuardReplay);
  const newRow=row(980,77777,{order_date:"2025-08-08"});
  const recoveredRows=[...referenceGroups.slice(17),...newestGroups,newRow];
  const full=await post(db,mkOnhold(recoveredRows,"2025-08-08T03:15:00Z"),5);
  assert.equal(full.status,"complete");assert.equal(full.coverage.state,"accepted");assert.equal(full.coverage.unresolved_refs,0);assert.equal(await active(db),full.batch_id);
  const c=await summary(db);assert.equal(c.pending_coverage.state,"complete");assert.equal(c.pending_estimate,amt(recoveredRows));assert.equal(c.pending_orders,95);assert.equal(c.pending_coverage.reference_batch_id,full.batch_id);
  const countBefore=await count(db,"batch");
  const dup=await post(db,mkOnhold(recoveredRows,"2025-08-08T03:15:00Z"),5);
  assert.equal(dup.status,"duplicate");assert.equal(dup.duplicates,recoveredRows.length);assert.equal(await count(db,"batch"),countBefore);
  const same=await post(db,mkOnhold(recoveredRows,"2025-08-08T03:15:00Z"),6);
  assert.equal(same.status,"unchanged");assert.equal(await active(db),full.batch_id);
  const stale=await post(db,mkOnhold([newRow],"2025-08-08T03:14:00Z"),7);
  assert.equal(stale.status,"partial");assert.equal(stale.coverage.state,"stale_or_conflict");assert.equal(await active(db),full.batch_id);
  // Rollback restores source/archive pointer/log state atomically (test-only transaction).
  const b0=await count(db,"batch"),g0=await count(db,"tiktok_onhold_guard_v2");
  await db.exec("BEGIN");
  const partial=await post(db,mkOnhold([newRow],"2025-08-08T03:16:00Z"),8);
  assert.equal(partial.status,"partial");assert.equal(await active(db),full.batch_id);
  await db.exec("ROLLBACK");
  assert.equal(await count(db,"batch"),b0);assert.equal(await count(db,"tiktok_onhold_guard_v2"),g0);
  await assert.rejects(post(db,mkOnhold([],"2025-08-08T03:16:00Z"),9),/Jumlah baris tidak balance/);
  const malformed={...newRow,amount:1,revenue:2};
  await assert.rejects(post(db,mkOnhold([malformed],"2025-08-08T03:16:00Z"),10),/Baris TikTok tidak valid/);
  assert.equal(await active(db),full.batch_id);assert.equal(await count(db,"batch"),b0);
  const bad=await post(db,mkOnhold([newRow],"2025-08-08T03:16:00Z",{errors:[{line:2,reason:"fixture malformed row"}]}),11);
  assert.equal(bad.status,"partial");assert.equal(bad.accepted,1);assert.equal(bad.coverage.state,"structural_partial");assert.equal(await active(db),full.batch_id);
  const beforeBadReplay=await count(db,"batch");
  const badReplay=await post(db,mkOnhold([newRow],"2025-08-08T03:16:00Z",{errors:[{line:2,reason:"fixture malformed row"}]}),11);
  assert.equal(badReplay.status,"duplicate");assert.equal(badReplay.coverage.state,"structural_partial");assert.equal(await count(db,"batch"),beforeBadReplay);
  const countMismatch=await post(db,mkOnhold([newRow],"2025-08-08T03:16:30Z",{expected:2}),13);
  assert.equal(countMismatch.status,"partial");assert.equal(countMismatch.coverage.state,"structural_partial");assert.equal(countMismatch.exceptions,0);assert.equal(countMismatch.accepted,1);assert.equal(await active(db),full.batch_id);
  await assert.rejects(post(db,mkOnhold([newRow],"2025-08-08T03:17:00Z"),12,viewer),/Akses impor ditolak/);
  assert.equal((await db.query("SELECT has_function_privilege('authenticated','public.wms_native_tiktok_post_v1(uuid,text,text,text,jsonb)','EXECUTE') p")).rows[0].p,false);
  assert.equal((await db.query("SELECT has_function_privilege('authenticated','wms_native_import_private.tiktok_onhold_summary_v2(text)','EXECUTE') p")).rows[0].p,false);
  assert.equal((await db.query("SELECT has_table_privilege('authenticated','wms_native_import_private.tiktok_onhold_guard_v2','SELECT') p")).rows[0].p,false);
  await db.exec("SET app.test_user='"+viewer+"'");await assert.rejects(summary(db),/Akses ditolak/);await assert.rejects(history(db),/Akses impor ditolak/);
  await db.exec("SET app.test_user='"+finance+"'");assert.equal((await summary(db)).pending_coverage.state,"partial");
 }finally{await db.close()}
});

test("source ambiguity, amount mismatch, refund, negative, missing dates stay unresolved; safe unique null-source exact match resolves",async()=>{
 const db=await init();try{
  const prior=[row(1,100,{source:"TikTok Shop"}),row(2,100),row(3,100),row(4,100),row(5,100),row(6,100),row(7,100),row(7,25,{order_date:"2025-08-04"})];
  const old=await post(db,mkOnhold(prior,"2025-08-05T02:00:00Z"),101);
  const ledger=[
   release(prior[0],{source:"Tokopedia"}), // known different source
   release(prior[1],{amount:40,revenue:40,subtotal:40}),release(prior[1],{amount:60,revenue:60,subtotal:60,source:"Tokopedia"}), // two sources
   release(prior[2],{amount:99,revenue:99,subtotal:99}), // differing amount
   release(prior[3],{subtotal:120,refund:-20}), // exact net but refund
   release(prior[4]), // safe exact with unknown Onhold source
   release(prior[5],{amount:120,revenue:120,subtotal:120}),release(prior[5],{amount:-20,revenue:-20,subtotal:-20}), // negative event
   release(prior[6]),release(prior[7]) // same ref two order dates
  ];
  assert.equal((await post(db,mkIncome(ledger,"2025-08-08T02:00:00Z","2025-08-07"),102)).status,"complete");
  await db.exec(migration);
  const next=await post(db,mkOnhold([row(50,500,{order_date:"2025-08-07"})],"2025-08-08T03:00:00Z"),103);
  assert.equal(next.status,"partial");assert.equal(next.coverage.safe_released_refs,1);assert.equal(next.coverage.safe_released_amount,100);assert.equal(next.coverage.unresolved_refs,7);assert.equal(await active(db),old.batch_id);
 }finally{await db.close()}
});

test("first structurally valid snapshot establishes an archived reference; partial first file cannot promote",async()=>{
 const db=await init();try{
  await db.exec(migration);
  assert.equal((await summary(db)).pending_coverage.state,"unavailable");
  const first=await post(db,mkOnhold([row(1,100)],"2025-08-05T02:00:00Z",{errors:[{line:2,reason:"fixture error"}]}),201);
  assert.equal(first.status,"partial");assert.equal(await active(db),undefined);
  const s=await summary(db);assert.equal(s.pending_estimate,null);assert.equal(s.pending_coverage.reference_batch_id,null);
  const candidate=await post(db,mkOnhold([row(2,50)],"2025-08-08T03:00:00Z"),202);
  assert.equal(candidate.status,"partial");assert.equal(candidate.coverage.unresolved_refs,1);
  const complete=await post(db,mkOnhold([row(1,100),row(2,50)],"2025-08-08T03:05:00Z"),203);
  assert.equal(complete.status,"complete");assert.equal(await active(db),complete.batch_id);
 }finally{await db.close()}
});


test("edge forwards coverage metadata unchanged; UI preserves separate partial/reference amounts and multi-file partial status",async()=>{
 const edge=await readFile(new URL("../functions/marketplace-import/index.ts",import.meta.url),"utf8");
 const financeUI=await readFile(new URL("../../web/app/sales-analytics/dashboard/OfficialFinance.tsx",import.meta.url),"utf8");
 const importUI=await readFile(new URL("../../web/app/finance/marketplace-import/ImportCenter.tsx",import.meta.url),"utf8");
 assert.match(edge,/return json\(\{\.\.\.posted\.data,issues:parsed\.errors\.slice\(0,100\)\}\)/);
 assert.match(financeUI,/onholdPartial=coverage\?\.state==="partial"/);
 assert.match(financeUI,/!onholdPartial&&/);assert.match(financeUI,/coverage\.latest_amount/);assert.match(financeUI,/coverage\.unresolved_amount/);
 assert.match(importUI,/tally\.status=failed\|\|tally\.exceptions\|\|guarded\?"partial"/);
 assert.match(importUI,/c\?\.state==="coverage_partial"\|\|c\?\.state==="structural_partial"/);
 assert.match(importUI,/Unggah hanya Onhold lengkap semua pesanan; file lain tidak perlu diulang/);
});
