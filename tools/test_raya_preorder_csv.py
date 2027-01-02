import csv
import tempfile
import unittest
from pathlib import Path
from datetime import datetime,date
from raya_preorder_csv import FIELDS, parse, summary
CAP=datetime.fromisoformat('2027-01-02T11:33:31+07:00')
DAY=date(2027,1,2)
def row(order='TEST-01',sku='TN67TEST',status='paid',dt='2026-12-27 09:32:10 +07:00',**changes):
    d={k:'' for k in FIELDS}
    d.update({'Tanggal Pesanan':dt,'Nomor Pesanan':order,'Status Pembayaran':status,'Toko':'Main Outlet','Pelanggan':'Contoh pemesan','Sku':sku,'Koleksi':'PRODUK BARU|RAYA SERIES','Produk':'Produk contoh','Variant 1':'Warna / Ukuran','Jumlah':'1','Jumlah subtotal per Item':'489000','Status Pemenuhan Barang':'none','Mata uang':'IDR','Channel':'web'})
    d.update(changes)
    return d
class Tests(unittest.TestCase):
    def run_rows(self,rows):
        with tempfile.TemporaryDirectory() as d:
            p=Path(d)/'fixture.csv'
            with p.open('w',encoding='utf-8-sig',newline='') as f:
                w=csv.DictWriter(f,fieldnames=sorted(FIELDS));w.writeheader();w.writerows(rows)
            return parse(p,CAP,DAY)
    def test_aggregate(self):
        v=self.run_rows([row(),row(dt=''),row('TEST-02','R68TEST','refunded',**{'Jumlah Pengembalian':'1'}),row('TEST-03','OTHER')])
        s=summary(v);self.assertEqual((s['paid_orders'],s['paid_units'],s['paid_subtotal_rp'],s['excluded_orders']),(1,2,978000,1))
        self.assertEqual(len(v['lines']),2);self.assertEqual(v['lines'][0]['source_lines'],2)
    def test_mixed_payment(self):
        with self.assertRaisesRegex(ValueError,'inconsistent order status'):self.run_rows([row(),row(status='refunded',dt='')])
    def test_unknown_payment(self):
        with self.assertRaisesRegex(ValueError,'unsupported'):self.run_rows([row(status='unknown')])
    def test_paid_partial_refund(self):
        with self.assertRaisesRegex(ValueError,'partial refund'):self.run_rows([row(**{'Jumlah Pengembalian':'1'})])
    def test_wrong_scope(self):
        with self.assertRaisesRegex(ValueError,'wrong Website'):self.run_rows([row(Channel='pos')])
        with self.assertRaisesRegex(ValueError,'Raya scope conflict'):self.run_rows([row(Koleksi='OTHER')])
    def test_header_missing(self):
        with self.assertRaisesRegex(ValueError,'missing header'):self.run_rows([row(dt='')])
    def test_date(self):
        with self.assertRaisesRegex(ValueError,'outside coverage'):self.run_rows([row(dt='2027-01-03T10:00:00+07:00')])
    def test_cancelled(self):
        self.assertEqual(summary(self.run_rows([row(**{'Tanggal Pembatalan':'2026-12-28'})]))['excluded_orders'],1)
    def test_refund_also_cancelled(self):
        self.assertEqual(self.run_rows([row(status='refunded',**{'Tanggal Pembatalan':'2026-12-28','Jumlah Pengembalian':'1'})])['lines'][0]['payment'],'refunded')
    def test_empty(self):
        self.assertEqual(summary(self.run_rows([]))['paid_orders'],0)
if __name__=='__main__':unittest.main()
