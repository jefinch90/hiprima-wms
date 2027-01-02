"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  Fragment,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  Archive,
  ArrowLeftRight,
  Boxes,
  Bell,
  ChartNoAxesCombined,
  CalendarDays,
  ChevronDown,
  ClipboardCheck,
  Factory,
  LayoutDashboard,
  LogOut,
  MapPin,
  Package,
  PackageSearch,
  PackageCheck,
  Tags,
  Menu,
  X,
  Pin,
  PinOff,
  ShoppingCart,
  Shirt,
  UserRound,
  Users,
  Warehouse,
  type LucideIcon,
} from "lucide-react";
import { useActionCenter, ActionBadge } from "@/components/ActionCenterData";
import { createClient } from "@/utils/supabase/client";
import "@/components/hiprima/styles/sidebar.css";

type Profile = {
  full_name: string | null;
  role: string;
  is_active: boolean;
};

type NavigationLink = {
  label: string;
  href: string;
  visible: boolean;
  simulation?: boolean;
  advancedOnly?: boolean;
  exact?: boolean;
  activePaths?: string[];
};

type NavigationGroup = {
  label: string;
  key: string;
  visible: boolean;
  children: NavigationLink[];
};

type NavigationItem = NavigationLink | NavigationGroup;

const NAV_SECTIONS = ["", "Operasional gudang", "Offline Store", "Analitik & produksi", "Data master"] as const;
function navigationSection(item: NavigationItem): number {
  if ("children" in item) return 3;
  const href=item.href.replace(/\/+$/, "") || "/";
  if (href==="/"||href==="/action-center") return 0;
  if (["/inventory","/quick-stock","/warehouse-control","/stock-movement","/stock-opname"].includes(href)) return 1;
  if (["/pos","/pos/event-void","/display-control","/kelola-event","/event-refill","/pos-promos","/crm"].includes(href)) return 2;
  if (href.startsWith("/finance")||href.startsWith("/warehouse-intelligence")||href.startsWith("/sales-analytics")||href.startsWith("/production-planning")) return 3;
  return 4;
}
function navigationOrder(item: NavigationItem): number {
  if ("children" in item) return 50;
  const href=item.href.replace(/\/+$/, "") || "/";
  const ordered=["/","/action-center","/inventory","/quick-stock","/stock-movement","/stock-opname","/warehouse-control","/pos","/pos/event-void","/display-control","/kelola-event","/event-refill","/pos-promos","/crm","/finance","/finance-audit","/warehouse-intelligence","/sales-analytics","/sales-analytics/intelligence","/sales-analytics/dashboard","/sales-analytics/sku-mapping","/production-planning/supply","/production-planning/v4","/production-planning/v4/review","/production-planning/v4/operations","/production-planning/orders","/products","/locations","/users"];
  const i=ordered.indexOf(href);return i<0?99:i;
}


const ROLE_LABELS: Record<string, string> = {
  owner: "Pemilik",
  admin: "Administrator",
  warehouse_manager: "Manajer Gudang",
  warehouse_staff: "Staf Gudang",
  viewer: "Hanya Lihat",
  operational_manager: "Operational Manager",
  sales_coordinator: "Sales Coordinator",
  finance: "Finance",
};

const NAV_ICONS: Record<string, LucideIcon> = {
  Dashboard: LayoutDashboard,
  "Ringkasan Finance": LayoutDashboard,
  "Riwayat Transaksi": ClipboardCheck,
  "Analisis Penjualan": ChartNoAxesCombined,
  "Valuasi & Stok": Boxes,
  "Histori Pergerakan": ArrowLeftRight,
  "Master Produk & HPP": Tags,
  "Pusat Tindakan": Bell,
  Produk: Package,
  Persediaan: Boxes,
  "Cek Stok Cepat": PackageSearch,
  "Kontrol Gudang": Warehouse,
  "Pergerakan Stok": ArrowLeftRight,
  "Kasir Store": ShoppingCart,
  "Persetujuan Transaksi": ClipboardCheck,
  "Kontrol Display": Shirt,
  "Kelola Event": CalendarDays,
  "Refill Event": PackageCheck,
  "Operasional Event": PackageCheck,
  "Promo Store": Tags,
  "Stock Opname": ClipboardCheck,
  "Analitik Penjualan": ChartNoAxesCombined,
  "Audit Penjualan": ClipboardCheck,
  "Warehouse Intelligence": PackageSearch,
  "Perencanaan Produksi": Factory,
  "Rencana Produksi": Factory,
  "Prioritas": Factory,
  "Usulan": ClipboardCheck,
  "PO & Pantau": ShoppingCart,
  "Draft Produksi": ClipboardCheck,
  "Persetujuan": ClipboardCheck,
  "Review & Persetujuan": ClipboardCheck,
  "PO & Tracking": ShoppingCart,
  "Pesanan Pembelian": ShoppingCart,
  "Review Simulasi (bukan persetujuan operasional)": ChartNoAxesCombined,
  "Kelola Vendor": Warehouse,
  "Tinjau MOQ": ChartNoAxesCombined,
  "Pratinjau PO Simulasi": ShoppingCart,
  "Perencanaan V2 (lama)": Archive,
  Lokasi: MapPin,
  Pengguna: Users,
  "CRM · Pelanggan": Users,
};

