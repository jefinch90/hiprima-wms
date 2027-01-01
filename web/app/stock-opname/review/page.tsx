"use client";
import {normalizeQty661} from "@/components/StaffUX661";



import { appAlert, appConfirm } from "@/utils/appDialog";



import Link from "next/link";

import { useRouter } from "next/navigation";

import {

  Fragment,

  FormEvent,

  useCallback,

  useEffect,

  useMemo,

  useState,

} from "react";

import Sidebar from "@/components/Sidebar";

import { createClient } from "@/utils/supabase/client";

import CycleCountVarianceEditor from "@/components/stock-opname/CycleCountVarianceEditor";
import {WmsSearchField,WmsActionIcon} from "@/components/wms/SearchControls";


function ReviewInvestigationHistoryV676({ line, finalized, children }: {
  line: import("react").ComponentProps<typeof CycleCountVarianceEditor>["line"];
  finalized: boolean;
  children: import("react").ReactNode;
}) {
  const matched = line.recount_qty !== null && line.recount_qty === line.system_qty;
  const documented = line.recount_qty !== null && Boolean(line.variance_reason_category && line.investigation_notes?.trim());
  const qty = (value: number | null | undefined) => value == null ? "—" : Number(value).toLocaleString("id-ID");
  if (!finalized && !matched && !documented) return <>{children}</>;
  return (
    <details data-hp-review-history="v676-history-compact" className="group rounded-lg border border-slate-200 bg-white text-xs">
      <summary className="cursor-pointer select-none px-3 py-1.5 font-medium text-slate-600 focus-visible:outline focus-visible:outline-2 focus-visible:outline-teal-600">
        <span>Histori Recount: {qty(line.counted_qty)} → {qty(line.recount_qty)}</span>
        <span className={matched ? "ml-2 text-emerald-700" : "ml-2 text-slate-600"}>{matched ? "Match ✓" : finalized ? "Selesai · Tidak dapat diubah" : "Alasan tersimpan ✓"}</span>
        <span className="ml-2 text-teal-700 group-open:hidden">Lihat detail</span>
        <span className="ml-2 hidden text-teal-700 group-open:inline">Tutup detail</span>
      </summary>
      <div className="px-2 pb-2">{children}</div>
    </details>
  );
}




type SessionDetail = {

  session_id: string;

  session_code: string;

  opname_type: string;

  status: string;

  notes: string | null;



  total_locations: number;

  completed_locations: number;



  total_lines: number;

  counted_lines: number;

  variance_lines: number;



  progress_percent: number;



  created_by: string | null;

  created_by_name: string | null;



  created_at: string;

  started_at: string | null;

  submitted_at: string | null;



  finalized_by: string | null;

  finalized_at: string | null;



  adjustment_lines: number;

  qty_adjustment_in: number;

  qty_adjustment_out: number;

};



type RackRow = {

  location_id: string;

  location_code: string;

  location_name: string;



  area_code: string;

  area_name: string;



  total_lines: number;

  counted_lines: number;

  variance_lines: number;



  progress_percent: number;

  is_complete: boolean;

};



type ReviewLine = {

  line_id: string;



  variant_id: string;



  sku: string;

  product_code: string;

  product_name: string;



  color: string | null;

  size: string | null;



  location_id: string;

  location_code: string;

  location_name: string;



  area_code: string;

  area_name: string;



  system_qty: number;

  counted_qty: number | null;

  recount_qty: number | null;



  final_count_qty: number | null;

  variance: number | null;



  counted_by: string | null;

  counted_by_name: string | null;

  counted_at: string | null;



  recounted_by: string | null;

  recounted_by_name: string | null;

  recounted_at: string | null;



  total_count: number;

  variance_reason_category?: string | null;

  investigation_notes?: string | null;

};



type RelayoutRack = {location_id:string;rack:string;qty:number};
type RelayoutGroup = {variant_id:string;sku:string;system:number;physical:number;net:number;minus_qty:number;plus_qty:number;classification:string;missing:RelayoutRack[];found:RelayoutRack[]};
type RelayoutMove = {variant_id:string;sku:string;from_location_id:string;to_location_id:string;from_rack:string;to_rack:string;qty:number};
type RelayoutPlan = {session_id:string;session_code:string;total_lines:number;total_racks:number;unchanged_lines?:number;token:string;can_finalize:boolean;groups:RelayoutGroup[];moves:RelayoutMove[];blockers:RelayoutGroup[];transfer_results?:{reference_no?:string}[]};
const permanentDisplayRack=(r:RackRow)=>r.area_code.toUpperCase()==="NORMAL"&&(/^(?:D1-(?:[TW](?:0[1-9]|[1-9][0-9]+)|DINDING|RAK-HITAM|P0[1-5])|LEMARI HIJAB [A-E])$/i.test(r.location_code.trim())||/^LEMARI HIJAB [A-E]$/i.test(r.location_name.trim()));
const relayoutPlanValid=(x:unknown,id:string):x is RelayoutPlan=>{
 if(!x||typeof x!=="object")return false;
 const p=x as RelayoutPlan;
 return p.session_id===id&&typeof p.token==="string"&&/^[a-f0-9]{32}$/i.test(p.token)&&typeof p.can_finalize==="boolean"&&Array.isArray(p.groups)&&Array.isArray(p.moves)&&Array.isArray(p.blockers)&&Number.isSafeInteger(p.total_lines)&&Number.isSafeInteger(p.total_racks);
};
type CycleReconcilePreview = {
  token: string;
  total_lines: number;
  adjustment_lines: number;
  qty_adjustment_in: number;
  qty_adjustment_out: number;
  changed_rows: Array<{
    line_id: string; sku: string; rack: string; system_now: number;
    physical_original: number; physical_projected: number; adjustment: number;
    movement_count: number; movement_delta_after_count: number;
  }>;
};

type FinalizeResult = {

  session_code: string;

  adjustment_lines: number;

  qty_adjustment_in: number;

  qty_adjustment_out: number;

};



type RecountStatus = {

  pending_recount_lines: number | string;

  recounted_lines: number | string;

  confirmed_variance_lines: number | string;

};



const RECOUNT_ROLES = [

  "owner",

  "admin",

  "warehouse_manager", "operational_manager",

  "warehouse_staff",

];



const FINALIZE_ROLES = [

  "owner",

  "admin",

  "warehouse_manager",

];



function formatNumber(

  value: number | string | null | undefined

) {

  return Number(

    value ?? 0

  ).toLocaleString("id-ID");

}



function formatVariance(

  value: number | null | undefined

) {

  const number = Number(

    value ?? 0

  );



  if (number > 0) {

    return `+${formatNumber(number)}`;

  }



  return formatNumber(number);

}



function typeLabel(value: string) {

  return value === "cycle_count"

    ? "Cycle Count"

    : "Full Stock Opname";

}



function statusLabel(value: string) {

  const labels: Record<

    string,

    string

  > = {

    draft: "Draft",

    counting: "Counting",

    review: "Review",

    finalized: "Finalized",

    cancelled: "Cancelled",

  };



  return labels[value] ?? value;

}



