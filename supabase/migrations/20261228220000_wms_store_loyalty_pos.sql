-- Kandidat lokal. Tidak mengaktifkan program. Jangan gunakan sebagai rilis.
BEGIN;
SET LOCAL lock_timeout='3s';
-- Isolated QA candidate. Not a deployment migration.
CREATE FUNCTION public.wms_loyalty_quote_math_v1(
 p_net_prices bigint[], p_qty integer[], p_redeem bigint, p_balance bigint,
 p_earn_step bigint, p_redeem_value bigint, p_minimum bigint
) RETURNS jsonb LANGUAGE plpgsql IMMUTABLE SET search_path='' AS $$
DECLARE n int; i int; gross numeric:=0; capacity numeric:=0; prefix numeric:=0;
 cap numeric; alloc bigint; line_net bigint; due bigint; rows jsonb:='[]';
BEGIN
 n:=cardinality(p_net_prices);
 IF n IS NULL OR n NOT BETWEEN 1 AND 100 OR cardinality(p_qty) IS DISTINCT FROM n
 OR array_lower(p_net_prices,1) IS DISTINCT FROM 1 OR array_lower(p_qty,1) IS DISTINCT FROM 1
 OR array_ndims(p_net_prices) IS DISTINCT FROM 1 OR array_ndims(p_qty) IS DISTINCT FROM 1
 OR p_redeem IS NULL OR p_balance IS NULL OR p_redeem<0 OR p_redeem>greatest(p_balance,0)
 OR p_earn_step IS NULL OR p_earn_step<=0 OR p_redeem_value IS NULL OR p_redeem_value<=0 OR p_redeem_value>p_earn_step
 OR p_minimum IS NULL OR p_minimum<=0 OR (p_redeem>0 AND p_redeem<p_minimum)
 THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Aturan atau jumlah poin tidak valid'; END IF;
 FOR i IN 1..n LOOP
   IF p_net_prices[i] IS NULL OR p_net_prices[i]<0 OR p_qty[i] IS NULL OR p_qty[i] NOT BETWEEN 1 AND 9999
   THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Baris penjualan tidak valid'; END IF;
   gross:=gross+p_net_prices[i]::numeric*p_qty[i];
   capacity:=capacity+(p_net_prices[i]/p_redeem_value)::numeric*p_qty[i];
 END LOOP;
 IF gross>9007199254740991 OR p_redeem>capacity
 THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Nilai belanja atau penukaran tidak valid'; END IF;
 FOR i IN 1..n LOOP
   cap:=(p_net_prices[i]/p_redeem_value)::numeric*p_qty[i];
   alloc:=CASE WHEN capacity=0 THEN 0 ELSE div(p_redeem::numeric*(prefix+cap),capacity)-div(p_redeem::numeric*prefix,capacity) END;
   prefix:=prefix+cap;
   line_net:=p_net_prices[i]*p_qty[i]-alloc*p_redeem_value;
   rows:=rows||jsonb_build_array(jsonb_build_object('line',i,'unit_net_before_points',p_net_prices[i],'qty',p_qty[i],'spent',alloc,'net',line_net));
 END LOOP;
 due:=gross-p_redeem::numeric*p_redeem_value;
 RETURN jsonb_build_object('gross_after_promos',gross,'spent',p_redeem,'discount',p_redeem::numeric*p_redeem_value,'total',due,'earned',due/p_earn_step,'lines',rows);
END;
$$;
REVOKE ALL ON FUNCTION public.wms_loyalty_quote_math_v1(bigint[],integer[],bigint,bigint,bigint,bigint,bigint) FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.wms_loyalty_refund_line_math_v1(
 p_unit_net_before_points bigint,p_qty int,p_spent bigint,p_point_value bigint,p_prior_qty int,p_return_qty int
) RETURNS jsonb LANGUAGE plpgsql IMMUTABLE SET search_path='' AS $$
DECLARE restored bigint;
BEGIN
 IF p_unit_net_before_points IS NULL OR p_unit_net_before_points<0 OR p_qty IS NULL OR p_qty NOT BETWEEN 1 AND 9999
  OR p_prior_qty IS NULL OR p_prior_qty NOT BETWEEN 0 AND p_qty
  OR p_return_qty IS NULL OR p_return_qty NOT BETWEEN 1 AND p_qty-p_prior_qty
  OR p_point_value IS NULL OR p_point_value<=0 OR p_spent IS NULL OR p_spent<0
  OR p_spent>(p_unit_net_before_points/p_point_value)::numeric*p_qty
  OR p_unit_net_before_points::numeric*p_qty>9007199254740991
 THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Snapshot atau jumlah retur tidak valid'; END IF;
 restored:=div(p_spent::numeric*(p_prior_qty+p_return_qty),p_qty)-div(p_spent::numeric*p_prior_qty,p_qty);
 RETURN jsonb_build_object('restore',restored,'refund',p_unit_net_before_points*p_return_qty-restored*p_point_value);
END;
$$;
REVOKE ALL ON FUNCTION public.wms_loyalty_refund_line_math_v1(bigint,int,bigint,bigint,int,int) FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.wms_loyalty_reverse_math_v1(
 p_original_net bigint,p_prior_refund bigint,p_current_refund bigint,p_earn_step bigint
) RETURNS bigint LANGUAGE plpgsql IMMUTABLE SET search_path='' AS $$
BEGIN
 IF p_original_net IS NULL OR p_original_net<0 OR p_prior_refund IS NULL OR p_prior_refund NOT BETWEEN 0 AND p_original_net
  OR p_current_refund IS NULL OR p_current_refund NOT BETWEEN 0 AND p_original_net-p_prior_refund
  OR p_earn_step IS NULL OR p_earn_step<=0
 THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Nominal koreksi tidak valid'; END IF;
 RETURN (p_original_net-p_prior_refund)/p_earn_step-(p_original_net-p_prior_refund-p_current_refund)/p_earn_step;
END;
$$;
REVOKE ALL ON FUNCTION public.wms_loyalty_reverse_math_v1(bigint,bigint,bigint,bigint) FROM PUBLIC,anon,authenticated,service_role;

