# HI.PRIMA — Campaign Live Shopee Ads V2
**Kontrak implementasi final untuk preview UI** · 1 Januari 2027  
Base terverifikasi: development 1b2485e, deploy #353. Spesifikasi ini bukan klaim bahwa V2 sudah live. Tidak menambahkan data contoh ke database.

Dokumentasi handover UI-only; semua angka di acceptance tests adalah fixture sintetis, bukan data bisnis. Tidak memuat kredensial atau payload snapshot produksi. Branch dokumentasi ini tidak boleh di-merge atau dipakai sebagai base implementasi; buat draft PR UI dari development terbaru.

## 1. Ruang lingkup dan ownership
- Satu layar Campaign Live di Analisis Ads; tidak ada menu/sidebar/duplikasi KPI.
- Optimus menangani fungsi derivasi, schema, provenance, keputusan dan pengujian; Claude hanya preview dan UI dari kontrak ini. Draft PR terpisah dari PR30; daftar file disepakati sebelum perubahan. Tidak ada perubahan iklan atau top-up otomatis.
- V2.0: funnel, interval ROAS, kebutuhan budget 2 jam, proyeksi akhir hari terbatas, prioritas aksi, marker perubahan teramati, alert di luar halaman. V2.1: margin/stok aktual, log tindakan & pemeriksaan 2 jam, pola multi-event. Tunda rekomendasi eksekusi jika guard v1 belum terverifikasi.

## 2. Sumber dan kualitas
- Input tetap LiveReport v1 dari RPC wms_shopee_ads_intraday_v1(date), akun hi.prima, scope product_ads, Asia/Jakarta (WIB). Jangan sum Iklan Toko+/Live/CPAS, auto pool + rincian produk, atau total snapshot berulang.
- Observasi kumulatif dengan captured_at aktual. Field tak tersedia = null, bukan 0. Nol terobservasi valid. Tampilkan timestamp, coverage, traffic_approx; status historical atau stale bukan saran eksekusi.
- Interval valid hanya antara observasi berdekatan pada tanggal yang sama (jam WIB berurutan; 45–75 menit; complete pada kedua; ID campaign identik, jenis/scope konsisten). Jika metrik turun/revisi, delta untuk metrik itu null; tandai revision. Jangan interpolasi gap atau atribusikan ke jam yang tidak diamati.
- Perbandingan tanggal kembar: jam sama, timestamp ±10 menit, coverage complete. Nilai persentase tidak dihitung jika pembanding nol/null. Performa interval adalah perubahan atribusi yang terlihat, bukan event penjualan persis atau penjualan incremental iklan.

## 3. View-model UI (field snake_case, internal selectors/types; bukan RPC baru)
### Header
report_day, timezone, account, captured_at, selected_hour, coverage, freshness (fresh|stale|historical|missing), compare_day, hours_observed.
### Per account dan per campaign
campaign_id, name, kind, status; current: Metric v1; previous: Metric v1|null; observed_interval: {start_at, end_at, duration_min, quality: valid|gap|partial|revision|missing, delta: Metric v1|null, revision_keys: string[]}; 
funnel: {cumulative: Funnel, interval: Funnel|null}; 
Funnel = {ctr_pct:number|null, cpc_rp:number|null, conversion_rate_pct:number|null, value_per_conversion_rp:number|null, aov_rp:number|null, roas:number|null, direct_roas:number|null, traffic_approx:boolean}.
- CTR = clicks / impressions ×100; CPC = spend / clicks; CVR = conv / clicks ×100; nilai per konversi = GMV / conv; AOV = GMV / orders hanya bila orders benar-benar tersedia; jangan mengganti orders dengan conv. ROAS = GMV / spend; direct ROAS = direct_gmv / spend. Pembagi <=0 atau input null/revisi menghasilkan null. Rasio dihitung dari total pembilang/pembagi, bukan rata-rata rasio. Uang integer rupiah pada data asli; pembulatan display saja. 
- Untuk interval gunakan delta masing-masing metrik, bukan jumlah dua snapshot. Jika traffic_approx true, CTR/CPC/CVR diberi label ≈; interval traffic yang tidak berubah karena pembulatan tidak menjadi bukti nol klik. 
- Metrik total order/conv boleh berbeda cakupan; jangan menambahkan campaign conv menjadi pesanan toko. Auto pool dihitung sekali.