export default function StockOpnameReviewPage() {

  const router = useRouter();



  const supabase = useMemo(

    () => createClient(),

    []

  );
  const [phase66,setPhase66]=useState("UNKNOWN");
  useEffect(()=>{let active=true;const read=async()=>{try{const r=await supabase.rpc("wms_control_state");if(active)setPhase66(r.error?"UNKNOWN":String(r.data?.phase??"UNKNOWN"));}catch{if(active)setPhase66("UNKNOWN");}};void read();window.addEventListener("focus",read);return()=>{active=false;window.removeEventListener("focus",read);};},[supabase]);




  const [sessionId, setSessionId] =

    useState("");



  const [role, setRole] =

    useState("");



  const [session, setSession] =

    useState<SessionDetail | null>(

      null

    );



  const [racks, setRacks] =

    useState<RackRow[]>([]);



  const [

    activeRackId,

    setActiveRackId,

  ] = useState("");



  const [rackSearch, setRackSearch] =

    useState("");



  const [lines, setLines] =

    useState<ReviewLine[]>([]);



  const [

    lineSearch,

    setLineSearch,

  ] = useState("");



  const [

    recountDrafts,

    setRecountDrafts,

  ] = useState<

    Record<string, string>

  >({});



  const [

    savingLineId,

    setSavingLineId,

  ] = useState<string | null>(

    null

  );



  const [

    lastSavedLineId,

    setLastSavedLineId,

  ] = useState<string | null>(

    null

  );



  const [loading, setLoading] =

    useState(true);



  const [

    loadingLines,

    setLoadingLines,

  ] = useState(false);



  const [

    finalizing,

    setFinalizing,

  ] = useState(false);



  const [

    errorMessage,

    setErrorMessage,

  ] = useState("");



  const [

    reviewStatus,

    setReviewStatus,

  ] = useState<RecountStatus | null>(

    null

  );



  const [pendingReasonCount, setPendingReasonCount] = useState(0);

  const [reconcileReceipt, setReconcileReceipt] = useState<CycleReconcilePreview | null>(null);
  const [relayoutScope,setRelayoutScope]=useState<{id:string;state:"checking"|"eligible"|"ineligible"|"error"}|null>(null);
  const [relayoutPlan,setRelayoutPlan]=useState<RelayoutPlan|null>(null);
  const [relayoutReceipt,setRelayoutReceipt]=useState<RelayoutPlan|null>(null);
  const [relayoutBusy,setRelayoutBusy]=useState(false);
  const [relayoutError,setRelayoutError]=useState("");
  const markedRelayout=!!session?.notes&&/penataan\s+display/i.test(session.notes);
  const possibleRelayout=session?.opname_type==="cycle_count"&&session.status==="review"&&(markedRelayout||(racks.length>=2&&racks.every(permanentDisplayRack)));
  const relayoutScopeState=relayoutScope?.id===sessionId?relayoutScope.state:"checking";
  const holdLegacyFinalize=possibleRelayout&&(markedRelayout||relayoutScopeState!=="ineligible");
  useEffect(()=>{
   let active=true;setRelayoutPlan(null);setRelayoutError("");
   if(!possibleRelayout||!sessionId||!FINALIZE_ROLES.includes(role))return;
   setRelayoutScope({id:sessionId,state:"checking"});
   void(async()=>{const {data,error}=await supabase.rpc("wms_cycle_relayout_scope_v1",{p_session_id:sessionId});if(active)setRelayoutScope({id:sessionId,state:error||typeof data!=="boolean"?"error":data?"eligible":"ineligible"});})();
   return()=>{active=false;};
  },[possibleRelayout,sessionId,role,supabase]);
  useEffect(()=>{
   let active=true;setRelayoutReceipt(null);
   if(session?.status!=="finalized"||session?.opname_type!=="cycle_count"||!sessionId)return;
   void(async()=>{const {data,error}=await supabase.rpc("wms_cycle_relayout_receipt_v1",{p_session_id:sessionId});if(active&&!error&&relayoutPlanValid(data,sessionId))setRelayoutReceipt(data);})();
   return()=>{active=false;};
  },[sessionId,session?.status,session?.opname_type,supabase]);
  useEffect(() => {
    let active = true;
    setReconcileReceipt(null);
    if (session?.status !== "finalized" || session?.opname_type !== "cycle_count" || !sessionId) return;
    void (async () => {
      const { data, error } = await supabase.rpc("wms_cycle_reconcile_receipt_v1", { p_session_id: sessionId });
      if (active && !error && data) setReconcileReceipt(data as CycleReconcilePreview);
    })();
    return () => { active = false; };
  }, [sessionId, session?.status, session?.opname_type, supabase]);




  const pendingRecountCount =

    Number(

      reviewStatus?.pending_recount_lines ??

        0

    );



  const canRecount = phase66 === "LIVE" &&

    RECOUNT_ROLES.includes(role) &&

    (session?.opname_type === "cycle_count" || role !== "warehouse_staff") &&

    session?.status === "review";



  const canFinalize = phase66 === "LIVE" &&

    FINALIZE_ROLES.includes(role) &&

    session?.status === "review" &&

    pendingRecountCount === 0 &&

    pendingReasonCount === 0;



  const activeRack =

    racks.find(

      (item) =>

        item.location_id ===

        activeRackId

    ) ?? null;



  const filteredRacks =

    useMemo(() => {

      const keyword =

        rackSearch

          .trim()

          .toLowerCase();



      if (!keyword) {

        return racks;

      }



      return racks.filter(

        (item) =>

          [

            item.location_code,

            item.location_name,

            item.area_code,

            item.area_name,

          ]

            .join(" ")

            .toLowerCase()

            .includes(keyword)

      );

    }, [racks, rackSearch]);



  const loadSummary =

    useCallback(

      async (id: string) => {

        const [

          sessionResult,

          racksResult,

        ] = await Promise.all([

          supabase.rpc(

            "get_stock_opname_session_detail",

            {

              p_session_id: id,

            }

          ),



          supabase.rpc(

            "get_stock_opname_racks",

            {

              p_session_id: id,

            }

          ),

        ]);



        if (

          sessionResult.error

        ) {

          throw sessionResult.error;

        }



        if (racksResult.error) {

          throw racksResult.error;

        }



        const {

          data: recountData,

          error: recountError,

        } = await supabase.rpc(

          "get_stock_opname_recount_status",

          {

            p_session_id: id,

          }

        );



        if (recountError) {

          throw recountError;

        }



        const recountRow =

          ((recountData ?? [])[0] as

            | RecountStatus

            | undefined) ??

          null;



        const sessionRow =

          ((sessionResult.data ??

            [])[0] as

            | SessionDetail

            | undefined) ??

          null;



        if (sessionRow?.opname_type === "cycle_count") {

          const { data: reasonStatus, error: reasonError } = await supabase.rpc(

            "get_cycle_count_variance_status", { p_session_id: id }

          );

          if (reasonError) throw reasonError;

          setPendingReasonCount(Number(reasonStatus?.[0]?.pending_reason_lines ?? 0));

        } else {

          setPendingReasonCount(0);

        }



        const rackRows =

          (racksResult.data ??

            []) as RackRow[];



        setSession(sessionRow);

        setRacks(rackRows);

        setReviewStatus(

          recountRow

        );



        return {

          sessionRow,

          rackRows,

        };

      },

      [supabase]

    );



  const loadLines =

    useCallback(

      async (

        id: string,

        rackId: string,

        search = ""

      ) => {

        setLoadingLines(true);

        setErrorMessage("");



        const pageSize = 500;
        const allRows: ReviewLine[] = [];
        let offset = 0;

        while (true) {
          const { data, error } = await supabase.rpc(
            "get_stock_opname_lines_by_rack",
            {
              p_session_id: id,
              p_location_id: rackId,
              p_search: search.trim() || null,
              p_limit: pageSize,
              p_offset: offset,
            }
          );

          if (error) {
            setLines([]);
            setRecountDrafts({});
            setErrorMessage(error.message);
            setLoadingLines(false);
            return;
          }

          const page = (data ?? []) as ReviewLine[];
          allRows.push(...page);

          if (page.length < pageSize) {
            break;
          }

          offset += pageSize;
        }

        let rows = allRows;

        // Ambil alasan investigasi untuk seluruh SKU yang sedang ditampilkan.
        // Dibagi per 500 ID agar aman untuk rack yang memiliki >500 SKU.
        if (rows.length > 0) {
          const reasons = new Map<string, ReviewLine>();

          for (let i = 0; i < rows.length; i += pageSize) {
            const chunk = rows.slice(i, i + pageSize);
            const { data: reasonData, error: reasonError } = await supabase.rpc(
              "get_cycle_count_line_reasons",
              { p_line_ids: chunk.map((row) => row.line_id) }
            );

            if (reasonError) {
              setErrorMessage(reasonError.message);
              setLoadingLines(false);
              return;
            }

            for (const reason of (reasonData ?? []) as ReviewLine[]) {
              reasons.set(reason.line_id, reason);
            }
          }

          rows = rows.map((row) => ({
            ...row,
            ...reasons.get(row.line_id),
          }));
        }

        const drafts: Record<

          string,

          string

        > = {};



        for (const row of rows) {

          drafts[row.line_id] =

            row.recount_qty ===

            null

              ? ""

              : String(

                  row.recount_qty

                );

        }



        setLines(rows);

        setRecountDrafts(

          drafts

        );



        setLoadingLines(false);

      },

      [supabase]

    );



  useEffect(() => {

    const params =

      new URLSearchParams(

        window.location.search

      );



    const id =

      params.get("session") ??

      "";



    async function init() {

      if (!id) {

        setErrorMessage("Session Stock Opname tidak ditemukan.");

        setLoading(false);

        return;

      }

      setSessionId(id);

      try {

        const {

          data: { user },

        } =

          await supabase.auth.getUser();



        if (!user) {

          router.replace(

            "/login"

          );



          return;

        }



        const {

          data: profile,

          error: profileError,

        } = await supabase

          .from("profiles")

          .select(

            "role, is_active"

          )

          .eq(

            "id",

            user.id

          )

          .single();



        if (

          profileError ||

          !profile ||

          profile.is_active !==

            true

        ) {

          await supabase.auth.signOut();



          router.replace(

            "/login"

          );



          return;

        }



        setRole(

          profile.role

        );



        const {

          sessionRow,

          rackRows,

        } =

          await loadSummary(

            id

          );



        if (

          !sessionRow

        ) {

          throw new Error(

            "Session Stock Opname tidak ditemukan."

          );

        }



        if (

          sessionRow.status ===

            "draft" ||

          sessionRow.status ===

            "counting"

        ) {

          router.replace(

            `/stock-opname/counting?session=${encodeURIComponent(

              id

            )}`

          );



          return;

        }



        const firstRack =

          rackRows.find(

            (item) =>

              Number(

                item.variance_lines

              ) > 0

          ) ??

          rackRows[0] ??

          null;



        if (firstRack) {

          setActiveRackId(

            firstRack.location_id

          );



          await loadLines(

            id,

            firstRack.location_id

          );

        }



        setLoading(false);

      } catch (error) {

        setErrorMessage(

          error instanceof Error

            ? error.message

            : "Gagal membuka Review Stock Opname."

        );



        setLoading(false);

      }

    }



    void Promise.resolve().then(init);

  }, [

    loadLines,

    loadSummary,

    router,

    supabase,

  ]);



  async function selectRack(

    rackId: string

  ) {

    if (!sessionId) {

      return;

    }



    setActiveRackId(

      rackId

    );



    setLineSearch("");



    await loadLines(

      sessionId,

      rackId

    );

  }



  async function handleSearch(

    event: FormEvent<HTMLFormElement>

  ) {

    event.preventDefault();



    if (

      !sessionId ||

      !activeRackId

    ) {

      return;

    }



    await loadLines(

      sessionId,

      activeRackId,

      lineSearch

    );

  }



  async function resetSearch() {

    setLineSearch("");



    if (

      sessionId &&

      activeRackId

    ) {

      await loadLines(

        sessionId,

        activeRackId

      );

    }

  }



  async function saveRecount(

    line: ReviewLine

  ) {

    if (

      !canRecount ||

      savingLineId

    ) {

      return;

    }



    const raw =

      recountDrafts[

        line.line_id

      ] ?? "";



    if (

      raw.trim() === ""

    ) {

      return;

    }



    const qty =

      Number(raw);



    if (

      !/^[0-9]+$/.test(raw) || !Number.isSafeInteger(qty) || qty > 2147483647 || !Number.isInteger(

        qty

      ) ||

      qty < 0

    ) {

      setErrorMessage(

        `Recount ${line.sku} harus angka bulat 0 atau lebih.`

      );



      return;

    }



    if (

      line.recount_qty !==

        null &&

      Number(

        line.recount_qty

      ) === qty

    ) {

      return;

    }



    setSavingLineId(

      line.line_id

    );



    setErrorMessage("");



    const { error } =

      await supabase.rpc(

        "save_stock_opname_recount",

        {

          p_session_id:

            sessionId,



          p_variant_id:

            line.variant_id,



          p_location_id:

            line.location_id,



          p_recount_qty:

            qty,

        }

      );



    if (error) {

      setErrorMessage(

        error.message

      );



      setSavingLineId(

        null

      );



      return;

    }



    try {

      await loadSummary(

        sessionId

      );



      await loadLines(

        sessionId,

        line.location_id,

        lineSearch

      );

    } catch (error) {

      setErrorMessage(

        error instanceof Error

          ? error.message

          : "Recount tersimpan, tetapi refresh gagal."

      );

    }



    setSavingLineId(

      null

    );



    setLastSavedLineId(

      line.line_id

    );



    window.setTimeout(

      () => {

        setLastSavedLineId(

          (current) =>

            current ===

            line.line_id

              ? null

              : current

        );

      },

      1200

    );

  }



  async function handleRelayoutPreview(){
    if(!sessionId||!canFinalize||relayoutScopeState!=="eligible"||relayoutBusy||finalizing||savingLineId!==null)return;
    setRelayoutBusy(true);setRelayoutError("");setRelayoutPlan(null);
    try{
      const {data,error}=await supabase.rpc("wms_cycle_relayout_preview_v1",{p_session_id:sessionId});
      if(error)throw new Error(error.message);
      if(!relayoutPlanValid(data,sessionId))throw new Error("Preview rekonsiliasi tidak valid.");
      setRelayoutPlan(data);
    }catch(e){setRelayoutError(e instanceof Error?e.message:"Gagal membaca preview.");}
    finally{setRelayoutBusy(false);}
  }
  async function handleRelayoutFinalize(){
    const plan=relayoutPlan;
    if(!plan||!sessionId||plan.session_id!==sessionId||!plan.can_finalize||plan.blockers.length||!canFinalize||relayoutScopeState!=="eligible"||relayoutBusy||finalizing||savingLineId!==null)return;
    setFinalizing(true);setRelayoutError("");
    try{
      const qty=plan.moves.reduce((n,m)=>n+m.qty,0);
      const confirmed=await appConfirm(["Finalisasi Penataan Display",plan.session_code,plan.total_racks+" rak · "+plan.total_lines+" baris hitung",plan.moves.length+" pasangan transfer · "+formatNumber(qty)+" pcs","Tidak ada adjustment stok (0 masuk / 0 keluar).","Peringatan: hanya lanjut jika barang sudah berada pada lokasi fisik yang ditunjukkan dan seluruh rak sudah dihitung.", "Hitungan asli tersimpan dalam audit dan tidak diproyeksikan ulang. Stok berubah → finalisasi ditolak."].join("\n"));
      if(!confirmed)return;
      const {data,error}=await supabase.rpc("wms_cycle_relayout_finalize_v1",{p_session_id:sessionId,p_token:plan.token});
      if(error)throw new Error(error.message);
      const result=(data??[])[0] as FinalizeResult|undefined;
      if(!result||result.adjustment_lines!==0||result.qty_adjustment_in!==0||result.qty_adjustment_out!==0)throw new Error("Hasil belum terverifikasi. Muat ulang sesi; jangan posting ulang secara manual.");
      setRelayoutReceipt(plan);setRelayoutPlan(null);
      await loadSummary(sessionId);
      if(activeRackId)await loadLines(sessionId,activeRackId);
      await appAlert("Penataan Display selesai. Transfer resmi tercatat; adjustment 0. Hitungan asli tetap tersimpan.");
    }catch(e){setRelayoutError(e instanceof Error?e.message:"Finalisasi belum terverifikasi; periksa sesi.");setRelayoutPlan(null);}
    finally{setFinalizing(false);}
  }
  async function handleFinalize() {
    if(holdLegacyFinalize)return;

    if (

      !session ||

      !sessionId ||

      !canFinalize

    ) {

      return;

    }



    setFinalizing(true);
    setErrorMessage("");
    let plan: CycleReconcilePreview | null = null;
    if (session.opname_type === "cycle_count") {
      const preview = await supabase.rpc("wms_cycle_reconcile_preview_v1", { p_session_id: sessionId });
      if (preview.error) {
        setErrorMessage(preview.error.message);
        setFinalizing(false);
        return;
      }
      plan = preview.data as CycleReconcilePreview | null;
    }

    const varianceLines = Number(session.variance_lines ?? 0);
    const confirmed = await appConfirm(plan ? [
      "Rekonsiliasi Cycle Count",
      "Hitungan yang valid tetap digunakan. Mutasi tercatat dihitung sesuai waktu scan/recount.",
      ...plan.changed_rows.map(row =>
        `${row.rack} · ${row.sku}: fisik tercatat ${row.physical_original}, sistem kini ${row.system_now}, stok final ${row.physical_projected} (koreksi ${row.adjustment > 0 ? "+" : ""}${row.adjustment})`
      ),
      "",
      `${plan.total_lines} SKU · ${plan.changed_rows.length} SKU direkonsiliasi`,
      `${plan.adjustment_lines} SKU koreksi • Masuk ${plan.qty_adjustment_in} pcs • Keluar ${plan.qty_adjustment_out} pcs`,
      "",
      "Pastikan waktu scan/recount sesuai waktu hitung fisik dan mutasi tercatat benar. Data hitung awal disimpan sebagai audit. Setujui hanya jika valid.",
      "Finalisasi akan ditolak bila stok atau data berubah lagi.",
    ].join("\n") : [
      "Finalize Stock Opname?",
      "",
      `Session: ${session.session_code}`,
      `SKU: ${formatNumber(session.total_lines)}`,
      `SKU selisih: ${formatNumber(varianceLines)}`,
      "",
      varianceLines === 0 ? "Tidak ada perubahan qty inventory." : "Selisih akan diposting sebagai Adjustment In / Out.",
      "",
      "Setelah Finalize, session tidak dapat diedit lagi.",
    ].join("\n"));

    if (!confirmed) {
      setFinalizing(false);
      return;
    }

    // Existing path unchanged for fresh snapshots and full stock opname.
    const { data, error } = plan
      ? await supabase.rpc("wms_cycle_reconcile_finalize_v1", { p_session_id: sessionId, p_token: plan.token })
      : await supabase.rpc("finalize_stock_opname_checked", { p_session_id: sessionId });
    if (!error && plan) setReconcileReceipt(plan);

    if (error) {

      setErrorMessage(

        error.message

      );



      setFinalizing(false);



      return;

    }



    const result =

      ((data ?? [])[0] as

        | FinalizeResult

        | undefined) ??

      null;



    try {

      await loadSummary(

        sessionId

      );



      if (activeRackId) {

        await loadLines(

          sessionId,

          activeRackId

        );

      }

    } catch {

      // Finalize already succeeded.

    }



    setFinalizing(false);



    await appAlert(

      [

        "Stock Opname Finalized",

        "",

        `Session: ${

          result?.session_code ??

          session.session_code

        }`,

        `Adjustment lines: ${formatNumber(

          result?.adjustment_lines ??

            0

        )}`,

        `Adjustment IN: +${formatNumber(

          result?.qty_adjustment_in ??

            0

        )}`,

        `Adjustment OUT: -${formatNumber(

          result?.qty_adjustment_out ??

            0

        )}`,

      ].join("\n")

    );

  }



  async function refreshInvestigation(locationId: string) {

    await loadSummary(sessionId);

    await loadLines(sessionId, locationId, lineSearch);

  }



  const sessionVariance =

    Number(

      session?.variance_lines ??

        0

    );



  if (loading) {

    return (

      <div className="min-h-screen bg-slate-50">

        <div className="flex min-h-screen">

          <Sidebar />



          <main data-wms-v661="wms-v661-review-ready" data-wms-module="opname" data-hp-v6="stock-opname" data-hp-v4-main="" className="flex-1 p-6 md:p-10">

            <div className="mx-auto max-w-[1500px] rounded-2xl border border-slate-200 bg-white p-10 text-center text-sm text-slate-500">

              Loading Review...

            </div>

          </main>

        </div>

      </div>

    );

  }



  return (

    <div className="min-h-screen w-full max-w-full overflow-x-hidden bg-slate-50 text-slate-900">

      <div className="flex min-h-screen w-full max-w-full">

        <Sidebar />



        <main data-wms-v661="wms-v661-review-ready" data-wms-module="opname" data-hp-v6="stock-opname" data-hp-v4-main="" className="min-w-0 max-w-full flex-1 overflow-x-hidden p-4 pb-28 sm:p-6 sm:pb-28 lg:min-h-dvh lg:p-4 lg:pb-6">

          <div className="mx-auto flex w-full min-w-0 max-w-[1500px] flex-col">

            <header className="mb-4 shrink-0 rounded-2xl border border-slate-200 bg-white p-4">

              <p className="text-sm text-slate-500">

                Stock Opname

              </p>



              <div className="mt-1 flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">

                <div>

                  <div className="flex flex-wrap items-center gap-2">

                    <h1 data-wms-page-title="" data-hp-v6-title="" data-hp-v4-title="" className="text-2xl font-bold sm:text-3xl">

                      {session?.session_code ??

                        "Review"}

                    </h1>



                    {session && (

                      <span className="rounded-lg bg-blue-100 px-3 py-1 text-xs font-semibold text-blue-700">

                        {statusLabel(

                          session.status

                        )}

                      </span>

                    )}

                  </div>



                  {session && (

                    <p className="mt-2 text-sm text-slate-500">

                      {typeLabel(

                        session.opname_type

                      )}

                      {" • "}

                      {formatNumber(

                        session.total_lines

                      )}{" "}

                      SKU

                    </p>

                  )}

                </div>



                <Link data-hp-v4-link="opname"

                  href="/stock-opname"

                  className="shrink-0 rounded-xl border border-slate-300 bg-white px-5 py-3 text-center text-sm font-medium"

                >

                  Back

                </Link>

              </div>

            </header>
<div role="status" className="mb-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">{phase66==="LIVE"?"LIVE — Stock Opname tersedia sesuai hak akses":phase66==="PREPARATION"?"Persiapan — Transaksi stok terkunci — Sistem sedang dalam tahap persiapan operasional.":"Stock Opname terkunci — Fase: "+phase66}</div>



            {errorMessage && (

              <div className="mb-4 shrink-0 rounded-2xl border border-red-200 bg-red-50 p-4 text-sm text-red-700">

                {errorMessage}

              </div>

            )}



            {possibleRelayout&&FINALIZE_ROLES.includes(role)&&holdLegacyFinalize&&(
              <section className="mb-4 min-w-0 rounded-2xl border border-teal-200 bg-white p-4 shadow-sm" aria-label="Rekonsiliasi Penataan Display">
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-gradient-to-r from-teal-900 to-teal-700 p-4 text-white">
                  <div className="min-w-0"><p className="text-xs font-bold uppercase tracking-wide text-teal-100">Cycle Count · Store</p><h2 className="text-xl font-bold">Penataan Display</h2><p className="mt-1 text-sm text-teal-50">Barang sudah pindah secara fisik? Rekonsiliasi seluruh rak sebagai transfer, bukan adjustment ganda.</p></div>
                  <span className="rounded-full bg-white px-3 py-1 text-xs font-bold text-teal-900">Belum diposting</span>
                </div>
                {relayoutScopeState!=="eligible" ? <p role="status" className="mt-3 rounded-lg bg-amber-50 p-3 text-sm font-semibold text-amber-900">{relayoutScopeState==="checking"?"Memeriksa kelengkapan scope...":relayoutScopeState==="ineligible"?"Scope belum lengkap. Seluruh rak display permanen Normal Store wajib masuk satu sesi; jangan Finalize.":"Scope tidak dapat diverifikasi. Muat ulang dan jangan Finalize."}</p>:<>
                 <p className="mt-3 text-sm text-slate-700">Hitung setiap rak satu kali. Jika ada selisih, selesaikan recount dan alasan yang diwajibkan sistem. Jangan lakukan mutasi selama penghitungan.</p>
                 <div className="mt-3 flex flex-wrap gap-2">
                  <button type="button" className="min-h-11 rounded-lg bg-teal-700 px-4 text-sm font-bold text-white disabled:opacity-50" disabled={!canFinalize||relayoutBusy||finalizing||savingLineId!==null} onClick={()=>void handleRelayoutPreview()}>{relayoutBusy?"Memeriksa...":relayoutPlan?"Perbarui preview":"Pratinjau penataan"}</button>
                  {relayoutPlan&&<button type="button" className="min-h-11 rounded-lg bg-slate-900 px-4 text-sm font-bold text-white disabled:opacity-40" disabled={!relayoutPlan.can_finalize||!!relayoutPlan.blockers.length||!canFinalize||relayoutBusy||finalizing||savingLineId!==null} onClick={()=>void handleRelayoutFinalize()}>{finalizing?"Memproses...":"Finalisasi transfer · 0 adjustment"}</button>}
                 </div>
                 {!canFinalize&&<p className="mt-2 text-xs text-amber-800">Recount / alasan selisih belum lengkap atau WMS belum LIVE.</p>}
                </>}
                {relayoutError&&<p role="alert" className="mt-3 rounded-lg bg-rose-50 p-3 text-sm text-rose-900">{relayoutError}</p>}
                {relayoutPlan&&<div className="mt-3 space-y-3">
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                    <div className="min-w-0 rounded-xl border border-slate-200 bg-slate-50 p-3"><p className="text-xs font-bold text-slate-700">Tetap</p><b className="text-2xl tabular-nums text-slate-900">{relayoutPlan.unchanged_lines===undefined?"—":formatNumber(relayoutPlan.unchanged_lines)}</b><p className="text-xs text-slate-600">SKU × rak · qty fisik sama; tidak diubah</p></div>
                    <div className="min-w-0 rounded-xl border border-teal-200 bg-teal-50 p-3"><p className="text-xs font-bold text-teal-800">Pindah</p><b className="text-2xl tabular-nums text-teal-900">{formatNumber(relayoutPlan.moves.reduce((n,m)=>n+m.qty,0))} pcs</b><p className="text-xs text-teal-800">{relayoutPlan.moves.length} rute asal → tujuan, usulan transfer</p></div>
                    <div className="min-w-0 rounded-xl border border-amber-200 bg-amber-50 p-3"><p className="text-xs font-bold text-amber-800">Perlu cek</p><b className="text-2xl tabular-nums text-amber-900">{formatNumber(relayoutPlan.blockers.length)}</b><p className="text-xs text-amber-800">SKU dengan rute ambigu / jumlah selisih</p></div>
                  </div><p className="text-xs text-slate-600">{relayoutPlan.total_racks} rak · {relayoutPlan.total_lines} baris. Tetap berarti lokasi dan qty sama, bukan identitas unit fisik individual; tidak ada perubahan stok untuk baris tetap.</p>
                  {relayoutPlan.blockers.length>0?<p role="status" className="rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950"><b>Finalisasi ditahan.</b> Rute ambigu atau jumlah per SKU tidak balance. Tidak ada transfer maupun adjustment otomatis; investigasi terlebih dahulu.</p>:<p role="status" className="rounded-xl bg-emerald-50 p-3 text-sm font-semibold text-emerald-900">Total per SKU balance. Periksa usulan rute fisik; adjustment 0 pcs.</p>}
                  <details open className="rounded-xl border border-slate-200">
                    <summary className="min-h-11 cursor-pointer px-3 py-3 text-sm font-bold">Usulan transfer ({relayoutPlan.moves.length})</summary>
                    <div className="max-h-80 overflow-y-auto divide-y divide-slate-100">{relayoutPlan.moves.map(m=><div key={m.variant_id+m.from_location_id+m.to_location_id} className="grid grid-cols-[minmax(0,1fr)_auto] gap-2 px-3 py-2 text-sm"><div className="min-w-0"><b className="break-words">{m.sku}</b><div className="break-words text-xs text-slate-600">{m.from_rack} → {m.to_rack}</div></div><b className="self-center text-teal-700">{formatNumber(m.qty)} pcs</b></div>)}</div>
                  </details>
                  {relayoutPlan.blockers.length>0&&<div className="space-y-2">{relayoutPlan.blockers.map(g=><div key={g.variant_id} className="min-w-0 rounded-lg border border-amber-200 bg-white p-3 text-sm"><div className="flex flex-wrap justify-between gap-2"><b className="break-words">{g.sku}</b><b className="text-amber-800">{g.net===0?"Rute ambigu":`Selisih total ${g.net>0?"+":""}${formatNumber(g.net)} pcs`}</b></div><p className="mt-1 text-xs">Sistem {formatNumber(g.system)} · Fisik {formatNumber(g.physical)}</p><div className="mt-2 grid gap-2 sm:grid-cols-2"><div className="rounded bg-rose-50 p-2 text-xs text-rose-900">Kurang: {g.missing.map(r=>r.rack+" ("+formatNumber(r.qty)+")").join(", ")||"—"}</div><div className="rounded bg-emerald-50 p-2 text-xs text-emerald-900">Lebih: {g.found.map(r=>r.rack+" ("+formatNumber(r.qty)+")").join(", ")||"—"}</div></div></div>)}</div>}
                </div>}
              </section>
            )}
            {relayoutReceipt&&session?.status==="finalized"&&<details className="mb-4 rounded-2xl border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-950"><summary className="min-h-11 cursor-pointer font-bold">Penataan Display selesai · {relayoutReceipt.moves.length} transfer · 0 adjustment</summary><p>Hitungan asli dipertahankan di audit. Referensi: {relayoutReceipt.transfer_results?.map(x=>x.reference_no).filter(Boolean).join(", ")||"Lihat histori transfer"}</p><ul className="mt-2">{relayoutReceipt.moves.map(m=><li key={m.variant_id+m.from_location_id+m.to_location_id}>{m.sku}: {m.from_rack} → {m.to_rack} · {formatNumber(m.qty)} pcs</li>)}</ul></details>}
            {reconcileReceipt && session?.status === "finalized" && (
              <details className="mb-4 shrink-0 rounded-2xl border border-teal-200 bg-teal-50 p-4 text-sm text-teal-950">
                <summary className="cursor-pointer font-semibold">Rekonsiliasi mutasi tercatat · {reconcileReceipt.changed_rows.length} SKU (lihat hitungan asli)</summary>
                <p className="mt-2">Tabel review menampilkan angka setelah rekonsiliasi. Hitungan asli tetap disimpan dalam audit.</p>
                <ul className="mt-2 space-y-1">{reconcileReceipt.changed_rows.map(row => (
                  <li key={row.line_id}>{row.rack} · {row.sku}: fisik awal {row.physical_original} → final {row.physical_projected}; sistem sebelum koreksi {row.system_now} · adjustment {row.adjustment > 0 ? "+" : ""}{row.adjustment}</li>
                ))}</ul>
              </details>
            )}

            {session?.status ===

              "finalized" && (

              <div className="mb-4 shrink-0 rounded-2xl border border-emerald-200 bg-emerald-50 p-4">

                <div className="font-semibold text-emerald-900">

                  Stock Opname sudah Finalized ✓

                </div>



                <div className="mt-2 flex flex-wrap gap-4 text-sm text-emerald-800">

                  <span>

                    Adjustment Lines:{" "}

                    <b>

                      {formatNumber(

                        session.adjustment_lines

                      )}

                    </b>

                  </span>



                  <span>

                    IN:{" "}

                    <b>

                      +

                      {formatNumber(

                        session.qty_adjustment_in

                      )}

                    </b>

                  </span>



                  <span>

                    OUT:{" "}

                    <b>

                      -

                      {formatNumber(

                        session.qty_adjustment_out

                      )}

                    </b>

                  </span>

                </div>

              </div>

            )}



            {session?.status ===

              "review" && (

              <div

                className={

                  pendingRecountCount > 0 ||

                  sessionVariance > 0

                    ? "mb-4 shrink-0 rounded-2xl border border-amber-200 bg-amber-50 p-4"

                    : "mb-4 shrink-0 rounded-2xl border border-emerald-200 bg-emerald-50 p-4"

                }

              >

                <div

                  className={

                    pendingRecountCount > 0 ||

                    sessionVariance > 0

                      ? "font-semibold text-amber-900"

                      : "font-semibold text-emerald-900"

                  }

                >

                  {pendingRecountCount > 0

                    ? `${formatNumber(

                        pendingRecountCount

                      )} SKU wajib Recount`

                    : pendingReasonCount > 0

                      ? `${formatNumber(pendingReasonCount)} SKU wajib isi Alasan Selisih`

                    : sessionVariance === 0

                      ? "Semua stok cocok ✓"

                      : `${formatNumber(

                          sessionVariance

                        )} SKU selisih sudah dikonfirmasi`}

                </div>



                <p

                  className={

                    pendingRecountCount > 0 ||

                    sessionVariance > 0

                      ? "mt-1 text-sm text-amber-700"

                      : "mt-1 text-sm text-emerald-700"

                  }

                >

                  {pendingRecountCount > 0

                    ? "Finalize dikunci sampai seluruh SKU yang selisih selesai Recount."

                    : pendingReasonCount > 0

                      ? "Lengkapi kategori dan catatan investigasi di bawah SKU yang masih selisih."

                    : sessionVariance === 0

                      ? "Tidak ada koreksi inventory yang diperlukan."

                      : "Hitung ulang selesai. Selisih dicatat saat finalisasi."}

                </p>

              </div>

            )}




            <div className="grid min-w-0 items-start gap-3 lg:grid-cols-[240px_minmax(0,1fr)]">

              <section className="min-h-0 overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">

                <div className="border-b border-slate-200 p-4">

                  <div className="font-semibold">

                    Rack

                  </div>



                  <WmsSearchField

                    value={

                      rackSearch

                    }

                    onChange={(

                      event

                    ) =>

                      setRackSearch(

                        event.target

                          .value

                      )

                    }

                    placeholder="Cari rack..."

                    className="mt-3 h-10 w-full rounded-xl border border-slate-300 px-3 text-sm outline-none focus:border-slate-500"

                   onClear={()=>{setRackSearch(

                        ""

                      )

                    ;}}/>

                </div>



                <div className="hidden max-h-[65dvh] overflow-y-auto lg:block">

                  {filteredRacks.map(

                    (rack) => {

                      const active =

                        rack.location_id ===

                        activeRackId;



                      return (

                        <button

                          key={

                            rack.location_id

                          }

                          type="button"

                          onClick={() =>

                            selectRack(

                              rack.location_id

                            )

                          }

                          className={

                            active

                              ? "flex w-full items-center justify-between gap-3 border-b border-slate-100 bg-slate-900 p-4 text-left text-white"

                              : "flex w-full items-center justify-between gap-3 border-b border-slate-100 p-4 text-left hover:bg-slate-50"

                          }

                        >

                          <div className="min-w-0">

                            <div className="font-semibold">

                              {

                                rack.location_code

                              }

                            </div>



                            <div

                              className={

                                active

                                  ? "mt-1 truncate text-xs text-slate-300"

                                  : "mt-1 truncate text-xs text-slate-500"

                              }

                            >

                              {

                                rack.area_name

                              }

                            </div>

                          </div>



                          <div className="shrink-0 text-right">

                            {Number(

                              rack.variance_lines

                            ) === 0 ? (

                              <span className="text-xs font-semibold">

                                ✓ Match

                              </span>

                            ) : (

                              <span

                                className={

                                  active

                                    ? "text-xs font-semibold text-amber-300"

                                    : "text-xs font-semibold text-amber-600"

                                }

                              >

                                {formatNumber(

                                  rack.variance_lines

                                )}{" "}

                                selisih

                              </span>

                            )}

                          </div>

                        </button>

                      );

                    }

                  )}

                </div>



                <div className="p-4 lg:hidden">

                  <select

                    value={

                      activeRackId

                    }

                    onChange={(

                      event

                    ) =>

                      selectRack(

                        event.target

                          .value

                      )

                    }

                    className="h-11 w-full rounded-xl border border-slate-300 bg-white px-3 text-sm"

                  >

                    {filteredRacks.map(

                      (rack) => (

                        <option

                          key={

                            rack.location_id

                          }

                          value={

                            rack.location_id

                          }

                        >

                          {

                            rack.location_code

                          }{" "}

                          —{" "}

                          {Number(

                            rack.variance_lines

                          ) === 0

                            ? "Match"

                            : `${rack.variance_lines} selisih`}

                        </option>

                      )

                    )}

                  </select>

                </div>

              </section>



              <section className="min-w-0 overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">

                {!activeRack ? (

                  <div className="p-10 text-center text-sm text-slate-500">

                    Pilih rack.

                  </div>

                ) : (

                  <>

                    <div className="shrink-0 border-b border-slate-200 p-4">

                      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">

                        <div>

                          <div className="text-xs font-semibold uppercase tracking-wide text-slate-400">

                            Rack Review

                          </div>



                          <h2 className="mt-1 text-xl font-bold">

                            {

                              activeRack.location_code

                            }

                          </h2>



                          <p className="mt-1 text-sm text-slate-500">

                            {

                              activeRack.area_name

                            }

                            {" • "}

                            {formatNumber(

                              activeRack.variance_lines

                            )}{" "}

                            SKU selisih

                          </p>

                        </div>



                        <form data-hp-v6-form=""

                          onSubmit={

                            handleSearch

                          }

                          className="flex min-w-0 gap-2 sm:w-[430px]"

                        >

                          <WmsSearchField

                            value={

                              lineSearch

                            }

                            onChange={(

                              event

                            ) =>

                              setLineSearch(

                                event

                                  .target

                                  .value

                              )

                            }

                            placeholder="Cari SKU..."

                            className="h-10 min-w-0 flex-1 rounded-xl border border-slate-300 px-3 text-sm"

                           onClear={()=>{setLineSearch(

                                ""

                              )

                            ;}}/>



                          <button

                            type="submit"

                            className="shrink-0 rounded-xl bg-slate-900 px-4 text-sm font-semibold text-white"

                          ><WmsActionIcon name="search"/>Cari</button>



                          {lineSearch && (

                            <button

                              type="button"

                              onClick={

                                resetSearch

                              }

                              className="shrink-0 rounded-xl border border-slate-300 px-3 text-sm"

                            ><WmsActionIcon name="reset"/>

                              Reset

                            </button>

                          )}

                        </form>

                      </div>

                    </div>



                    {loadingLines ? (

                      <div className="p-10 text-center text-sm text-slate-500">

                        Loading Review...

                      </div>

                    ) : lines.length ===

                      0 ? (

                      <div className="p-10 text-center text-sm text-slate-500">

                        Tidak ada SKU.

                      </div>

                    ) : (

                      <>

                        <input id="hp-cycle-review-expand" type="checkbox" className="peer sr-only hidden md:block" />
                        <label htmlFor="hp-cycle-review-expand" className="mx-3 my-2 hidden w-fit cursor-pointer select-none rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 peer-focus-visible:ring-2 peer-focus-visible:ring-teal-500 md:inline-flex">Perluas tabel / ringkas tabel</label>
                        <div data-hp-cycle-review-ui="v676-compact" className="hidden max-h-[max(360px,65dvh)] overflow-auto peer-checked:max-h-none md:block [&>table>thead>tr>th]:!py-2 [&>table>tbody>tr>td]:!py-2">

                          <table data-hp-v6-table="" className="w-full table-fixed text-left text-sm">

                            <thead className="sticky top-0 z-10 bg-slate-50 text-xs uppercase tracking-wide text-slate-500 shadow-[0_1px_0_0_rgba(226,232,240,1)]">

                              <tr>

                                <th className="w-[19%] whitespace-nowrap px-3 py-2 align-middle">

                                  SKU

                                </th>



                                <th className="w-[29%] whitespace-nowrap px-3 py-2 align-middle">

                                  Produk

                                </th>



                                <th className="w-[11%] whitespace-nowrap px-3 py-2 text-center align-middle">

                                  System

                                </th>



                                <th className="w-[13%] whitespace-nowrap px-3 py-2 text-center align-middle">

                                  Fisik Final

                                </th>



                                <th className="w-[12%] whitespace-nowrap px-3 py-2 text-center align-middle">

                                  Selisih

                                </th>



                                <th className="w-[16%] whitespace-nowrap px-3 py-2 text-center align-middle">

                                  Recount

                                </th>

                              </tr>

                            </thead>



                            <tbody className="divide-y divide-slate-100">

                              {lines.map(

                                (

                                  line

                                ) => {

                                  const variance =

                                    Number(

                                      line.variance ??

                                        0

                                    );



                                  return (

                                    <Fragment key={line.line_id}>

                                    <tr

                                      className={

                                        variance ===

                                        0

                                          ? ""

                                          : "bg-amber-50/50"

                                      }

                                    >

                                      <td className="whitespace-nowrap px-3 py-2 align-top font-semibold">

                                        {

                                          line.sku

                                        }

                                      </td>



                                      <td className="min-w-0 px-3 py-2 align-top">

                                        <div className="break-words font-medium">

                                          {

                                            line.product_name

                                          }

                                        </div>



                                        <div className="mt-1 break-words text-xs text-slate-500">

                                          {[

                                            line.color,

                                            line.size,

                                          ]

                                            .filter(

                                              Boolean

                                            )

                                            .join(

                                              " / "

                                            ) ||

                                            "-"}

                                        </div>

                                      </td>



                                      <td className="px-3 py-2 text-center align-top font-semibold">

                                        {formatNumber(

                                          line.system_qty

                                        )}

                                      </td>



                                      <td className="px-3 py-2 text-center align-top">

                                        <div className="font-semibold">

                                          {formatNumber(

                                            line.final_count_qty

                                          )}

                                        </div>



                                        {line.recount_qty !==

                                          null && (

                                          <div className="mt-1 whitespace-nowrap text-[11px] text-slate-400">

                                            1st:{" "}

                                            {formatNumber(

                                              line.counted_qty

                                            )}

                                          </div>

                                        )}

                                      </td>



                                      <td className="px-3 py-2 text-center align-top">

                                        <span

                                          className={

                                            variance ===

                                            0

                                              ? "font-bold text-emerald-600"

                                              : variance >

                                                  0

                                                ? "font-bold text-blue-600"

                                                : "font-bold text-red-600"

                                          }

                                        >

                                          {variance ===

                                          0

                                            ? "✓ 0"

                                            : formatVariance(

                                                variance

                                              )}

                                        </span>

                                      </td>



                                      <td className="px-3 py-2 text-center align-top">

                                        {variance === 0 ? (

                                          <span className="inline-flex h-7 items-center justify-center whitespace-nowrap rounded-lg bg-emerald-50 px-3 text-xs font-semibold leading-none text-emerald-700">

                                            Match ✓

                                          </span>

                                        ) : session?.opname_type === "cycle_count" ? (

                                          <span className="text-xs text-amber-800">Investigasi di bawah SKU</span>

                                        ) : canRecount ? (

                                          <div className="flex min-w-0 items-center gap-2">

                                            <input

                                              type="text" pattern="[0-9]*"

                                              inputMode="numeric" onFocus={event=>event.currentTarget.select()}

                                              value={

                                                recountDrafts[

                                                  line.line_id

                                                ] ?? ""

                                              }

                                              onChange={(event) =>

                                                setRecountDrafts(

                                                  (current) => ({

                                                    ...current,

                                                    [line.line_id]:

                                                      normalizeQty661(event.target.value),

                                                  })

                                                )

                                              }

                                              onBlur={() =>

                                                saveRecount(line)

                                              }

                                              onKeyDown={(event) => {

                                                if (

                                                  event.key === "Enter"

                                                ) {

                                                  event.preventDefault();

                                                  event.currentTarget.blur();

                                                }

                                              }}

                                              placeholder="Recount"

                                              className="h-10 w-full min-w-0 max-w-28 rounded-xl border border-amber-300 bg-white px-3 text-right font-bold outline-none focus:border-amber-500"

                                            />



                                            <span className="shrink-0 text-xs">

                                              {savingLineId ===

                                              line.line_id ? (

                                                "Saving"

                                              ) : lastSavedLineId ===

                                                line.line_id ? (

                                                <span className="font-semibold text-emerald-600">

                                                  ✓

                                                </span>

                                              ) : line.recount_qty !==

                                                null ? (

                                                <span className="font-semibold text-emerald-600">

                                                  ✓

                                                </span>

                                              ) : null}

                                            </span>

                                          </div>

                                        ) : line.recount_qty !== null ? (

                                          <span className="inline-flex items-center justify-center whitespace-nowrap rounded-lg bg-slate-100 px-3 py-2 text-sm font-semibold text-slate-700">

                                            {formatNumber(

                                              line.recount_qty

                                            )} ✓

                                          </span>

                                        ) : (

                                          <span className="text-xs text-slate-400">

                                            -

                                          </span>

                                        )}

                                      </td>

                                    </tr>

                                    {session?.opname_type === "cycle_count" &&

                                      line.counted_qty !== null &&

                                      (line.counted_qty !== line.system_qty ||

                                        (line.recount_qty !== null && line.recount_qty !== line.system_qty)) && (

                                      <tr><td colSpan={6} className="px-4 pb-4">

                                        <ReviewInvestigationHistoryV676 line={line} finalized={session?.status === "finalized"}><CycleCountVarianceEditor key={`${line.line_id}:${line.counted_qty}:${line.recount_qty}:${line.variance_reason_category}:${line.investigation_notes}`} line={line} sessionId={sessionId}

                                          editable={(canRecount && session?.status !== "finalized")} onChanged={() => refreshInvestigation(line.location_id)} /></ReviewInvestigationHistoryV676>

                                      </td></tr>

                                    )}

                                    </Fragment>

                                  );

                                }

                              )}

                            </tbody>

                          </table>

                        </div>



                        <div className="space-y-3 p-3 md:hidden">

                          {lines.map(

                            (

                              line

                            ) => {

                              const variance =

                                Number(

                                  line.variance ??

                                    0

                                );



                              return (

                                <div

                                  key={

                                    line.line_id

                                  }

                                  className={

                                    variance ===

                                    0

                                      ? "rounded-xl border border-slate-200 p-4"

                                      : "rounded-xl border border-amber-200 bg-amber-50 p-4"

                                  }

                                >

                                  <div className="font-semibold">

                                    {

                                      line.sku

                                    }

                                  </div>



                                  <div className="mt-1 text-sm">

                                    {

                                      line.product_name

                                    }

                                  </div>



                                  <div className="mt-4 grid grid-cols-3 gap-2">

                                    <div className="rounded-lg bg-slate-50 p-3 text-center">

                                      <div className="text-xs text-slate-500">

                                        System

                                      </div>



                                      <div className="mt-1 font-bold">

                                        {formatNumber(

                                          line.system_qty

                                        )}

                                      </div>

                                    </div>



                                    <div className="rounded-lg bg-slate-50 p-3 text-center">

                                      <div className="text-xs text-slate-500">

                                        Fisik Final

                                      </div>



                                      <div className="mt-1 font-bold">

                                        {formatNumber(

                                          line.final_count_qty

                                        )}

                                      </div>



                                      {line.recount_qty !==

                                        null && (

                                        <div className="mt-1 text-[10px] text-slate-400">

                                          1st:{" "}

                                          {formatNumber(

                                            line.counted_qty

                                          )}

                                        </div>

                                      )}

                                    </div>



                                    <div className="rounded-lg bg-slate-50 p-3 text-center">

                                      <div className="text-xs text-slate-500">

                                        Selisih

                                      </div>



                                      <div

                                        className={

                                          variance ===

                                          0

                                            ? "mt-1 font-bold text-emerald-600"

                                            : "mt-1 font-bold text-red-600"

                                        }

                                      >

                                        {variance ===

                                        0

                                          ? "✓ 0"

                                          : formatVariance(

                                              variance

                                            )}

                                      </div>

                                    </div>

                                  </div>



                                  {session?.opname_type === "cycle_count" &&

                                    line.counted_qty !== null &&

                                    (line.counted_qty !== line.system_qty ||

                                      (line.recount_qty !== null && line.recount_qty !== line.system_qty)) && (

                                    <div className="mt-4">

                                      <ReviewInvestigationHistoryV676 line={line} finalized={session?.status === "finalized"}><CycleCountVarianceEditor key={`${line.line_id}:${line.counted_qty}:${line.recount_qty}:${line.variance_reason_category}:${line.investigation_notes}`} line={line} sessionId={sessionId}

                                        editable={(canRecount && session?.status !== "finalized")} onChanged={() => refreshInvestigation(line.location_id)} /></ReviewInvestigationHistoryV676>

                                    </div>

                                  )}



                                  {session?.opname_type !== "cycle_count" && variance !==

                                    0 &&

                                    canRecount && (

                                      <div className="mt-4">

                                        <label className="mb-2 block text-xs font-semibold text-slate-500">

                                          Recount

                                        </label>



                                        <input

                                          type="text" pattern="[0-9]*"

                                          inputMode="numeric" onFocus={event=>event.currentTarget.select()}

                                          value={

                                            recountDrafts[

                                              line

                                                .line_id

                                            ] ??

                                            ""

                                          }

                                          onChange={(

                                            event

                                          ) =>

                                            setRecountDrafts(

                                              (

                                                current

                                              ) => ({

                                                ...current,

                                                [line.line_id]:

                                                  normalizeQty661(event.target.value),

                                              })

                                            )

                                          }

                                          onBlur={() =>

                                            saveRecount(

                                              line

                                            )

                                          }

                                          className="h-12 w-32 rounded-xl border border-amber-300 bg-white px-3 text-right text-lg font-bold"

                                        />

                                      </div>

                                    )}

                                </div>

                              );

                            }

                          )}

                        </div>

                      </>

                    )}

                  </>

                )}

              </section>

            </div>



            {session && (

              <div className="sticky bottom-3 z-20 mt-4 shrink-0 rounded-2xl border border-slate-200 bg-white/95 p-4 shadow-lg backdrop-blur lg:static">

                <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">

                  <div>

                    <div className="text-sm font-semibold">

                      {session.status ===

                      "finalized"

                        ? "Stock Opname selesai ✓"

                        : pendingRecountCount > 0

                          ? `${formatNumber(

                              pendingRecountCount

                            )} SKU wajib Recount`

                          : pendingReasonCount > 0

                            ? `${formatNumber(pendingReasonCount)} SKU wajib isi Alasan Selisih`

                          : sessionVariance ===

                              0

                            ? "0 SKU selisih • Siap Finalize"

                            : `${formatNumber(

                                sessionVariance

                              )} SKU selisih terkonfirmasi • Siap Finalize`}

                    </div>



                    <p className="mt-1 text-xs text-slate-500">

                      {session.status ===

                      "finalized"

                        ? "Session sudah terkunci."

                        : pendingRecountCount > 0

                          ? "Selesaikan Recount terlebih dahulu. Finalize masih dikunci."

                          : pendingReasonCount > 0

                            ? "Lengkapi kategori dan catatan investigasi. Finalize masih dikunci."

                          : "Finalisasi mengunci sesi dan mencatat penyesuaian jika ada selisih."}

                    </p>

                  </div>



                  {session.status ===

                    "review" && (

                    <>

                      {FINALIZE_ROLES.includes(

                        role

                      ) ? (

                        <>

                          <button

                          type="button"

                          onClick={

                            handleFinalize

                          }

                          disabled={
  !canFinalize || holdLegacyFinalize ||
  finalizing ||
  savingLineId !== null
}

                          className="shrink-0 rounded-xl bg-slate-900 px-6 py-3 text-sm font-semibold text-white disabled:cursor-not-allowed disabled:opacity-40"

                        >

                          {holdLegacyFinalize ? "Gunakan Rekonsiliasi Penataan Display" : pendingRecountCount >

                          0

                            ? "Selesaikan Recount"

                            : pendingReasonCount > 0

                              ? "Lengkapi Alasan Selisih"

                            : finalizing

                              ? "Finalizing..."

                              : "Finalize Stock Opname"}

                        </button>

                          </>

                      ) : (

                        <div className="rounded-xl bg-slate-100 px-4 py-3 text-xs font-medium text-slate-500">

                          Menunggu Manager / Admin / Owner untuk Finalize

                        </div>

                      )}

                    </>

                  )}

                </div>

              </div>

            )}

          </div>

        </main>

      </div>

    </div>

  );

}

