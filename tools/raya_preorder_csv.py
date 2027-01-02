"""Private iSeller Website order-detail export reader. Outputs minimal, scoped data only.
No database writes. Never commit output or raw source. Use --summary for safe diagnostics.
"""
import argparse, csv, hashlib, json, re
from collections import defaultdict
from datetime import datetime, date, timezone, timedelta
from decimal import Decimal, InvalidOperation
from pathlib import Path
WIB = timezone(timedelta(hours=7))
START = date(2026,12,27)
FIELDS = {'Tanggal Pesanan','Nomor Pesanan','Status Pembayaran','Toko','Pelanggan','Sku','Koleksi','Produk','Variant 1','Jumlah','Jumlah subtotal per Item','Jumlah Pengembalian','Tanggal Pembatalan','Status Pemenuhan Barang','Mata uang','Channel'}
PENDING = {'pending','unpaid','authorized','partially_paid','partially paid'}
def integer(s, default=None):
    if not s and default is not None: return default
    v=Decimal(s)
    if not v.is_finite() or v<0 or v!=int(v): raise ValueError('invalid numeric value')
    return int(v)
def timestamp(s):
    x=datetime.fromisoformat(s)
    if x.tzinfo is None: raise ValueError('timestamp must include zone')
    return x
def scope(s):
    return bool(re.fullmatch(r'(?:TN67|R68)[A-Za-z0-9_-]+', s, re.I))
def parse(path, captured, through):
    if captured.tzinfo is None or through!=captured.astimezone(WIB).date() or through<START: raise ValueError('coverage/capture date mismatch')
    file=Path(path)
    raw=file.read_bytes()
    if len(raw)>25_000_000: raise ValueError('source exceeds size limit')
    with file.open(encoding='utf-8-sig',newline='') as f:
        reader=csv.DictReader(f)
        if not FIELDS.issubset(reader.fieldnames or ()) or len(set(reader.fieldnames))!=len(reader.fieldnames): raise ValueError('missing or duplicate header')
        rows=list(reader)
    groups=defaultdict(list)
    for i,row in enumerate(rows,2):
        if None in row or any(row[k] is None for k in FIELDS): raise ValueError(f'malformed row {i}')
        row={k:(row[k] or '').strip() for k in FIELDS}
        if row['Channel'].lower()!='web' or row['Toko']!='Main Outlet' or row['Mata uang']!='IDR':
            raise ValueError(f'wrong Website/store/currency, row {i}')
        if not row['Nomor Pesanan'] or len(row['Nomor Pesanan'])>100: raise ValueError(f'missing order key, row {i}')
        groups[row['Nomor Pesanan']].append((i,row))
    out=[]
    for order,group in groups.items():
        wanted=[(i,r) for i,r in group if scope(r['Sku'])]
        if not wanted: continue
        if any('RAYA SERIES' not in [x.strip().upper() for x in r['Koleksi'].split('|')] for _,r in wanted):
            raise ValueError(f'Raya scope conflict, row {wanted[0][0]}')
        first=group[0][1]
        if not first['Tanggal Pesanan']: raise ValueError(f'missing header, row {group[0][0]}')
        dt=timestamp(first['Tanggal Pesanan'])
        if not START<=dt.astimezone(WIB).date()<=through or dt>captured:
            raise ValueError(f'order outside coverage, row {group[0][0]}')
        statuses={r['Status Pembayaran'].lower() for _,r in group}
        if len(statuses)!=1: raise ValueError(f'inconsistent order status, row {group[0][0]}')
        s=next(iter(statuses))
        dates={timestamp(r['Tanggal Pesanan']) for _,r in group if r['Tanggal Pesanan']}
        names={r['Pelanggan'] for _,r in group if r['Pelanggan']}
        if len(dates)!=1 or len(names)>1 or any(len(n)>200 for n in names):
            raise ValueError(f'conflicting order header, row {group[0][0]}')
        cancel=any(r['Tanggal Pembatalan'] for _,r in group)
        if s=='refunded': status='refunded'
        elif cancel: status='cancelled'
        elif s=='paid': status='paid'
        elif s in PENDING: status='pending'
        else: raise ValueError(f'unsupported payment status, row {group[0][0]}')
        agg={}
        for i,r in wanted:
            try:
                q=integer(r['Jumlah']); amount=integer(r['Jumlah subtotal per Item']); refund=integer(r['Jumlah Pengembalian'],0)
            except (InvalidOperation,ValueError,OverflowError):
                raise ValueError(f'invalid quantity/amount, row {i}') from None
            if not 0<q<=100000 or refund>q or amount>10**12 or (status=='paid' and refund>0):
                raise ValueError(f'partial refund or invalid quantity/amount, row {i}')
            sku=r['Sku'].upper()
            name=r['Produk']; variant=r['Variant 1']; fulfillment=r['Status Pemenuhan Barang'].lower()
            if not name or not variant or not fulfillment or any(len(x)>200 for x in [name,variant,fulfillment]): raise ValueError(f'missing item fields, row {i}')
            curr=agg.setdefault(sku,{'order_number':order,'ordered_at':dt.isoformat(),'buyer_name':next(iter(names),None),'sku':sku,'model': 'TN67' if sku.startswith('TN67') else 'R68','product':name,'variant':variant,'qty':0,'subtotal_rp':0,'payment':status,'fulfillment':fulfillment,'source_lines':0})
            if (curr['product'],curr['variant'],curr['fulfillment'])!=(name,variant,fulfillment): raise ValueError(f'conflicting item, row {i}')
            curr['qty']+=q;curr['subtotal_rp']+=amount;curr['source_lines']+=1
        out.extend(agg.values())
    return {'source':'iseller:web:main-outlet','sha256':hashlib.sha256(raw).hexdigest(),'captured_at':captured.isoformat(),'from':START.isoformat(),'through':through.isoformat(),'source_row_count':len(rows),'lines':sorted(out,key=lambda a:(a['order_number'],a['sku']))}

def summary(p):
    a=p['lines']; paid=[x for x in a if x['payment']=='paid']; excluded=[x for x in a if x['payment'] in ('refunded','cancelled')]; pending=[x for x in a if x['payment']=='pending']
    return {k:v for k,v in p.items() if k!='lines'}|{'line_count':len(a),'paid_orders':len({x['order_number'] for x in paid}),'paid_units':sum(x['qty'] for x in paid),'paid_subtotal_rp':sum(x['subtotal_rp'] for x in paid),'excluded_orders':len({x['order_number'] for x in excluded}),'excluded_units':sum(x['qty'] for x in excluded),'pending_orders':len({x['order_number'] for x in pending})}
if __name__=='__main__':
    ap=argparse.ArgumentParser();ap.add_argument('file');ap.add_argument('--captured-at',required=True);ap.add_argument('--through',required=True);ap.add_argument('--summary',action='store_true')
    args=ap.parse_args()
    try:
        p=parse(args.file,timestamp(args.captured_at),date.fromisoformat(args.through))
        print(json.dumps(summary(p) if args.summary else p,ensure_ascii=False))
    except ValueError as e:
        print('Import refused: '+str(e));raise SystemExit(1)
