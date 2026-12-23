BEGIN;
SET LOCAL lock_timeout='3s';
-- Read-only, no workflow changes. Explicit role and warehouse guards for each source.
CREATE FUNCTION public.wms_action_center_v1()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $f$
DECLARE a uuid:=auth.uid(); who text; boss boolean; is_supervisor boolean; store_id uuid; main_id uuid; assigned boolean; pos_ok boolean; sc_ok boolean; event_ok boolean; report jsonb:='[]'; failures jsonb:='[]'; checked jsonb:='[]'; chunk jsonb; q jsonb; offset_n int; n int;
BEGIN
 SELECT role::text INTO who FROM public.profiles WHERE id=a AND is_active;
 IF a IS NULL OR who IS NULL THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Akses tidak tersedia'; END IF;
 boss:=who IN ('owner','admin');
 SELECT c.warehouse_id INTO store_id FROM public.wms_warehouse_config c JOIN public.warehouses w ON w.id=c.warehouse_id AND w.is_active WHERE c.warehouse_key='STORE';
 SELECT c.warehouse_id INTO main_id FROM public.wms_warehouse_config c JOIN public.warehouses w ON w.id=c.warehouse_id AND w.is_active WHERE c.warehouse_key='UTAMA';
 assigned:=EXISTS(SELECT FROM public.wms_staff_warehouses WHERE profile_id=a AND warehouse_id=store_id);
 is_supervisor:=boss OR (who='operational_manager' AND assigned AND public.wms_v675_financial_read() IS TRUE AND public.wms_can_operate(store_id) IS TRUE);
 sc_ok:=who='sales_coordinator' AND assigned;
 pos_ok:=is_supervisor OR (who IN ('warehouse_staff','warehouse_manager') AND assigned AND public.wms_can_operate(store_id) IS TRUE) OR (who IN ('operational_manager','sales_coordinator') AND public.wms_store_access_allowed(store_id,'pos_view') IS TRUE);
 event_ok:=who IN ('owner','admin','operational_manager','warehouse_manager','warehouse_staff') AND (public.wms_can_operate(main_id) IS TRUE OR public.wms_can_operate(store_id) IS TRUE);

 IF pos_ok OR sc_ok THEN
 BEGIN
 SELECT coalesce(jsonb_agg(jsonb_build_object('id','correction:'||c.id,'module','Kasir Store','title',upper(c.kind)||CASE WHEN c.status='Disetujui' THEN ' disetujui, belum diproses' ELSE ' menunggu persetujuan' END,'detail',coalesce(s.receipt->>'receipt_no','Referensi transaksi')||' · '||CASE WHEN c.status='Disetujui' THEN 'Cocokkan dana dan barang sebelum menyelesaikan.' ELSE 'Periksa pengajuan sebelum memutuskan.' END,'scope','Offline Store','state',CASE WHEN now()-coalesce(c.decided,c.requested)>interval '1 day' THEN 'Terlambat' ELSE 'Menunggu' END,'at',coalesce(c.decided,c.requested),'pic',CASE WHEN c.status='Disetujui' THEN coalesce(nullif(p.full_name,''),'Kasir pengaju') ELSE 'Supervisor Store' END,'mine',CASE WHEN c.status='Disetujui' THEN c.requester=a ELSE is_supervisor OR sc_ok END,'action','Buka koreksi','href',CASE WHEN sc_ok THEN '/pos/?persetujuan=1' ELSE '/pos/?tindakan=koreksi' END,'kind','correction')),'[]') INTO chunk
 FROM public.pos_till_cases c JOIN public.pos_store_sales s ON s.request_id=c.sale_id LEFT JOIN public.profiles p ON p.id=c.requester
 WHERE s.warehouse_id=store_id AND c.status IN ('Menunggu','Disetujui') AND (is_supervisor OR sc_ok OR c.requester=a);
 report:=report||chunk;
 IF pos_ok THEN
 SELECT coalesce(jsonb_agg(jsonb_build_object('id','payment:'||p.request_id,'module','Kasir Store','title','Konfirmasi pembayaran, struk belum terbit','detail',CASE WHEN p.cashier_id=a THEN 'Cocokkan bukti asli. Jangan tagih ulang.' ELSE 'Minta kasir asal mencocokkan bukti asli dan cek status. Jangan tagih ulang.' END,'scope','Offline Store','state','Segera','at',p.changed_at,'pic',coalesce(u.full_name,'Kasir')||' · supervisor Store','mine',p.cashier_id=a OR is_supervisor,'action','Cek pembayaran','href','/pos/','kind','payment')),'[]') INTO chunk
 FROM public.pos_payment_attempts_v1 p LEFT JOIN public.profiles u ON u.id=p.cashier_id
 WHERE p.warehouse_id=store_id AND p.state='paid_pending' AND (is_supervisor OR p.cashier_id=a) AND NOT EXISTS(SELECT FROM public.pos_store_sales s WHERE s.request_id=p.request_id);
 report:=report||chunk;
 SELECT coalesce(jsonb_agg(jsonb_build_object('id','payment:'||c.request_id,'module','Kasir Store','title','Pembatalan checkout menunggu keputusan','detail','Periksa bukti pembayaran asli sebelum memutuskan.','scope','Offline Store','state',CASE WHEN now()-c.submitted_at>interval '1 day' THEN 'Terlambat' ELSE 'Menunggu' END,'at',c.submitted_at,'pic','Supervisor Store · '||coalesce(u.full_name,'Kasir'),'mine',is_supervisor,'action',CASE WHEN is_supervisor THEN 'Tinjau pembatalan' ELSE 'Cek status' END,'href',CASE WHEN is_supervisor THEN '/pos/?tindakan=pembatalan' ELSE '/pos/' END,'kind','cancel')),'[]') INTO chunk
 FROM public.pos_checkout_cancel_requests c LEFT JOIN public.profiles u ON u.id=c.cashier_id
 WHERE c.warehouse_id=store_id AND c.state='pending' AND (is_supervisor OR c.cashier_id=a) AND NOT EXISTS(SELECT FROM public.pos_store_sales s WHERE s.request_id=c.request_id) AND NOT EXISTS(SELECT FROM public.pos_payment_attempts_v1 p WHERE p.request_id=c.request_id AND p.state='paid_pending');
 report:=report||chunk;
 END IF;
 checked:=checked||jsonb_build_array('Kasir Store');
 EXCEPTION WHEN OTHERS THEN failures:=failures||jsonb_build_array('Kasir Store'); END;
 END IF;

 IF who IN ('owner','admin','warehouse_manager','warehouse_staff','operational_manager','sales_coordinator') THEN
 BEGIN
 SELECT coalesce(jsonb_agg(jsonb_build_object('id','transfer:'||t.id,'module','Smart Transfer','title',CASE WHEN iss.n>0 THEN 'Selisih penerimaan belum ditinjau' WHEN EXISTS(SELECT FROM public.wms_interwarehouse_transfer_lines l WHERE l.transfer_id=t.id AND l.partial_received_qty>0) THEN 'Penerimaan sebagian belum selesai' ELSE 'Barang dalam perjalanan' END,'detail',t.transfer_no||' · '||CASE WHEN iss.n>0 THEN 'Tinjau dan cek ulang fisik.' ELSE 'Konfirmasi penerimaan setelah barang tiba.' END,'scope',sw.name||' → '||dw.name,'state',CASE WHEN now()-coalesce(iss.first_at,t.dispatched_at)>interval '1 day' THEN 'Terlambat' ELSE 'Menunggu' END,'at',coalesce(iss.first_at,t.dispatched_at),'pic',CASE WHEN iss.n>0 THEN 'Pengawas '||dw.name ELSE 'Tim '||dw.name END,'mine',public.wms_sc_lane(t.destination_warehouse_id) IS TRUE AND (iss.n=0 OR who IN ('owner','admin','warehouse_manager','operational_manager')),'action',CASE WHEN iss.n>0 THEN 'Tinjau selisih' ELSE 'Buka transfer' END,'href','/stock-movement/transfer/','kind','transfer')),'[]') INTO chunk
 FROM public.wms_interwarehouse_transfers t JOIN public.warehouses sw ON sw.id=t.source_warehouse_id JOIN public.warehouses dw ON dw.id=t.destination_warehouse_id
 CROSS JOIN LATERAL (SELECT count(*) n,min(i.created_at) first_at FROM public.wms_transfer_inspections_v63 i WHERE i.transfer_id=t.id AND i.outcome='ISSUE' AND i.acknowledged_at IS NULL) iss
 WHERE t.status='IN_TRANSIT' AND (public.wms_sc_lane(t.source_warehouse_id) IS TRUE OR public.wms_sc_lane(t.destination_warehouse_id) IS TRUE);
 report:=report||chunk;checked:=checked||jsonb_build_array('Smart Transfer');
 EXCEPTION WHEN OTHERS THEN failures:=failures||jsonb_build_array('Smart Transfer'); END;
 END IF;

 IF who IN ('owner','admin','warehouse_manager','warehouse_staff') THEN
 BEGIN
 offset_n:=0;
 LOOP
 q:=public.wms_vendor_repair_queue(NULL,offset_n,'follow');
 IF jsonb_typeof(q)<>'array' THEN RAISE EXCEPTION 'invalid'; END IF;
 n:=jsonb_array_length(q);
 SELECT coalesce(jsonb_agg(jsonb_build_object('id','vendor:'||(x->>'movement_id'),'module','Retur Vendor','title',CASE WHEN (x->>'eta')::date<(now() AT TIME ZONE 'Asia/Jakarta')::date THEN 'Estimasi perbaikan terlewat' ELSE 'Retur vendor perlu ditindaklanjuti' END,'detail',coalesce(x->>'reference','Retur vendor')||' · '||coalesce(x->>'vendor','Vendor')||' · Cek status barang.','scope',x->>'warehouse','state',CASE WHEN (x->>'follow_on')::date<(now() AT TIME ZONE 'Asia/Jakarta')::date THEN 'Terlambat' ELSE 'Menunggu' END,'at',x->>'posted_at','pic','PIC retur vendor','mine',true,'action','Follow up','href','/stock-movement/pantau-retur-vendor/','kind','vendor')),'[]') INTO chunk
 FROM (SELECT value x FROM jsonb_array_elements(q) LIMIT 40) rows;
 report:=report||chunk;
 EXIT WHEN n<=40;
 offset_n:=offset_n+40;
 IF offset_n>=1000 THEN RAISE EXCEPTION 'limit'; END IF;
 END LOOP;
 checked:=checked||jsonb_build_array('Retur Vendor');
 EXCEPTION WHEN OTHERS THEN failures:=failures||jsonb_build_array('Retur Vendor'); END;
 END IF;

 IF who IN ('owner','admin','warehouse_manager','warehouse_staff','operational_manager') THEN
 BEGIN
 SELECT coalesce(jsonb_agg(jsonb_build_object('id','opname:'||s.id,'module','Stock Opname','title',CASE WHEN s.status='review' THEN 'Hasil hitung menunggu review' ELSE 'Sesi hitung belum selesai' END,'detail',coalesce(to_jsonb(s)->>'session_code',to_jsonb(s)->>'opname_no','Sesi opname')||' · '||CASE WHEN s.opname_type='full' THEN 'Full Opname' ELSE 'Cycle Count' END,'scope',w.name,'state',CASE WHEN now()-coalesce(s.submitted_at,s.created_at)>interval '1 day' THEN 'Terlambat' ELSE 'Menunggu' END,'at',coalesce(s.submitted_at,s.created_at),'pic',CASE WHEN s.status='review' THEN 'Pengawas gudang' ELSE coalesce(u.full_name,'Tim gudang') END,'mine',CASE WHEN s.status='review' THEN who IN ('owner','admin','warehouse_manager') ELSE s.created_by=a END,'action',CASE WHEN s.status='review' THEN 'Buka review' ELSE 'Buka opname' END,'href','/stock-opname/','kind','opname')),'[]') INTO chunk
 FROM public.stock_opname_sessions s JOIN public.warehouses w ON w.id=s.warehouse_id AND w.is_active LEFT JOIN public.profiles u ON u.id=s.created_by
 WHERE s.status IN ('counting','review') AND public.wms_can_operate(w.id) IS TRUE AND (who<>'warehouse_staff' OR s.created_by=a);
 report:=report||chunk;checked:=checked||jsonb_build_array('Stock Opname');
 EXCEPTION WHEN OTHERS THEN failures:=failures||jsonb_build_array('Stock Opname'); END;
 END IF;

 IF boss OR who='warehouse_manager' THEN
 BEGIN
 SELECT coalesce(jsonb_agg(jsonb_build_object('id','price:'||r.id,'module','Produk','title','Harga atau HPP menunggu persetujuan','detail',v.sku||' · Periksa pengajuan perubahan.','scope','Data master','state',CASE WHEN now()-r.requested_at>interval '1 day' THEN 'Terlambat' ELSE 'Menunggu' END,'at',r.requested_at,'pic','Owner / Admin','mine',boss,'action','Tinjau pengajuan','href','/products/','kind','price')),'[]') INTO chunk
 FROM public.wms_v675_price_requests r JOIN public.product_variants v ON v.id=r.variant_id WHERE r.status='PENDING' AND (boss OR r.requested_by=a);
 report:=report||chunk;checked:=checked||jsonb_build_array('Produk');
 EXCEPTION WHEN OTHERS THEN failures:=failures||jsonb_build_array('Produk'); END;
 END IF;

 IF boss OR (who='operational_manager' AND assigned AND public.wms_can_operate(store_id) IS TRUE AND public.wms_v675_financial_read() IS TRUE) OR who='sales_coordinator' THEN
 BEGIN
 IF who<>'sales_coordinator' OR (SELECT granted FROM public.pos_promo_access WHERE wh=store_id AND person=a ORDER BY seq DESC LIMIT 1) IS TRUE THEN
 SELECT coalesce(jsonb_agg(jsonb_build_object('id','promo:'||p.id,'module','Promo Store','title','Promo menunggu persetujuan','detail',p.title||' · Tinjau pengajuan promo.','scope','Offline Store','state',CASE WHEN now()-coalesce(j.stamp,p.starts)>interval '1 day' THEN 'Terlambat' ELSE 'Menunggu' END,'at',coalesce(j.stamp,p.starts),'pic','Owner / Admin atau pengawas berwenang','mine',p.author<>a AND (boss OR (who='operational_manager' AND p.author_role<>'operational_manager')),'action','Buka Promo Store','href','/pos-promos/','kind','promo')),'[]') INTO chunk
 FROM public.pos_pilot_promos p LEFT JOIN LATERAL (SELECT max(stamp) stamp FROM public.pos_pilot_audit j WHERE j.promo=p.id) j ON true
 WHERE p.wh=store_id AND p.state='submitted' AND p.ends>now() AND (boss OR who='operational_manager' OR p.author=a);
 report:=report||chunk;checked:=checked||jsonb_build_array('Promo Store');
 END IF;
 EXCEPTION WHEN OTHERS THEN failures:=failures||jsonb_build_array('Promo Store'); END;
 END IF;

 IF event_ok THEN
 BEGIN
 SELECT coalesce(jsonb_agg(jsonb_build_object('id','event:'||e.id,'module','Clearance Event','title',CASE WHEN m.phase='prepared' THEN 'Persiapan stok Event belum lengkap' ELSE 'Display Event perlu diisi' END,'detail',e.name||' · '||x.n||' SKU/kondisi belum terdisplay tetapi stok sumber tersedia.','scope','Gudang Utama → Offline Store','state',CASE WHEN m.phase='active' THEN 'Segera' ELSE 'Menunggu' END,'at',e.starts,'pic','Tim Gudang & Store','mine',true,'action','Cek refill','href','/event-refill/','kind','event')),'[]') INTO chunk
 FROM public.pos_event_p0 e JOIN public.ce_r3_mode m ON m.event=e.id
 CROSS JOIN LATERAL (SELECT count(*) n FROM public.ce_r3_label l JOIN public.ce_rack r ON r.event=l.event AND r.qc=l.qc WHERE l.event=e.id AND EXISTS(SELECT FROM public.product_variants pv JOIN public.products pr ON pr.id=pv.product_id WHERE pv.id=l.variant AND pv.is_active AND pr.is_active AND NOT coalesce(pv.is_non_sale,false)) AND NOT EXISTS(SELECT FROM public.inventory i WHERE i.variant_id=l.variant AND i.location_id=r.rack AND i.qty_on_hand>0) AND EXISTS(SELECT FROM public.inventory i JOIN public.locations loc ON loc.id=i.location_id AND loc.is_active JOIN public.stock_areas sa ON sa.id=loc.area_id AND sa.is_active WHERE i.variant_id=l.variant AND i.qty_on_hand>0 AND ((sa.warehouse_id=main_id AND upper(sa.area_type::text)=l.qc) OR i.location_id=r.stage))) x
 WHERE e.wh=store_id AND e.state='approved' AND e.ends>now() AND m.phase IN ('prepared','active') AND x.n>0;
 report:=report||chunk;
 SELECT coalesce(jsonb_agg(jsonb_build_object('id','event-payment:'||p.request,'module','Clearance Event','title','Pembayaran Event perlu diperiksa','detail','Cocokkan bukti asli. Jangan tagih ulang.','scope','Offline Store','state','Segera','at',p.updated_at,'pic',coalesce(u.full_name,'Kasir Event'),'mine',boss OR p.actor=a,'action',CASE WHEN boss THEN 'Buka kontrol Event' ELSE 'Buka POS Event' END,'href',CASE WHEN boss THEN '/pos-promos/' ELSE '/pos/?event='||p.event END,'kind','event-payment')),'[]') INTO chunk
 FROM public.ce_r3_attempt p JOIN public.pos_event_p0 e ON e.id=p.event JOIN public.ce_r3_mode m ON m.event=e.id LEFT JOIN public.profiles u ON u.id=p.actor
 WHERE e.wh=store_id AND p.state='paid_pending' AND (boss OR p.actor=a);
 report:=report||chunk;
 SELECT coalesce(jsonb_agg(jsonb_build_object('id','event-void:'||v.sale,'module','Clearance Event','title','VOID Event menunggu persetujuan','detail',coalesce(l.result->>'receipt_no','Transaksi Event')||' · Pastikan barang dan dana sesuai.','scope','Offline Store','state',CASE WHEN now()-asked.stamp>interval '1 day' THEN 'Terlambat' ELSE 'Menunggu' END,'at',asked.stamp,'pic','Owner / Admin','mine',boss,'action',CASE WHEN boss THEN 'Buka kontrol Event' ELSE 'Buka POS Event' END,'href',CASE WHEN boss THEN '/pos-promos/' ELSE '/pos/?event='||l.event END,'kind','event-void')),'[]') INTO chunk
 FROM public.ce_void v JOIN public.ce_log l ON l.req=v.sale JOIN public.ce_log asked ON asked.req=v.asked JOIN public.pos_event_p0 e ON e.id=l.event
 WHERE e.wh=store_id AND v.approved IS NULL AND (boss OR l.actor=a);
 report:=report||chunk;
 IF boss THEN
 SELECT coalesce(jsonb_agg(jsonb_build_object('id','event-approval:'||e.id,'module','Clearance Event','title','Harga Event menunggu persetujuan','detail',e.name||' · Tinjau daftar harga Event.','scope','Offline Store','state','Menunggu','at',e.starts,'pic','Owner / Admin','mine',true,'action','Buka Promo Store','href','/pos-promos/','kind','event-approval')),'[]') INTO chunk
 FROM public.pos_event_p0 e WHERE e.wh=store_id AND e.state='submitted' AND e.ends>now();
 report:=report||chunk;
 END IF;
 checked:=checked||jsonb_build_array('Clearance Event');
 EXCEPTION WHEN OTHERS THEN failures:=failures||jsonb_build_array('Clearance Event'); END;
 END IF;
 RETURN jsonb_build_object('rows',report,'failures',failures,'checked',checked,'as_of',statement_timestamp(),'role',who,'pos_store',CASE WHEN pos_ok THEN store_id END,'adjustment_warehouses',(SELECT coalesce(jsonb_agg(jsonb_build_object('id',w.id,'name',w.name)),'[]') FROM public.warehouses w WHERE w.is_active AND who IN ('owner','admin','warehouse_manager') AND public.wms_can_operate(w.id) IS TRUE));
END
$f$;
REVOKE ALL ON FUNCTION public.wms_action_center_v1() FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.wms_action_center_v1() TO authenticated;
COMMIT;