-- Local candidate only. The private functions must be invoked in the existing
-- authenticated sale/cancel/correction transaction, never by the cashier directly.
CREATE TABLE public.wms_loyalty_accounts_v2 (
 customer uuid PRIMARY KEY,
 signed_points bigint NOT NULL DEFAULT 0,
 enrolled_by uuid REFERENCES public.profiles(id),
 opted_in_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 CHECK (signed_points BETWEEN -9007199254740991 AND 9007199254740991)
);
CREATE TABLE public.wms_loyalty_requests_v2 (
 id uuid PRIMARY KEY, customer uuid NOT NULL REFERENCES public.wms_loyalty_accounts_v2,
 scope jsonb NOT NULL, spent bigint NOT NULL CHECK(spent>=0),
 earned bigint NOT NULL CHECK(earned>=0),
 state text NOT NULL CHECK(state IN ('prepared','sold','cancelled')),
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX wms_loyalty_prepared_customer ON public.wms_loyalty_requests_v2(customer) WHERE state='prepared';
CREATE TABLE public.wms_loyalty_corrections_v2 (
 id uuid PRIMARY KEY, sale uuid NOT NULL REFERENCES public.wms_loyalty_requests_v2,
 restored bigint NOT NULL CHECK(restored>=0), reversed bigint NOT NULL CHECK(reversed>=0),
 created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.wms_loyalty_accounts_v2 ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.wms_loyalty_requests_v2 ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.wms_loyalty_corrections_v2 ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.wms_loyalty_accounts_v2,public.wms_loyalty_requests_v2,public.wms_loyalty_corrections_v2 FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.wms_loyalty_payment_v2(
 op text, cid uuid, rq uuid, context jsonb, use_points bigint, earn_points bigint
) RETURNS text LANGUAGE plpgsql VOLATILE SET search_path='' AS $$
DECLARE
 acct public.wms_loyalty_accounts_v2%ROWTYPE;
 prior public.wms_loyalty_requests_v2%ROWTYPE;
 reserved numeric;
BEGIN
 IF op IS NULL OR op NOT IN ('prepare','settle','cancel') OR cid IS NULL OR rq IS NULL
 OR jsonb_typeof(context) IS DISTINCT FROM 'object' OR use_points IS NULL OR use_points<0
 OR earn_points IS NULL OR earn_points<0 THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Request poin tidak valid'; END IF;
 SELECT * INTO STRICT acct FROM public.wms_loyalty_accounts_v2 WHERE customer=cid FOR UPDATE;
 SELECT * INTO prior FROM public.wms_loyalty_requests_v2 WHERE id=rq;
 IF FOUND THEN
  IF prior.customer<>cid OR prior.scope<>context OR prior.spent<>use_points OR prior.earned<>earn_points THEN
   RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Isi request pembayaran berubah';
  END IF;
  IF (op='prepare' AND prior.state='prepared') OR (op='settle' AND prior.state='sold') OR (op='cancel' AND prior.state='cancelled') THEN
   RETURN prior.state;
  END IF;
  IF prior.state<>'prepared' OR op='prepare' THEN
   RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Status request pembayaran tidak sesuai';
  END IF;
  IF op='settle' THEN
   UPDATE public.wms_loyalty_accounts_v2 SET signed_points=signed_points-use_points+earn_points WHERE customer=cid;
   UPDATE public.wms_loyalty_requests_v2 SET state='sold' WHERE id=rq;
   RETURN 'sold';
  END IF;
  UPDATE public.wms_loyalty_requests_v2 SET state='cancelled' WHERE id=rq;
  RETURN 'cancelled';
 END IF;
 IF op<>'prepare' THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Pembayaran belum disiapkan'; END IF;
 SELECT coalesce(sum(spent),0) INTO reserved FROM public.wms_loyalty_requests_v2 WHERE customer=cid AND state='prepared';
 IF use_points>greatest(acct.signed_points::numeric-reserved,0) THEN
  RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Poin sudah dipakai di transaksi lain';
 END IF;
 INSERT INTO public.wms_loyalty_requests_v2(id,customer,scope,spent,earned,state)
 VALUES(rq,cid,context,use_points,earn_points,'prepared');
 RETURN 'prepared';
END;
$$;
REVOKE ALL ON FUNCTION public.wms_loyalty_payment_v2(text,uuid,uuid,jsonb,bigint,bigint) FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.wms_loyalty_correct_v2(
 cid uuid, sale_id uuid, case_id uuid, give_back bigint, reverse_earn bigint
) RETURNS boolean LANGUAGE plpgsql VOLATILE SET search_path='' AS $$
DECLARE
 ref public.wms_loyalty_requests_v2%ROWTYPE;
 prev public.wms_loyalty_corrections_v2%ROWTYPE;
 r numeric; e numeric;
BEGIN
 IF cid IS NULL OR sale_id IS NULL OR case_id IS NULL OR give_back IS NULL OR give_back<0 OR reverse_earn IS NULL OR reverse_earn<0
 THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Koreksi poin tidak sah'; END IF;
 PERFORM 1 FROM public.wms_loyalty_accounts_v2 WHERE customer=cid FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Akun poin tidak ditemukan'; END IF;
 SELECT * INTO STRICT ref FROM public.wms_loyalty_requests_v2 WHERE id=sale_id AND customer=cid AND state='sold';
 SELECT * INTO prev FROM public.wms_loyalty_corrections_v2 WHERE id=case_id;
 IF FOUND THEN
  IF prev.sale<>sale_id OR prev.restored<>give_back OR prev.reversed<>reverse_earn
  THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Isi koreksi poin berubah'; END IF;
  RETURN false;
 END IF;
 SELECT coalesce(sum(restored),0),coalesce(sum(reversed),0) INTO r,e FROM public.wms_loyalty_corrections_v2 WHERE sale=sale_id;
 IF r+give_back>ref.spent OR e+reverse_earn>ref.earned
 THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Koreksi melebihi poin struk asal'; END IF;
 INSERT INTO public.wms_loyalty_corrections_v2 VALUES(case_id,sale_id,give_back,reverse_earn);
 UPDATE public.wms_loyalty_accounts_v2 SET signed_points=signed_points+give_back-reverse_earn WHERE customer=cid;
 RETURN true;
END;
$$;
REVOKE ALL ON FUNCTION public.wms_loyalty_correct_v2(uuid,uuid,uuid,bigint,bigint) FROM PUBLIC,anon,authenticated,service_role;

-- Local candidate. Never uses the legacy pos_store_control.loyalty switch.
CREATE TABLE public.wms_loyalty_live_rule_v2(
 warehouse_id uuid PRIMARY KEY,
 revision integer NOT NULL,
 enabled boolean NOT NULL DEFAULT false,
 updated_by uuid NOT NULL REFERENCES public.profiles(id),
 updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 FOREIGN KEY(warehouse_id,revision) REFERENCES public.wms_store_loyalty_rule_drafts(warehouse_id,revision)
);
CREATE TABLE public.wms_loyalty_live_audit_v2(
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 warehouse_id uuid NOT NULL, revision int NOT NULL, enabled boolean NOT NULL,
 actor uuid NOT NULL REFERENCES public.profiles(id),
 occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 FOREIGN KEY(warehouse_id,revision) REFERENCES public.wms_store_loyalty_rule_drafts(warehouse_id,revision)
);
ALTER TABLE public.wms_loyalty_live_rule_v2 ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.wms_loyalty_live_audit_v2 ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.wms_loyalty_live_rule_v2,public.wms_loyalty_live_audit_v2 FROM PUBLIC,anon,authenticated,service_role;
-- Publication does not grant a capability to activate. That capability belongs to
-- a later reviewed and tested POS integration; there is no direct client writer here.
CREATE FUNCTION public.wms_loyalty_stage_rule_v2(p_revision int)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE actor uuid:=auth.uid(); target uuid; d public.wms_store_loyalty_rule_drafts%ROWTYPE;
BEGIN
 IF actor IS NULL OR NOT EXISTS(SELECT FROM public.profiles WHERE id=actor AND is_active AND role::text IN ('owner','admin'))
 THEN RAISE EXCEPTION 'Hanya Owner atau Admin STORE'; END IF;
 SELECT c.warehouse_id INTO STRICT target FROM public.wms_warehouse_config c JOIN public.warehouses w ON w.id=c.warehouse_id
 WHERE c.warehouse_key='STORE' AND w.is_active;
 IF public.wms_can_operate(target) IS NOT TRUE OR public.wms_v675_financial_read() IS NOT TRUE
 OR NOT EXISTS(SELECT FROM public.pos_store_control WHERE singleton AND crm AND sales AND NOT loyalty)
 THEN RAISE EXCEPTION 'Akses penerbitan atau status STORE tidak sesuai'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('store-loyalty-draft:'||target::text,0));
 SELECT * INTO d FROM public.wms_store_loyalty_rule_drafts WHERE warehouse_id=target ORDER BY revision DESC LIMIT 1;
 IF d.revision IS NULL OR d.revision IS DISTINCT FROM p_revision THEN
  RAISE EXCEPTION 'Draf berubah atau belum disimpan; muat ulang dahulu'; END IF;
 IF EXISTS(SELECT FROM public.wms_loyalty_live_rule_v2 WHERE warehouse_id=target AND enabled)
 THEN RAISE EXCEPTION 'Loyalty sudah aktif; tidak dapat mengganti aturan dari tahap persiapan'; END IF;
 INSERT INTO public.wms_loyalty_live_rule_v2 AS l(warehouse_id,revision,enabled,updated_by)
 VALUES(target,d.revision,false,actor)
 ON CONFLICT(warehouse_id) DO UPDATE SET revision=excluded.revision,updated_at=clock_timestamp(),updated_by=actor
 WHERE NOT l.enabled AND l.revision<>excluded.revision;
 IF FOUND THEN
  INSERT INTO public.wms_loyalty_live_audit_v2(warehouse_id,revision,enabled,actor) VALUES(target,d.revision,false,actor);
 END IF;
 RETURN jsonb_build_object('staged',true,'enabled',false,'revision',d.revision,'earn_step',d.earn_step,'redeem_value',d.redeem_value,'minimum_redeem',d.minimum_redeem);
END;
$$;
REVOKE ALL ON FUNCTION public.wms_loyalty_stage_rule_v2(int) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.wms_loyalty_stage_rule_v2(int) TO authenticated;

-- Quote only from canonical native POS receipt lines after native stock/promo validation.
CREATE FUNCTION public.wms_loyalty_line_net_v3(l jsonb,n integer)
RETURNS bigint LANGUAGE plpgsql IMMUTABLE STRICT SET search_path='' AS $$
DECLARE q int:=(l->>'qty')::int; p bigint:=public.wms_pos_promo_integral_rupiah_v1(l->'price');
 k int:=coalesce((l->>'participants')::int,0); d bigint; net bigint;
BEGIN
 IF n<0 OR n>q OR q<1 OR k<0 OR k>q THEN RAISE EXCEPTION 'Jumlah alokasi Loyalty tidak sah'; END IF;
 IF NOT l ? 'net' THEN RETURN p*n; END IF;
 net:=public.wms_pos_promo_integral_rupiah_v1(l->'net');
 IF k=0 THEN RETURN div(net::numeric*n,q)::bigint; END IF;
 d:=public.wms_pos_promo_integral_rupiah_v1(l->'discount');
 RETURN p*n-ceil(d::numeric*least(n,k)/k)::bigint;
END;
$$;
REVOKE ALL ON FUNCTION public.wms_loyalty_line_net_v3(jsonb,integer) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.wms_loyalty_pos_quote_v3(base jsonb, due bigint, spent bigint, available bigint, step bigint, point_value bigint, min_redeem int)
RETURNS jsonb LANGUAGE plpgsql IMMUTABLE SET search_path='' AS $$
DECLARE l jsonb; out_lines jsonb:='[]'; pts bigint; n bigint; c numeric; prefix numeric:=0; capacity numeric:=0;
 line_idx int:=0; qty int; k int; full_net bigint; min_unit bigint; verified numeric:=0; due_after bigint;
BEGIN
 IF jsonb_typeof(base) IS DISTINCT FROM 'array' OR jsonb_array_length(base) NOT BETWEEN 1 AND 100
 OR due IS NULL OR due<0 OR spent IS NULL OR spent<0 OR available IS NULL OR spent>greatest(available,0)
 OR step IS NULL OR point_value IS NULL OR point_value<1 OR step<point_value OR min_redeem IS NULL OR min_redeem<1
 OR (spent<>0 AND spent<min_redeem) THEN RAISE EXCEPTION 'Jumlah atau aturan penukaran poin tidak valid'; END IF;
 FOR l IN SELECT value FROM jsonb_array_elements(base) LOOP
   qty:=(l->>'qty')::int; k:=coalesce((l->>'participants')::int,0);
   full_net:=public.wms_loyalty_line_net_v3(l,qty);
   IF l ? 'net' AND full_net IS DISTINCT FROM public.wms_pos_promo_integral_rupiah_v1(l->'net') THEN RAISE EXCEPTION 'Alokasi promo berubah'; END IF;
   min_unit:=CASE WHEN k>0 THEN public.wms_loyalty_line_net_v3(l,1) ELSE full_net/qty END;
   IF min_unit IS NULL OR min_unit<0 THEN RAISE EXCEPTION 'Alokasi harga promo tidak sah'; END IF;
   verified:=verified+full_net;
   capacity:=capacity+(min_unit/point_value)::numeric*qty;
   out_lines:=out_lines||jsonb_build_array((l-'movement')||jsonb_build_object('capacity',(min_unit/point_value)::numeric*qty,'base_net',full_net));
 END LOOP;
 IF verified IS DISTINCT FROM due::numeric OR spent>capacity OR spent::numeric*point_value>due THEN RAISE EXCEPTION 'Poin melebihi batas barang yang dibayar'; END IF;
 base:=out_lines; out_lines:='[]'; due_after:=due-spent*point_value;
 FOR l IN SELECT value FROM jsonb_array_elements(base) LOOP
   line_idx:=line_idx+1;c:=(l->>'capacity')::numeric;
   pts:=CASE WHEN capacity=0 THEN 0 ELSE div(spent::numeric*(prefix+c),capacity)-div(spent::numeric*prefix,capacity) END;
   prefix:=prefix+c;n:=(l->>'base_net')::bigint-pts*point_value;
   out_lines:=out_lines||jsonb_build_array(jsonb_build_object('line',line_idx,'qty',l->'qty','spent',pts,'net',n,'base_line',l-'capacity'));
 END LOOP;
 RETURN jsonb_build_object('total',due_after,'spent',spent,'earned',due_after/step,'discount',spent*point_value,'lines',out_lines);
END;
$$;
REVOKE ALL ON FUNCTION public.wms_loyalty_pos_quote_v3(jsonb,bigint,bigint,bigint,bigint,bigint,integer) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.wms_loyalty_pos_refund_line_v3(orig jsonb, point_value bigint, already int, units int)
RETURNS jsonb LANGUAGE plpgsql IMMUTABLE STRICT SET search_path='' AS $$
DECLARE restored bigint; amount bigint; q int:=(orig->>'qty')::int; pts bigint:=(orig->>'spent')::bigint;
BEGIN
 IF NOT orig ? 'base_line' THEN
   RETURN public.wms_loyalty_refund_line_math_v1((orig->>'unit_net_before_points')::bigint,q,pts,point_value,already,units);
 END IF;
 IF already<0 OR units<1 OR already+units>q THEN RAISE EXCEPTION 'Jumlah retur poin tidak sah'; END IF;
 restored:=div(pts::numeric*(already+units),q)-div(pts::numeric*already,q);
 amount:=public.wms_loyalty_line_net_v3(orig->'base_line',already+units)
        -public.wms_loyalty_line_net_v3(orig->'base_line',already)-restored*point_value;
 IF amount<0 THEN RAISE EXCEPTION 'Nilai retur poin tidak sah'; END IF;
 RETURN jsonb_build_object('restore',restored,'refund',amount);
END;
$$;
REVOKE ALL ON FUNCTION public.wms_loyalty_pos_refund_line_v3(jsonb,bigint,integer,integer) FROM PUBLIC,anon,authenticated,service_role;

-- Private receipt bridge. Assumes trusted POS calls in the same sale/correction transaction.
CREATE TABLE public.wms_loyalty_receipts_v2 (
 sale uuid PRIMARY KEY REFERENCES public.wms_loyalty_requests_v2(id),
 rule_revision int NOT NULL CHECK(rule_revision>0), earn_step bigint NOT NULL CHECK(earn_step>0),
 point_value bigint NOT NULL CHECK(point_value>0), net bigint NOT NULL CHECK(net>=0),
 allocation jsonb NOT NULL CHECK(jsonb_typeof(allocation)='array')
);
CREATE TABLE public.wms_loyalty_returns_v2 (
 correction uuid PRIMARY KEY REFERENCES public.wms_loyalty_corrections_v2(id),
 sale uuid NOT NULL REFERENCES public.wms_loyalty_receipts_v2(sale),
 parts jsonb NOT NULL CHECK(jsonb_typeof(parts)='array'), refund bigint NOT NULL CHECK(refund>=0),
 breakdown jsonb NOT NULL CHECK(jsonb_typeof(breakdown)='object')
);
CREATE INDEX wms_loyalty_returns_by_sale_v2 ON public.wms_loyalty_returns_v2(sale);
ALTER TABLE public.wms_loyalty_receipts_v2 ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.wms_loyalty_returns_v2 ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.wms_loyalty_receipts_v2,public.wms_loyalty_returns_v2 FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.wms_loyalty_receipt_v2(
 cid uuid,rq uuid, snapshot jsonb, movement_ids bigint[]
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SET search_path='' AS $$
DECLARE q jsonb:=snapshot->'quote'; a jsonb:='[]'; i int; x jsonb; old_a jsonb;
 rule_no int:=(snapshot->>'revision')::int; step bigint:=(snapshot->>'earn_step')::bigint;
 value bigint:=(snapshot->>'point_value')::bigint; net_amt bigint:=(q->>'total')::bigint;
BEGIN
 IF jsonb_typeof(q->'lines') IS DISTINCT FROM 'array' OR movement_ids IS NULL
 OR cardinality(movement_ids)<>jsonb_array_length(q->'lines') OR cardinality(movement_ids) NOT BETWEEN 1 AND 100
 OR array_ndims(movement_ids) IS DISTINCT FROM 1 OR array_lower(movement_ids,1) IS DISTINCT FROM 1
 OR EXISTS (SELECT 1 FROM unnest(movement_ids) AS v WHERE v IS NULL OR v<=0)
 OR EXISTS (SELECT 1 FROM unnest(movement_ids) AS v GROUP BY v HAVING count(*)>1)
 OR rule_no IS NULL OR rule_no<=0 OR step IS NULL OR step<=0 OR value IS NULL OR value<=0 OR net_amt IS NULL
 THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Snapshot struk poin tidak sah'; END IF;
 FOR i IN 1..cardinality(movement_ids) LOOP
  x:=q->'lines'->(i-1);
  IF (x->>'line')::int IS DISTINCT FROM i THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Urutan struk poin berubah'; END IF;
  a:=a||jsonb_build_array(x||jsonb_build_object('movement',movement_ids[i]));
 END LOOP;
 IF (SELECT sum((z->>'net')::bigint) FROM jsonb_array_elements(a) z) IS DISTINCT FROM net_amt::numeric
 THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Total alokasi struk poin berbeda'; END IF;
 PERFORM public.wms_loyalty_payment_v2('settle',cid,rq,snapshot,(q->>'spent')::bigint,(q->>'earned')::bigint);
 INSERT INTO public.wms_loyalty_receipts_v2 VALUES(rq,rule_no,step,value,net_amt,a) ON CONFLICT(sale) DO NOTHING;
 SELECT allocation INTO STRICT old_a FROM public.wms_loyalty_receipts_v2 WHERE sale=rq;
 IF old_a<>a THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Baris struk sudah dibukukan berbeda'; END IF;
 RETURN q||jsonb_build_object('lines',a,'revision',rule_no);
END;
$$;
CREATE FUNCTION public.wms_loyalty_return_v2(
 cid uuid,sale_id uuid,case_id uuid,p_parts jsonb,p_apply boolean
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SET search_path='' AS $$
DECLARE s public.wms_loyalty_receipts_v2%ROWTYPE;
 old public.wms_loyalty_returns_v2%ROWTYPE;
 normalized jsonb; part jsonb; orig jsonb; l jsonb;
 before_qty int; prior_refund bigint; give_back bigint:=0; reverse_earn bigint; refund_amt bigint:=0; rows jsonb:='[]'; result jsonb;
BEGIN
 IF case_id IS NULL OR p_apply IS NULL OR jsonb_typeof(p_parts) IS DISTINCT FROM 'array'
 OR jsonb_array_length(p_parts) NOT BETWEEN 1 AND 100
 OR EXISTS(SELECT FROM jsonb_array_elements(p_parts) z WHERE jsonb_typeof(z) IS DISTINCT FROM 'object'
     OR z-ARRAY['movement','qty']<>'{}'::jsonb OR coalesce(z->>'movement','') !~ '^[1-9][0-9]{0,17}$'
     OR coalesce(z->>'qty','') !~ '^[1-9][0-9]{0,3}$')
 OR EXISTS(SELECT FROM jsonb_array_elements(p_parts) z GROUP BY z->>'movement' HAVING count(*)>1)
 THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Baris retur poin tidak valid'; END IF;
 SELECT jsonb_agg(jsonb_build_object('movement',(x->>'movement')::bigint,'qty',(x->>'qty')::int) ORDER BY (x->>'movement')::bigint)
 INTO normalized FROM jsonb_array_elements(p_parts) x;
 PERFORM 1 FROM public.wms_loyalty_accounts_v2 WHERE customer=cid FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Akun poin tidak ditemukan'; END IF;
 SELECT r.* INTO STRICT s FROM public.wms_loyalty_receipts_v2 r JOIN public.wms_loyalty_requests_v2 q ON q.id=r.sale
 WHERE r.sale=sale_id AND q.customer=cid AND q.state='sold';
 SELECT * INTO old FROM public.wms_loyalty_returns_v2 WHERE correction=case_id;
 IF FOUND THEN
  IF old.sale<>sale_id OR old.parts<>normalized THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Data koreksi berbeda'; END IF;
  RETURN old.breakdown;
 END IF;
 SELECT coalesce(sum(r.refund),0) INTO prior_refund FROM public.wms_loyalty_returns_v2 r WHERE r.sale=sale_id;
 FOR part IN SELECT value FROM jsonb_array_elements(normalized) LOOP
  SELECT x INTO STRICT orig FROM jsonb_array_elements(s.allocation) x WHERE x->>'movement'=part->>'movement';
  SELECT coalesce(sum((x->>'qty')::int),0) INTO before_qty FROM public.wms_loyalty_returns_v2 r
    CROSS JOIN LATERAL jsonb_array_elements(r.parts) x WHERE r.sale=sale_id AND x->>'movement'=part->>'movement';
  l:=public.wms_loyalty_pos_refund_line_v3(orig,s.point_value,before_qty,(part->>'qty')::int);
  refund_amt:=refund_amt+(l->>'refund')::bigint;
  give_back:=give_back+(l->>'restore')::bigint;
  rows:=rows||jsonb_build_array(part||l);
 END LOOP;
 reverse_earn:=public.wms_loyalty_reverse_math_v1(s.net,prior_refund,refund_amt,s.earn_step);
 result:=jsonb_build_object('refund',refund_amt,'restore',give_back,'reverse_earn',reverse_earn,'lines',rows);
 IF p_apply THEN
  PERFORM public.wms_loyalty_correct_v2(cid,sale_id,case_id,give_back,reverse_earn);
  INSERT INTO public.wms_loyalty_returns_v2 VALUES(case_id,sale_id,normalized,refund_amt,result);
 END IF;
 RETURN result;
END;
$$;
REVOKE ALL ON FUNCTION public.wms_loyalty_receipt_v2(uuid,uuid,jsonb,bigint[]) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.wms_loyalty_return_v2(uuid,uuid,uuid,jsonb,boolean) FROM PUBLIC,anon,authenticated,service_role;

-- Attach to the existing payments journal, without changing regular orders.
CREATE FUNCTION public.wms_loyalty_payment_journal_guard_v2()
RETURNS trigger LANGUAGE plpgsql SET search_path='' AS $$
DECLARE h public.wms_loyalty_requests_v2%ROWTYPE;
BEGIN
 SELECT * INTO h FROM public.wms_loyalty_requests_v2 WHERE id=NEW.request_id;
 IF NOT FOUND THEN RETURN NEW; END IF;
 IF NEW.state='replaced' AND h.state='prepared' AND h.spent>0 THEN
  RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Pesanan masih menahan poin. Selesaikan atau batalkan resmi sebelum membuat pembayaran baru.';
 END IF;
 IF NEW.state='paid_pending' AND h.state NOT IN ('prepared','sold') THEN
  RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Poin sudah dilepas. Cocokkan pembayaran dengan supervisor, jangan tagih ulang.';
 END IF;
 IF NEW.state='posted' AND h.state<>'sold' THEN
  RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Struk dan poin belum tercatat bersamaan.';
 END IF;
 RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.wms_loyalty_payment_journal_guard_v2() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER wms_loyalty_payment_journal_guard_v2 BEFORE UPDATE OF state ON public.pos_payment_attempts_v1
 FOR EACH ROW WHEN (OLD.state IS DISTINCT FROM NEW.state) EXECUTE FUNCTION public.wms_loyalty_payment_journal_guard_v2();

CREATE FUNCTION public.wms_loyalty_cancel_confirmed_v2()
RETURNS trigger LANGUAGE plpgsql SET search_path='' AS $$
DECLARE h public.wms_loyalty_requests_v2%ROWTYPE;
BEGIN
 SELECT * INTO h FROM public.wms_loyalty_requests_v2 WHERE id=NEW.request_id;
 IF NOT FOUND THEN RETURN NEW; END IF;
 -- The existing cancel RPC holds the request advisory lock. Do not allow passive
 -- draft expiry or an unresolved external payment to release reserved points.
 IF NEW.decided_at IS NULL OR NEW.decided_by IS NULL OR NEW.decided_by=NEW.cashier_id
 OR NOT EXISTS (SELECT FROM public.pos_payment_attempts_v1 p WHERE p.request_id=NEW.request_id
      AND p.warehouse_id=NEW.warehouse_id AND p.cashier_id=NEW.cashier_id)
 OR EXISTS (SELECT FROM public.pos_payment_attempts_v1 p WHERE p.request_id=NEW.request_id AND p.state IN ('paid_pending','posted'))
 THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Poin belum boleh dilepas. Cek status pembayaran.';
 END IF;
 PERFORM public.wms_loyalty_payment_v2('cancel',h.customer,h.id,h.scope,h.spent,h.earned);
 UPDATE public.pos_payment_attempts_v1 SET state='replaced',changed_at=clock_timestamp()
 WHERE request_id=NEW.request_id AND state='prepared';
 RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.wms_loyalty_cancel_confirmed_v2() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER wms_loyalty_cancel_confirmed_v2 AFTER UPDATE OF state ON public.pos_checkout_cancel_requests
 FOR EACH ROW WHEN (OLD.state IS DISTINCT FROM NEW.state AND NEW.state='cancelled') EXECUTE FUNCTION public.wms_loyalty_cancel_confirmed_v2();

DO $wire$
DECLARE
 fn regprocedure:='public.wms_pos_store_v1(text,jsonb)'::regprocedure;
 src text:=pg_get_functiondef(fn); a record;
BEGIN
 IF EXISTS(SELECT FROM public.pos_store_control WHERE singleton AND loyalty)
 THEN RAISE EXCEPTION 'Loyalty lama aktif. Jangan instal kandidat.'; END IF;
 FOR a IN SELECT * FROM (VALUES
  ($loyA$ deal jsonb; detail jsonb; prior_qty int; credit bigint;$loyA$,$loyB$ deal jsonb; detail jsonb; prior_qty int; credit bigint;
 loyalty_rule record; loyalty_on boolean:=false; loyalty_sale boolean:=false;
 loyalty_available bigint; loyalty_snap jsonb; loyalty_q jsonb; loyalty_parts jsonb;
 loyalty_existing public.wms_loyalty_requests_v2%ROWTYPE; loyalty_correction jsonb;
 loyalty_line jsonb; loyalty_return_line jsonb; loyalty_posted jsonb;$loyB$,1),
  ($loyA$ SELECT * INTO STRICT cfg FROM public.pos_store_control WHERE singleton FOR SHARE;$loyA$,$loyB$ SELECT * INTO STRICT cfg FROM public.pos_store_control WHERE singleton FOR SHARE;
 SELECT d.* INTO loyalty_rule FROM public.wms_loyalty_live_rule_v2 l
 JOIN public.wms_store_loyalty_rule_drafts d USING(warehouse_id,revision)
 WHERE l.warehouse_id=wh AND l.enabled FOR SHARE OF l;
 loyalty_on:=FOUND AND cfg.sales AND cfg.crm AND cfg.store_reversals AND NOT cfg.loyalty
  AND (who NOT IN ('sales_coordinator','operational_manager') OR supervisor_ok OR added_checkout);$loyB$,1),
  ($loyA$'loyalty',cfg.loyalty AND supervisor_ok,'earn_step',cfg.earn_step,'redeem_value',cfg.redeem_value,$loyA$,$loyB$'loyalty',cfg.loyalty AND supervisor_ok,'loyalty_v2',loyalty_on,
 'earn_step',CASE WHEN loyalty_on THEN loyalty_rule.earn_step ELSE cfg.earn_step END,
 'redeem_value',CASE WHEN loyalty_on THEN loyalty_rule.redeem_value ELSE cfg.redeem_value END,
 'minimum_redeem',CASE WHEN loyalty_on THEN loyalty_rule.minimum_redeem END,$loyB$,1),
  ($loyA$'prepare_payment','close','history','find','create')$loyA$,$loyB$'prepare_payment','close','history','find','create','join')$loyB$,2),
  ($loyA$'checkout','prepare_payment','find','create') THEN PERFORM public.wms_store_access_lock$loyA$,$loyB$'checkout','prepare_payment','find','create','join') THEN PERFORM public.wms_store_access_lock$loyB$,2),
  ($loyA$(op='join' OR (op IN ('find','create')$loyA$,$loyB$((op='join' AND NOT loyalty_on) OR (op IN ('find','create')$loyB$,1),
  ($loyA$ IF op='join' THEN
   IF NOT cfg.crm$loyA$,$loyB$ IF op='join' THEN
   IF loyalty_on THEN
     IF p->'opt_in' IS DISTINCT FROM 'true'::jsonb OR p-ARRAY['store','customer','opt_in']<>'{}'::jsonb
     THEN RAISE EXCEPTION 'Persetujuan Loyalty wajib'; END IF;
     PERFORM public.wms_require_live();
     cust:=(p->>'customer')::uuid;
     IF NOT EXISTS(SELECT FROM public.pos_store_customers c WHERE c.id=cust AND c.warehouse_id=wh
       AND c.created_at>=(SELECT min(a.occurred_at) FROM public.wms_loyalty_live_audit_v2 a WHERE a.warehouse_id=wh AND a.enabled))
        OR EXISTS(SELECT FROM public.pos_store_members WHERE customer_id=cust)
     THEN RAISE EXCEPTION 'Profil tidak memenuhi syarat Loyalty'; END IF;
     INSERT INTO public.wms_loyalty_accounts_v2(customer,enrolled_by) VALUES(cust,actor_id) ON CONFLICT DO NOTHING;
     SELECT greatest(a.signed_points-coalesce((SELECT sum(h.spent) FROM public.wms_loyalty_requests_v2 h
       WHERE h.customer=a.customer AND h.state='prepared'),0),0)::bigint INTO STRICT points
     FROM public.wms_loyalty_accounts_v2 a WHERE a.customer=cust;
     RETURN jsonb_build_object('id',cust,'balance',points);
   END IF;
   IF NOT cfg.crm$loyB$,1),
  ($loyA$'balance',CASE WHEN cfg.loyalty THEN m.balance END) FROM public.pos_store_customers c LEFT JOIN public.pos_store_members m ON m.customer_id=c.id WHERE c.phone=tel AND c.warehouse_id=wh)$loyA$,$loyB$'balance',CASE WHEN loyalty_on AND a.customer IS NOT NULL THEN greatest(a.signed_points-coalesce((
      SELECT sum(h.spent) FROM public.wms_loyalty_requests_v2 h WHERE h.customer=a.customer AND h.state='prepared'),0),0)
      WHEN cfg.loyalty THEN m.balance END) FROM public.pos_store_customers c LEFT JOIN public.pos_store_members m ON m.customer_id=c.id
      LEFT JOIN public.wms_loyalty_accounts_v2 a ON a.customer=c.id WHERE c.phone=tel AND c.warehouse_id=wh)$loyB$,1),
  ($loyA$ IF NOT supervisor_ok AND (coalesce((p->>'redeem')::bigint,0)<>0 OR
       (cust IS NOT NULL AND NOT (cfg.crm AND NOT cfg.loyalty)))$loyA$,$loyB$ SELECT * INTO loyalty_existing FROM public.wms_loyalty_requests_v2 WHERE id=req;
 loyalty_sale:=FOUND OR (loyalty_on AND cust IS NOT NULL AND
    EXISTS(SELECT FROM public.wms_loyalty_accounts_v2 WHERE customer=cust)
    AND NOT EXISTS(SELECT FROM public.pos_store_members WHERE customer_id=cust));
 IF loyalty_sale AND (cust IS NULL OR cfg.loyalty OR
    (loyalty_existing.id IS NOT NULL AND (loyalty_existing.customer IS DISTINCT FROM cust OR loyalty_existing.state<>'prepared'))
    OR (op='checkout' AND (loyalty_existing.id IS NULL OR NOT EXISTS (
        SELECT FROM public.pos_payment_attempts_v1 j WHERE j.request_id=req AND j.cashier_id=actor_id
         AND j.warehouse_id=wh AND j.state='paid_pending' AND j.paid_order=p))))
 THEN RAISE EXCEPTION 'Pembayaran Loyalty belum disiapkan'; END IF;
 IF NOT supervisor_ok AND ((NOT loyalty_sale AND coalesce((p->>'redeem')::bigint,0)<>0) OR
       (cust IS NOT NULL AND NOT (cfg.crm AND NOT cfg.loyalty)))$loyB$,1),
  ($loyA$ IF spend<0 OR spend>coalesce(points,0) OR (spend>0 AND NOT member)
 OR (member AND ((p->>'earn_step')::integer IS DISTINCT FROM cfg.earn_step
             OR (p->>'redeem_value')::integer IS DISTINCT FROM cfg.redeem_value)) THEN$loyA$,$loyB$ IF spend<0 OR (NOT loyalty_sale AND (spend>coalesce(points,0) OR (spend>0 AND NOT member)
 OR (member AND ((p->>'earn_step')::integer IS DISTINCT FROM cfg.earn_step
             OR (p->>'redeem_value')::integer IS DISTINCT FROM cfg.redeem_value)))) THEN$loyB$,1),
  ($loyA$ IF member THEN
   IF spend>gross/cfg.redeem_value$loyA$,$loyB$ IF loyalty_sale THEN
   IF loyalty_existing.id IS NOT NULL THEN
     loyalty_snap:=loyalty_existing.scope-'quote';
     loyalty_available:=loyalty_existing.spent;
   ELSE
     SELECT signed_points INTO STRICT loyalty_available FROM public.wms_loyalty_accounts_v2 WHERE customer=cust FOR UPDATE;
     loyalty_snap:=jsonb_build_object('revision',loyalty_rule.revision,'earn_step',loyalty_rule.earn_step,
       'point_value',loyalty_rule.redeem_value,'minimum_redeem',loyalty_rule.minimum_redeem,
       'draft',p-ARRAY['request','paid','confirmed'],'actor',actor_id);
   END IF;
   IF loyalty_snap->'draft' IS DISTINCT FROM (p-ARRAY['request','paid','confirmed'])
      OR loyalty_snap->>'actor' IS DISTINCT FROM actor_id::text
      OR (p->>'earn_step')::int IS DISTINCT FROM (loyalty_snap->>'earn_step')::int
      OR (p->>'redeem_value')::int IS DISTINCT FROM (loyalty_snap->>'point_value')::int THEN
     RAISE EXCEPTION 'Aturan poin atau isi pesanan berubah';
   END IF;
   loyalty_q:=public.wms_loyalty_pos_quote_v3(receipt_lines,total,spend,loyalty_available,
     (loyalty_snap->>'earn_step')::bigint,(loyalty_snap->>'point_value')::bigint,(loyalty_snap->>'minimum_redeem')::int);
   loyalty_snap:=loyalty_snap||jsonb_build_object('quote',loyalty_q);
   IF loyalty_existing.id IS NOT NULL AND loyalty_existing.scope IS DISTINCT FROM loyalty_snap THEN
      RAISE EXCEPTION 'Rincian poin berubah. Jangan tagih ulang.';
   END IF;
   total:=(loyalty_q->>'total')::bigint;
   earned:=(loyalty_q->>'earned')::bigint;
 ELSIF member THEN
   IF spend>gross/cfg.redeem_value$loyB$,1),
  ($loyA$ IF op='prepare_payment' THEN
   RETURN jsonb_build_object('request',req,'total',total,'shift',sid,'status','ready');
 END IF;
 result:=jsonb_build_object('request',req,'gross',gross,'spent',spend,'earned',earned,'balance',points,'total',total,'change',paid-total,'lines',receipt_lines);$loyA$,$loyB$ IF op='prepare_payment' THEN
   IF loyalty_sale THEN
     IF EXISTS(SELECT FROM public.pos_checkout_cancel_requests c WHERE c.request_id=req AND c.state IN ('pending','cancelled')) THEN
       RAISE EXCEPTION 'Pembatalan sedang diproses. Jangan terima pembayaran.';
     END IF;
     PERFORM public.wms_loyalty_payment_v2('prepare',cust,req,loyalty_snap,spend,earned);
   END IF;
   RETURN jsonb_build_object('request',req,'total',total,'shift',sid,'status','ready');
 END IF;
 IF loyalty_sale THEN
   loyalty_posted:=public.wms_loyalty_receipt_v2(cust,req,loyalty_snap,
     ARRAY(SELECT (x->>'movement')::bigint FROM jsonb_array_elements(receipt_lines) WITH ORDINALITY AS y(x,i) ORDER BY i));
   SELECT greatest(signed_points,0) INTO STRICT points FROM public.wms_loyalty_accounts_v2 WHERE customer=cust;
   SELECT jsonb_agg(x||jsonb_build_object('net',z->'net','loyalty_spent',z->'spent') ORDER BY i) INTO receipt_lines
     FROM jsonb_array_elements(receipt_lines) WITH ORDINALITY AS y(x,i)
     JOIN jsonb_array_elements(loyalty_posted->'lines') z ON z->>'movement'=x->>'movement';
 END IF;
 result:=jsonb_build_object('request',req,'gross',gross,'spent',spend,'earned',earned,'balance',points,'total',total,'change',paid-total,'lines',receipt_lines);
 IF loyalty_sale THEN result:=result||jsonb_build_object('loyalty_revision',loyalty_posted->'revision','loyalty_discount',loyalty_posted->'discount'); END IF;$loyB$,1),
  ($loyA$       doc:=old.receipt;
       IF op IN ('approve','decline')$loyA$,$loyB$       doc:=old.receipt;
       loyalty_sale:=EXISTS(SELECT FROM public.wms_loyalty_receipts_v2 r
          JOIN public.wms_loyalty_requests_v2 h ON h.id=r.sale WHERE r.sale=target AND h.customer=old.customer AND h.state='sold');
       IF op IN ('approve','decline')$loyB$,1),
  ($loyA$         IF coalesce((doc->>'earned')::bigint,0)<>0 OR coalesce((doc->>'spent')::bigint,0)<>0$loyA$,$loyB$         IF (NOT loyalty_sale AND (coalesce((doc->>'earned')::bigint,0)<>0 OR coalesce((doc->>'spent')::bigint,0)<>0$loyB$,1),
  ($loyA$OR NOT EXISTS (SELECT FROM public.pos_store_customers c WHERE c.id=old.customer AND c.warehouse_id=wh)))
          OR coalesce(doc->>'method','')$loyA$,$loyB$OR NOT EXISTS (SELECT FROM public.pos_store_customers c WHERE c.id=old.customer AND c.warehouse_id=wh)))))
          OR coalesce(doc->>'method','')$loyB$,1),
  ($loyA$         diff:=0; rec:='[]';
         FOR lin$loyA$,$loyB$         IF loyalty_sale THEN
           IF memo='Tukar' THEN RAISE EXCEPTION 'Untuk struk Loyalty, lakukan Retur lalu transaksi baru'; END IF;
           SELECT jsonb_agg(jsonb_build_object('movement',x->>'movement','qty',x->'qty')) INTO loyalty_parts FROM jsonb_array_elements(parts) x;
           loyalty_correction:=public.wms_loyalty_return_v2(old.customer,target,CASE WHEN op='request' THEN req ELSE job.id END,loyalty_parts,false);
         END IF;
         diff:=0; rec:='[]';
         FOR lin$loyB$,1),
  ($loyA$           IF doc ? 'promo' THEN
             IF (orig_line->>'participants')::int>0 THEN$loyA$,$loyB$           IF loyalty_sale THEN
             SELECT x INTO STRICT loyalty_return_line FROM jsonb_array_elements(loyalty_correction->'lines') x WHERE x->>'movement'=lin->>'movement';
             credit:=(loyalty_return_line->>'refund')::bigint;
             orig_line:=orig_line||jsonb_build_object('net',credit,'loyalty_restored',loyalty_return_line->'restore','offset',prior_qty);
           ELSIF doc ? 'promo' THEN
             IF (orig_line->>'participants')::int>0 THEN$loyB$,1),
  ($loyA$           pay:=doc->>'method';
           proof:=NULL;$loyA$,$loyB$           IF loyalty_sale THEN
             loyalty_correction:=public.wms_loyalty_return_v2(old.customer,target,job.id,loyalty_parts,true);
             IF diff IS DISTINCT FROM -(loyalty_correction->>'refund')::bigint THEN RAISE EXCEPTION 'Refund Loyalty tidak cocok'; END IF;
           END IF;
           pay:=doc->>'method';
           proof:=NULL;$loyB$,1),
  ($loyA$         IF doc ? 'promo' AND op='execute' THEN result:=$loyA$,$loyB$         IF loyalty_sale AND op='execute' THEN result:=result||jsonb_build_object('loyalty_return',loyalty_correction-'lines'); END IF;
         IF doc ? 'promo' AND op='execute' THEN result:=$loyB$,1)
 ) AS x(old,new,n) LOOP
   IF (length(src)-length(replace(src,a.old,'')))/length(a.old)<>a.n THEN
     RAISE EXCEPTION 'Baseline POS berubah, tidak ada perubahan: %',left(a.old,80);
   END IF;
   src:=replace(src,a.old,a.new);
 END LOOP;
 EXECUTE src;
