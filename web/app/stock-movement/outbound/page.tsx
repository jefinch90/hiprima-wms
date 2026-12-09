"use client";

import {
  FormEvent,
  useEffect,
  useMemo,
  useState,
} from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeftRight } from "lucide-react";
import Sidebar from "@/components/Sidebar";
import { createClient } from "@/utils/supabase/client";
import { WmsPageHeader } from "@/components/wms/DesignSystem";

type SearchSkuRow = {
  variant_id: string;
  sku: string;
  product_code: string;
  product_name: string;
  brand: string | null;
  color: string | null;
  size: string | null;
  total_qty: number;
};

type VariantRow = SearchSkuRow & { is_non_sale: boolean };

type SourceLocationRow = {
  location_id: string;
  location_code: string;
  location_name: string;
  area_code: string;
  area_name: string;
  qty_on_hand: number;
  warehouse_key: string;
  warehouse_id: string;
  warehouse_name: string;
};

type TransactionType =
  | "sale"
  | "sample"
  | "giveaway"
  | "internal_use"
  | "other";

type OutboundResult = {
  new_movement_no: number | string;
  source_qty_after: number | string;
  transaction_type?: string | null;
  sales_channel?: string | null;
};

export default function OutboundStockPage() {
  const router = useRouter();
  const supabase = useMemo(() => createClient(), []);

  const [searchInput, setSearchInput] = useState("");
  const [searchResults, setSearchResults] = useState<
    SearchSkuRow[]
  >([]);

  const [selectedVariant, setSelectedVariant] =
    useState<VariantRow | null>(null);

  const [sourceLocations, setSourceLocations] = useState<
    SourceLocationRow[]
  >([]);

  const [selectedSource, setSelectedSource] =
    useState<SourceLocationRow | null>(null);

  const [transactionType, setTransactionType] =
    useState<TransactionType | "">("");
  const [salesChannel, setSalesChannel] = useState("");
  const [loadingSources, setLoadingSources] = useState(false);
  const [quantity, setQuantity] = useState("");
  const [referenceNo, setReferenceNo] = useState("");
  const [notes, setNotes] = useState("");

  const [searching, setSearching] = useState(false);
  const [loadingVariant, setLoadingVariant] =
    useState(false);
  const [processing, setProcessing] = useState(false);

  const [errorMessage, setErrorMessage] = useState("");
  const [modalError, setModalError] = useState("");
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [successOpen, setSuccessOpen] = useState(false);

  const [successResult, setSuccessResult] =
    useState<OutboundResult | null>(null);

  useEffect(() => {
    async function checkAuth() {
      const {
        data: { user },
      } = await supabase.auth.getUser();

      if (!user) {
        router.replace("/login");
      }
    }

    checkAuth();
  }, [router, supabase]);

  const formatNumber = (
    value: number | string | null | undefined
  ) => Number(value ?? 0).toLocaleString("id-ID");

  const transactionTypeLabels: Record<string, string> = {
    sale: "Penjualan",
    sample: "Sampel",
    giveaway: "Hadiah",
    internal_use: "Pemakaian Internal",
    other: "Lainnya",
  };

  function resetOutbound() {
    setSearchInput("");
    setSearchResults([]);
    setSelectedVariant(null);
    setSourceLocations([]);
    setSelectedSource(null);
    setTransactionType("");
    setSalesChannel("");
    setQuantity("");
    setReferenceNo("");
    setNotes("");
    setErrorMessage("");
    setModalError("");
    setConfirmOpen(false);
    setSuccessOpen(false);
    setSuccessResult(null);
    setLoadingSources(false);
  }

  async function handleSearch(
    event: FormEvent<HTMLFormElement>
  ) {
    event.preventDefault();

    const search = searchInput.trim();

    setErrorMessage("");
    setSuccessResult(null);

    if (!search) {
      setSearchResults([]);
      return;
    }

    setSearching(true);

    const { data, error } = await supabase.rpc(
      "search_outbound_skus",
      {
        p_search: search,
        p_limit: 20,
      }
    );

    if (error) {
      setErrorMessage(error.message);
      setSearchResults([]);
      setSearching(false);
      return;
    }

    setSearchResults(
      (data ?? []) as SearchSkuRow[]
    );

    setSearching(false);
  }

  async function handleSelectVariant(
    variantId: string
  ) {
    setSelectedVariant(null);
    setLoadingVariant(true);
    setLoadingSources(false);
    setErrorMessage("");
    setSuccessResult(null);

    setSelectedSource(null);
    setSourceLocations([]);
    setQuantity("");
    setReferenceNo("");
    setNotes("");

    const {
      data: variantData,
      error: variantError,
    } = await supabase.rpc(
      "get_outbound_variant",
      {
        p_variant_id: variantId,
      }
    );

    if (variantError) {
      setErrorMessage(variantError.message);
      setLoadingVariant(false);
      return;
    }

    const variant =
      ((variantData ?? [])[0] as
        | VariantRow
        | undefined) ?? null;

    if (!variant) {
      setErrorMessage("SKU tidak ditemukan.");
      setLoadingVariant(false);
      return;
    }

    const classification = await supabase.from("product_variants").select("is_non_sale").eq("id",variantId).single();
    if (classification.error || typeof classification.data?.is_non_sale !== "boolean") {
      setErrorMessage("Klasifikasi SKU tidak dapat diverifikasi."); setLoadingVariant(false); return;
    }
    setSelectedVariant({...variant,is_non_sale:classification.data.is_non_sale});
    if (classification.data.is_non_sale) { setTransactionType("sample"); setSalesChannel(""); }
    if (
      transactionType &&
      (transactionType !== "sale" || salesChannel)
    ) {
      setLoadingSources(true);
    }
    setLoadingVariant(false);
  }

  function clearWarehouseSource() {
    setSelectedSource(null);
    setSourceLocations([]);
    setQuantity("");
    setErrorMessage("");
    setConfirmOpen(false);
    setLoadingSources(false);
  }

  useEffect(() => {
    let active = true;

    if (!selectedVariant || !transactionType ||
        (transactionType === "sale" && !salesChannel)) {
      return;
    }

    void (async () => {
      try {
        const { data, error } = await supabase.rpc(
          "wms_get_outbound_source_locations",
          {
            p_variant_id: selectedVariant.variant_id,
            p_transaction_type: transactionType,
            p_sales_channel: transactionType === "sale"
              ? salesChannel : null,
          }
        );

        if (!active) return;

        if (error) {
          setErrorMessage(error.message);
          return;
        }

        setSourceLocations(
          [...((data ?? []) as SourceLocationRow[])].sort((a,b)=>a.warehouse_id.localeCompare(b.warehouse_id)||Number(b.qty_on_hand)-Number(a.qty_on_hand)||a.location_code.localeCompare(b.location_code,undefined,{numeric:true}))
        );
      } catch {
        if (active) {
          setErrorMessage("Gagal memuat rak gudang.");
        }
      } finally {
        if (active) setLoadingSources(false);
      }
    })();

    return () => { active = false; };
  }, [selectedVariant, transactionType, salesChannel, supabase]);

  function handleOutbound(
    event: FormEvent<HTMLFormElement>
  ) {
    event.preventDefault();

    setErrorMessage("");
    setModalError("");

    if (!selectedVariant) {
      setErrorMessage("SKU wajib dipilih.");
      return;
    }

    if (loadingSources || !selectedSource ||
        !sourceLocations.some(r => r.location_id === selectedSource.location_id)) {
      setErrorMessage("Source rack wajib dipilih.");
      return;
    }

    if (selectedVariant.is_non_sale && transactionType === "sale") {
      setErrorMessage("SKU Sampel Non-Sale tidak dapat dijual."); return;
    }
    if (!transactionType) {
      setErrorMessage("Jenis transaksi wajib dipilih.");
      return;
    }

    if (
      transactionType === "sale" &&
      !salesChannel.trim()
    ) {
      setErrorMessage(
        "Kanal penjualan wajib dipilih untuk transaksi penjualan."
      );
      return;
    }

    const outboundQty = Number(quantity);

    if (
      !Number.isInteger(outboundQty) ||
      outboundQty <= 0
    ) {
      setErrorMessage(
        "Jumlah harus berupa bilangan bulat lebih dari 0."
      );
      return;
    }

    if (
      outboundQty >
      Number(selectedSource.qty_on_hand)
    ) {
      setErrorMessage(
        "Jumlah melebihi stok yang tersedia."
      );
      return;
    }

    if (!referenceNo.trim()) {
      setErrorMessage("Referensi wajib diisi.");
      return;
    }

    // VALIDASI SELESAI.
    // Jangan langsung submit.
    // Tampilkan popup konfirmasi terlebih dahulu.
    setConfirmOpen(true);
  }

  async function processOutbound() {
    if (
      !selectedVariant ||
      !selectedSource ||
      loadingSources ||
      !sourceLocations.some(r => r.location_id === selectedSource.location_id) ||
      !transactionType
    ) {
      setConfirmOpen(false);
      setModalError(
        "Data outbound belum lengkap. Silakan periksa kembali form."
      );
      return;
    }

    if (selectedVariant.is_non_sale && transactionType === "sale") {
      setConfirmOpen(false); setModalError("SKU Sampel Non-Sale tidak dapat dijual."); return;
    }
    const outboundQty = Number(quantity);

    setConfirmOpen(false);
    setProcessing(true);
    setErrorMessage("");
    setModalError("");

    const { data, error } = await supabase.rpc(
      "post_outbound_transaction",
      {
        p_variant_id:
          selectedVariant.variant_id,
        p_from_location_id:
          selectedSource.location_id,
        p_quantity: outboundQty,
        p_reference_no:
          referenceNo.trim(),
        p_transaction_type:
          transactionType,
        p_sales_channel:
          transactionType === "sale"
            ? salesChannel.trim()
            : null,

        // Retained only for RPC backward compatibility.
        // Discount belongs to Sales/POS, not WMS Outbound.
        p_discount_amount: 0,

        p_notes:
          notes.trim() || null,
      }
    );

    if (error) {
      setModalError(error.message);
      setProcessing(false);
      return;
    }

    const result =
      ((data ?? [])[0] as
        | OutboundResult
        | undefined) ?? null;

    if (!result) {
      setModalError(
        "Barang keluar diproses, tetapi hasil transaksi tidak ditemukan."
      );
      setProcessing(false);
      return;
    }

    setSuccessResult(result);
    setSuccessOpen(true);
    setProcessing(false);
  }

  function closeErrorModal() {
    setModalError("");
  }

  return (
    <div className="min-h-screen w-full max-w-full bg-wms-cloud text-wms-ocean">
      <div className="flex min-h-screen w-full max-w-full">
        <Sidebar />

        <main data-wms-module="movement" data-hp-v6="stock-movement" data-hp-v4-main="" className="min-w-0 max-w-full flex-1 p-4 md:p-6 xl:p-8">
          <div className="mx-auto w-full min-w-0 max-w-[1400px]">
            <WmsPageHeader
              eyebrow="Pergerakan stok"
              title="Barang Keluar"
              description="Catat pengeluaran stok dari rak NORMAL."
              actions={
                <Link
                  data-hp-v4-link="transfer"
                  href="/stock-movement"
                  className="inline-flex min-h-10 items-center gap-2 rounded-xl border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-wms-ocean transition-colors hover:bg-wms-cloud"
                >
                  <ArrowLeftRight aria-hidden="true" size={16} />
                  Kembali ke Pergerakan Stok
                </Link>
              }
            />

            {successResult &&
              !successOpen &&
              selectedVariant &&
              selectedSource && (
                <section className="mb-6 rounded-2xl border border-emerald-200 bg-emerald-50 p-6">
                  <div className="text-lg font-semibold text-emerald-900">
                    Barang keluar berhasil
                  </div>

                  <p className="mt-1 text-sm text-emerald-800">
                    Persediaan dan riwayat pergerakan telah diperbarui.
                  </p>

                  <div className="mt-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                    <div className="rounded-xl bg-white p-4">
                      <div className="text-xs text-slate-500">
                        SKU
                      </div>

                      <div className="mt-1 break-all font-semibold">
                        {selectedVariant.sku}
                      </div>
                    </div>

                    <div className="rounded-xl bg-white p-4">
                      <div className="text-xs text-slate-500">
                        Nomor Pergerakan
                      </div>

                      <div className="mt-1 font-semibold">
                        #{successResult.new_movement_no}
                      </div>
                    </div>

                    <div className="rounded-xl bg-white p-4">
                      <div className="text-xs text-slate-500">
                        Jenis Transaksi
                      </div>

                      <div className="mt-1 font-semibold">
                        {transactionTypeLabels[successResult.transaction_type ?? transactionType] ?? (successResult.transaction_type ?? transactionType)}
                      </div>
                    </div>

                    <div className="rounded-xl bg-white p-4">
                      <div className="text-xs text-slate-500">
                        Kanal Penjualan
                      </div>

                      <div className="mt-1 font-semibold">
                        {successResult.sales_channel ?? "-"}
                      </div>
                    </div>

                    <div className="rounded-xl bg-white p-4">
                      <div className="text-xs text-slate-500">
                        Rak Sumber
                      </div>

                      <div className="mt-1 font-semibold">
                        {selectedSource.warehouse_name} / {selectedSource.location_code}
                      </div>
                    </div>

                    <div className="rounded-xl bg-white p-4">
                      <div className="text-xs text-slate-500">
                        Sisa Stok
                      </div>

                      <div className="mt-1 font-semibold">
                        {formatNumber(
                          successResult.source_qty_after
                        )}
                      </div>
                    </div>
                  </div>

                  <div className="mt-5 flex flex-col gap-3 sm:flex-row">
                    <button
                      type="button"
                      onClick={resetOutbound}
                      className="rounded-xl bg-slate-900 px-5 py-3 text-sm font-medium text-white"
                    >
                      Barang Keluar Lagi
                    </button>

                    <Link data-hp-v4-link="transfer"
                      href="/stock-movement"
                      className="rounded-xl border border-slate-300 bg-white px-5 py-3 text-center text-sm font-medium"
                    >
                      Lihat Movement
                    </Link>
                  </div>
                </section>
              )}

            {errorMessage && (
              <section className="mb-6 rounded-2xl border border-red-200 bg-red-50 p-5">
                <div className="font-semibold text-red-800">
                  Pengeluaran gagal
                </div>

                <div className="mt-1 break-words text-sm text-red-700">
                  {errorMessage}
                </div>
              </section>
            )}

            {!successResult && (
              <>
                <section className="mb-6 rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
                  <div className="mb-5">
                    <div className="text-xs font-semibold uppercase tracking-wide text-slate-400">
                      Langkah 1
                    </div>

                    <h2 data-hp-v6-section="" className="mt-1 text-lg font-semibold">
                      Cari SKU
                    </h2>

                    <p className="mt-1 text-sm text-slate-500">
                      Hanya SKU dengan stok tersedia
                      di area NORMAL yang akan muncul.
                    </p>
                  </div>

                  <form data-hp-v6-form=""
                    onSubmit={handleSearch}
                    className="flex w-full min-w-0 flex-col gap-3 lg:flex-row"
                  >
                    <input
                      value={searchInput}
                      onChange={(event) =>
                        setSearchInput(
                          event.target.value
                        )
                      }
                      placeholder="Contoh: T290Butter"
                      className="min-w-0 flex-1 rounded-xl border border-slate-300 px-4 py-3 text-sm outline-none focus:border-slate-500"
                    />

                    <button
                      type="submit"
                      disabled={searching}
                      className="shrink-0 rounded-xl bg-slate-900 px-6 py-3 text-sm font-medium text-white disabled:opacity-50"
                    >
                      {searching
                        ? "Mencari..."
                        : "Cari SKU"}
                    </button>

                    {(searchInput ||
                      selectedVariant) && (
                      <button
                        type="button"
                        onClick={resetOutbound}
                        className="shrink-0 rounded-xl border border-slate-300 bg-white px-5 py-3 text-center text-sm"
                      >
                        Atur Ulang
                      </button>
                    )}
                  </form>

                  {searchResults.length > 0 && (
                    <div className="mt-6">
                      <div className="mb-3 text-sm text-slate-500">
                        {formatNumber(
                          searchResults.length
                        )}{" "}
                        SKU ditemukan
                      </div>

                      <div className="divide-y divide-slate-100 overflow-hidden rounded-xl border border-slate-200">
                        {searchResults.map(
                          (item) => {
                            const active =
                              selectedVariant?.variant_id ===
                              item.variant_id;

                            return (
                              <div
                                key={
                                  item.variant_id
                                }
                                className={
                                  active
                                    ? "flex flex-col gap-4 bg-slate-50 p-4 sm:flex-row sm:items-center sm:justify-between"
                                    : "flex flex-col gap-4 p-4 sm:flex-row sm:items-center sm:justify-between"
                                }
                              >
                                <div className="min-w-0">
                                  <div className="break-all font-semibold">
                                    {item.sku}
                                  </div>

                                  <div className="mt-1 break-words text-sm">
                                    {
                                      item.product_name
                                    }
                                  </div>

                                  <div className="mt-1 text-xs text-slate-500">
                                    {
                                      item.product_code
                                    }
                                    {" • "}
                                    {item.color ??
                                      "-"}
                                    {" • "}
                                    Size{" "}
                                    {item.size ??
                                      "-"}
                                  </div>

                                  <div className="mt-2 text-xs text-slate-500">
                                    Stok Normal (semua gudang):{" "}
                                    <span className="font-semibold text-slate-900">
                                      {formatNumber(
                                        item.total_qty
                                      )}
                                    </span>
                                  </div>
                                </div>

                                <button
                                  type="button"
                                  disabled={
                                    active ||
                                    loadingVariant
                                  }
                                  onClick={() =>
                                    handleSelectVariant(
                                      item.variant_id
                                    )
                                  }
                                  className={
                                    active
                                      ? "shrink-0 rounded-xl bg-slate-200 px-4 py-2 text-sm font-medium"
                                      : "shrink-0 rounded-xl border border-slate-300 bg-white px-4 py-2 text-sm font-medium hover:bg-slate-50 disabled:opacity-50"
                                  }
                                >
                                  {active
                                    ? "Dipilih"
                                    : "Pilih SKU"}
                                </button>
                              </div>
                            );
                          }
                        )}
                      </div>
                    </div>
                  )}
                </section>

                {selectedVariant && (
                  <section className="mb-6 rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
                    <div>
                      <div className="text-xs font-semibold uppercase tracking-wide text-slate-400">
                        SKU Terpilih
                      </div>

                      <div className="mt-2 break-all text-xl font-bold">
                        {selectedVariant.sku}
                        {selectedVariant.is_non_sale && <span className="ml-2 text-xs text-slate-600">Sampel Non-Sale</span>}
                      </div>

                      <div className="mt-1 text-sm text-slate-500">
                        {
                          selectedVariant.product_name
                        }
                      </div>

                      <div className="mt-3 inline-flex rounded-lg bg-slate-100 px-3 py-2 text-sm">
                        Stok Normal (semua gudang):{" "}
                        <span className="ml-1 font-semibold">
                          {formatNumber(
                            selectedVariant.total_qty
                          )}
                        </span>
                      </div>
                    </div>

                    <div className="mt-6 border-t border-slate-200 pt-5">
                      <div className="text-xs font-semibold uppercase tracking-wide text-slate-400">
                        Langkah 2
                      </div>

                      <h2 data-hp-v6-section="" className="mt-1 text-lg font-semibold">
                        Pilih Rak Sumber
                      </h2>

                      <p className="mt-1 text-sm text-slate-500">
                        Pilih rak NORMAL tempat barang
                        akan dikeluarkan.
                      </p>

                      <div className="mt-4 grid gap-4 sm:grid-cols-2">
  <label className="text-sm font-medium">
    Jenis Transaksi
    <select
      value={transactionType}
      disabled={processing || confirmOpen}
      onChange={e => {
        clearWarehouseSource();
        const nextType = e.target.value as TransactionType | "";
        setTransactionType(nextType);
        setSalesChannel("");
        if (selectedVariant && nextType && nextType !== "sale") {
          setLoadingSources(true);
        }
      }}
      className="mt-2 w-full rounded-xl border border-slate-300 bg-white px-4 py-3"
    >
      <option value="">Pilih jenis transaksi</option>
      <option value="sale" disabled={selectedVariant?.is_non_sale}>Penjualan</option>
      <option value="sample">Sampel</option>
      <option value="giveaway">Hadiah</option>
      <option value="internal_use">Pemakaian Internal</option>
      <option value="other">Lainnya</option>
    </select>
  </label>

  {transactionType === "sale" && (
    <label className="text-sm font-medium">
      Kanal Penjualan
      <select
        value={salesChannel}
        disabled={processing || confirmOpen}
        onChange={e => {
          clearWarehouseSource();
          setSalesChannel(e.target.value);
          if (selectedVariant && e.target.value) {
            setLoadingSources(true);
          }
        }}
        className="mt-2 w-full rounded-xl border border-slate-300 bg-white px-4 py-3"
      >
        <option value="">Pilih kanal penjualan</option>
        {[
          "TikTok Shop","Shopee","Tokopedia","Lazada",
          "Website","WhatsApp","Offline Store",
          "Bazaar/Event","Wholesale/Reseller","Other"
        ].map(channel => (
          <option key={channel} value={channel}>
            {channel === "Other" ? "Lainnya" : channel}
          </option>
        ))}
      </select>
    </label>
  )}
</div>

{transactionType === "sale" && salesChannel && (
  <div className="mt-4 rounded-xl border border-blue-200 bg-blue-50 p-4">
    <p className="text-xs text-blue-700">Gudang asal · otomatis</p>
    <p className="mt-1 font-semibold text-blue-900">
      {salesChannel === "Offline Store"
        ? "Gudang Offline Store"
        : "Gudang Utama"}
    </p>
  </div>
)}

{!transactionType || (transactionType === "sale" && !salesChannel) ? (
  <p className="mt-4 rounded-xl bg-slate-50 p-4 text-sm text-slate-600">
    Pilih jenis transaksi dan kanal penjualan terlebih dahulu.
  </p>
) : loadingSources ? (
  <p className="mt-4 text-sm text-slate-500">
    Memuat rak gudang...
  </p>
) : sourceLocations.length > 0 ? (
                        <div className="mt-5 grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                          <div className="rounded-xl border border-wms-teal/20 bg-wms-mint/30 p-3 text-xs text-wms-ocean sm:col-span-2 xl:col-span-3"><b>Smart Picking:</b> Rak diurutkan berdasarkan gudang dan stok terbanyak. Pilih rak sesuai kondisi fisik serta kebutuhan. Jika memakai beberapa rak, catat satu transaksi per rak.</div>
                          {sourceLocations.map(
                            (location,index) => {
                              const preferred = sourceLocations.findIndex(r=>r.warehouse_id===location.warehouse_id)===index;
                              const active =
                                selectedSource?.location_id ===
                                location.location_id;

                              return (
                                <button
                                  key={
                                    location.location_id
                                  }
                                  type="button"
                                  onClick={() => {
                                    setSelectedSource(
                                      location
                                    );
                                    setQuantity("");
                                    setErrorMessage("");
                                  }}
                                  className={
                                    active
                                      ? "rounded-xl border-2 border-slate-900 bg-slate-50 p-4 text-left"
                                      : "rounded-xl border border-slate-200 bg-white p-4 text-left hover:border-slate-400 hover:bg-slate-50"
                                  }
                                >
                                  <div className="flex items-start justify-between gap-3">
                                    <div>
                                      <div className="font-semibold">
                                        {
                                          location.location_code
                                        }
                                        {preferred && <span className="ml-2 rounded-full bg-wms-mint px-2 py-1 text-xs text-wms-ocean">Prioritas · Stok terbanyak</span>}
                                      </div>

                                      <div className="mt-1 text-xs text-slate-500">
                                        {
                                          location.location_name
                                        }
                                      </div>
                                    </div>

                                    <div className="rounded-lg bg-slate-100 px-3 py-1 text-sm font-bold">
                                      {formatNumber(
                                        location.qty_on_hand
                                      )}
                                    </div>
                                  </div>

                                  <div className="mt-3 text-xs text-slate-500">
                                    Area:{" "}
                                    {
                                      location.warehouse_name + " / " + location.area_code
                                    }
                                  </div>
                                </button>
                              );
                            }
                          )}
                        </div>
                      ) : (
                        <div className="mt-5 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-800">
                          SKU ini tidak memiliki stok tersedia di rak NORMAL.
                        </div>
                      )}
                    </div>
                  </section>
                )}

                {selectedVariant &&
                  selectedSource && (
                    <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
                      <div className="mb-6">
                        <div className="text-xs font-semibold uppercase tracking-wide text-slate-400">
                          Langkah 3
                        </div>

                        <h2 data-hp-v6-section="" className="mt-1 text-lg font-semibold">
                          Rincian Barang Keluar
                        </h2>
                      </div>

                      <div className="mb-6 grid gap-4 sm:grid-cols-2">
                        <div className="rounded-xl bg-slate-50 p-4">
                          <div className="text-xs text-slate-500">
                            Rak Sumber
                          </div>

                          <div className="mt-1 font-semibold">
                            {
                              selectedSource.location_code
                            }
                          </div>
                        </div>

                        <div className="rounded-xl bg-slate-50 p-4">
                          <div className="text-xs text-slate-500">
                            Stok Tersedia
                          </div>

                          <div className="mt-1 text-xl font-bold">
                            {formatNumber(
                              selectedSource.qty_on_hand
                            )}
                          </div>
                        </div>
                      </div>

                      <form data-hp-v6-form=""
                        onSubmit={handleOutbound}
                        className="space-y-5"
                      >
                        <div>
                          <label className="mb-2 block text-sm font-medium">
                            Jumlah
                          </label>

                          <input
                            type="number"
                            min="1"
                            max={
                              selectedSource.qty_on_hand
                            }
                            step="1"
                            required
                            value={quantity}
                            onChange={(event) =>
                              setQuantity(
                                event.target.value
                              )
                            }
                            placeholder="Masukkan jumlah barang keluar"
                            className="w-full rounded-xl border border-slate-300 px-4 py-3 text-sm outline-none focus:border-slate-500"
                          />
                        </div>

                        <div>
                          <label className="mb-2 block text-sm font-medium">
                            Referensi
                            <span className="ml-1 text-red-500">
                              *
                            </span>
                          </label>

                          <input
                            required
                            value={referenceNo}
                            onChange={(event) =>
                              setReferenceNo(
                                event.target.value
                              )
                            }
                            placeholder="Contoh: ORDER-12345 / INV-001"
                            className="w-full rounded-xl border border-slate-300 px-4 py-3 text-sm outline-none focus:border-slate-500"
                          />

                          <p className="mt-2 text-xs text-slate-400">
                            Isi nomor order, invoice,
                            surat jalan, atau referensi
                            transaksi lainnya.
                          </p>
                        </div>

                        <div>
                          <label className="mb-2 block text-sm font-medium">
                            Catatan{" "}
                            <span className="font-normal text-slate-400">
                              (opsional)
                            </span>
                          </label>

                          <textarea
                            rows={4}
                            value={notes}
                            onChange={(event) =>
                              setNotes(
                                event.target.value
                              )
                            }
                            placeholder="Catatan tambahan jika diperlukan"
                            className="w-full resize-y rounded-xl border border-slate-300 px-4 py-3 text-sm outline-none focus:border-slate-500"
                          />
                        </div>

                        <div className="border-t border-slate-200 pt-5">
                          <button
                            type="submit"
                            disabled={processing}
                            className="w-full rounded-xl bg-slate-900 px-6 py-3 text-sm font-semibold text-white disabled:opacity-50 sm:w-auto"
                          >
                            {processing
                              ? "Memproses..."
                              : "Konfirmasi Barang Keluar"}
                          </button>
                        </div>
                      </form>
                    </section>
                  )}
              </>
            )}
          </div>
        </main>
      </div>

      {/* ======================================================
          POPUP KONFIRMASI OUTBOUND
          ====================================================== */}
      {confirmOpen &&
        selectedVariant &&
        selectedSource && (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4"
            role="dialog"
            aria-modal="true"
            aria-labelledby="outbound-confirm-title"
          >
            <div className="w-full max-w-lg overflow-hidden rounded-2xl bg-white shadow-2xl">

              <div className="border-b border-slate-200 px-6 py-5">
                <div className="text-xs font-semibold uppercase tracking-wide text-slate-400">
                  Konfirmasi Transaksi
                </div>

                <h2
                  id="outbound-confirm-title"
                  className="mt-1 text-xl font-bold"
                >
                  Yakin memproses barang keluar?
                </h2>

                <p className="mt-2 text-sm text-slate-500">
                  Setelah dikonfirmasi, stok persediaan berkurang dan pergerakan tercatat.
                </p>
              </div>

              <div className="max-h-[70vh] overflow-y-auto px-6 py-5">
                <div className="space-y-3">

                  <div className="flex items-start justify-between gap-4 border-b border-slate-100 pb-3">
                    <span className="text-sm text-slate-500">
                      SKU
                    </span>

                    <span className="max-w-[65%] break-all text-right text-sm font-semibold">
                      {selectedVariant.sku}
                    </span>
                  </div>

                  <div className="flex items-start justify-between gap-4 border-b border-slate-100 pb-3">
                    <span className="text-sm text-slate-500">
                      Jenis Transaksi
                    </span>

                    <span className="text-right text-sm font-semibold">
                      {transactionTypeLabels[
                        transactionType
                      ] ?? transactionType}
                    </span>
                  </div>

                  {transactionType === "sale" && (
                    <div className="flex items-start justify-between gap-4 border-b border-slate-100 pb-3">
                      <span className="text-sm text-slate-500">
                        Kanal Penjualan
                      </span>

                      <span className="text-right text-sm font-semibold">
                        {salesChannel}
                      </span>
                    </div>
                  )}

                  <div className="flex items-start justify-between gap-4 border-b border-slate-100 pb-3">
                    <span className="text-sm text-slate-500">
                      Jumlah
                    </span>

                    <span className="text-right text-sm font-bold">
                      {formatNumber(quantity)}
                    </span>
                  </div>

                  <div className="flex items-start justify-between gap-4 border-b border-slate-100 pb-3">
                    <span className="text-sm text-slate-500">
                      Rak Sumber
                    </span>

                    <span className="text-right text-sm font-semibold">
                      {selectedSource.warehouse_name} / {selectedSource.location_code}
                    </span>
                  </div>

                  <div className="flex items-start justify-between gap-4 border-b border-slate-100 pb-3">
                    <span className="text-sm text-slate-500">
                      Stok Tersedia
                    </span>

                    <span className="text-right text-sm font-semibold">
                      {formatNumber(
                        selectedSource.qty_on_hand
                      )}
                    </span>
                  </div>

                  <div className="flex items-start justify-between gap-4 border-b border-slate-100 pb-3">
                    <span className="text-sm text-slate-500">
                      Referensi
                    </span>

                    <span className="max-w-[65%] break-words text-right text-sm font-semibold">
                      {referenceNo.trim()}
                    </span>
                  </div>

                  {notes.trim() && (
                    <div className="flex items-start justify-between gap-4">
                      <span className="text-sm text-slate-500">
                        Catatan
                      </span>

                      <span className="max-w-[65%] break-words text-right text-sm">
                        {notes.trim()}
                      </span>
                    </div>
                  )}

                </div>
              </div>

              <div className="flex flex-col-reverse gap-3 border-t border-slate-200 bg-slate-50 px-6 py-4 sm:flex-row sm:justify-end">

                <button
                  type="button"
                  onClick={() =>
                    setConfirmOpen(false)
                  }
                  disabled={processing}
                  className="rounded-xl border border-slate-300 bg-white px-5 py-3 text-sm font-medium disabled:opacity-50"
                >
                  Batal
                </button>

                <button
                  type="button"
                  onClick={processOutbound}
                  disabled={processing}
                  className="rounded-xl bg-slate-900 px-5 py-3 text-sm font-semibold text-white disabled:opacity-50"
                >
                  {processing
                    ? "Memproses..."
                    : "Ya, proses barang keluar"}
                </button>

              </div>
            </div>
          </div>
        )}

      {/* ======================================================
          POPUP ERROR
          ====================================================== */}
      {modalError && (
        <div
          className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-900/60 p-4"
          role="alertdialog"
          aria-modal="true"
          aria-labelledby="outbound-error-title"
        >
          <div className="w-full max-w-md overflow-hidden rounded-2xl bg-white shadow-2xl">

            <div className="px-6 py-6">

              <div className="flex h-12 w-12 items-center justify-center rounded-full bg-red-100 text-xl font-bold text-red-700">
                !
              </div>

              <h2
                id="outbound-error-title"
                className="mt-4 text-xl font-bold"
              >
                Pengeluaran gagal
              </h2>

              <p className="mt-2 break-words text-sm leading-6 text-slate-600">
                {modalError}
              </p>

              <button
                type="button"
                onClick={closeErrorModal}
                className="mt-6 w-full rounded-xl bg-slate-900 px-5 py-3 text-sm font-semibold text-white"
              >
                Tutup
              </button>

            </div>
          </div>
        </div>
      )}

      {/* ======================================================
          POPUP SUCCESS
          ====================================================== */}
      {successOpen &&
        successResult &&
        selectedVariant &&
        selectedSource && (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4"
            role="dialog"
            aria-modal="true"
            aria-labelledby="outbound-success-title"
          >
            <div className="w-full max-w-lg overflow-hidden rounded-2xl bg-white shadow-2xl">

              <div className="px-6 py-6">

                <div className="flex h-14 w-14 items-center justify-center rounded-full bg-emerald-100 text-2xl font-bold text-emerald-700">
                  ✓
                </div>

                <h2
                  id="outbound-success-title"
                  className="mt-4 text-2xl font-bold"
                >
                  Barang keluar berhasil
                </h2>

                <p className="mt-2 text-sm text-slate-500">
                  Persediaan dan riwayat pergerakan telah diperbarui.
                </p>

                <div className="mt-6 grid gap-3 sm:grid-cols-2">

                  <div className="rounded-xl bg-slate-50 p-4">
                    <div className="text-xs text-slate-500">
                      Nomor Pergerakan
                    </div>

                    <div className="mt-1 font-bold">
                      #{successResult.new_movement_no}
                    </div>
                  </div>

                  <div className="rounded-xl bg-slate-50 p-4">
                    <div className="text-xs text-slate-500">
                      SKU
                    </div>

                    <div className="mt-1 break-all font-semibold">
                      {selectedVariant.sku}
                    </div>
                  </div>

                  <div className="rounded-xl bg-slate-50 p-4">
                    <div className="text-xs text-slate-500">
                      Jenis Transaksi
                    </div>

                    <div className="mt-1 font-semibold">
                      {transactionTypeLabels[
                        successResult.transaction_type ??
                          transactionType
                      ] ??
                        (successResult.transaction_type ??
                          transactionType)}
                    </div>
                  </div>

                  <div className="rounded-xl bg-slate-50 p-4">
                    <div className="text-xs text-slate-500">
                      Kanal Penjualan
                    </div>

                    <div className="mt-1 font-semibold">
                      {successResult.sales_channel ?? "-"}
                    </div>
                  </div>

                  <div className="rounded-xl bg-slate-50 p-4">
                    <div className="text-xs text-slate-500">
                      Jumlah
                    </div>

                    <div className="mt-1 font-bold">
                      {formatNumber(quantity)}
                    </div>
                  </div>

                  <div className="rounded-xl bg-slate-50 p-4">
                    <div className="text-xs text-slate-500">
                      Rak Sumber
                    </div>

                    <div className="mt-1 font-semibold">
                      {selectedSource.warehouse_name} / {selectedSource.location_code}
                    </div>
                  </div>

                  <div className="rounded-xl bg-slate-50 p-4">
                    <div className="text-xs text-slate-500">
                      Referensi
                    </div>

                    <div className="mt-1 break-words font-semibold">
                      {referenceNo}
                    </div>
                  </div>

                  <div className="rounded-xl bg-slate-50 p-4">
                    <div className="text-xs text-slate-500">
                      Sisa Stok
                    </div>

                    <div className="mt-1 font-bold">
                      {formatNumber(
                        successResult.source_qty_after
                      )}
                    </div>
                  </div>

                </div>

                <div className="mt-6 flex flex-col gap-3 sm:flex-row">

                  <button
                    type="button"
                    onClick={resetOutbound}
                    className="flex-1 rounded-xl bg-slate-900 px-5 py-3 text-sm font-semibold text-white"
                  >
                    Barang Keluar Lagi
                  </button>

                  <Link
                    href="/stock-movement"
                    className="flex-1 rounded-xl border border-slate-300 bg-white px-5 py-3 text-center text-sm font-semibold"
                  >
                    Lihat Pergerakan Stok
                  </Link>

                </div>

              </div>
            </div>
          </div>
        )}

    </div>
  );
}