### Budget dan pacing
budget: {daily_budget_rp, budget_unlimited, spend_rp, remaining_rp, used_pct, spend_per_hour_rp, eta_hours, required_next_2h_rp, ideal_budget_rp, ideal_increase_rp, safe_step_rp, post_step_budget_rp, wallet_balance_rp, estimate_quality, note}
- Ambil pacingEstimate dan decision v1 sebagai satu-satunya sumber rekomendasi. Jangan membuat rumus UI duplikat. remaining=max(0,budget-spend) hanya capped; unlimited → null dan label Tanpa batas.
- Prediksi 2 jam: laju konservatif max(interval terbaru, sebelumnya jika valid) ×125% × min(2 jam, sisa hari); ideal cap = ceil((spend+reserve)/5000)*5000, tidak di bawah cap berjalan; ideal increase=max(0,ideal-cap). ETA=remaining/(laju konservatif×1.25), null jika laju tidak valid. Tampilkan kebutuhan teknis walau syarat keputusan belum cukup, bukan instruksi eksekusi.
- safe_step_rp = proposed_budget dari decision v1 dikurangi cap saat ini, bila code scale_candidate dan seluruh guard lulus. Jika belum lulus => null; tampilkan alasan. Bukan rekomendasi bedakan nominal ideal vs langkah aman. H+1 tetap mengikuti v1.
- Akun: total capped_remaining_rp hanya jumlah campaign aktif capped yang valid, disertai covered/capped_count, bukan saldo. Pool tanpa batas tidak masuk total plafon. Saldo iklan adalah saldo akun, bukan sisa budget campaign. Jika snapshot account-wide spend belum tersedia, ETA saldo tidak boleh diklaim akurat berdasarkan product_ads saja; beri label indikasi/up to dan ketidakpastian iklan lain. Alert saldo yang sudah ada tidak disembunyikan.
### Proyeksi akhir hari (skenario)
projection: {available, reason, horizon_hours, interval_count, spend_low_rp, spend_high_rp, gmv_low_rp, gmv_high_rp, roas_low, roas_high, as_of_at, assumptions}. Per akun/campaign, hanya live fresh complete, >=2 interval berturut valid (3 observasi), tanpa perubahan setting antar-interval untuk campaign dan tanpa revisi spend/GMV. Laju low/high = min/max observasi terbaru, bukan confidence interval statistis. Capped spend tidak boleh melampaui cap saat ini tanpa label "skenario jika cap tersedia"; GMV menggunakan rasio interval yang valid dalam skenario masing-masing, tidak diproyeksikan bila spend rate nol/GMV invalid. Rasio proyeksi = total GMV skenario/total spend skenario. Proyeksi bersifat indikasi, bukan pesanan/laba yang dijamin. Jangan mengisi null dengan 0. Bila belum ada data cukup tampilkan "Menunggu 2 interval valid".
### Aksi
action: {code:Decision.code, severity: urgent|warning|monitor|none|unknown, reason, next_action, technical_need_rp, permitted_step_rp, impact_estimate_rp, impact_basis, confidence:low|medium|high|unknown, check_again_at, guard_status}
- Gunakan decision() v1 tanpa melemahkan guard. Raw milestone budget 80% atau ETA <=2h pantau; 95% atau <=1h urgent. Risiko stok/margin, refund/atribusi dan setting change bukan scale. Semua alert asli tetap tampil, termasuk zero spend stock-risk, unknown target budget-risk, dan wallet.
- Urutan urgent → warning → monitor. Pada tingkat sama, urutkan estimasi dampak valid dari besar ke kecil; null di bawah; ETA lebih pendek, lalu ID sebagai tie-breaker. impact_estimate_rp boleh berupa skenario GMV atribusi terpapar: max(0, projected eligible spend demand - budget remaining) × interval ROAS bila kedua terverifikasi dan scope cocok. Jangan sebut lost sales aktual; untuk risiko efisiensi gunakan biaya teramati, bukan kerugian yang belum terukur. Jangan mengurutkan nominal berbeda basis sebagai ekuivalen.
- Action center tidak boleh hijau menyatakan aman jika tak ada campaign evaluable dan tidak ada alert. Tampil neutral “Belum dapat dievaluasi”; wallet warning aktual dapat tetap ditampilkan terpisah; jika evaluable namun wallet-only risk, warn. Active+positive spend+known GMV (nol sah)+target>0+decision!=no_data, atau alert asli. History readonly no action. Preserve PR30 behavior.
- check_again_at = jadwal snapshot jam berikutnya jika live. Waktu sumber benar-benar diambil, bukan janji data real-time; alert urgent hanya jika freshness/coverage dan risiko valid. Tidak spam: notifikasi pertama saat level naik atau perubahan nominal/ETA material, dedupe account/day/id/risk; kirim reminder bila masih urgent setelah snapshot baru dan ada perubahan material; tidak ada tindakan otomatis.
### Marker perubahan
change_marker[] = {campaign_id, observed_between_start, observed_between_end, budget_before_rp, budget_after_rp, target_before, target_after, status_before, status_after, learning, dynamic_budget, promo_automation, verification_status:observed_change|source_timestamp_verified|unknown}; tandai perubahan ANTARA waktu snapshot; tidak invent timestamp persis. Tidak menebak kontrol OFF dari null; setting change yang terlihat dipertahankan changed_today=true dalam observasi selanjutnya.

