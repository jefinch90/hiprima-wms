# WMS: pemeriksaan sebelum impor foto per warna

Jalankan gate ini setelah pencocokan **kode produk + warna** dan normalisasi JPEG, sebelum upload atau menautkan foto. Tetap simpan baris warna yang tidak ditemukan dalam laporan dry-run; jangan menebak alias seperti `Furing`, `FR`, atau `Long`.

```sh
python3 tools/check_variant_photo_import.py stage-colors.json images review-foto-baru.json
```

HOLD (exit 2) berarti hentikan impor otomatis. Periksa bagian `review` untuk nama sumber/target yang tidak cocok, foto identik antarwarna (URL atau SHA-256), target ganda, serta foto yang tidak boleh ditimpa. Gunakan hanya baris `approved` untuk batch yang disetujui setelah meninjau pengecualian; jalankan ulang gate pada manifest batch final. Pemetaan alias hanya per produk dengan persetujuan dan sumber foto yang telah dikonfirmasi, melalui batch yang terpisah. Jangan gunakan ulang skrip rilis historis untuk impor baru.

Gate ini tidak login, mengunggah, mengubah WMS, atau mengubah foto lama. Foto yang hanya mirip secara visual, tetapi URL dan byte berbeda, tetap perlu review manusia.
