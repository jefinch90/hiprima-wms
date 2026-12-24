"use client";



import {

  FormEvent,

  type PointerEvent as ReactPointerEvent,

  useCallback,

  useEffect,

  useMemo,

  useRef,

  useState,

} from "react";

import { useRouter } from "next/navigation";
import Sidebar from "@/components/Sidebar";
import BarcodeAliasEditor from "./BarcodeAliasEditor";
import PriceStrategyV675 from "./PriceStrategyV675";
import PriceApprovalV675 from "./PriceApprovalV675";
import SmartLocationSettings from "../locations/SmartLocationSettings";

import { createClient } from "@/utils/supabase/client";
import { useLocationSearch } from "@/utils/useLocationSearch";
import {WmsSearchField,WmsActionIcon} from "@/components/wms/SearchControls";




type ProductRow = {

  product_id: string;

  product_code: string;

  product_name: string;

  brand: string | null;

  variant_count: number | string;

  total_qty: number | string;

  total_count: number | string;

};



type VariantStockRow = {

  variant_id: string;

  sku: string;

  color: string | null;

  size: string | null;

  barcode: string | null;

  normal_qty: number | string;

  defect_qty: number | string;

  reject_qty: number | string;

  total_qty: number | string;

  normal_locations: string | null;

  defect_locations: string | null;

  reject_locations: string | null;

};



type ProfitabilityRow = {

  variant_id: string;

  sku: string;

  color: string | null;

  size: string | null;

  barcode: string | null;

  hpp: number | string;

  selling_price: number | string;

  gross_profit: number | string;

  margin_pct: number | string | null;

  normal_qty: number | string;

  defect_qty: number | string;

  reject_qty: number | string;

  total_qty: number | string;

  normal_inventory_value_hpp: number | string;

  defect_inventory_value_hpp: number | string;

  reject_inventory_value_hpp: number | string;

  total_inventory_value_hpp: number | string;

  potential_sales_value: number | string;

  potential_gross_profit: number | string;

};



type VariantMaster = {
  is_non_sale: boolean;

  id: string;

  sku: string;

  color: string | null;

  size: string | null;

  barcode: string | null;

  hpp?: number | string | null;

  selling_price?: number | string | null;

  cost_price?: number | string | null;

  is_active: boolean;

  lifecycle_status: string | null;

  development_date: string | null;

  launch_date: string | null;

  planned_discontinue_date: string | null;

  discontinue_date: string | null;

  discontinue_reason: string | null;

  first_stock_in_date: string | null;

  first_sale_date: string | null;

  last_stock_in_date: string | null;

  last_sale_date: string | null;

};



type ProductMaster = {

  id: string;

  product_code: string;

  name: string;

  category_id: string | null;

  brand: string | null;

  is_active: boolean;

  image_path: string | null;

  lifecycle_status: string | null;

  first_stock_in_date: string | null;

  first_sale_date: string | null;

  last_stock_in_date: string | null;

  last_sale_date: string | null;

};



type DetailVariant = VariantStockRow & {
  is_non_sale: boolean;

  hpp: number;

  selling_price: number;

  gross_profit: number;

  margin_pct: number | null;

  normal_inventory_value_hpp: number;

  defect_inventory_value_hpp: number;

  reject_inventory_value_hpp: number;

  total_inventory_value_hpp: number;

  potential_sales_value: number;

  potential_gross_profit: number;

  lifecycle_status: string | null;

  development_date: string | null;

  launch_date: string | null;

  planned_discontinue_date: string | null;

  discontinue_date: string | null;

  discontinue_reason: string | null;

  first_stock_in_date: string | null;

  first_sale_date: string | null;

  last_stock_in_date: string | null;

  last_sale_date: string | null;

  is_active: boolean;

};



type PriceHistoryRow = {
  id: string;
  variant_id: string;
  price_type: string | null;
  amount: number | string | null;
  effective_from: string;
  effective_to: string | null;
  created_by: string | null;
  created_at: string;
  hpp: number | string | null;
  selling_price: number | string | null;
  change_type: string | null;
  change_reason: string | null;
  changed_by: string | null;
};


type CategoryRow = {

  id: string;

  name: string;

};



type ProductForm = {

  product_code: string;

  name: string;

  brand: string;

  category_id: string;

  lifecycle_status: string;

  is_active: boolean;

};



type VariantForm = {

  sku: string;

  color: string;

  size: string;

  barcode: string;

  hpp: string;

  selling_price: string;

  lifecycle_status: string;

  is_active: boolean;

};







const EMPTY_PRODUCT_FORM: ProductForm = {

  product_code: "",

  name: "",

  brand: "Hi.PRIMA",

  category_id: "",

  lifecycle_status: "draft",

  is_active: true,

};



const EMPTY_VARIANT_FORM: VariantForm = {

  sku: "",

  color: "",

  size: "",

  barcode: "",

  hpp: "",

  selling_price: "",

  lifecycle_status: "draft",

  is_active: true,

};





const VARIANT_LIFECYCLE_OPTIONS = [

  "draft",

  "active",

  "discontinued",

];



function lifecycleOptionsForValue(currentValue: string | null | undefined) {

  const value = currentValue?.trim() ?? "";

  if (!value || VARIANT_LIFECYCLE_OPTIONS.includes(value)) return VARIANT_LIFECYCLE_OPTIONS;

  // Compatibility for older records: keep the legacy value visible until the user

  // explicitly changes it to one of the three final lifecycle statuses.

  return [value, ...VARIANT_LIFECYCLE_OPTIONS];

}



function formatNumber(value: number | string | null | undefined) {

  return Number(value ?? 0).toLocaleString("id-ID");

}



function formatRupiah(value: number | string | null | undefined) {

  return `Rp ${Number(value ?? 0).toLocaleString("id-ID")}`;

}



function formatPercent(value: number | string | null | undefined) {

  if (value === null || value === undefined || value === "") return "-";

  return `${Number(value).toLocaleString("id-ID", {

    minimumFractionDigits: 2,

    maximumFractionDigits: 2,

  })}%`;

}



function formatDate(value: string | null | undefined) {

  if (!value) return "-";

  const date = new Date(`${value}T00:00:00`);

  if (Number.isNaN(date.getTime())) return value;

  return date.toLocaleDateString("id-ID", {

    day: "2-digit",

    month: "short",

    year: "numeric",

  });

}