END;
$wire$;

-- Carries a safe, auditable path to release a prepared Loyalty order only after supervisor verification.
DO $paywire$
DECLARE
 fn regprocedure:='public.wms_pos_payment_attempt_v1(text,jsonb)'::regprocedure;
 src text:=pg_get_functiondef(fn); a record;
BEGIN
 FOR a IN SELECT * FROM (VALUES
 ($old$op NOT IN ('prepare','recover','submit')$old$,$new$op NOT IN ('prepare','recover','submit','loyalty_prepared','loyalty_cancel')$new$),
 ($old$ IF op='prepare' THEN
   d:=p->'draft';$old$,
 $new$ IF op IN ('loyalty_prepared','loyalty_cancel') THEN
   SELECT j.* INTO x FROM public.pos_payment_attempts_v1 j
   JOIN public.wms_loyalty_requests_v2 h ON h.id=j.request_id AND h.state='prepared' AND h.spent>0
   WHERE j.cashier_id=a AND j.warehouse_id=w AND j.state='prepared' FOR UPDATE OF j;
   IF NOT FOUND THEN RETURN '{}'::jsonb; END IF;
   IF op='loyalty_prepared' THEN
     IF p-ARRAY['store']<>'{}'::jsonb THEN RAISE EXCEPTION 'Rincian cek poin tidak sah'; END IF;
     RETURN jsonb_build_object('request',x.request_id,'total',x.draft->'total','status',
       (SELECT c.state FROM public.pos_checkout_cancel_requests c WHERE c.request_id=x.request_id));
   END IF;
   IF p-ARRAY['store','request','reason']<>'{}'::jsonb OR (p->>'request')::uuid IS DISTINCT FROM x.request_id THEN
      RAISE EXCEPTION 'Pesanan berubah. Muat ulang dahulu.'; END IF;
   RETURN public.wms_pos_checkout_cancel_v1('submit',jsonb_build_object('store',w,'request',x.request_id,
      'checkout',x.draft||jsonb_build_object('request',x.request_id,'paid',x.draft->'total','confirmed',true),'reason',p->>'reason'));
 END IF;
 IF op='prepare' THEN
   d:=p->'draft';$new$)
 ) AS p(old,new) LOOP
   IF length(src)-length(replace(src,a.old,''))<>length(a.old) THEN
     RAISE EXCEPTION 'Baseline jurnal pembayaran berubah';
   END IF;
   src:=replace(src,a.old,a.new);
 END LOOP;
 EXECUTE src;