export default function Sidebar({dashboardStyle=true}:{dashboardStyle?:boolean} = {}) {
  const {items}=useActionCenter();
  const actionCount=items.length,posCount=items.filter(x=>x.module==="Kasir Store").length;
  const pathname = usePathname();
  const router = useRouter();
  const isProductionPlanningPath =
    pathname === "/production-planning" ||
    pathname.startsWith("/production-planning/");

  const supabase = useMemo(
    () => createClient(),
    []
  );

  const [profile, setProfile] =
    useState<Profile | null>(null);
  const [financeAccess,setFinanceAccess]=useState(false);
  const [salesPerformanceAccess,setSalesPerformanceAccess]=useState(false);
  const [displayAccess,setDisplayAccess]=useState(false);
  const [refillWarehouseAccess,setRefillWarehouseAccess]=useState(false);
  const [storeExtra, setStoreExtra] = useState<{crm_read?:boolean;pos_view?:boolean;stock_view?:boolean}>({});

  const [mobileOpen, setMobileOpen] =
    useState(false);
  const [desktopHovered, setDesktopHovered] = useState(false);
  const [desktopFocused, setDesktopFocused] = useState(false);
  // Default to the compact rail. Only an explicit user preference may pin it.
  const [desktopPinned, setDesktopPinned] = useState(false);
  useEffect(() => {
    try { setDesktopPinned(window.localStorage.getItem("wms.sidebar.pinned") === "1"); }
    catch { /* Storage unavailable: remain unpinned by default. */ }
  }, []);
  const toggleDesktopPin = () => {
    const next = !desktopPinned;
    setDesktopPinned(next);
    try { window.localStorage.setItem("wms.sidebar.pinned", next ? "1" : "0"); }
    catch { /* The current page still honors the choice. */ }
  };
  const mobilePanelRef = useRef<HTMLElement>(null);
  const mobileCloseRef = useRef<HTMLButtonElement>(null);
  const mobileTriggerRef = useRef<HTMLButtonElement>(null);
  const [productionPlanningToggle, setProductionPlanningToggle] =
    useState<{ pathname: string; open: boolean } | null>(null);
  const productionPlanningOpen =
    productionPlanningToggle?.pathname === pathname
      ? productionPlanningToggle.open
      : isProductionPlanningPath;
  const desktopExpanded =
    desktopHovered || desktopFocused || desktopPinned;

  useEffect(() => {
    const breakpoint = window.matchMedia("(min-width: 1024px)");
    const updateTrackWidth = () => {
      document.documentElement.style.setProperty(
        "--wms-sidebar-track-width",
        breakpoint.matches
          ? desktopExpanded ? "256px" : "72px"
          : "0px",
      );
    };
    updateTrackWidth();
    breakpoint.addEventListener("change", updateTrackWidth);
    return () => {
      breakpoint.removeEventListener("change", updateTrackWidth);
      document.documentElement.style.removeProperty(
        "--wms-sidebar-track-width",
      );
    };
  }, [desktopExpanded]);

  useEffect(() => {
    const breakpoint = window.matchMedia("(min-width: 1024px)");
    const resetDesktopState = (event: MediaQueryListEvent) => {
      if (event.matches) {
        setMobileOpen(false);
        return;
      }
      setDesktopPinned(false);
      setDesktopHovered(false);
      setDesktopFocused(false);
    };
    breakpoint.addEventListener("change", resetDesktopState);
    return () => {
      breakpoint.removeEventListener("change", resetDesktopState);
    };
  }, []);

  useEffect(() => {
    let mounted = true;

    async function loadProfile() {
      const {
        data: { user },
      } = await supabase.auth.getUser();

      if (!mounted) return;

      if (!user) {
        router.replace("/login");
        return;
      }

      const { data, error } = await supabase
        .from("profiles")
        .select(
          "full_name, role, is_active"
        )
        .eq("id", user.id)
        .single();

      if (!mounted) return;

      if (
        error ||
        !data ||
        data.is_active !== true
      ) {
        await supabase.auth.signOut();

        router.replace("/login");
        return;
      }

      setProfile(data as Profile);
      if (["warehouse_staff","warehouse_manager","viewer"].includes(String(data.role))) void supabase.rpc("wms_sales_performance_access_v1").then(r=>{if(mounted)setSalesPerformanceAccess(!r.error&&r.data?.allowed===true);});

      void supabase.rpc("wms_finance_can_access_v1").then(r=>{if(mounted)setFinanceAccess(!r.error&&r.data===true);});
      if (["owner","admin","warehouse_manager","warehouse_staff","operational_manager","sales_coordinator"].includes(String(data.role))) {
        void supabase.rpc("wms_display_control_v1",{p_scope_only:true}).then((access)=>{if(mounted&&!access.error){setDisplayAccess(access.data?.allowed===true);setRefillWarehouseAccess(access.data?.can_store===true||access.data?.can_main===true);}});
      }
      if (["operational_manager","sales_coordinator"].includes(String(data.role))) {
        const access=await supabase.rpc("wms_store_access_self");
        if(mounted&&!access.error) setStoreExtra({crm_read:access.data?.crm_read===true,pos_view:access.data?.pos_view===true,stock_view:access.data?.stock_view===true});
      }
    }

    loadProfile();

    return () => {
      mounted = false;
    };
  }, [router, supabase]);
  useEffect(()=>{if(profile?.role==="finance"&& !["/finance","/finance-audit","/action-center"].some(x=>pathname.replace(/\/+$/,"")===x||pathname.startsWith(x+"/")))router.replace("/finance/");},[profile?.role, pathname,router]);

  useEffect(() => {
    if (!mobileOpen) return;

    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const previousFocus =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    mobileCloseRef.current?.focus();

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setMobileOpen(false);
        return;
      }
      if (event.key !== "Tab" || !mobilePanelRef.current) return;

      const focusable = Array.from(
        mobilePanelRef.current.querySelectorAll<HTMLElement>(
          'a[href], button:not([disabled]), summary, [tabindex]:not([tabindex="-1"])',
        ),
      ).filter((element) => element.offsetParent !== null);
      if (focusable.length === 0) return;

      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (!mobilePanelRef.current.contains(document.activeElement)) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
      } else if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    }

    document.addEventListener("keydown", handleKeyDown);

    return () => {
      document.removeEventListener("keydown", handleKeyDown);
      document.body.style.overflow = previousOverflow;
      if (window.matchMedia("(max-width: 1023px)").matches) {
        mobileTriggerRef.current?.focus();
      } else if (previousFocus?.isConnected) {
        previousFocus.focus();
      }
    };
  }, [mobileOpen]);

  const role = profile?.role ?? "";
  const extendedRead = ["operational_manager", "sales_coordinator"].includes(role);

  const canAccessProductionPlanning =
    role === "owner" ||
    role === "admin" ||
    role === "warehouse_manager";
  const canManageProductionPlanning =
    role === "owner" || role === "admin";

  const financeNav:NavigationItem[]=[
    {label:"Ringkasan Finance",href:"/finance/",visible:true,exact:true},
    {label:"Pusat Tindakan",href:"/action-center/",visible:true},
    {label:"Audit Penjualan",href:"/finance-audit/",visible:true},
    {label:"Impor Marketplace",href:"/finance/marketplace-import/",visible:true},
    {label:"Riwayat Transaksi",href:"/finance/transactions/",visible:true},
    {label:"Analisis Penjualan",href:"/finance/sales/",visible:true},
    {label:"Valuasi & Stok",href:"/finance/stock/",visible:true},
    {label:"Histori Pergerakan",href:"/finance/movements/",visible:true},
    {label:"Master Produk & HPP",href:"/finance/products/",visible:true},
  ];
  const navItems: NavigationItem[] = extendedRead ? [
    { label: "Dashboard", href: "/", visible: true },
    { label: "Produk", href: "/products", visible: true },
    { label: "Persediaan", href: "/inventory", visible: true },
    { label: "Pergerakan Stok", href: "/stock-movement", visible: role === "operational_manager"||storeExtra.stock_view===true },
    { label: "Stock Opname", href: "/stock-opname", visible: role === "operational_manager" },
    { label: "Warehouse Intelligence", href: "/warehouse-intelligence/", visible: true },
    { label: "Sales Intelligence", href: "/sales-analytics/intelligence/", visible: true },
    { label: "Performa Penjualan", href: "/sales-analytics/dashboard/", visible: true },
    { label: "Impor & Audit", href: "/sales-analytics/", exact: true, visible: true },
    { label: "SKU Mapping", href: "/sales-analytics/sku-mapping/", visible: true },
    { label: "Supply Planning", href: "/production-planning/supply/", visible: true },
    { label: "Rencana Produksi", href: "/production-planning/v4/", activePaths:["/production-planning/orders/"], visible: role === "operational_manager" },
    { label: "Lokasi", href: "/locations", visible: role === "operational_manager" },
  ] : [
    {
      label: "Dashboard",
      href: "/",
      visible: true,
    },
    {
      label: "Produk",
      href: "/products",
      visible: true,
    },
    {
      label: "Persediaan",
      href: "/inventory",
      visible: true,
    },
    {
      label: "Kontrol Gudang",
      href: "/warehouse-control",
      visible: true,
    },
    {
      label: "Pergerakan Stok",
      href: "/stock-movement",
      visible: true,
    },
    {
      label: "Stock Opname",
      href: "/stock-opname",
      visible: true,
    },
    {
      label: "Warehouse Intelligence",
      href: "/warehouse-intelligence/",
      visible: canAccessProductionPlanning,
    },
    {
      label: "Analitik Penjualan",
      href: "/sales-analytics",
      visible:
        role === "owner" ||
        role === "admin",
    },
    {
      label: "Perencanaan Produksi",
      key: "production-planning",
      visible: canAccessProductionPlanning,
      children: [
        {
          label: "Prioritas",
          href: "/production-planning/v4/",
          exact: true,
          visible: true,
          simulation: true,
        },
        {
          label: "Usulan",
          href: "/production-planning/v4/review/",
          activePaths:["/production-planning/v4/po-preview/"],
          visible: true,
          simulation: true,
        },
        {
          label: "Persetujuan",
          href: "/production-planning/v4/operations/",
          visible: true,
        },
        {
          label: "PO & Pantau",
          href: "/production-planning/orders/",
          visible: true,
        },
        {
          label: "Kelola Vendor",
          href: "/production-planning/vendors/",
          visible: canManageProductionPlanning,
          advancedOnly: true,
        },
        {
          label: "Tinjau MOQ",
          href: "/production-planning/v4/moq/",
          visible: canManageProductionPlanning,
          advancedOnly: true,
        },
      ],
    },
    {
      label: "Lokasi",
      href: "/locations",
      visible: true,
    },
    {
      label: "Pengguna",
      href: "/users",
      visible:
        role === "owner" ||
        role === "admin",
    },
  ];

  function activeMenu(href: string, exact = false) {
    const currentPath = pathname.replace(/\/+$/, "") || "/";
    const targetPath = href.replace(/\/+$/, "") || "/";
    if (exact) return currentPath === targetPath;
    return currentPath === targetPath ||
      (targetPath !== "/" && currentPath.startsWith(`${targetPath}/`));
  }

  async function handleLogout() {
    setMobileOpen(false);

    await supabase.auth.signOut();

    router.replace("/login");
    router.refresh();
  }

  function renderMenuContent(
    expanded: boolean,
  ) {
    const planningSubmenuId = "production-planning-submenu";
    const profileName = profile?.full_name?.trim() || "WMS User";

    return (
      <>
        <div className={`hp-sn-head border-b border-white/10 py-3 ${expanded ? "px-3" : "px-1"}`}>
          <div className={`flex items-center ${expanded ? "justify-between gap-2" : "flex-col gap-2"}`}>
            <div className={`flex min-w-0 items-center ${expanded ? "gap-3" : "justify-center"}`}>
              <span className="hp-sn-logo grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-wms-teal text-white">
                <Boxes aria-hidden="true" size={22} />
              </span>
              {expanded && (
                <div className="min-w-0">
                  <div className="hp-sn-brand truncate text-sm font-bold text-white">
                    Hi.PRIMA WMS
                  </div>
                  <div className="hp-sn-co mt-0.5 truncate text-[11px] text-white/65">
                    PT Prima Berkah Mulia
                  </div>
                </div>
              )}
            </div>
            <button
              ref={mobileCloseRef}
              type="button"
              aria-label="Tutup navigasi"
              title="Tutup navigasi"
              onClick={() => setMobileOpen(false)}
              className="hp-sn-icbtn grid h-11 w-11 shrink-0 place-items-center rounded-lg text-white/80 transition hover:bg-white/10 hover:text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-wms-mint lg:hidden"
            >
              <X aria-hidden="true" size={20} />
            </button>
            <button
              type="button"
              aria-label={desktopPinned ? "Lepas pin sidebar" : "Pin sidebar"}
              aria-pressed={desktopPinned}
              title={desktopPinned ? "Lepas pin sidebar" : "Pin sidebar"}
              onClick={toggleDesktopPin}
              className="hp-sn-icbtn hp-sn-pin hidden h-11 w-11 shrink-0 place-items-center rounded-lg text-white/70 transition hover:bg-white/10 hover:text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-wms-mint lg:grid"
            >
              {desktopPinned ? (
                <PinOff aria-hidden="true" size={17} />
              ) : (
                <Pin aria-hidden="true" size={17} />
              )}
            </button>
          </div>
        </div>

        <nav
          aria-label="Navigasi utama"
          className={`hp-sn-nav min-h-0 flex-1 space-y-1 overflow-y-auto overscroll-contain py-3 ${
            expanded ? "px-3" : "px-1"
          }`}
        >
          {(role==="finance"?financeNav:[...navItems, {label:"Performa Penjualan",href:"/sales-analytics/dashboard/",visible:!extendedRead&&(["owner","admin"].includes(role)||salesPerformanceAccess)} as NavigationItem, {label:"Ringkasan Finance",href:"/finance/",visible:["owner","admin"].includes(role)} as NavigationItem, {label:"Pusat Tindakan",href:"/action-center/",visible:profile?.is_active===true} as NavigationItem, {label:"Audit Penjualan",href:"/finance-audit/",visible:profile?.is_active===true&&financeAccess} as NavigationItem, {label:"Kontrol Display",href:"/display-control/",visible:profile?.is_active===true&&displayAccess} as NavigationItem, {label:"Kelola Event",href:"/kelola-event/",visible:profile?.is_active===true&&["operational_manager","sales_coordinator"].includes(role)} as NavigationItem, {label:"Operasional Event",href:"/event-refill/",visible:profile?.is_active===true&&(["owner","admin","operational_manager"].includes(role)||(["warehouse_manager","warehouse_staff"].includes(role)&&refillWarehouseAccess))} as NavigationItem, {label:"Cek Stok Cepat",href:"/quick-stock/",visible:profile?.is_active===true&&Object.prototype.hasOwnProperty.call(ROLE_LABELS,role)} as NavigationItem, {label:"Promo Store",href:"/pos-promos/",visible:["owner","admin","operational_manager","sales_coordinator"].includes(role)} as NavigationItem, {label:"Kasir Store",href:"/pos/",visible:["owner","admin","operational_manager","warehouse_manager","warehouse_staff"].includes(role)||storeExtra.pos_view===true} as NavigationItem, {label:"Persetujuan Transaksi",href:"/pos/event-void/",exact:true,visible:profile?.is_active===true&&(["owner","admin"].includes(role)||role==="sales_coordinator"&&storeExtra.pos_view===true)} as NavigationItem, {label:"CRM · Pelanggan",href:"/crm/",visible:profile?.is_active===true&&(["owner","admin"].includes(role)||storeExtra.crm_read===true)} as NavigationItem])
            .filter(
              (item) => item.visible
            )
            .sort((a,b)=>role==="finance"?0:dashboardStyle ? navigationSection(a)-navigationSection(b)||navigationOrder(a)-navigationOrder(b) : 0)
            .map((item,index,items) => {
              const section=navigationSection(item);
              const showSection=role!=="finance"&&dashboardStyle&&expanded&&section>0&&(index===0||navigationSection(items[index-1])!==section);
              const groupLabel=showSection?<div className="dashboard-side-label">{NAV_SECTIONS[section]}</div>:null;
              if ("children" in item) {
                const active = isProductionPlanningPath;
                const GroupIcon = NAV_ICONS[item.label] ?? Factory;

                return (
                  <Fragment key={item.key}>{groupLabel}
                  <div className="min-w-0">
                    <button data-hp-menu="group"
                      type="button"
                      aria-expanded={productionPlanningOpen}
                      aria-controls={planningSubmenuId}
                      aria-label={item.label}
                      title={!expanded ? item.label : undefined}
                      onClick={() =>
                        setProductionPlanningToggle({
                          pathname,
                          open: !productionPlanningOpen,
                        })
                      }
                      className={`flex min-h-11 w-full min-w-0 items-center rounded-xl text-left text-sm transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-wms-mint ${
                        expanded ? "justify-between gap-2 px-3" : "justify-center px-0"
                      } ${
                        active
                          ? "bg-white/15 font-semibold text-white ring-1 ring-inset ring-white/15"
                          : "font-medium text-white/75 hover:bg-white/10 hover:text-white"
                      }`}
                    >
                      <GroupIcon aria-hidden="true" className="shrink-0" size={19} />
                      {expanded && (
                        <>
                          <span className="min-w-0 flex-1 break-words">
                            {item.label}
                          </span>
                          <ChevronDown
                            aria-hidden="true"
                            className={`shrink-0 transition-transform ${productionPlanningOpen ? "rotate-180" : ""}`}
                            size={16}
                          />
                        </>
                      )}
                    </button>

                    {expanded && productionPlanningOpen && (
                      <div
                        id={planningSubmenuId}
                        className="ml-3 mt-1 min-w-0 space-y-1 border-l border-white/15 pl-3"
                      >
                        {item.children.map((child) => {
                          if (child.advancedOnly || !child.visible) return null;
                          const childActive =
                            activeMenu(child.href, child.exact) ||
                            (child.activePaths?.some((path) =>
                              activeMenu(path)
                            ) ??
                              false);
                          const ChildIcon = NAV_ICONS[child.label] ?? ClipboardCheck;

                          return (
                            <Link data-hp-menu="link"
                              key={child.href}
                              href={child.href}
                              aria-current={
                                childActive ? "page" : undefined
                              }
                              aria-label={child.label}
                              title={!expanded ? child.label : undefined}
                              onClick={() => setMobileOpen(false)}
                              className={`flex min-h-11 min-w-0 items-center gap-2 rounded-lg px-3 py-2.5 text-sm transition-colors ${
                                childActive
                                  ? "bg-wms-mint font-semibold text-wms-ocean"
                                  : "text-white/70 hover:bg-white/10 hover:text-white"
                              }`}
                            >
                              <ChildIcon aria-hidden="true" className="shrink-0" size={16} />
                              <span className="min-w-0 flex-1 break-words">
                                {child.label}
                              </span>
                              {child.simulation && (
                                <span className="shrink-0 rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-bold text-amber-900">
                                  Simulasi
                                </span>
                              )}
                            </Link>
                          );
                        })}
                        {item.children.some(child=>child.advancedOnly&&child.visible) && (
                          <details open={item.children.some(child=>child.advancedOnly&&child.visible&&activeMenu(child.href,child.exact)) || undefined} className="pt-1 group/hp-advanced">
                            <summary className="flex min-h-11 cursor-pointer items-center rounded-lg px-3 py-2.5 text-sm font-semibold text-white/70 hover:bg-white/10 hover:text-white w-full list-none justify-between gap-2 [&::-webkit-details-marker]:hidden focus-visible:outline focus-visible:outline-2 focus-visible:outline-wms-mint">
                              <span className="min-w-0 flex-1 text-left">Pengaturan Produksi</span><ChevronDown aria-hidden="true" size={16} className="shrink-0 transition-transform group-open/hp-advanced:rotate-180" /></summary>
                            <div className="mt-1 space-y-1">
                              {item.children
                                .filter((child) => child.advancedOnly && child.visible)
                                .map((child) => {
                                  const childActive =
                                    activeMenu(child.href, child.exact) ||
                                    (child.activePaths?.some((path) =>
                                      activeMenu(path)
                                    ) ?? false);
                                  const ChildIcon = NAV_ICONS[child.label] ?? ClipboardCheck;
                                  return (
                                    <Link data-hp-menu="link"
                                      key={child.href}
                                      href={child.href}
                                      aria-current={childActive ? "page" : undefined}
                                      aria-label={child.label}
                                      onClick={() => setMobileOpen(false)}
                                      className={`flex min-h-11 min-w-0 items-center justify-between gap-2 rounded-lg px-3 py-2.5 text-xs ${
                                        childActive
                                          ? "bg-wms-mint font-semibold text-wms-ocean"
                                          : "text-white/70 hover:bg-white/10 hover:text-white"
                                      }`}
                                    >
                                      <span className="flex min-w-0 items-center gap-2 break-words">
                                        <ChildIcon aria-hidden="true" className="shrink-0" size={15} />
                                        {child.label}
                                      </span>
                                      {child.simulation && (
                                        <span className="shrink-0 rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-bold text-amber-900">
                                          Simulasi
                                        </span>
                                      )}
                                    </Link>
                                  );
                                })}
                            </div>
                          </details>
                        )}
                      </div>
                    )}
                  </div></Fragment>
                );
              }

              const active =
                activeMenu(item.href,item.exact) || (item.activePaths?.some(path=>activeMenu(path))??false);
              const Icon = NAV_ICONS[item.label] ?? Package;

              return (
                <Fragment key={item.href}>
                {groupLabel}
                <Link data-hp-menu="link"
                  key={item.href}
                  href={item.href}
                  aria-label={item.label}
                  aria-current={active ? "page" : undefined}
                  title={!expanded ? item.label : undefined}
                  onClick={() =>
                    setMobileOpen(false)
                  }
                  className={`relative flex min-h-11 min-w-0 items-center rounded-xl transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-wms-mint ${
                    expanded ? "gap-3 px-3" : "justify-center px-0"
                  } ${
                    active
                      ? "bg-white/15 font-semibold text-white ring-1 ring-inset ring-white/15"
                      : "font-medium text-white/75 hover:bg-white/10 hover:text-white"
                  }`}
                >
                  <Icon aria-hidden="true" className="shrink-0" size={19} />
                  {expanded && (
                    <span className="min-w-0 break-words text-sm">
                      {item.label}
                    </span>
                  )}
                  {(item.label==="Pusat Tindakan"||item.label==="Kasir Store")&&<span className={expanded?"ml-auto shrink-0":"absolute right-0 top-0"}><ActionBadge count={item.label==="Pusat Tindakan"?actionCount:posCount}/></span>}
                </Link>
                </Fragment>
              );
            })}
        </nav>

        <div className={`hp-sn-foot border-t border-white/10 py-3 ${expanded ? "px-3" : "px-1"}`}>
          {expanded && (
            <div className={`hp-sn-user mb-3 min-w-0 rounded-xl bg-white/10 p-3 ${dashboardStyle?"dashboard-profile":""}`}>
              {dashboardStyle&&<span className="dashboard-avatar" aria-hidden="true">{profileName.charAt(0).toUpperCase()}</span>}
              <div className="min-w-0">
              <div className="truncate text-sm font-semibold text-white">
                {profileName}
              </div>
              <div className="mt-1 truncate text-xs text-white/65">
                {ROLE_LABELS[role] || role || "Loading..."}
              </div></div>
            </div>
          )}
          {!expanded && (
            <div className="mb-2 flex justify-center">
              <span
                aria-label={`Profil ${profileName}`}
                title={profileName}
                className="hp-sn-avatar-sm grid h-11 w-11 place-items-center rounded-xl bg-white/10 text-sm font-bold text-white"
              >
                {profileName === "WMS User"
                  ? <UserRound aria-hidden="true" size={19} />
                  : profileName.charAt(0).toUpperCase()}
              </span>
            </div>
          )}

          <button data-hp-menu="logout"
            type="button"
            onClick={handleLogout}
            aria-label="Keluar"
            title={!expanded ? "Keluar" : undefined}
            className={`flex min-h-11 w-full items-center rounded-xl border border-white/15 text-sm font-medium text-white/80 transition-colors hover:bg-white/10 hover:text-white ${
              expanded ? "justify-start gap-3 px-3" : "justify-center px-0"
            }`}
          >
            <LogOut aria-hidden="true" size={19} />
            {expanded && "Keluar"}
          </button>
        </div>
      </>
    );
  }

  const panelExpanded = mobileOpen || desktopExpanded;
  const desktopWidth = desktopExpanded ? "lg:w-64" : "lg:w-[72px]";
  const mobileProfileName = profile?.full_name?.trim() || "WMS User";

  return (
    <>
      {/* The existing page shells put Sidebar directly beside their main content.
          Only on narrow screens, stack the toolbar above the original content. */}
      <style>{`@media (max-width: 1023.98px) {
        :root { --wms-sidebar-track-width: 0px; }
        :has(> [data-hp-mobile-toolbar]) {
          flex-direction: column !important;
          grid-template-columns: minmax(0, 1fr) !important;
          align-items: stretch;
        }
        :has(> [data-hp-mobile-toolbar]) > main {
          width: 100%; max-width: 100%; min-width: 0;
        }
      }`}</style>
      <div data-hp-mobile-toolbar="true" data-hp-skin="t1" className="flex w-full min-w-0 shrink-0 items-center gap-3 bg-wms-ocean px-3 py-2 text-white shadow-sm lg:hidden">
        <button
          ref={mobileTriggerRef}
          type="button"
          aria-label="Buka navigasi"
          aria-expanded={mobileOpen}
          aria-controls="wms-shared-navigation"
          onClick={() => setMobileOpen(true)}
          className={`hp-sn-mbtn grid h-11 w-11 shrink-0 place-items-center rounded-xl focus-visible:outline focus-visible:outline-2 focus-visible:outline-wms-mint ${dashboardStyle?"bg-white/80 text-wms-ocean":"bg-white/10 !text-white hover:bg-white/20"}`}
        >
          <Menu aria-hidden="true" size={23} />
        </button>
        <div className="min-w-0 flex-1">
          <div className={`hp-sn-brand truncate text-sm font-bold ${dashboardStyle?"text-wms-ocean":"!text-white"}`}>Hi.PRIMA WMS</div>
          <div className={`hp-sn-co truncate text-[11px] ${dashboardStyle?"text-wms-ocean":"!text-white/70"}`}>PT Prima Berkah Mulia</div>
        </div>
        <span aria-label={`Profil ${mobileProfileName}`} title={mobileProfileName} className={`hp-sn-mavatar grid h-10 w-10 shrink-0 place-items-center rounded-xl text-sm font-bold ${dashboardStyle?"bg-white/80 text-wms-ocean":"bg-white/10 !text-white"}`}>
          {mobileProfileName === "WMS User" ? <UserRound aria-hidden="true" size={19} /> : mobileProfileName.charAt(0).toUpperCase()}
        </span>
      </div>
      {mobileOpen && (
        <button
          type="button"
          aria-label="Tutup navigasi"
          onClick={() => setMobileOpen(false)}
          tabIndex={-1}
          className="hp-sn-scrim fixed inset-0 z-[109] bg-black/50 lg:hidden"
        />
      )}
      <aside
        ref={mobilePanelRef}
        id="wms-shared-navigation"
        data-hp-sidebar="shared"
        data-hp-skin="t1"
        onMouseEnter={() => {
          if (window.matchMedia("(min-width: 1024px) and (hover: hover) and (pointer: fine)").matches) {
            setDesktopHovered(true);
          }
        }}
        onMouseLeave={() => {
          if (window.matchMedia("(min-width: 1024px) and (hover: hover) and (pointer: fine)").matches) {
            setDesktopHovered(false);
          }
        }}
        onFocusCapture={() => {
          if (window.matchMedia("(min-width: 1024px)").matches) {
            setDesktopFocused(true);
          }
        }}
        onBlurCapture={(event) => {
          const target = event.relatedTarget;
          if (
            window.matchMedia("(min-width: 1024px)").matches &&
            (!(target instanceof Node) || !event.currentTarget.contains(target))
          ) {
            setDesktopFocused(false);
          }
        }}
        role={mobileOpen ? "dialog" : undefined}
        aria-modal={mobileOpen ? true : undefined}
        aria-label="Navigasi utama"
        data-expanded={panelExpanded}
        data-pinned={desktopPinned}
        className={`h-screen h-dvh max-h-dvh min-h-dvh shrink-0 self-start flex-col border-r border-white/10 bg-wms-ocean shadow-sm transition-[width] duration-200 ease-out lg:sticky lg:top-0 lg:z-50 lg:flex ${desktopWidth} ${
          mobileOpen ? "fixed inset-y-0 left-0 z-[110] flex w-[min(82vw,300px)]" : "hidden"
        }`}
      >
        <div
          className="relative flex h-screen h-dvh max-h-dvh min-h-0 w-full flex-col bg-wms-ocean shadow-xl"
        >
          {renderMenuContent(panelExpanded)}
        </div>
      </aside>
    </>
  );
}

