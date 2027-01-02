import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {PGlite} from '@electric-sql/pglite';
const db=new PGlite();
await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
CREATE SCHEMA auth; CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
CREATE TABLE public.profiles(id uuid PRIMARY KEY,role text,is_active boolean);
CREATE TABLE public.product_variants(id uuid,sku text,is_active boolean);
CREATE TABLE public.v_iseller_sales_daily(sale_date date,sku text,source_channel text,source_account text,sales_channel text,units_sold integer,units_returned integer,net_sales numeric);
INSERT INTO public.profiles VALUES
('00000000-0000-0000-0000-000000000001','owner',true),
('00000000-0000-0000-0000-000000000002','admin',true),
('00000000-0000-0000-0000-000000000003','sales_coordinator',true),
('00000000-0000-0000-0000-000000000004','operational_manager',true),
('00000000-0000-0000-0000-000000000005','warehouse_manager',true),
('00000000-0000-0000-0000-000000000006','warehouse_staff',true),
('00000000-0000-0000-0000-000000000007','finance',true),
('00000000-0000-0000-0000-000000000008','owner',false),
('00000000-0000-0000-0000-000000000009','viewer',true);
INSERT INTO public.product_variants VALUES ('00000000-0000-0000-0000-000000000010','TN67EXAMPLE',true);
INSERT INTO public.v_iseller_sales_daily VALUES('2026-12-27','TN67EXAMPLE','web','','Website',2,0,978000),('2026-12-28','R68EXAMPLE','web','','Website',1,0,299000),('2026-12-27','TN67EXAMPLE','pos','','Offline',2,0,100);
`);
await db.exec(await readFile(new URL('../migrations/20270102044000_wms_raya_preorder_v1.sql',import.meta.url),'utf8'));
const line=(order_number,sku,model,payment,qty,subtotal_rp,ordered_at)=>({order_number,sku,model,payment,qty,subtotal_rp,ordered_at,product:model,variant:'Contoh',buyer_name:'SYNTHETIC BUYER',fulfillment:'none',source_lines:1});
const start='2026-12-27T08:00:00+07:00';
const a=line('TEST01','TN67EXAMPLE','TN67','paid',2,978000,start);
const b=line('TEST02','R68EXAMPLE','R68','paid',1,299000,'2026-12-28T08:00:00+07:00');
const c=line('TEST03','TN67TEST','TN67','refunded',1,489000,start);
const payload={source:'iseller:web:main-outlet',sha256:'a'.repeat(64),captured_at:'2027-01-02T08:00:00+07:00',from:'2026-12-27',through:'2027-01-02',source_row_count:3,lines:[a,b,c]};
const record=async p=>(await db.query('SELECT wms_raya_private.record_snapshot($1::jsonb) r',[JSON.stringify(p)])).rows[0].r;
const role=async (id,pgrole='authenticated')=>{await db.exec('RESET ROLE');await db.query("SELECT set_config('request.jwt.claim.sub',$1,false)",[id===null?'':'00000000-0000-0000-0000-00000000000'+id]);await db.exec('SET ROLE '+pgrole);};
const read=async()=>(await db.query('SELECT public.wms_raya_preorder_report_v1() r')).rows[0].r;
await role(1);assert.equal((await read()).state,'unavailable');await db.exec('RESET ROLE');
assert.equal((await record(payload)).status,'accepted');assert.equal((await record(payload)).status,'unchanged');
for(const id of [1,2,3,4]){
 await role(id);const r=await read();assert.equal(r.paid_units,3);assert.equal(r.paid_orders,2);assert.equal(r.paid_amount,1277000);assert.equal(r.excluded_units,1);assert.equal(r.reconciliation.mismatches,0);assert.equal(r.reconciliation.groups,2);assert.equal(r.skus.find(x=>x.sku==='TN67EXAMPLE').mapping,'mapped');assert.equal(r.skus.find(x=>x.sku==='R68EXAMPLE').mapping,'unmapped');
 assert.equal(r.buyer_access,id<=2);assert.equal(r.orders.length,id<=2?3:0);
 if(id>2)assert.ok(!JSON.stringify(r).includes('SYNTHETIC BUYER'));
 await assert.rejects(db.query('SELECT * FROM wms_raya_private.order_item'));
 await assert.rejects(record(payload));
}
for(const id of [5,6,7,8,9]){await role(id);await assert.rejects(read(), /Akses/);}
await role(null,'anon');await assert.rejects(read());await db.exec('RESET ROLE');
await db.query("SELECT wms_raya_private.record_sync_issue('2027-01-02T08:30:00+07:00','coverage_incomplete')");
await role(1);let issueReport=await read();assert.equal(issueReport.sync_issue.reason,'coverage_incomplete');assert.equal(issueReport.paid_units,3);await db.exec('RESET ROLE');
const newer={...payload,captured_at:'2027-01-02T09:00:00+07:00',sha256:'b'.repeat(64)};
await assert.rejects(record({...newer,lines:[a,b]}),/Coverage incomplete/);
await assert.rejects(record({...newer,source_row_count:4,lines:[a,b,c,a]}),/Duplicate key/);
await assert.rejects(record({...newer,lines:[{...a,payment:'unknown'},b,c]}),/Invalid order item/);
await assert.rejects(record({...newer,lines:[{...a,ordered_at:'2026-12-28T08:00:00+07:00'},b,c]}),/Order identity changed/);
assert.equal((await record({...newer,lines:[{...a,payment:'refunded'},b,c]})).status,'accepted');
await assert.rejects(record(payload),/Stale/);
await role(1);const revised=await read();assert.equal(revised.sync_issue,null);assert.equal(revised.paid_units,1);assert.equal(revised.excluded_units,3);assert.equal(revised.reconciliation.mismatches,1);assert.equal(revised.orders.length,3);
await db.exec('RESET ROLE');assert.equal((await db.query('SELECT count(*)::int n FROM wms_raya_private.order_item')).rows[0].n,3);assert.equal((await db.query('SELECT count(*)::int n FROM public.v_iseller_sales_daily')).rows[0].n,3);
console.log('PASS: empty, replay, roles 1–9 + anon, private table, write denial, mapped/unmapped, comparison, missing/duplicate/invalid/identity rejection, refund and stale, no sales mutation');
await db.close();