function formatDateTime(value: string | null | undefined) {
  if (!value) return "-";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString("id-ID", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}


function priceChangeSummary(current: PriceHistoryRow, previous: PriceHistoryRow | null) {
  if (current.change_type === "baseline" || !previous) return "Baseline";

  const parts: string[] = [];
  const hppDiff = Number(current.hpp ?? 0) - Number(previous.hpp ?? 0);
  const sellingDiff = Number(current.selling_price ?? 0) - Number(previous.selling_price ?? 0);

  if (hppDiff !== 0) {
    parts.push(`HPP ${hppDiff > 0 ? "↑" : "↓"} ${formatRupiah(Math.abs(hppDiff))}`);
  }

  if (sellingDiff !== 0) {
    parts.push(`Harga ${sellingDiff > 0 ? "↑" : "↓"} ${formatRupiah(Math.abs(sellingDiff))}`);
  }

  return parts.length ? parts.join(" • ") : "Tidak berubah";
}


function shortUserId(value: string | null | undefined) {
  if (!value) return "System";
  return `${value.slice(0, 8)}…`;
}


function lifecycleLabel(value: string | null | undefined) {

  if (!value) return "Belum di-set";

  const labels: Record<string, string> = {

    draft: "Draft",

    active: "Active",

    discontinued: "Discontinued",

    development: "Development",

    slow_moving: "Slow Moving",

    clearance: "Clearance",

    archived: "Archived",

  };

  return labels[value] ?? value.replaceAll("_", " ");

}



async function compressImage(file: File) {

  if (!["image/jpeg", "image/png", "image/webp"].includes(file.type) || file.size > 15 * 1024 * 1024 || file.size === 0) {

    throw new Error("Gunakan JPG, PNG atau WebP, maksimal 15 MB.");

  }



  const dataUrl = await new Promise<string>((resolve, reject) => {

    const reader = new FileReader();

    reader.onload = () => resolve(String(reader.result));

    reader.onerror = () => reject(new Error("Gagal membaca gambar."));

    reader.readAsDataURL(file);

  });



  const image = await new Promise<HTMLImageElement>((resolve, reject) => {

    const img = new Image();

    img.onload = () => resolve(img);

    img.onerror = () => reject(new Error("Gambar tidak dapat diproses."));

    img.src = dataUrl;

  });



  const maxSize = 1600;

  const scale = Math.min(1, maxSize / Math.max(image.width, image.height));

  const canvas = document.createElement("canvas");

  canvas.width = Math.max(1, Math.round(image.width * scale));

  canvas.height = Math.max(1, Math.round(image.height * scale));



  const context = canvas.getContext("2d");

  if (!context) throw new Error("Browser tidak mendukung kompresi gambar.");



  context.drawImage(image, 0, 0, canvas.width, canvas.height);



  return await new Promise<Blob>((resolve, reject) => {

    canvas.toBlob(

      (blob) => {

        if (!blob) {

          reject(new Error("Gagal mengompres gambar."));

          return;

        }

        resolve(blob);

      },

      "image/jpeg",

      0.82

    );

  });

}



export default function ProductsPage() {

  const router = useRouter();

  const supabase = useMemo(() => createClient(), []);
  const locationSearch = useLocationSearch();
  const urlParams =
    locationSearch === null ? null : new URLSearchParams(locationSearch);
  const initialSearch = urlParams?.get("q")?.trim() ?? "";
  const initialPage = Math.max(
    Number(urlParams?.get("page") ?? "1") || 1,
    1,
  );
  const initialProductId = urlParams?.get("product") ?? "";

  const pageSize = 50;



  const [products, setProducts] = useState<ProductRow[]>([]);

  const [variants, setVariants] = useState<DetailVariant[]>([]);
  const [priceHistory, setPriceHistory] = useState<PriceHistoryRow[]>([]);
  const [priceHistoryError, setPriceHistoryError] = useState("");
  const [userDisplayNames, setUserDisplayNames] = useState<Record<string, string>>({});

  const [categories, setCategories] = useState<CategoryRow[]>([]);

  const [productMaster, setProductMaster] = useState<ProductMaster | null>(null);



  const [searchInputState, setSearchInputState] =
    useState<{ url: string | null; value: string } | null>(null);
  const searchInput =
    searchInputState?.url === locationSearch
      ? searchInputState.value
      : initialSearch;
  const setSearchInput = (value: string) =>
    setSearchInputState({ url: locationSearch, value });

  const [searchState, setSearchState] =
    useState<{ url: string | null; value: string } | null>(null);
  const search =
    searchState?.url === locationSearch ? searchState.value : initialSearch;
  const setSearch = (value: string) => {
    setLoading(true);
    setErrorMessage("");
    setSearchState({ url: locationSearch, value });
  };

  const [currentPageState, setCurrentPageState] =
    useState<{ url: string | null; value: number } | null>(null);
  const currentPage =
    currentPageState?.url === locationSearch
      ? currentPageState.value
      : initialPage;
  const setCurrentPage = (value: number) => {
    setLoading(true);
    setErrorMessage("");
    setCurrentPageState({ url: locationSearch, value });
  };

  const [selectedProductState, setSelectedProductState] =
    useState<{ url: string | null; value: string } | null>(null);
  const selectedProductId =
    selectedProductState?.url === locationSearch
      ? selectedProductState.value
      : initialProductId;
  const setSelectedProductId = (value: string) => {
    setLoading(true);
    setErrorMessage("");
    setSelectedProductState({ url: locationSearch, value });
  };

  const [selectedProduct, setSelectedProduct] = useState<ProductRow | null>(null);

  const [totalCount, setTotalCount] = useState(0);

  const [loading, setLoading] = useState(true);

  const [errorMessage, setErrorMessage] = useState("");

  const [successMessage, setSuccessMessage] = useState("");

  const urlReady = locationSearch !== null;

  const [role, setRole] = useState("");



  const [showProductEditor, setShowProductEditor] = useState(false);

  const [editingProduct, setEditingProduct] = useState<ProductMaster | null>(null);

  const [productForm, setProductForm] = useState<ProductForm>(EMPTY_PRODUCT_FORM);

  const [productImageFile, setProductImageFile] = useState<File | null>(null);

  const [productImagePreview, setProductImagePreview] = useState("");
  const photoInput = useRef<HTMLInputElement>(null);
  const [photoError, setPhotoError] = useState("");

  const [savingProduct, setSavingProduct] = useState(false);
  const [categoryOpen, setCategoryOpen] = useState(false);
  const [categoryName, setCategoryName] = useState("");
  const [savingCategory, setSavingCategory] = useState(false);
  const [categoryError, setCategoryError] = useState("");
  const [categoryNotice, setCategoryNotice] = useState("");
  const categorySaveLock = useRef(false);
  const categoryPanelRef = useRef<HTMLElement>(null);
  useEffect(()=>{if(categoryOpen)categoryPanelRef.current?.scrollIntoView({block:"nearest"});},[categoryOpen]);




  const [showVariantEditor, setShowVariantEditor] = useState(false);

  const [editingVariant, setEditingVariant] = useState<DetailVariant | null>(null);

  const [variantForm, setVariantForm] = useState<VariantForm>(EMPTY_VARIANT_FORM);

  const [savingVariant, setSavingVariant] = useState(false);
  const [priceProposalReason,setPriceProposalReason]=useState("");
  const [priceProposalRevision,setPriceProposalRevision]=useState(0);





  const [showImageZoom, setShowImageZoom] = useState(false);

  const [imageZoom, setImageZoom] = useState(1);

  const [imagePan, setImagePan] = useState({ x: 0, y: 0 });

  const [isDraggingImage, setIsDraggingImage] = useState(false);

  const imageDragStart = useRef({ x: 0, y: 0, panX: 0, panY: 0 });



  const canManageMaster = role === "owner" || role === "admin";
  const canReadFinancial = canManageMaster || role === "operational_manager" || role === "sales_coordinator";
  const canEditProduct = canManageMaster || role === "warehouse_manager" || role === "operational_manager";
  const [removePhoto, setRemovePhoto] = useState(false);
  const newProductId = useRef("");
  const uploadedPhoto = useRef<{productId:string;file:File;path:string}|null>(null);
  const productSaveLock = useRef(false);
  const variantSaveLock = useRef(false);
  const [deleting, setDeleting] = useState(false);
  const deleteLock = useRef(false);
  const [deleteEditor, setDeleteEditor] = useState(false);
  const [deleteCode, setDeleteCode] = useState("");
  const [deleteReason, setDeleteReason] = useState("");
  useEffect(() => () => { if (productImagePreview.startsWith("blob:")) URL.revokeObjectURL(productImagePreview); }, [productImagePreview]);



  useEffect(() => {

    async function loadUserMeta() {

      const {

        data: { user },

      } = await supabase.auth.getUser();



      if (!user) {

        router.replace("/login");

        return;

      }



      const [{ data: profileData }, { data: categoryData }] = await Promise.all([

        supabase.from("profiles").select("role,is_active").eq("id", user.id).maybeSingle(),

        supabase.from("categories").select("id, name").order("name"),

      ]);



      if (!profileData?.is_active) { router.replace("/login"); return; }
      setRole(profileData.role ?? "viewer");

      setCategories((categoryData ?? []) as CategoryRow[]);

    }



    loadUserMeta();

  }, [router, supabase]);



  const loadProducts = useCallback(async () => {

    if (!urlReady || !role) return;

    const offset = (currentPage - 1) * pageSize;

    const { data, error } = await supabase.rpc("get_products_list", {

      p_search: search || null,

      p_limit: pageSize,

      p_offset: offset,

    });



    if (error) {

      setProducts([]);

      setTotalCount(0);

      setSelectedProduct(null);

      setProductMaster(null);

      setVariants([]);

      setErrorMessage(`Products error: ${error.message}`);

      setLoading(false);

      return;

    }



    const rows = (data ?? []) as ProductRow[];

    setProducts(rows);

    setTotalCount(Number(rows[0]?.total_count ?? 0));



    if (!selectedProductId) {

      setSelectedProduct(null);

      setProductMaster(null);

      setVariants([]);

      setLoading(false);

      return;

    }



    let product = rows.find((item) => item.product_id === selectedProductId) ?? null;



    const { data: productData, error: productError } = await supabase

      .from("products")

      .select(

        "id, product_code, name, category_id, brand, is_active, image_path, lifecycle_status, first_stock_in_date, first_sale_date, last_stock_in_date, last_sale_date"

      )

      .eq("id", selectedProductId)

      .maybeSingle();



    if (productError || !productData) {

      setSelectedProduct(null);

      setProductMaster(null);

      setVariants([]);

      setErrorMessage(productError?.message ?? "Produk tidak ditemukan.");

      setLoading(false);

      return;

    }



    const master = productData as ProductMaster;

    setProductMaster(master);



    if (!product) {

      product = {

        product_id: master.id,

        product_code: master.product_code,

        product_name: master.name,

        brand: master.brand,

        variant_count: 0,

        total_qty: 0,

        total_count: 0,

      };

    }



    setSelectedProduct(product);



    const [stockResult, profitabilityResult, variantMetaResult] = await Promise.all([

      supabase.rpc(canReadFinancial ? "get_product_variants" : "wms_mp674_stock", { p_product_id: selectedProductId }),

      canReadFinancial ? supabase.rpc("get_product_profitability", { p_product_id: selectedProductId }) : Promise.resolve({data: [], error: null}),

      canReadFinancial
        ? supabase.from("wms_v675_variant_read")
            .select("id, sku, color, size, barcode, is_active, is_non_sale, lifecycle_status, development_date, launch_date, planned_discontinue_date, discontinue_date, discontinue_reason, first_stock_in_date, first_sale_date, last_stock_in_date, last_sale_date, hpp, selling_price, cost_price")
            .eq("product_id", selectedProductId).order("sku")
        : supabase.from("product_variants")
            .select("id, sku, color, size, barcode, is_active, is_non_sale, lifecycle_status, development_date, launch_date, planned_discontinue_date, discontinue_date, discontinue_reason, first_stock_in_date, first_sale_date, last_stock_in_date, last_sale_date")
            .eq("product_id", selectedProductId).order("sku"),

    ]);



    if (stockResult.error) {

      setVariants([]);

      setErrorMessage(`Product variants error: ${stockResult.error.message}`);

      setLoading(false);

      return;

    }



    if (profitabilityResult.error) {

      setVariants([]);

      setErrorMessage(`Product profitability error: ${profitabilityResult.error.message}`);

      setLoading(false);

      return;

    }



    if (variantMetaResult.error) {

      setVariants([]);

      setErrorMessage(`Variant master error: ${variantMetaResult.error.message}`);

      setLoading(false);

      return;

    }



    const stockRows = (stockResult.data ?? []) as VariantStockRow[];

    const profitabilityRows = (profitabilityResult.data ?? []) as ProfitabilityRow[];

    const metaRows = (variantMetaResult.data ?? []) as VariantMaster[];

    const metaMap = new Map(metaRows.map((row) => [row.id, row]));

    const profitabilityMap = new Map(profitabilityRows.map((row) => [row.variant_id, row]));



    if (stockRows.some(row=>typeof metaMap.get(row.variant_id)?.is_non_sale !== "boolean")) { setVariants([]); setErrorMessage("Klasifikasi SKU belum lengkap."); setLoading(false); return; }
    const merged = stockRows.map((stockRow) => {

      const profit = profitabilityMap.get(stockRow.variant_id);

      const meta = metaMap.get(stockRow.variant_id);

      return {

        ...stockRow,
        is_non_sale: meta?.is_non_sale === true,

        hpp: Number(profit?.hpp ?? meta?.hpp ?? 0),

        selling_price: Number(profit?.selling_price ?? meta?.selling_price ?? 0),

        gross_profit: Number(profit?.gross_profit ?? 0),

        margin_pct: profit?.margin_pct == null ? null : Number(profit.margin_pct),

        normal_inventory_value_hpp: Number(profit?.normal_inventory_value_hpp ?? 0),

        defect_inventory_value_hpp: Number(profit?.defect_inventory_value_hpp ?? 0),

        reject_inventory_value_hpp: Number(profit?.reject_inventory_value_hpp ?? 0),

        total_inventory_value_hpp: Number(profit?.total_inventory_value_hpp ?? 0),

        potential_sales_value: meta?.is_non_sale ? 0 : Number(profit?.potential_sales_value ?? 0),

        potential_gross_profit: meta?.is_non_sale ? 0 : Number(profit?.potential_gross_profit ?? 0),

        lifecycle_status: meta?.lifecycle_status ?? null,

        development_date: meta?.development_date ?? null,

        launch_date: meta?.launch_date ?? null,

        planned_discontinue_date: meta?.planned_discontinue_date ?? null,

        discontinue_date: meta?.discontinue_date ?? null,

        discontinue_reason: meta?.discontinue_reason ?? null,

        first_stock_in_date: meta?.first_stock_in_date ?? null,

        first_sale_date: meta?.first_sale_date ?? null,

        last_stock_in_date: meta?.last_stock_in_date ?? null,

        last_sale_date: meta?.last_sale_date ?? null,

        is_active: meta?.is_active ?? true,

      } as DetailVariant;

    });



    setVariants(merged);

    const variantIds = metaRows.map((row) => row.id);

    if (!canReadFinancial || variantIds.length === 0) {
      setPriceHistory([]);
      setPriceHistoryError("");
    } else {
      const { data: historyData, error: historyError } = await supabase
        .from("product_variant_price_history")
        .select(
          "id, variant_id, price_type, amount, effective_from, effective_to, created_by, created_at, hpp, selling_price, change_type, change_reason, changed_by"
        )
        .in("variant_id", variantIds)
        .order("created_at", { ascending: false })
        .limit(500);

      if (historyError) {
        setPriceHistory([]);
        setPriceHistoryError(`Riwayat harga tidak dapat dimuat: ${historyError.message}`);
      } else {
        const historyRows = (historyData ?? []) as PriceHistoryRow[];

        setPriceHistory(historyRows);
        setPriceHistoryError("");

        const userIds = Array.from(
          new Set(
            historyRows
              .flatMap((item) => [item.changed_by, item.created_by])
              .filter((id): id is string => Boolean(id))
          )
        );

        const names: Record<string, string> = {};

        // Nama/email user yang sedang login sebagai fallback
        const {
          data: { user: currentUser },
        } = await supabase.auth.getUser();

        if (currentUser) {
          const metadata = currentUser.user_metadata ?? {};
          const currentName =
            typeof metadata.full_name === "string" && metadata.full_name.trim()
              ? metadata.full_name.trim()
              : typeof metadata.name === "string" && metadata.name.trim()
              ? metadata.name.trim()
              : currentUser.email ?? "";

          if (currentName) {
            names[currentUser.id] = currentName;
          }
        }

        // Cari nama user dari tabel profiles
        if (userIds.length > 0) {
          const { data: profileRows } = await supabase
            .from("profiles")
            .select("*")
            .in("id", userIds);

          (profileRows ?? []).forEach((profile) => {
            const row = profile as Record<string, unknown>;
            const id = typeof row.id === "string" ? row.id : "";

            if (!id) return;

            const first =
              typeof row.first_name === "string"
                ? row.first_name.trim()
                : "";

            const last =
              typeof row.last_name === "string"
                ? row.last_name.trim()
                : "";

            const combined = `${first} ${last}`.trim();

            const candidates = [
              row.full_name,
              row.name,
              row.display_name,
              row.username,
              combined,
              row.email,
            ];

            const display = candidates.find(
              (value): value is string =>
                typeof value === "string" && value.trim().length > 0
            );

            if (display) {
              names[id] = display.trim();
            }
          });
        }

        setUserDisplayNames(names);
      }
    }

    setLoading(false);
  }, [currentPage, search, selectedProductId, supabase, urlReady, role, canManageMaster, canReadFinancial]);



  useEffect(() => {
    void Promise.resolve().then(loadProducts);

  }, [loadProducts]);



  const detailNormalQty = variants.reduce((total, item) => total + Number(item.normal_qty ?? 0), 0);

  const detailDefectQty = variants.reduce((total, item) => total + Number(item.defect_qty ?? 0), 0);

  const detailRejectQty = variants.reduce((total, item) => total + Number(item.reject_qty ?? 0), 0);

  const detailTotalQty = variants.reduce((total, item) => total + Number(item.total_qty ?? 0), 0);

  const detailNormalValueHpp = variants.reduce((total, item) => total + Number(item.normal_inventory_value_hpp ?? 0), 0);

  const detailDefectValueHpp = variants.reduce((total, item) => total + Number(item.defect_inventory_value_hpp ?? 0), 0);

  const detailRejectValueHpp = variants.reduce((total, item) => total + Number(item.reject_inventory_value_hpp ?? 0), 0);

  const detailTotalValueHpp = variants.reduce((total, item) => total + Number(item.total_inventory_value_hpp ?? 0), 0);

  const totalPages = Math.max(Math.ceil(totalCount / pageSize), 1);



  const productImageUrl = productMaster?.image_path
    ? supabase.storage.from("product-images").getPublicUrl(productMaster.image_path).data.publicUrl
    : "";

  const variantMap = new Map<string, DetailVariant>();
  variants.forEach((variant) => variantMap.set(variant.variant_id, variant));

  const historyWithPrevious = priceHistory.map((row, index) => ({
    row,
    previous: priceHistory.slice(index + 1).find((item) => item.variant_id === row.variant_id) ?? null,
  }));



  function openImageZoom() {

    if (!productImageUrl) return;

    setImageZoom(1);

    setImagePan({ x: 0, y: 0 });

    setIsDraggingImage(false);

    setShowImageZoom(true);

  }



  function closeImageZoom() {

    setShowImageZoom(false);

    setImageZoom(1);

    setImagePan({ x: 0, y: 0 });

    setIsDraggingImage(false);

  }



  function changeImageZoom(delta: number) {

    setImageZoom((current) => {

      const next = Math.min(3, Math.max(1, Number((current + delta).toFixed(2))));

      if (next <= 1) setImagePan({ x: 0, y: 0 });

      return next;

    });

  }



  function startImageDrag(event: ReactPointerEvent<HTMLImageElement>) {

    if (imageZoom <= 1) return;

    event.preventDefault();

    event.stopPropagation();

    imageDragStart.current = {

      x: event.clientX,

      y: event.clientY,

      panX: imagePan.x,

      panY: imagePan.y,

    };

    setIsDraggingImage(true);

    event.currentTarget.setPointerCapture(event.pointerId);

  }



  function moveImageDrag(event: ReactPointerEvent<HTMLImageElement>) {

    if (!isDraggingImage || imageZoom <= 1) return;

    event.preventDefault();

    setImagePan({

      x: imageDragStart.current.panX + event.clientX - imageDragStart.current.x,

      y: imageDragStart.current.panY + event.clientY - imageDragStart.current.y,

    });

  }



  function endImageDrag(event?: ReactPointerEvent<HTMLImageElement>) {

    if (event) {

      event.preventDefault();

      event.stopPropagation();

    }

    setIsDraggingImage(false);

  }



  const updateUrl = (nextPage: number, nextSearch: string, nextProduct: string) => {

    const params = new URLSearchParams();

    if (nextSearch) params.set("q", nextSearch);

    if (nextPage > 1) params.set("page", String(nextPage));

    if (nextProduct) params.set("product", nextProduct);

    const query = params.toString();

    router.push(query ? `/products?${query}` : "/products");

  };



  function handleSearch(event: FormEvent<HTMLFormElement>) {

    event.preventDefault();

    const nextSearch = searchInput.trim();

    setSearch(nextSearch);

    setCurrentPage(1);

    setSelectedProductId("");

    updateUrl(1, nextSearch, "");

  }



  function handleReset() {

    setSearchInput("");

    setSearch("");

    setCurrentPage(1);

    setSelectedProductId("");

    updateUrl(1, "", "");

  }



  function handleViewProduct(productId: string) {

    setSelectedProductId(productId);

    updateUrl(currentPage, search, productId);

  }



  function handleCloseDetail() {

    setSelectedProductId("");

    updateUrl(currentPage, search, "");

  }



  function handlePageChange(page: number) {

    if (page < 1 || page > totalPages) return;

    setCurrentPage(page);

    setSelectedProductId("");

    updateUrl(page, search, "");

  }



  function openNewProduct() {
    setCategoryOpen(false); setCategoryName(""); setCategoryError(""); setCategoryNotice("");

    if (!canEditProduct) return;
    newProductId.current = crypto.randomUUID();
    uploadedPhoto.current = null;
    setRemovePhoto(false);
    setPhotoError("");

    setEditingProduct(null);

    setProductForm(EMPTY_PRODUCT_FORM);

    setProductImageFile(null);

    setProductImagePreview("");

    setErrorMessage("");

    setSuccessMessage("");

    setShowProductEditor(true);

  }



  function openEditProduct() {
    setCategoryOpen(false); setCategoryName(""); setCategoryError(""); setCategoryNotice("");


    if (!productMaster || !canEditProduct) return;
    uploadedPhoto.current = null;
    setRemovePhoto(false);
    setPhotoError("");

    setEditingProduct(productMaster);

    setProductForm({

      product_code: productMaster.product_code,

      name: productMaster.name,

      brand: productMaster.brand ?? "Hi.PRIMA",

      category_id: productMaster.category_id ?? "",

      lifecycle_status: productMaster.lifecycle_status ?? "draft",

      is_active: productMaster.is_active,

    });

    setProductImageFile(null);

    setProductImagePreview(productImageUrl);

    setErrorMessage("");

    setSuccessMessage("");

    setShowProductEditor(true);

  }



  function handleProductImageChange(file: File | null) {
    if (!file) return;
    setErrorMessage("");
    setPhotoError("");
    if (file && (!["image/jpeg","image/png","image/webp"].includes(file.type) || file.size > 15*1024*1024 || file.size === 0)) {
      setPhotoError("Foto ditolak. Pilih JPG, PNG atau WebP maksimal 15 MB. HEIC/HEIF perlu dikonversi dahulu. Foto sebelumnya tidak berubah.");
      return;
    }
    uploadedPhoto.current = null;
    setRemovePhoto(false);
    setPhotoError("");
    setProductImageFile(file);
    setProductImagePreview(file ? URL.createObjectURL(file) : editingProduct?.image_path ? productImageUrl : "");
  }

  async function uploadProductImage(productId: string, file: File) {
    const prior = uploadedPhoto.current;
    if (prior?.productId === productId && prior.file === file) return prior.path;
    const blob = await compressImage(file);
    if (blob.size > 5*1024*1024) throw new Error("Foto hasil kompresi terlalu besar (maksimal 5 MB).");
    const {data: {user}, error: authError} = await supabase.auth.getUser();
    if (authError || !user) throw new Error("Login diperlukan untuk upload foto.");
    const path = `${user.id}/${productId}/${crypto.randomUUID()}.jpg`;
    const {error} = await supabase.storage.from("product-images").upload(path, blob, {contentType:"image/jpeg",upsert:false});
    if (error) throw new Error(`Upload foto gagal: ${error.message}. Produk belum disimpan.`);
    uploadedPhoto.current = {productId,file,path};
    return path;
  }

  async function saveCategory() {
    if (!canManageMaster || categorySaveLock.current || savingProduct) return;
    const name = categoryName.trim().replace(/\s+/g, " ");
    if (!name || name.length > 80) { setCategoryError("Masukkan nama kategori 1–80 karakter."); return; }
    categorySaveLock.current = true;
    setSavingCategory(true); setCategoryError(""); setCategoryNotice("");
    try {
      const {data,error} = await supabase.rpc("wms_mp_create_category_v1",{p_name:name});
      if (error) throw error;
      const row = (Array.isArray(data) ? data[0] : data) as (CategoryRow & {created:boolean}) | undefined;
      if (!row?.id || !row.name) throw new Error("Kategori belum dapat dikonfirmasi. Silakan coba lagi.");
      setCategories(current => [...current.filter(c => c.id !== row.id), {id:row.id,name:row.name}].sort((a,b)=>a.name.localeCompare(b.name,"id")));
      setProductForm(current => ({...current,category_id:row.id}));
      setCategoryNotice(row.created ? `Kategori ${row.name} berhasil ditambahkan dan dipilih. Produk belum disimpan.` : `Kategori ${row.name} sudah ada dan telah dipilih. Tidak ada duplikasi.`);
      setCategoryOpen(false); setCategoryName("");
    } catch(e) {
      setCategoryError(typeof e === "object" && e !== null && "message" in e ? String(e.message) : "Kategori gagal disimpan. Silakan coba lagi.");
    } finally { categorySaveLock.current=false; setSavingCategory(false); }
  }

  async function saveProduct(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canEditProduct || productSaveLock.current || photoError || categoryOpen || categorySaveLock.current) return;
    const code=productForm.product_code.trim(), name=productForm.name.trim();
    if (!code || !name) {setErrorMessage("Kode produk dan nama produk wajib diisi.");return;}
    productSaveLock.current=true;setSavingProduct(true);setErrorMessage("");setSuccessMessage("");
    try {
      const productId=editingProduct?.id || newProductId.current;
      if (!productId) throw new Error("ID produk belum siap. Buka form kembali.");
      const photoPath=productImageFile ? await uploadProductImage(productId,productImageFile) : null;
      const lifecycle=productForm.lifecycle_status || "draft";
      const {data,error}=await supabase.rpc("wms_mp674_save_product",{
        p_id:productId,p_create:!editingProduct,p_code:code,p_name:name,p_brand:productForm.brand.trim()||"Hi.PRIMA",p_category:productForm.category_id||null,
        p_lifecycle:lifecycle,p_active:lifecycle!=="discontinued" && productForm.is_active,
        p_photo_action:photoPath?"replace":removePhoto&&editingProduct?"remove":"keep",p_photo_path:photoPath
      });
      if(error || data!==productId) throw new Error(error?.message ?? "Status simpan belum dapat dikonfirmasi. Periksa daftar produk sebelum membuat ulang.");
      setShowProductEditor(false);setProductImageFile(null);setProductImagePreview("");uploadedPhoto.current=null;
      setSuccessMessage(editingProduct?"Produk berhasil diperbarui.":"Produk berhasil dibuat.");
      setSelectedProductId(productId);updateUrl(currentPage,search,productId);await loadProducts();
    } catch(error) {setErrorMessage(error instanceof Error?error.message:"Gagal menyimpan produk.");}
    finally {productSaveLock.current=false;setSavingProduct(false);}
  }

  async function deleteEmptyProduct(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if(!canManageMaster||!productMaster||deleteLock.current||deleteCode!==productMaster.product_code||deleteReason.trim().length<3) return;
    deleteLock.current=true;setDeleting(true);setErrorMessage("");setSuccessMessage("");
    try {
      const {data,error}=await supabase.rpc("wms_mp674_delete_empty_product",{p_id:productMaster.id,p_confirm_code:deleteCode,p_reason:deleteReason.trim()});
      if(error||data!==productMaster.id) throw new Error(error?.message??"Penghapusan belum dapat dikonfirmasi. Muat ulang daftar.");
      setDeleteEditor(false);setProductMaster(null);setSelectedProduct(null);setVariants([]);setSelectedProductId("");updateUrl(currentPage,search,"");setSuccessMessage("Produk kosong berhasil dihapus. Audit disimpan.");
    } catch(error) {setErrorMessage(error instanceof Error?error.message:"Hapus diblokir.");}
    finally {deleteLock.current=false;setDeleting(false);}
  }

  function openNewVariant() {

    if (!selectedProductId || !canEditProduct) return;

    setEditingVariant(null);

    setVariantForm(EMPTY_VARIANT_FORM);
    setPriceProposalReason("");

    setErrorMessage("");

    setSuccessMessage("");

    setShowVariantEditor(true);

  }



  function openEditVariant(variant: DetailVariant) {
    if (!canManageMaster) return;

    setEditingVariant(variant);

    setVariantForm({

      sku: variant.sku,

      color: variant.color ?? "",

      size: variant.size ?? "",

      barcode: variant.barcode ?? "",

      hpp: String(variant.hpp || ""),

      selling_price: String(variant.selling_price || ""),

      lifecycle_status: variant.lifecycle_status ?? "draft",

      is_active: variant.is_active,

    });

    setErrorMessage("");

    setSuccessMessage("");

    setShowVariantEditor(true);

  }



  async function saveVariant(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canEditProduct || !selectedProductId || variantSaveLock.current || (editingVariant && !canManageMaster)) return;
    const sku=variantForm.sku.trim(), color=variantForm.color.trim(), size=variantForm.size.trim();
    const hpp=canManageMaster?Number(variantForm.hpp||0):0, price=canManageMaster?Number(variantForm.selling_price||0):0;
    const lifecycle=variantForm.lifecycle_status||"draft";
    if(!sku||!color||!size||!Number.isFinite(hpp)||!Number.isFinite(price)||hpp<0||price<0){setErrorMessage("SKU, warna, size dan harga harus valid.");return;}
    const enteredPrice=variantForm.selling_price.trim()===""?0:Number(variantForm.selling_price);
    if(!Number.isSafeInteger(enteredPrice)&&(!editingVariant||enteredPrice!==Number(editingVariant.selling_price))){setErrorMessage("Harga jual baru harus rupiah bulat. HPP tidak diubah otomatis.");return;}
    variantSaveLock.current=true;setSavingVariant(true);setErrorMessage("");setSuccessMessage("");
    try {
      const proposed=role==="warehouse_manager"&&!editingVariant&&(variantForm.hpp.trim()!==""||variantForm.selling_price.trim()!=="");
      const {data,error}=proposed?await supabase.rpc("wms_v675_create_variant_proposal",{p_product_id:selectedProductId,p_sku:sku,p_color:color,p_size:size,p_lifecycle:lifecycle,p_active:lifecycle!=="discontinued"&&variantForm.is_active,p_hpp:variantForm.hpp.trim()===""?null:Number(variantForm.hpp),p_price:variantForm.selling_price.trim()===""?null:Number(variantForm.selling_price),p_reason:priceProposalReason}):await supabase.rpc("wms_mp674_save_variant",{p_product_id:selectedProductId,p_variant_id:editingVariant?.variant_id??null,p_sku:sku,p_color:color,p_size:size,p_hpp:hpp,p_price:price,p_lifecycle:lifecycle,p_active:lifecycle!=="discontinued"&&variantForm.is_active});
      if(error||typeof data!=="string") throw new Error(error?.message??"Status simpan SKU belum dapat dikonfirmasi.");
      setShowVariantEditor(false);if(proposed)setPriceProposalRevision(x=>x+1);setSuccessMessage(proposed?"SKU dibuat; HPP/harga menunggu persetujuan.":editingVariant?"Variant berhasil diperbarui.":"Variant berhasil ditambahkan.");await loadProducts();
    }catch(error){setErrorMessage(error instanceof Error?error.message:"Gagal menyimpan variant.");}
    finally{variantSaveLock.current=false;setSavingVariant(false);}
  }

  return (

    <div className="min-h-screen w-full max-w-full overflow-x-hidden bg-slate-50 text-slate-900">

      <div className="flex min-h-screen w-full max-w-full">

        <Sidebar />



        <main data-wms-module="products" data-hp-v6="products" data-hp-v4-main="" data-hp-polish="products" className="min-w-0 max-w-full flex-1 overflow-x-hidden p-3 md:p-6">

          <div className="mx-auto w-full min-w-0 max-w-[1600px]">

            <header className="mb-8 flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">

              <div data-hp-v4-heading="" className="min-w-0">

                <p className="text-sm text-slate-500">PT Prima Berkah Mulia</p>

                <h1 data-wms-page-title="" data-hp-v6-title="" data-hp-v4-title="" className="mt-1 text-3xl font-bold">Master Produk</h1>

                <p className="mt-2 text-sm text-slate-500">Master produk, SKU, lifecycle, dan stok Hi.PRIMA.</p>{(role==="warehouse_manager"||role==="operational_manager")&&<p className="mt-1 text-xs text-slate-500">Manager dapat membuat produk dan SKU; Warehouse Manager dapat mengajukan harga/HPP untuk approval Owner/Admin.</p>}

              </div>



              {canEditProduct && (

                <button

                  type="button"

                  onClick={openNewProduct}

                  className="shrink-0 rounded-xl bg-slate-900 px-5 py-3 text-sm font-semibold text-white hover:bg-slate-800"

                >

                  + Tambah Produk

                </button>

              )}

            </header>
            {(canManageMaster||role==="warehouse_manager")&&<PriceApprovalV675 key={`${role}:${selectedProductId}`} role={role} variants={variants} revision={priceProposalRevision} onApproved={()=>{void loadProducts();}}/>}



            {errorMessage && (

              <div className="mb-6 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">

                {errorMessage}

              </div>

            )}



            {successMessage && (

              <div className="mb-6 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-700">

                {successMessage}

              </div>

            )}



            {!loading && productMaster && selectedProduct && (

              <section className="mb-6 w-full max-w-full overflow-hidden rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">

                <div className="mb-6 flex flex-col gap-5 xl:flex-row xl:items-start xl:justify-between">

                  <div className="flex min-w-0 gap-4">

                    <div className="h-24 w-24 shrink-0 overflow-hidden rounded-2xl border border-slate-200 bg-slate-50">

                      {productImageUrl ? (

                        <button

                          type="button"

                          onClick={openImageZoom}

                          className="group block h-full w-full cursor-zoom-in"

                          title="Klik untuk memperbesar foto"

                        >

                          <img

                            src={productImageUrl}

                            alt={productMaster.name}

                            className="h-full w-full object-cover transition-transform duration-200 group-hover:scale-105"

                          />

                        </button>

                      ) : (

                        <div className="flex h-full items-center justify-center text-xs text-slate-400">No photo</div>

                      )}

                    </div>

                    <div className="min-w-0">

                      <div className="text-sm text-slate-500">Product Detail</div>

                      <h2 className="mt-1 break-words text-2xl font-bold">{productMaster.name}</h2>

                      <div className="mt-1 text-sm text-slate-500">

                        {productMaster.product_code} • {productMaster.brand ?? "-"}

                        {productMaster.is_active ? " • Active" : " • Inactive"}

                      </div>

                      <div className="mt-3 flex flex-wrap gap-2">

                        <span className="rounded-full bg-slate-100 px-3 py-1 text-xs font-medium">Lifecycle: {lifecycleLabel(productMaster.lifecycle_status)}</span>

                      </div>

                    </div>

                  </div>



                  <div className="flex shrink-0 flex-wrap gap-2">

                    {canEditProduct && (

                      <>

                        <button type="button" onClick={openEditProduct} className="rounded-xl border border-slate-300 px-4 py-2 text-sm font-medium hover:bg-slate-50">Edit Produk</button>

                        <button type="button" onClick={openNewVariant} className="rounded-xl bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800">+ Variant / SKU</button>

                      </>

                    )}

                    {canManageMaster && <button type="button" disabled={variants.length!==0 || detailTotalQty!==0 || Boolean(productMaster.first_stock_in_date||productMaster.first_sale_date||productMaster.last_stock_in_date||productMaster.last_sale_date)} onClick={()=>{setDeleteCode("");setDeleteReason("");setErrorMessage("");setDeleteEditor(true);}} className="rounded-xl border border-red-300 px-4 py-2 text-sm font-semibold text-red-700 disabled:opacity-40" title="Hanya produk tanpa SKU dan tanpa referensi">Hapus Produk</button>}
                    <button type="button" onClick={handleCloseDetail} className="rounded-xl border border-slate-300 px-4 py-2 text-sm hover:bg-slate-50">Close</button>

                  </div>

                </div>



                <div className="mb-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">

                  {[

                    ["Normal", detailNormalQty],

                    ["Defect", detailDefectQty],

                    ["Reject", detailRejectQty],

                    ["Total Stock", detailTotalQty],

                  ].map(([label, value]) => (

                    <div key={String(label)} className="rounded-xl bg-slate-50 p-4">

                      <div className="text-sm text-slate-500">{label}</div>

                      <div className="mt-2 text-xl font-bold">{formatNumber(value as number)}</div>

                    </div>

                  ))}

                </div>



                {canReadFinancial && <PriceStrategyV675 key={selectedProductId} variants={variants.filter(v=>!v.is_non_sale)} />}
                {canReadFinancial && (
                <div className="mb-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">

                  <div className="rounded-xl border border-slate-200 p-4"><div className="text-sm text-slate-500">Nilai HPP Normal</div><div className="mt-2 text-lg font-bold">{formatRupiah(detailNormalValueHpp)}</div></div>

                  <div className="rounded-xl border border-slate-200 p-4"><div className="text-sm text-slate-500">Nilai HPP Defect</div><div className="mt-2 text-lg font-bold">{formatRupiah(detailDefectValueHpp)}</div></div>

                  <div className="rounded-xl border border-slate-200 p-4"><div className="text-sm text-slate-500">Nilai HPP Reject</div><div className="mt-2 text-lg font-bold">{formatRupiah(detailRejectValueHpp)}</div></div>

                  <div className="rounded-xl border border-slate-200 p-4"><div className="text-sm text-slate-500">Total Nilai HPP</div><div className="mt-2 text-lg font-bold">{formatRupiah(detailTotalValueHpp)}</div></div>

                </div>
                )}

                <div className="mb-6 rounded-2xl border border-slate-200 p-5">

                  <div className="mb-4">

                    <h3 data-hp-v6-section="" className="font-semibold">Lifecycle & System Information</h3>

                    <p className="text-sm text-slate-500">Informasi lifecycle dan tanggal yang terbentuk dari aktivitas WMS.</p>

                  </div>

                  <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">

                    <div><div className="text-xs text-slate-500">Lifecycle</div><div className="mt-1 text-sm font-semibold">{lifecycleLabel(productMaster.lifecycle_status)}</div></div>

                    <div><div className="text-xs text-slate-500">First Stock In</div><div className="mt-1 text-sm font-semibold">{formatDate(productMaster.first_stock_in_date)}</div></div>

                    <div><div className="text-xs text-slate-500">First Sale</div><div className="mt-1 text-sm font-semibold">{formatDate(productMaster.first_sale_date)}</div></div>

                    <div><div className="text-xs text-slate-500">Last Stock In</div><div className="mt-1 text-sm font-semibold">{formatDate(productMaster.last_stock_in_date)}</div></div>

                    <div><div className="text-xs text-slate-500">Last Sale</div><div className="mt-1 text-sm font-semibold">{formatDate(productMaster.last_sale_date)}</div></div>

                  </div>

                </div>



                {canReadFinancial && (
                <div className="mb-6 rounded-2xl border border-slate-200 p-5">
                  {(() => {
                    const actualChanges = historyWithPrevious.filter(
                      ({ row }) => row.change_type !== "baseline",
                    );
                    const baselineRecords = historyWithPrevious.filter(
                      ({ row }) => row.change_type === "baseline",
                    );

                    return (
                      <>
                        <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                          <div>
                            <h3 data-hp-v6-section="" className="font-semibold">Riwayat Harga & HPP</h3>
                            <p className="text-sm text-slate-500">
                              Menampilkan perubahan harga dan HPP. Nilai sebelumnya tetap tercatat.
                            </p>
                          </div>

                          <div className="flex shrink-0 items-center gap-2">
                            <div className="rounded-full bg-slate-100 px-3 py-1 text-xs font-medium text-slate-600">
                              {formatNumber(actualChanges.length)} perubahan
                            </div>
                            {baselineRecords.length > 0 && (
                              <details className="relative">
                                <summary className="cursor-pointer list-none rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50">
                                  Lihat nilai sebelumnya ({formatNumber(baselineRecords.length)})
                                </summary>
                                <div className="absolute right-0 z-20 mt-2 w-[min(90vw,720px)] rounded-xl border border-slate-200 bg-white p-4 shadow-xl">
                                  <div className="mb-3 flex items-center justify-between gap-3">
                                    <div>
                                      <div className="text-sm font-semibold">Harga & HPP sebelumnya</div>
                                      <div className="text-xs text-slate-500">Data awal saat history WMS diaktifkan.</div>
                                    </div>
                                  </div>
                                  <div className="max-h-80 overflow-auto rounded-lg border border-slate-200">
                                    <table data-hp-v6-table="" className="w-full min-w-[620px] text-left text-xs">
                                      <thead className="bg-slate-50 text-slate-500">
                                        <tr>
                                          <th className="px-3 py-2">SKU / Variant</th>
                                          <th className="px-3 py-2 text-right">HPP</th>
                                          <th className="px-3 py-2 text-right">Harga Jual</th>
                                          <th className="px-3 py-2">Tanggal</th>
                                        </tr>
                                      </thead>
                                      <tbody className="divide-y divide-slate-100">
                                        {baselineRecords.map(({ row }) => {
                                          const variant = variantMap.get(row.variant_id);
                                          return (
                                            <tr key={row.id}>
                                              <td className="px-3 py-2">
                                                <div className="font-semibold">{variant?.sku ?? row.variant_id}</div>
                                                <div className="text-slate-500">
                                                  {variant ? `${variant.color ?? "-"} • Size ${variant.size ?? "-"}` : "Variant"}
                                                </div>
                                              </td>
                                              <td className="whitespace-nowrap px-3 py-2 text-right">{formatRupiah(row.hpp)}</td>
                                              <td className="whitespace-nowrap px-3 py-2 text-right">{formatRupiah(row.selling_price)}</td>
                                              <td className="whitespace-nowrap px-3 py-2 text-slate-500">{formatDateTime(row.created_at)}</td>
                                            </tr>
                                          );
                                        })}
                                      </tbody>
                                    </table>
                                  </div>
                                </div>
                              </details>
                            )}
                          </div>
                        </div>

                        {priceHistoryError ? (
                          <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-700">
                            {priceHistoryError}
                          </div>
                        ) : actualChanges.length === 0 ? (
                          <div className="rounded-xl bg-slate-50 px-4 py-8 text-center text-sm text-slate-500">
                            Belum ada perubahan harga/HPP untuk produk ini.
                          </div>
                        ) : (
                          <div className="w-full max-w-full overflow-x-auto rounded-xl border border-slate-200">
                            <table data-hp-v6-table="" className="w-full min-w-[900px] text-left text-sm">
                              <thead className="bg-slate-50 text-slate-500">
                                <tr>
                                  <th className="px-4 py-3">Tanggal</th>
                                  <th className="px-4 py-3">SKU / Variant</th>
                                  <th className="px-4 py-3 text-right">HPP</th>
                                  <th className="px-4 py-3 text-right">Harga Jual</th>
                                  <th className="px-4 py-3">Perubahan</th>
                                  <th className="px-4 py-3">Diubah oleh</th>
                                </tr>
                              </thead>

                              <tbody className="divide-y divide-slate-100">
                                {actualChanges.map(({ row, previous }) => {
                                  const variant = variantMap.get(row.variant_id);
                                  const change = priceChangeSummary(row, previous);

                                  return (
                                    <tr key={row.id} className="align-top hover:bg-slate-50">
                                      <td className="whitespace-nowrap px-4 py-3">
                                        <div className="font-medium">{formatDateTime(row.created_at)}</div>
                                        <div className="mt-1 text-xs text-slate-400">
                                          Efektif {formatDate(row.effective_from)}
                                        </div>
                                      </td>

                                      <td className="px-4 py-3">
                                        <div className="font-semibold">{variant?.sku ?? row.variant_id}</div>
                                        <div className="text-xs text-slate-500">
                                          {variant ? `${variant.color ?? "-"} • Size ${variant.size ?? "-"}` : "Variant"}
                                        </div>
                                      </td>

                                      <td className="whitespace-nowrap px-4 py-3 text-right font-medium">
                                        {formatRupiah(row.hpp)}
                                      </td>

                                      <td className="whitespace-nowrap px-4 py-3 text-right font-medium">
                                        {formatRupiah(row.selling_price)}
                                      </td>

                                      <td className="px-4 py-3">
                                        <span className="inline-flex rounded-full bg-slate-100 px-2.5 py-1 text-xs font-semibold text-slate-700">
                                          {change}
                                        </span>
                                        {row.change_reason && (
                                          <div className="mt-1 max-w-[280px] text-xs text-slate-500">
                                            {row.change_reason}
                                          </div>
                                        )}
                                      </td>

                                      <td className="whitespace-nowrap px-4 py-3 text-xs text-slate-500">
                                        {userDisplayNames[row.changed_by ?? row.created_by ?? ""] ??
                                          shortUserId(row.changed_by ?? row.created_by)}
                                      </td>
                                    </tr>
                                  );
                                })}
                              </tbody>
                            </table>
                          </div>
                        )}
                      </>
                    );
                  })()}
                </div>
                )}

                <div className="w-full max-w-full overflow-x-auto">

                  <table data-hp-v6-table="" className={`w-full ${canReadFinancial?"min-w-[1400px]":"min-w-[1000px]"} text-left text-sm`}>

                    <thead className="bg-slate-50 text-slate-500">

                      <tr>

                        <th className="px-4 py-3">SKU</th>

                        <th className="px-4 py-3">Variant</th>

                        <th className="px-4 py-3">Lifecycle</th>

                        {canReadFinancial && <th className="px-4 py-3 text-right">HPP</th>}

                        {canReadFinancial && <th className="px-4 py-3 text-right">Harga Jual</th>}

                        {canReadFinancial && <th className="px-4 py-3 text-right">Margin</th>}

                        <th className="px-4 py-3 text-right">Normal</th>

                        <th className="px-4 py-3 text-right">Defect</th>

                        <th className="px-4 py-3 text-right">Reject</th>

                        <th className="px-4 py-3 text-right">Total</th>

                        <th className="px-4 py-3">First Sale</th>

                        <th className="px-4 py-3">Last Sale</th>

                        <th className="px-4 py-3">Action</th>

                      </tr>

                    </thead>

                    <tbody className="divide-y divide-slate-100">

                      {variants.map((variant) => (

                        <tr key={variant.variant_id} className="align-top hover:bg-slate-50">

                          <td className="px-4 py-3 font-semibold">{variant.sku}{variant.is_non_sale && <span className="mt-1 block text-xs font-semibold text-slate-600">Sample Non-Sale</span>}</td>

                          <td className="px-4 py-3"><div>{variant.color ?? "-"}</div><div className="text-xs text-slate-400">Size: {variant.size ?? "-"}</div><div className="mt-1 text-xs text-slate-400">Barcode: {variant.barcode ?? "-"}</div></td>

                          <td className="px-4 py-3"><div className="font-medium">{lifecycleLabel(variant.lifecycle_status)}</div><div className="mt-1 text-xs text-slate-400">{variant.is_active ? "Active" : "Inactive"}</div></td>

                          {canReadFinancial && <td className="whitespace-nowrap px-4 py-3 text-right">{formatRupiah(variant.hpp)}</td>}

                          {canReadFinancial && <td className="whitespace-nowrap px-4 py-3 text-right">{formatRupiah(variant.selling_price)}</td>}

                          {canReadFinancial && <td className="whitespace-nowrap px-4 py-3 text-right font-semibold">{formatPercent(variant.margin_pct)}</td>}

                          <td className="px-4 py-3 text-right">{formatNumber(variant.normal_qty)}</td>

                          <td className="px-4 py-3 text-right">{formatNumber(variant.defect_qty)}</td>

                          <td className="px-4 py-3 text-right">{formatNumber(variant.reject_qty)}</td>

                          <td className="px-4 py-3 text-right font-bold">{formatNumber(variant.total_qty)}</td>

                          <td className="px-4 py-3">{formatDate(variant.first_sale_date)}</td>

                          <td className="px-4 py-3">{formatDate(variant.last_sale_date)}</td>

                          <td className="px-4 py-3"><div className="flex flex-col gap-2">{canManageMaster && <><button type="button" onClick={() => openEditVariant(variant)} className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-medium"><WmsActionIcon name="edit"/>Edit</button></>}</div></td>

                        </tr>

                      ))}

                      {variants.length === 0 && <tr><td colSpan={canReadFinancial?13:10} className="px-4 py-10 text-center text-slate-400">Tidak ada variant.</td></tr>}

                    </tbody>

                  </table>

                </div>

              </section>

            )}



            <section className="mb-6 w-full max-w-full rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">

              <form data-hp-v6-form="" onSubmit={handleSearch} className="flex w-full min-w-0 flex-col gap-3 lg:flex-row">

                <WmsSearchField name="q" value={searchInput} onChange={(event) => setSearchInput(event.target.value)} placeholder="Cari kode produk, nama produk, atau brand..." className="min-w-0 flex-1 rounded-xl border border-slate-300 px-4 py-3 text-sm outline-none focus:border-slate-500"  onClear={()=>{setSearchInput("");setSearch("");setCurrentPage(1);updateUrl(1,"",selectedProductId);}} forceClear={!!search}/>

                <button type="submit" className="shrink-0 rounded-xl bg-slate-900 px-6 py-3 text-sm font-medium text-white hover:bg-slate-800"><WmsActionIcon name="search"/>Search</button>

                {search && <button type="button" onClick={handleReset} className="shrink-0 rounded-xl border border-slate-300 px-5 py-3 text-sm hover:bg-slate-50"><WmsActionIcon name="reset"/>Reset</button>}

              </form>

            </section>



            <section className="w-full max-w-full overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">

              <div className="flex flex-col gap-2 border-b border-slate-200 p-6 sm:flex-row sm:items-center sm:justify-between">

                <div><h2 data-hp-v6-section="" className="text-lg font-semibold">Product List</h2><p className="text-sm text-slate-500">{formatNumber(totalCount)} produk ditemukan</p></div>

                <div className="shrink-0 text-sm text-slate-500">Page {currentPage} of {totalPages}</div>

              </div>



              <div className="w-full max-w-full overflow-x-auto">

                <table data-hp-v6-table="" className="w-full min-w-[800px] text-left text-sm">

                  <thead className="bg-slate-50 text-slate-500"><tr><th className="px-5 py-4">Product</th><th className="px-5 py-4">Brand</th><th className="px-5 py-4 text-right">Variants</th><th className="px-5 py-4 text-right">Stock</th><th className="px-5 py-4"></th></tr></thead>

                  <tbody className="divide-y divide-slate-100">

                    {products.map((product) => <tr key={product.product_id} className="hover:bg-slate-50"><td className="px-5 py-4"><div className="font-semibold">{product.product_name}</div><div className="text-xs text-slate-400">{product.product_code}</div></td><td className="px-5 py-4">{product.brand ?? "-"}</td><td className="px-5 py-4 text-right">{formatNumber(product.variant_count)}</td><td className="px-5 py-4 text-right font-semibold">{formatNumber(product.total_qty)}</td><td className="px-5 py-4 text-right"><button type="button" onClick={() => handleViewProduct(product.product_id)} className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-medium hover:bg-slate-50">View</button></td></tr>)}

                    {!loading && products.length === 0 && <tr><td colSpan={5} className="px-5 py-12 text-center text-slate-500">Tidak ada produk ditemukan.</td></tr>}

                  </tbody>

                </table>

              </div>



              <div className="flex flex-col gap-4 border-t border-slate-200 p-5 sm:flex-row sm:items-center sm:justify-between">

                <div className="text-sm text-slate-500">Menampilkan maksimal {pageSize} produk per halaman</div>

                <div className="flex shrink-0 gap-2"><button type="button" disabled={currentPage <= 1} onClick={() => handlePageChange(currentPage - 1)} className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium disabled:border-slate-200 disabled:text-slate-300">Previous</button><button type="button" disabled={currentPage >= totalPages} onClick={() => handlePageChange(currentPage + 1)} className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium disabled:border-slate-200 disabled:text-slate-300">Next</button></div>

              </div>

            </section>

          </div>

        </main>

      </div>



      {showProductEditor && (

        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/40 p-4" onMouseDown={() => !savingProduct && !categorySaveLock.current && setShowProductEditor(false)}>

          <div role="dialog" aria-modal="true" aria-labelledby="product-editor-title" className="flex max-h-[calc(100dvh-2rem)] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-teal-100 bg-white shadow-2xl" onMouseDown={(event) => event.stopPropagation()}>

            <header className="flex shrink-0 items-center justify-between gap-3 bg-gradient-to-r from-teal-950 to-teal-800 px-4 py-4 text-white sm:px-6"><div className="flex min-w-0 items-center gap-3"><span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-white/20 bg-white/10 text-teal-100"><WmsActionIcon name="package"/></span><div className="min-w-0"><p className="text-[10px] font-semibold uppercase tracking-[0.16em] text-teal-200">Master Produk</p><h2 id="product-editor-title" className="text-xl font-bold">{editingProduct ? "Edit Produk" : "Tambah Produk"}</h2><p className="mt-0.5 text-xs text-teal-50">{editingProduct?"Perbarui informasi produk yang dipilih.":"Lengkapi data produk sebelum menambahkan SKU."}</p></div></div><button type="button" aria-label="Tutup form" disabled={savingProduct||savingCategory} onClick={() => setShowProductEditor(false)} className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-white/20 bg-white/5 text-white hover:bg-white/15"><WmsActionIcon name="close"/></button></header>

            <form onSubmit={saveProduct} className="min-h-0 overflow-y-auto px-4 pt-4 sm:px-6"><div className="space-y-3 pb-4">
              <div className="flex items-center justify-between gap-2"><h3 className="flex items-center gap-2 text-sm font-bold text-teal-900"><WmsActionIcon name="report"/>Informasi Produk</h3><span className="text-xs text-slate-500">* Wajib diisi</span></div>

              <div className="grid gap-3 sm:grid-cols-2">

                <label className="block"><span className="mb-1.5 block text-sm font-semibold">Kode Produk *</span><input required disabled={Boolean(editingProduct)&&!canManageMaster || savingProduct} placeholder="Contoh: GB01" value={productForm.product_code} onChange={(event) => setProductForm((current) => ({ ...current, product_code: event.target.value }))} className="w-full rounded-xl border border-slate-300 px-3 py-2.5 text-sm focus:outline-2 focus:outline-teal-600 disabled:bg-slate-50" /></label>

                <label className="block"><span className="mb-1.5 block text-sm font-semibold">Brand</span><select value={productForm.brand} onChange={(event) => setProductForm((current) => ({ ...current, brand: event.target.value }))} className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-sm focus:outline-2 focus:outline-teal-600 disabled:bg-slate-50"><option value="Hi.PRIMA">Hi.PRIMA</option><option value="PRIMAHIJAB">PRIMAHIJAB</option></select></label>

              </div>

              <label className="block"><span className="mb-1.5 block text-sm font-semibold">Nama Produk *</span><input required placeholder="Contoh: Box Coklat" value={productForm.name} onChange={(event) => setProductForm((current) => ({ ...current, name: event.target.value }))} className="w-full rounded-xl border border-slate-300 px-3 py-2.5 text-sm focus:outline-2 focus:outline-teal-600 disabled:bg-slate-50" /></label>

              <div className="grid gap-3 sm:grid-cols-2">

                <div className="block"><div className="mb-1.5 flex min-h-6 flex-wrap items-center justify-between gap-2"><label htmlFor="product-category" className="text-sm font-semibold">Kategori</label>{canManageMaster&&<button type="button" disabled={savingProduct||savingCategory} aria-expanded={categoryOpen} onClick={()=>{setCategoryOpen(x=>!x);setCategoryName("");setCategoryError("");setCategoryNotice("");}} className="inline-flex items-center gap-1 rounded-lg border border-teal-200 bg-teal-50 px-2 py-1 text-xs font-semibold text-teal-800 disabled:opacity-50"><WmsActionIcon name="add"/>Kategori Baru</button>}</div><select id="product-category" disabled={savingProduct||savingCategory} value={productForm.category_id} onChange={(event) => {setProductForm((current) => ({ ...current, category_id: event.target.value }));setCategoryNotice("");}} className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-sm focus:outline-2 focus:outline-teal-600 disabled:bg-slate-50"><option value="">Tanpa kategori</option>{categories.map((category) => <option key={category.id} value={category.id}>{category.name}</option>)}</select></div>

                <label className="block"><span className="mb-1.5 flex min-h-6 items-center text-sm font-semibold">Status Produk</span><select disabled={Boolean(editingProduct)&&!canManageMaster || savingProduct} value={productForm.lifecycle_status} onChange={(event) => setProductForm((current) => { const lifecycle = event.target.value; return { ...current, lifecycle_status: lifecycle, is_active: lifecycle === "discontinued" ? false : current.is_active }; })} className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-sm focus:outline-2 focus:outline-teal-600 disabled:bg-slate-50">{lifecycleOptionsForValue(productForm.lifecycle_status).filter(option=>canManageMaster||Boolean(editingProduct)||option!=="discontinued").map((option) => <option key={option} value={option}>{option==="draft"?"Draf":option==="active"?"Aktif":option==="discontinued"?"Dihentikan":lifecycleLabel(option)}</option>)}</select><span className="mt-1 block text-xs text-slate-500">{Boolean(editingProduct)&&!canManageMaster ? "Perubahan status produk lama oleh Owner/Admin." : productForm.lifecycle_status==="draft"?"Draf: data produk belum siap digunakan.":productForm.lifecycle_status==="active"?"Aktif: produk siap digunakan sesuai pengaturan.":productForm.lifecycle_status==="discontinued"?"Dihentikan: tidak digunakan untuk transaksi baru.":"Pilih status sesuai kondisi produk."}</span></label>

              </div>

              {categoryOpen&&canManageMaster&&<section ref={categoryPanelRef} aria-label="Tambah Kategori Baru" className="rounded-xl border border-teal-200 bg-teal-50 p-4">
                <h3 className="flex items-center gap-2 text-sm font-bold text-teal-900"><WmsActionIcon name="add"/>Tambah Kategori Baru</h3>
                <p className="mt-1 text-xs text-teal-800">Gunakan nama yang jelas. Kategori yang sudah ada tidak akan dibuat ulang.</p>
                <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-end"><label className="min-w-0 flex-1 text-sm font-medium">Nama kategori *<input autoFocus maxLength={80} disabled={savingCategory} value={categoryName} onChange={e=>{setCategoryName(e.target.value);setCategoryError("");}} onKeyDown={e=>{if(e.key==="Enter"){e.preventDefault();void saveCategory();}}} placeholder="Contoh: Box" className="mt-1 w-full rounded-xl border border-teal-300 bg-white px-4 py-2.5 text-sm focus:outline-teal-600"/></label>
                  <button type="button" disabled={savingCategory} onClick={()=>{setCategoryOpen(false);setCategoryName("");setCategoryError("");}} className="rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-medium">Batal</button>
                  <button type="button" disabled={savingCategory||!categoryName.trim()} onClick={()=>void saveCategory()} className="rounded-xl bg-teal-700 px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-50"><WmsActionIcon name="check"/>{savingCategory?"Menyimpan...":"Simpan kategori"}</button>
                </div>{categoryError&&<p role="alert" className="mt-2 text-sm text-red-700">{categoryError}</p>}
                <p className="mt-2 text-xs text-teal-800">Hanya Owner/Admin · Produk yang sudah ada tidak berubah.</p>
              </section>}
              {categoryNotice&&<p role="status" className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-sm font-medium text-emerald-800"><WmsActionIcon name="check"/>{categoryNotice}</p>}
              <label className="flex items-center gap-3 rounded-xl border border-teal-100 bg-teal-50/60 px-3 py-2.5"><input type="checkbox" className="h-4 w-4 shrink-0 accent-teal-700" disabled={!canManageMaster||savingProduct} checked={productForm.is_active} onChange={(event) => setProductForm((current) => ({ ...current, is_active: event.target.checked }))} /><span><span className="block text-sm font-medium">Produk aktif</span><span className="block text-xs text-slate-500">{canManageMaster ? "Nonaktifkan tanpa menghapus riwayat produk." : "Hanya Owner/Admin dapat mengubah status aktif."}</span></span></label>

              <div className="space-y-2"><div className="flex items-center justify-between gap-2"><span className="flex items-center gap-2 text-sm font-bold text-teal-900"><WmsActionIcon name="camera"/>Foto Produk</span><span className="text-xs text-slate-500">Opsional</span></div>
                <div className="flex items-center gap-3 rounded-xl border border-dashed border-slate-300 bg-slate-50/60 p-3">
                  <div className="h-16 w-16 shrink-0 overflow-hidden rounded-lg border border-slate-200 bg-white sm:h-20 sm:w-20">{productImagePreview ? <img src={productImagePreview} alt="Preview foto produk" className="h-full w-full object-cover" onError={()=>{if(productImagePreview.startsWith("blob:")){setPhotoError("Foto tidak dapat dibuka oleh browser. Pilih file JPG, PNG atau WebP lain.");setProductImageFile(null);setProductImagePreview(editingProduct?.image_path&&!removePhoto?productImageUrl:"");uploadedPhoto.current=null;}}} /> : <div className="flex h-full flex-col items-center justify-center gap-1 text-xs text-slate-400"><WmsActionIcon name="camera"/><span className="text-[10px]">Belum ada foto</span></div>}</div>
                  <div className="min-w-0 flex-1 space-y-1.5">
                    <input ref={photoInput} type="file" tabIndex={-1} aria-label="Pilih foto produk" disabled={savingProduct} accept=".jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp" onChange={event=>{const file=event.currentTarget.files?.[0]??null;event.currentTarget.value="";handleProductImageChange(file);}} className="sr-only" />
                    <div className="flex flex-wrap items-center gap-2"><button type="button" disabled={savingProduct} onClick={()=>photoInput.current?.click()} className="rounded-xl border border-teal-600 bg-teal-50 px-4 py-2.5 text-sm font-semibold text-teal-800 disabled:opacity-50"><WmsActionIcon name="upload"/>{productImagePreview?"Ganti Foto":"Pilih Foto Produk"}</button>
                    {(productImagePreview||editingProduct?.image_path||photoError)&&<button type="button" disabled={savingProduct} onClick={()=>{setProductImageFile(null);setProductImagePreview("");uploadedPhoto.current=null;setRemovePhoto(true);setPhotoError("");}} className="rounded-xl border border-red-200 px-3 py-2.5 text-sm font-medium text-red-700"><WmsActionIcon name="trash"/>{photoError&&!productImagePreview&&!editingProduct?.image_path?"Batalkan foto":"Hapus foto"}</button>}</div>
                    {productImageFile ? <p role="status" className="break-all text-xs font-medium text-emerald-700">Foto dipilih: {productImageFile.name} • {Math.max(1,Math.round(productImageFile.size/1024))} KB. Belum diunggah.</p> : <p className="text-xs text-slate-500">{removePhoto?"Foto akan dilepas saat produk disimpan.":productImagePreview?"Foto tersimpan.":"Belum ada file dipilih."}</p>}
                    <p className="text-xs text-slate-500">JPG, PNG, WebP · Maks. 15 MB. Foto disimpan bersama produk.</p>
                    {photoError&&<p role="alert" className="rounded-lg bg-red-50 p-2 text-xs text-red-800">{photoError}</p>}
                  </div>
                </div>
              </div>

              </div><div className={`sticky bottom-0 z-10 space-y-2 border-t border-slate-200 bg-white py-3 ${categoryOpen?"hidden sm:block":""}`}>{errorMessage&&<div role="alert" className="rounded-xl bg-red-50 p-3 text-sm text-red-800">{errorMessage}</div>}<div className="flex flex-wrap items-center justify-between gap-2"><span className="hidden text-xs text-slate-500 sm:inline">{editingProduct?"Perubahan tersimpan setelah klik Simpan Produk.":"Setelah simpan, lanjutkan tambah varian/SKU."}</span><div className="flex w-full gap-2 sm:w-auto"><button type="button" disabled={savingProduct||savingCategory} onClick={() => setShowProductEditor(false)} className="flex-1 rounded-xl border border-slate-300 px-4 py-2.5 text-sm font-medium sm:flex-none"><WmsActionIcon name="close"/>Batal</button><button type="submit" disabled={savingProduct||Boolean(photoError)||categoryOpen||savingCategory} className="flex-[2] rounded-xl bg-teal-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-teal-800 disabled:opacity-50 sm:flex-none"><WmsActionIcon name="save"/>{savingProduct ? "Menyimpan..." : "Simpan Produk"}</button></div></div></div>

            </form>

          </div>

        </div>

      )}



      {showVariantEditor && (

        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/40 p-4" onMouseDown={() => !savingVariant && setShowVariantEditor(false)}>

          <div className="max-h-[92vh] w-full max-w-3xl overflow-y-auto rounded-2xl bg-white p-6 shadow-2xl" onMouseDown={(event) => event.stopPropagation()}>

            <div className="mb-6 flex items-start justify-between gap-4"><div><h2 className="text-xl font-bold">{editingVariant ? "Edit Variant / SKU" : "Tambah Variant / SKU"}</h2><p className="mt-1 text-sm text-slate-500">SKU existing tidak diganti saat edit untuk menjaga referensi history.</p></div><button type="button" disabled={savingVariant} onClick={() => setShowVariantEditor(false)} className="text-slate-400 hover:text-slate-700">✕</button></div>

            <form onSubmit={saveVariant} className="space-y-5">
              {errorMessage&&<div role="alert" className="rounded-xl bg-red-50 p-3 text-sm text-red-800">{errorMessage}</div>}

              <div className="grid gap-4 md:grid-cols-2">

                <label className="block"><span className="mb-2 block text-sm font-medium">SKU *</span><input required disabled={Boolean(editingVariant)} value={variantForm.sku} onChange={(event) => setVariantForm((current) => ({ ...current, sku: event.target.value }))} className="w-full rounded-xl border border-slate-300 px-4 py-3 text-sm disabled:bg-slate-100" /></label>

                <label className="block"><span className="mb-2 block text-sm font-medium">Barcode</span><input readOnly disabled value={editingVariant?.barcode?.trim() || variantForm.sku.trim() || "Akan dibuat otomatis"} className="w-full rounded-xl border border-slate-300 bg-slate-50 px-4 py-3 text-sm text-slate-700 disabled:opacity-100" /><span className="mt-1 block text-xs text-slate-500">Otomatis mengikuti SKU. Untuk barcode internal WMS, nilai ini siap dipakai untuk barcode Code 128.</span></label>

                <label className="block"><span className="mb-2 block text-sm font-medium">Warna *</span><input required value={variantForm.color} onChange={(event) => setVariantForm((current) => ({ ...current, color: event.target.value }))} className="w-full rounded-xl border border-slate-300 px-4 py-3 text-sm" /></label>

                <label className="block"><span className="mb-2 block text-sm font-medium">Size *</span><input required value={variantForm.size} onChange={(event) => setVariantForm((current) => ({ ...current, size: event.target.value }))} className="w-full rounded-xl border border-slate-300 px-4 py-3 text-sm" /></label>

                {(canManageMaster||role==="warehouse_manager") && <label className="block"><span className="mb-2 block text-sm font-medium">{role==="warehouse_manager"?"HPP usulan (approval)":"HPP"}</span><input type="number" min="0" value={variantForm.hpp} onChange={(event) => setVariantForm((current) => ({ ...current, hpp: event.target.value }))} className="w-full rounded-xl border border-slate-300 px-4 py-3 text-sm" /></label>}

                {(canManageMaster||role==="warehouse_manager") && <label className="block"><span className="mb-2 block text-sm font-medium">{role==="warehouse_manager"?"Harga jual usulan (approval)":"Harga Jual"}</span><input type="number" min="0" step="any" value={variantForm.selling_price} onChange={(event) => setVariantForm((current) => ({ ...current, selling_price: event.target.value }))} className="w-full rounded-xl border border-slate-300 px-4 py-3 text-sm" /></label>}

              </div>

              <div className="grid gap-4 md:grid-cols-2"><label className="block"><span className="mb-2 block text-sm font-medium">Lifecycle Variant</span><select value={variantForm.lifecycle_status} onChange={(event) => setVariantForm((current) => { const lifecycle = event.target.value; return { ...current, lifecycle_status: lifecycle, is_active: lifecycle === "discontinued" ? false : current.is_active }; })} className="w-full rounded-xl border border-slate-300 bg-white px-4 py-3 text-sm">{lifecycleOptionsForValue(variantForm.lifecycle_status).filter(option=>canManageMaster||option!=="discontinued").map((option) => <option key={option} value={option}>{VARIANT_LIFECYCLE_OPTIONS.includes(option) ? lifecycleLabel(option) : `Legacy: ${lifecycleLabel(option)}`}</option>)}</select><span className="mt-1 block text-xs text-slate-500">Draft = belum siap • Active = digunakan • Discontinued = dihentikan.</span></label><label className="flex items-center gap-3 rounded-xl border border-slate-200 p-4"><input type="checkbox" disabled={!canManageMaster||savingVariant} checked={variantForm.is_active} onChange={(event) => setVariantForm((current) => ({ ...current, is_active: event.target.checked }))} /><span><span className="block text-sm font-medium">Variant aktif</span><span className="block text-xs text-slate-500">ON = boleh dipakai transaksi baru. OFF = tidak dipakai transaksi baru; history tetap ada.</span></span></label></div>

              {role==="warehouse_manager"&&(variantForm.hpp.trim()||variantForm.selling_price.trim())&&<label className="block text-sm">Alasan pengajuan (nilai resmi tetap 0 sampai disetujui)<textarea required minLength={3} maxLength={500} className="mt-1 w-full rounded border p-2" value={priceProposalReason} onChange={e=>setPriceProposalReason(e.target.value)}/></label>}
              {editingVariant && canManageMaster && <BarcodeAliasEditor key={editingVariant.variant_id} variant={editingVariant.variant_id} sku={editingVariant.sku} />}
              {editingVariant && canManageMaster && <SmartLocationSettings key={editingVariant.variant_id} initialSku={editingVariant.sku} initialVariantId={editingVariant.variant_id} />}

              <div className="flex flex-col-reverse gap-3 sm:flex-row sm:justify-end"><button type="button" disabled={savingVariant} onClick={() => setShowVariantEditor(false)} className="rounded-xl border border-slate-300 px-5 py-3 text-sm font-medium"><WmsActionIcon name="close"/>Batal</button><button type="submit" disabled={savingVariant} className="rounded-xl bg-slate-900 px-5 py-3 text-sm font-semibold text-white disabled:opacity-50">{savingVariant ? "Menyimpan..." : "Simpan Variant"}</button></div>

            </form>

          </div>

        </div>

      )}



      {deleteEditor && canManageMaster && productMaster && (
        <div className="fixed inset-0 z-[80] flex items-center justify-center bg-slate-950/50 p-3">
          <form onSubmit={deleteEmptyProduct} role="dialog" aria-modal="true" aria-label="Hapus produk kosong" className="w-full max-w-lg max-h-[90dvh] overflow-auto rounded-2xl bg-white p-5 space-y-4">
            <h2 className="text-xl font-bold text-red-800">Hapus Produk Permanen</h2>
            <p className="text-sm">{productMaster.name} · {productMaster.product_code}. Hanya produk tanpa SKU dan tanpa referensi yang dapat dihapus. Foto lama dan audit tidak dihapus.</p>
            {errorMessage&&<div role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-800">{errorMessage}</div>}
            <label className="block text-sm">Ketik kode produk persis<input required autoComplete="off" disabled={deleting} value={deleteCode} onChange={e=>setDeleteCode(e.target.value)} className="mt-1 w-full rounded-xl border p-3" /></label>
            <label className="block text-sm">Alasan hapus<textarea required minLength={3} maxLength={300} disabled={deleting} value={deleteReason} onChange={e=>setDeleteReason(e.target.value)} className="mt-1 w-full rounded-xl border p-3" /></label>
            <div className="flex flex-wrap justify-end gap-2"><button type="button" disabled={deleting} onClick={()=>setDeleteEditor(false)} className="rounded-xl border px-4 py-2"><WmsActionIcon name="close"/>Batal</button><button type="submit" disabled={deleting||deleteCode!==productMaster.product_code||deleteReason.trim().length<3} className="rounded-xl bg-red-700 px-4 py-2 font-semibold text-white disabled:opacity-40">{deleting?"Memeriksa...":"Hapus permanen"}</button></div>
          </form>
        </div>
      )}
      {showImageZoom && productImageUrl && (

        <div

          className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-950/90 p-4"

          onPointerDown={(event) => {

            if (event.target === event.currentTarget) closeImageZoom();

          }}

          onWheel={(event) => {

            event.preventDefault();

            changeImageZoom(event.deltaY < 0 ? 0.2 : -0.2);

          }}

        >

          <div className="relative flex h-full w-full items-center justify-center overflow-hidden pointer-events-none">

            <img

              src={productImageUrl}

              alt={productMaster?.name ?? "Foto produk"}

              className={`pointer-events-auto max-h-[88vh] max-w-[92vw] select-none object-contain ${isDraggingImage ? "cursor-grabbing" : imageZoom > 1 ? "cursor-grab" : "cursor-default"} ${isDraggingImage ? "transition-none" : "transition-transform duration-150"}`}

              style={{

                transform: `translate(${imagePan.x}px, ${imagePan.y}px) scale(${imageZoom})`,

                touchAction: "none",

              }}

              draggable={false}

              onPointerDown={startImageDrag}

              onPointerMove={moveImageDrag}

              onPointerUp={endImageDrag}

              onPointerCancel={endImageDrag}

            />



            <div className="pointer-events-auto absolute left-1/2 top-4 flex -translate-x-1/2 items-center gap-2 rounded-2xl bg-white/95 p-2 shadow-xl">

              <button

                type="button"

                onClick={() => changeImageZoom(-0.2)}

                disabled={imageZoom <= 1}

                className="h-10 w-10 rounded-xl border border-slate-200 text-lg font-semibold disabled:cursor-not-allowed disabled:opacity-40"

                title="Zoom out"

              >

                −

              </button>

              <button

                type="button"

                onClick={() => setImageZoom(1)}

                className="rounded-xl border border-slate-200 px-3 py-2 text-sm font-medium"

              >

                {Math.round(imageZoom * 100)}%

              </button>

              <button

                type="button"

                onClick={() => changeImageZoom(0.2)}

                disabled={imageZoom >= 3}

                className="h-10 w-10 rounded-xl border border-slate-200 text-lg font-semibold disabled:cursor-not-allowed disabled:opacity-40"

                title="Zoom in"

              >

                +

              </button>

              <button

                type="button"

                onClick={closeImageZoom}

                className="ml-1 h-10 w-10 rounded-xl bg-slate-900 text-white"

                title="Tutup"

              >

                ✕

              </button>

            </div>



            <div className="pointer-events-none absolute bottom-4 left-1/2 -translate-x-1/2 rounded-full bg-white/90 px-4 py-2 text-xs text-slate-600 shadow-lg">

              Klik di luar foto untuk menutup • Scroll untuk zoom • Drag foto saat zoom

            </div>

          </div>

        </div>

      )}





    </div>

  );

}