## 4. Layout Claude
- Header: tombol kembali, ikon Shopee, tanggal, status live/capture/coverage; jangan ulang info di banyak kartu.
- KPI utama ringkas (spend, GMV, ROAS, direct ROAS); section Pusat keputusan dahulu, risiko urgent terlihat tanpa scroll panjang. Wallet + sisa cap dipisah.
- Grafik per jam dapat ganti metric (GMV, spend, ROAS, ROAS interval, CTR/CPC/CVR), pilih jam, kumulatif vs perubahan teramati; gap tidak ditaruh sebagai zero bar. Marker perubahan dapat disentuh/keyboard, tooltip menyebut rentang waktu.
- Desktop campaign table ringkas: name, ROAS aktual vs target & interval, usage/ETA, kebutuhan ideal vs langkah aman, action. Funnel dan rincian angka dalam drawer; HP kartu ringkas dengan detail tap, tidak perlu geser horizontal.
- Label Bahasa Indonesia/digital marketing standar; 44px touch, kontras >=4.5:1, count-up no flash/replay, reduced motion, scroll reveal, WMS teal, minimal tulisan, tidak menambah menu.

## 5. V2.1 (jangan fake)
- ROAS impas = 1 / margin kontribusi sebelum iklan, hanya bila basis omzet seller dan GMV atribusi kompatibel; jika tidak, simpan confidence dan tampilkan tidak tersedia. Margin bukan target portofolio 37%; gunakan margin aktual berdasarkan HPP efektif, diskon seller, fees, refund, promo, konversi basis. Estimasi profit bukan laba aktual.
- Stok saleable dari WMS normal minus reserve, tidak termasuk defect/reject/Event; mapping exact campaign product ID→SKU/varian; group/pool tidak dianggap satu produk. Jam tersisa berdasarkan laju unit terverifikasi, handle variant stockouts; no invent.
- Log tindakan manual: siapa, waktu, campaign, setting lama/baru, reason, evidence, optional impact/review due; keputusan bukan auto-execute. Evaluasi 2 jam setelah perubahan terverifikasi menggunakan interval sebelumnya/sesudah, caveat atribusi dan event traffic. Terapkan role owner-approved/SC read-only sesuai kebijakan.
- Jam ramai baru beri confidence setelah beberapa event yang sebanding; tidak menggunakan satu tanggal untuk menjanjikan pola.

## 6. Acceptance tests (wajib sebelum merge)
1. Valid two snapshots 60 menit, spend 100000→160000, GMV 1000000→1720000, clicks 500→700, impressions 10000→14000, conv 4→8, direct GMV 800000→1400000; delta spend 60000, GMV720000, ROAS12x, direct10x, CTR5%, CPC300, CVR2%, value/conv180000. Orders null→AOV null. (Synthetic fixture.)
2. Snapshot gap, different calendar day, wrong campaign ID/scope, partial, counter revision: interval null or per metric null; no synthetic bar. Partial observed low budget warning still valid. No target/GMV missing/no active: neutral unless genuine alert; GMV observed0 valid.
3. Cap Rp300000, spend Rp260000, rate Rp80000/hr, horizon2h, buffer1.25: ideal Rp460000, additional Rp160000, ETA 0.4h; proposed safe step <=Rp60000 only after all v1 gates. Budget already changed or unknown profit/stock/automation: no proposed step.
4. One interval only => EOD projection unavailable; two valid intervals, range valid; setting change, cap stop, zero and null denominator handled. Never claim projection is guaranteed.
5. Alert sorting and dedupe, historical no execution, wallet scope and unlimited pool independent.
6. Compare same hour ±10 minutes, baseline zero/missing no percent; previous v1 actual counts and source unchanged. H+1 unchanged.
7. Exact base/candidate build/TS, Owner/Admin/OM/SC and restricted roles, desktop 1280/1440/1920 pin/unpin, 390/360 HP, graph filters, click/detail Esc/backdrop, no clipped data or hidden control, animation/reduced motion, data/RPC/decision parity.