END;
$paywire$;

-- Owner/Admin controls the STORE program. Deployment alone always leaves it OFF.
CREATE FUNCTION public.wms_loyalty_release_mode_v3(p jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE actor uuid:=auth.uid(); target uuid; op text:=p->>'op'; version_no int;
 prior public.wms_loyalty_live_rule_v2%ROWTYPE; existing boolean;
BEGIN
 IF actor IS NULL OR jsonb_typeof(p) IS DISTINCT FROM 'object' OR op NOT IN ('read','on','off') OR op IS NULL
   OR (op='on' AND p-ARRAY['op','revision']<>'{}'::jsonb) OR (op<>'on' AND p-'op'<>'{}'::jsonb)
   OR NOT EXISTS(SELECT FROM public.profiles WHERE id=actor AND is_active AND role::text IN ('owner','admin') FOR SHARE)
 THEN RAISE EXCEPTION 'Hanya Owner atau Admin STORE'; END IF;
 SELECT c.warehouse_id INTO STRICT target FROM public.wms_warehouse_config c JOIN public.warehouses w ON w.id=c.warehouse_id
 WHERE c.warehouse_key='STORE' AND w.is_active FOR SHARE OF c,w;
 IF public.wms_can_operate(target) IS NOT TRUE OR public.wms_v675_financial_read() IS NOT TRUE
 THEN RAISE EXCEPTION 'Akses Loyalty STORE ditolak'; END IF;
 IF op='read' THEN
   SELECT * INTO prior FROM public.wms_loyalty_live_rule_v2 WHERE warehouse_id=target;
   RETURN jsonb_build_object('enabled',coalesce(prior.enabled,false),'revision',prior.revision);
 END IF;
 PERFORM public.wms_require_live();
 PERFORM pg_advisory_xact_lock(hashtextextended('store-loyalty-draft:'||target::text,0));
 SELECT * INTO prior FROM public.wms_loyalty_live_rule_v2 WHERE warehouse_id=target FOR UPDATE;
 existing:=FOUND;
 IF op='off' THEN
   IF NOT existing OR NOT prior.enabled THEN RETURN jsonb_build_object('enabled',false,'revision',prior.revision); END IF;
   IF EXISTS(SELECT FROM public.wms_loyalty_requests_v2 h JOIN public.pos_payment_attempts_v1 j ON j.request_id=h.id
       WHERE j.warehouse_id=target AND (j.state='paid_pending' OR (j.state='prepared' AND h.spent>0)) AND h.state='prepared')
   THEN RAISE EXCEPTION 'Selesaikan pembayaran atau pembatalan Loyalty yang masih tertahan sebelum menonaktifkan.'; END IF;
   UPDATE public.wms_loyalty_live_rule_v2 SET enabled=false,updated_by=actor,updated_at=clock_timestamp()
     WHERE warehouse_id=target;
   INSERT INTO public.wms_loyalty_live_audit_v2(warehouse_id,revision,enabled,actor) VALUES(target,prior.revision,false,actor);
   RETURN jsonb_build_object('enabled',false,'revision',prior.revision);
 END IF;
 IF jsonb_typeof(p->'revision') IS DISTINCT FROM 'number' OR coalesce(p->>'revision','') !~ '^[1-9][0-9]{0,8}$'
 THEN RAISE EXCEPTION 'Simpan aturan sebagai draf sebelum aktivasi'; END IF;
 SELECT max(revision) INTO version_no FROM public.wms_store_loyalty_rule_drafts WHERE warehouse_id=target;
 IF version_no IS DISTINCT FROM (p->>'revision')::int THEN RAISE EXCEPTION 'Draf berubah. Muat ulang aturan.'; END IF;
 IF NOT EXISTS(SELECT FROM public.pos_store_control WHERE singleton AND crm AND sales AND staff_payments AND store_reversals AND NOT loyalty FOR SHARE)
 THEN RAISE EXCEPTION 'Penjualan, CRM, pembayaran staf, dan koreksi STORE harus siap. Loyalty lama harus tetap OFF.'; END IF;
 IF existing AND prior.enabled AND prior.revision=version_no THEN
   RETURN jsonb_build_object('enabled',true,'revision',version_no);
 END IF;
 IF existing AND prior.enabled THEN RAISE EXCEPTION 'Nonaktifkan aturan berjalan sebelum menerbitkan versi baru'; END IF;
 INSERT INTO public.wms_loyalty_live_rule_v2(warehouse_id,revision,enabled,updated_by)
 VALUES(target,version_no,true,actor)
 ON CONFLICT(warehouse_id) DO UPDATE SET revision=excluded.revision,enabled=true,updated_by=actor,updated_at=clock_timestamp();
 INSERT INTO public.wms_loyalty_live_audit_v2(warehouse_id,revision,enabled,actor) VALUES(target,version_no,true,actor);
 RETURN jsonb_build_object('enabled',true,'revision',version_no);
END;
$$;
REVOKE ALL ON FUNCTION public.wms_loyalty_release_mode_v3(jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.wms_loyalty_release_mode_v3(jsonb) TO authenticated;

COMMIT;
