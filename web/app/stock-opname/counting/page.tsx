"use client";
import {normalizeQty661} from "@/components/StaffUX661";



import { appAlert, appConfirm } from "@/utils/appDialog";



import Link from "next/link";

import { useRouter } from "next/navigation";

import {

  Fragment,

  FormEvent,

  KeyboardEvent,

  useCallback,

  useEffect,

  useMemo,

  useRef,

  useState,

} from "react";

import Sidebar from "@/components/Sidebar";

import { createClient } from "@/utils/supabase/client";

import CycleCountVarianceEditor from "@/components/stock-opname/CycleCountVarianceEditor";
import SmartCycleScan,{cycleCAS} from "./SmartCycleScan";
import {FxNum} from "../../stock-movement/StockFx";
import {WmsSearchField,WmsActionIcon} from "@/components/wms/SearchControls";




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



type CountLine = {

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



type RackVisit={location_id:string;rack:string;state:"missing"|"complete"|"stale";mine:boolean|null;confirmed_at:string|null;line_count:number|null;reason:string|null};
type RackVisits={eligible:boolean;rows:RackVisit[];total:number;done:number};
type VarianceStatus = {

  pending_recount_lines: number;

  pending_reason_lines: number;

};



type SearchSkuRow = {

  variant_id: string;

  sku: string;

  product_code: string;

  product_name: string;

  brand: string | null;

  color: string | null;

  size: string | null;

  total_qty: number | string;

};



const EDIT_ROLES = [

  "owner",

  "admin",

  "warehouse_manager", "operational_manager",

  "warehouse_staff",

];



function formatNumber(

  value: number | string | null | undefined

) {

  return Number(value ?? 0).toLocaleString("id-ID");

}



function typeLabel(value: string) {

  return value === "cycle_count"

    ? "Cycle Count"

    : "Full Stock Opname";

}



function statusLabel(value: string) {

  const labels: Record<string, string> = {

    draft: "Draft",

    counting: "Counting",

    review: "Review",

    finalized: "Finalized",

    cancelled: "Cancelled",

  };



  return labels[value] ?? value;

}



function escapePrintHtml(value: string | number | null | undefined) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}


export default function StockOpnameCountingPage() {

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

    useState<SessionDetail | null>(null);



  const [racks, setRacks] =

    useState<RackRow[]>([]);



  const [activeRackId, setActiveRackId] =

    useState("");



  const [rackSearch, setRackSearch] =

    useState("");



  const [lines, setLines] =

    useState<CountLine[]>([]);



  const [lineSearch, setLineSearch] =

    useState("");



  const [draftCounts, setDraftCounts] =

    useState<Record<string, string>>({});



  const [savingLineId, setSavingLineId] =

    useState<string | null>(null);



  const saveQueueRef = useRef<Promise<void>>(Promise.resolve());



  const [lastSavedLineId, setLastSavedLineId] =

    useState<string | null>(null);



  const [loading, setLoading] =

    useState(true);



  const [loadingLines, setLoadingLines] =

    useState(false);



  const [submitting, setSubmitting] =

    useState(false);



  const [errorMessage, setErrorMessage] =

    useState("");



  const [varianceStatus, setVarianceStatus] =

    useState<VarianceStatus | null>(null);
  const [rackVisits,setRackVisits]=useState<RackVisits|null>(null);



  const [showAddSku, setShowAddSku] =

    useState(false);



  const newCountFocus=useRef<string|null>(null);
  const [skuSearch, setSkuSearch] =

    useState("");



  const [skuResults, setSkuResults] =

    useState<SearchSkuRow[]>([]);



  const [searchingSku, setSearchingSku] =

    useState(false);



  const [addingVariantId, setAddingVariantId] =

    useState<string | null>(null);



  useEffect(()=>{if(loadingLines||!newCountFocus.current)return;const id=newCountFocus.current;const el=Array.from(document.querySelectorAll<HTMLInputElement>("input[data-v66-count]")).find(x=>x.dataset.v66Count===id&&!x.disabled&&x.getClientRects().length>0);if(el){newCountFocus.current=null;el.focus();el.select();}},[lines,loadingLines]);
  const canCount = phase66 === "LIVE" &&

    EDIT_ROLES.includes(role) &&

    !!session &&

    (session.opname_type === "cycle_count" || role !== "warehouse_staff") &&

    ["draft", "counting"].includes(

      session.status

    );



  const isCycleCount = session?.opname_type === "cycle_count";
  const markedRelayout=!!isCycleCount&&!!session?.notes&&/penataan\s+display/i.test(session.notes);
  const visitFor=(id:string)=>rackVisits?.rows.find(r=>r.location_id===id);
  const allRacksConfirmed=!markedRelayout||!!rackVisits?.eligible&&rackVisits.total===Number(session?.total_locations)&&rackVisits.done===rackVisits.total;
  const rackVisitLabel=(id:string)=>{const v=visitFor(id);return v?.state==="complete"?"✓ Fisik selesai"+(v.mine===false?" · petugas lain":""):v?.state==="stale"?"Perlu konfirmasi ulang":"Belum konfirmasi fisik";};
  const [scanBusy,setScanBusy]=useState(false);
  const scanBusyRef=useRef(false);const scanPendingRef=useRef(false);const [scanPending,setScanPending]=useState(false);
  const [countFilter,setCountFilter]=useState<"all"|"pending"|"counted">("all");
  const visibleLines=isCycleCount?lines.filter(l=>countFilter==="all"||(countFilter==="pending"?l.counted_qty===null:l.counted_qty!==null)):lines;




  const activeRack =

    racks.find(

      (item) =>

        item.location_id === activeRackId

    ) ?? null;



  const filteredRacks =

    useMemo(() => {

      const keyword =

        rackSearch.trim().toLowerCase();



      if (!keyword) {

        return racks;

      }



      return racks.filter((item) =>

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



  const loadSummary = useCallback(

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



      if (sessionResult.error) {

        throw sessionResult.error;

      }



      if (racksResult.error) {

        throw racksResult.error;

      }



      const sessionRow =

        ((sessionResult.data ??

          [])[0] as

          | SessionDetail

          | undefined) ?? null;



      const rackRows =

        (racksResult.data ??

          []) as RackRow[];



      if (sessionRow?.opname_type === "cycle_count") {

        const { data: statusData, error: statusError } = await supabase.rpc(

          "get_cycle_count_variance_status", { p_session_id: id }

        );

        if (statusError) throw statusError;

        setVarianceStatus((statusData ?? [])[0] as VarianceStatus ?? null);

      } else {

        setVarianceStatus(null);

      }



      if(sessionRow?.opname_type==="cycle_count"&&/penataan\s+display/i.test(sessionRow.notes??"")&&["draft","counting"].includes(sessionRow.status)){
        const marks=await supabase.rpc("wms_cycle_relayout_markers_status_v1",{p_session_id:id});const d=marks.data as RackVisits|null;
        setRackVisits(!marks.error&&d&&Array.isArray(d.rows)&&typeof d.eligible==="boolean"&&Number.isSafeInteger(d.total)&&Number.isSafeInteger(d.done)?d:null);
      }else setRackVisits(null);
      setSession(sessionRow);

      setRacks(rackRows);



      return {

        sessionRow,

        rackRows,

      };

    },

    [supabase]

  );



  const loadLines = useCallback(

    async (

      id: string,

      locationId: string,

      search = ""

    ) => {

      setLoadingLines(true);

      setErrorMessage("");



      let rows:CountLine[]=[];for(let offset=0;;offset+=500){const {data,error}=await supabase.rpc("get_stock_opname_lines_by_rack",{p_session_id:id,p_location_id:locationId,p_search:search.trim()||null,p_limit:500,p_offset:offset});if(error){setLines([]);setDraftCounts({});setErrorMessage(error.message);setLoadingLines(false);return;}const batch=(data??[]) as CountLine[];rows.push(...batch);if(batch.length<500)break;}

      if (rows.length > 0) {

        const reasons=new Map<string,CountLine>();for(let i=0;i<rows.length;i+=500){const {data:reasonData,error:reasonError}=await supabase.rpc("get_cycle_count_line_reasons",{p_line_ids:rows.slice(i,i+500).map(row=>row.line_id)});if(reasonError){setErrorMessage(reasonError.message);setLoadingLines(false);return;}for(const reason of (reasonData??[]) as CountLine[])reasons.set(reason.line_id,reason);}
        rows = rows.map((row) => ({ ...row, ...reasons.get(row.line_id) }));

      }



      const nextDrafts:

        Record<string, string> = {};



      for (const row of rows) {

        nextDrafts[row.line_id] =

          row.counted_qty === null

            ? ""

            : String(

                row.counted_qty

              );

      }



      setLines(rows);

      setDraftCounts(nextDrafts);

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

      params.get("session") ?? "";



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

          .eq("id", user.id)

          .single();



        if (

          profileError ||

          !profile ||

          profile.is_active !== true

        ) {

          await supabase.auth.signOut();



          router.replace(

            "/login"

          );



          return;

        }



        setRole(profile.role);



        const {

          rackRows,

        } =

          await loadSummary(id);



        const firstRack =

          rackRows.find(

            (item) =>

              item.total_lines >

                0 &&

              !item.is_complete

          ) ??

          rackRows.find(

            (item) =>

              item.total_lines >

              0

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

            : "Gagal membuka Stock Opname."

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

    if (!sessionId || scanBusyRef.current || scanPendingRef.current) return;
    await saveQueueRef.current;
    setCountFilter("all");
    setActiveRackId(rackId);

    setLineSearch("");

    setShowAddSku(false);

    setSkuSearch("");

    setSkuResults([]);



    await loadLines(

      sessionId,

      rackId

    );

  }



  async function saveCount(

    line: CountLine,

    rawOverride?: string

  ) {

    const run = async () => {

      if (!canCount) {

        return;

      }



      const raw =

        rawOverride ??

        draftCounts[line.line_id] ??

        "";



      if (raw.trim() === "") {

        return;

      }



      const qty = Number(raw);



      if (

        !/^[0-9]+$/.test(raw) || !Number.isSafeInteger(qty) || qty > 2147483647 || !Number.isInteger(qty) ||

        qty < 0

      ) {

        setErrorMessage(

          `Qty fisik ${line.sku} harus angka bulat 0 atau lebih.`

        );

        return;

      }



      if (

        line.counted_qty !== null &&

        Number(line.counted_qty) === qty

      ) {

        return;

      }



      setErrorMessage("");

      setSavingLineId(line.line_id);



      const wasCounted =

        line.counted_qty !== null;



      try {
        if(isCycleCount){
          await cycleCAS(supabase,sessionId,line.location_id,line,qty);
          await loadSummary(sessionId);
          await loadLines(sessionId,line.location_id,lineSearch);
          setLastSavedLineId(line.line_id);
          return;
        }

        const { error } =

          await supabase.rpc(

            "save_stock_opname_count",

            {

              p_session_id: sessionId,

              p_variant_id: line.variant_id,

              p_location_id: line.location_id,

              p_counted_qty: qty,

            }

          );



        if (error) {

          setErrorMessage(error.message);

          return;

        }



        setLines((current) =>

          current.map((item) =>

            item.line_id === line.line_id

              ? {

                  ...item,

                  counted_qty: qty,

                  recount_qty: null,

                  variance_reason_category: null,

                  investigation_notes: null,

                }

              : item

          )

        );



        if (!wasCounted) {

          setSession((current) =>

            current

              ? {

                  ...current,

                  status:

                    current.status === "draft"

                      ? "counting"

                      : current.status,

                  counted_lines:

                    Number(current.counted_lines) + 1,

                  progress_percent:

                    current.total_lines > 0

                      ? Math.round(

                          ((Number(current.counted_lines) + 1) /

                            Number(current.total_lines)) *

                            1000

                        ) / 10

                      : 0,

                }

              : current

          );



          setRacks((current) =>

            current.map((rack) => {

              if (rack.location_id !== line.location_id) {

                return rack;

              }



              const counted =

                Number(rack.counted_lines) + 1;



              return {

                ...rack,

                counted_lines: counted,

                progress_percent:

                  rack.total_lines > 0

                    ? Math.round(

                        (counted / Number(rack.total_lines)) * 1000

                      ) / 10

                    : 0,

                is_complete:

                  rack.total_lines > 0 &&

                  counted >= Number(rack.total_lines),

              };

            })

          );

        }



        setLastSavedLineId(line.line_id);



        if (session?.opname_type === "cycle_count") {

          const { data: statusData } = await supabase.rpc(

            "get_cycle_count_variance_status",

            { p_session_id: sessionId }

          );

          setVarianceStatus(

            (statusData ?? [])[0] as VarianceStatus ?? null

          );

        }

      } catch (error) {
        const msg=error instanceof Error?error.message:"Gagal menyimpan Qty fisik.";
        if(isCycleCount){try{await loadSummary(sessionId);await loadLines(sessionId,line.location_id,lineSearch);}catch{}}
        setErrorMessage(msg);

      } finally {

        setSavingLineId(null);

      }



      window.setTimeout(() => {

        setLastSavedLineId((current) =>

          current === line.line_id ? null : current

        );

      }, 1200);

    };



    if(scanBusyRef.current||scanPendingRef.current)return;
    const queued = saveQueueRef.current.then(run, run);

    saveQueueRef.current = queued.catch(() => undefined);

    await queued;

  }



  function handleCountKeyDown(

    event: KeyboardEvent<HTMLInputElement>

  ) {

    if (event.key !== "Enter") {

      return;

    }



    event.preventDefault();



    const current =

      event.currentTarget;



    current.blur();



    window.setTimeout(() => {

      const inputs =

        Array.from(

          document.querySelectorAll<HTMLInputElement>(

            '[data-count-input="true"]:not(:disabled)'

          )

        ).filter((input) => {

          const rect = input.getBoundingClientRect();

          const style = window.getComputedStyle(input);

          return (

            rect.width > 0 &&

            rect.height > 0 &&

            style.display !== "none" &&

            style.visibility !== "hidden"

          );

        });



      const index =

        inputs.indexOf(

          current

        );



      if (

        index >= 0 &&

        index <

          inputs.length - 1

      ) {

        inputs[

          index + 1

        ].focus();



        inputs[

          index + 1

        ].select();

      }

    }, 100);

  }



  async function handleLineSearch(

    event: FormEvent<HTMLFormElement>

  ) {

    event.preventDefault();
    if(scanBusyRef.current||scanPendingRef.current)return;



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



  async function resetLineSearch() {
    if(scanBusyRef.current||scanPendingRef.current)return;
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



  async function handleSkuSearch(

    event: FormEvent<HTMLFormElement>

  ) {

    event.preventDefault();



    const search =

      skuSearch.trim();



    if (!search) {

      setSkuResults([]);

      return;

    }



    setSearchingSku(true);

    setErrorMessage("");



    const { data, error } =

      await supabase.rpc(

        "wms_search_opname_skus_v66",

        { p_session_id:sessionId,

          p_search: search,

          p_limit: 15,

        }

      );



    if (error) {

      setErrorMessage(

        error.message

      );



      setSkuResults([]);

      setSearchingSku(false);

      return;

    }



    setSkuResults(

      (data ??

        []) as SearchSkuRow[]

    );



    setSearchingSku(false);

  }



  async function addSkuToRack(

    variantId: string

  ) {

    if (

      !sessionId ||

      !activeRackId ||

      !canCount

    ) {

      return;

    }



    if(scanBusyRef.current||scanPendingRef.current)return;

    setAddingVariantId(

      variantId

    );



    setErrorMessage("");



    await saveQueueRef.current;
    const { data, error } =

      await supabase.rpc(

        "add_stock_opname_line",

        {

          p_session_id:

            sessionId,

          p_variant_id:

            variantId,

          p_location_id:

            activeRackId,

        }

      );



    if (error) {

      setErrorMessage(

        error.message

      );



      setAddingVariantId(null);

      return;

    }



    setSkuSearch("");
    newCountFocus.current=String(data?.[0]?.line_id??"");setLineSearch("");

    setSkuResults([]);

    setShowAddSku(false);

    setAddingVariantId(null);



    try {

      await loadSummary(

        sessionId

      );



      await loadLines(

        sessionId,

        activeRackId

      );

    } catch (error) {

      setErrorMessage(

        error instanceof Error

          ? error.message

          : "SKU berhasil ditambahkan, tetapi refresh gagal."

      );

    }

  }



  async function submitForReview() {
    if(scanBusyRef.current||scanPendingRef.current)return;
    await saveQueueRef.current;
    if(scanBusyRef.current||scanPendingRef.current)return;

    if (

      !session ||

      !sessionId ||

      !canCount

    ) {

      return;

    }



    if (

      Number(

        session.counted_lines

      ) !==

      Number(

        session.total_lines

      )

    ) {

      setErrorMessage(

        "Masih ada SKU yang belum dihitung."

      );



      return;

    }



    if (session.opname_type === "cycle_count" &&

      (Number(varianceStatus?.pending_recount_lines ?? 0) > 0 ||

       Number(varianceStatus?.pending_reason_lines ?? 0) > 0)) {

      setErrorMessage("Selesaikan Recount dan Alasan Selisih sebelum kirim ke Review.");

      return;

    }



    if(!allRacksConfirmed){setErrorMessage("Konfirmasi fisik seluruh rak Penataan Display, termasuk rak kosong, sebelum Review.");return;}
    const confirmed =

      await appConfirm(

        [

          "Kirim Stock Opname ke Review?",

          "",

          `Session: ${session.session_code}`,

          `SKU dihitung: ${formatNumber(

            session.counted_lines

          )}`,

          "",

          "Setelah dikirim, first count tidak dapat diedit lagi.",

        ].join("\n")

      );



    if (!confirmed) {

      return;

    }



    setSubmitting(true);

    setErrorMessage("");



    const { error } =

      await supabase.rpc(

        "submit_stock_opname",

        {

          p_session_id:

            sessionId,

        }

      );



    if (error) {

      setErrorMessage(

        error.message

      );



      setSubmitting(false);

      return;

    }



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

      // Session already submitted.

    }



    setSubmitting(false);



    await appAlert(

      [

        "Counting Selesai",

        "",

        "Stock Opname sudah dikirim ke Review.",

        "Stok inventory BELUM berubah.",

      ].join("\n")

    );



    router.replace(

      `/stock-opname/review?session=${encodeURIComponent(

        sessionId

      )}`

    );



    router.refresh();

  }



  const completedRackCount =

    racks.filter(

      (rack) =>

        Number(rack.total_lines) > 0 &&

        Number(rack.counted_lines) >= Number(rack.total_lines)

    ).length;



  const allCounted =

    !!session &&

    Number(

      session.total_lines

    ) > 0 &&

    Number(

      session.counted_lines

    ) ===

      Number(

        session.total_lines

      );



  const cycleInvestigationComplete =

    session?.opname_type !== "cycle_count" ||

    (varianceStatus !== null &&

      Number(varianceStatus.pending_recount_lines) === 0 &&

      Number(varianceStatus.pending_reason_lines) === 0);



  async function refreshInvestigation(locationId: string) {
    if(scanBusyRef.current||scanPendingRef.current)return;
    await loadSummary(sessionId);

    await loadLines(sessionId, locationId, lineSearch);

  }



  function handlePrintRack() {
    if (!session || !activeRack || lines.length === 0) {
      setErrorMessage("Tidak ada SKU pada rack aktif yang bisa dicetak.");
      return;
    }

    const printWindow = window.open(
      "",
      "_blank",
      "width=1200,height=800"
    );

    if (!printWindow) {
      setErrorMessage(
        "Popup print diblokir browser. Izinkan popup untuk halaman WMS lalu coba lagi."
      );
      return;
    }

    const printDate = new Intl.DateTimeFormat("id-ID", {
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
    }).format(new Date());

    const rowsHtml = lines
      .map((line, index) => {
        const variant = [line.color, line.size]
          .filter(Boolean)
          .join(" / ") || "-";

        return `
          <tr>
            <td class="no">${index + 1}</td>
            <td class="sku">${escapePrintHtml(line.sku)}</td>
            <td>
              <div class="product-name">${escapePrintHtml(line.product_name)}</div>
              <div class="product-code">${escapePrintHtml(line.product_code)}</div>
            </td>
            <td>${escapePrintHtml(variant)}</td>
            <td class="physical"></td>
            <td></td>
          </tr>
        `;
      })
      .join("");

    printWindow.document.open();
    printWindow.document.write(`<!doctype html>
<html lang="id">
<head>
  <meta charset="utf-8" />
  <title>Form Stock Opname - ${escapePrintHtml(activeRack.location_code)}</title>
  <style>
    @page {
      size: A4 landscape;
      margin: 10mm;
    }

    * {
      box-sizing: border-box;
    }

    html,
    body {
      margin: 0;
      padding: 0;
      color: #111827;
      background: #fff;
      font-family: Arial, Helvetica, sans-serif;
      font-size: 10px;
    }

    body {
      padding: 0;
    }

    .header {
      display: flex;
      align-items: flex-start;
      justify-content: space-between;
      gap: 20px;
      margin-bottom: 10px;
    }

    .title {
      margin: 0;
      font-size: 20px;
      line-height: 1.1;
      font-weight: 700;
    }

    .subtitle {
      margin-top: 4px;
      font-size: 10px;
      color: #4b5563;
    }

    .meta {
      width: 48%;
      display: grid;
      grid-template-columns: 90px 1fr 90px 1fr;
      gap: 4px 8px;
      font-size: 10px;
    }

    .meta-label {
      font-weight: 700;
    }

    .meta-value {
      min-height: 16px;
      border-bottom: 1px solid #9ca3af;
    }

    table {
      width: 100%;
      border-collapse: collapse;
      table-layout: fixed;
    }

    th,
    td {
      border: 1px solid #374151;
      padding: 5px 6px;
      vertical-align: middle;
      word-wrap: break-word;
    }

    th {
      background: #f3f4f6;
      text-align: center;
      font-size: 9px;
      text-transform: uppercase;
      letter-spacing: .04em;
    }

    td {
      height: 9mm;
      font-size: 10px;
    }

    .no {
      width: 5%;
      text-align: center;
    }

    .sku {
      width: 18%;
      font-weight: 700;
    }

    th:nth-child(3),
    td:nth-child(3) {
      width: 28%;
    }

    th:nth-child(4),
    td:nth-child(4) {
      width: 18%;
    }

    .physical {
      width: 12%;
      min-height: 9mm;
    }

    th:nth-child(6),
    td:nth-child(6) {
      width: 19%;
    }

    .product-name {
      font-weight: 700;
    }

    .product-code {
      margin-top: 2px;
      color: #6b7280;
      font-size: 8px;
    }

    thead {
      display: table-header-group;
    }

    tr {
      break-inside: avoid;
      page-break-inside: avoid;
    }

    .notes {
      margin-top: 10px;
      page-break-inside: avoid;
    }

    .notes-title {
      font-weight: 700;
      margin-bottom: 4px;
    }

    .notes-box {
      height: 22mm;
      border: 1px solid #374151;
    }

    .signatures {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 50px;
      margin-top: 12px;
      page-break-inside: avoid;
    }

    .signature {
      text-align: center;
    }

    .signature-space {
      height: 22mm;
    }

    .signature-line {
      border-bottom: 1px solid #374151;
      margin: 0 auto 4px;
      width: 70%;
    }

    .footer {
      margin-top: 6px;
      color: #6b7280;
      font-size: 8px;
      text-align: right;
    }

    @media print {
      body {
        -webkit-print-color-adjust: exact;
        print-color-adjust: exact;
      }
    }
  </style>
</head>
<body>
  <div class="header">
    <div>
      <h1 class="title">FORM STOCK OPNAME</h1>
      <div class="subtitle">${escapePrintHtml(typeLabel(session.opname_type))}</div>
    </div>

    <div class="meta">
      <div class="meta-label">Session</div>
      <div class="meta-value">${escapePrintHtml(session.session_code)}</div>

      <div class="meta-label">Tanggal Count</div>
      <div class="meta-value">${escapePrintHtml(printDate)}</div>

      <div class="meta-label">Rack</div>
      <div class="meta-value">${escapePrintHtml(activeRack.location_code)}</div>

      <div class="meta-label">Petugas</div>
      <div class="meta-value"></div>

      <div class="meta-label">Area</div>
      <div class="meta-value">${escapePrintHtml(activeRack.area_name)}</div>

      <div class="meta-label">Jumlah SKU</div>
      <div class="meta-value">${escapePrintHtml(formatNumber(lines.length))}</div>
    </div>
  </div>

  <table>
    <thead>
      <tr>
        <th>No</th>
        <th>SKU</th>
        <th>Produk</th>
        <th>Variant</th>
        <th>Qty Fisik</th>
        <th>Catatan</th>
      </tr>
    </thead>
    <tbody>
      ${rowsHtml}
    </tbody>
  </table>

  <div class="notes">
    <div class="notes-title">Catatan Umum</div>
    <div class="notes-box"></div>
  </div>

  <div class="signatures">
    <div class="signature">
      <div>Petugas</div>
      <div class="signature-space"></div>
      <div class="signature-line"></div>
      <div>(Nama / Tanda Tangan)</div>
    </div>

    <div class="signature">
      <div>Checker</div>
      <div class="signature-space"></div>
      <div class="signature-line"></div>
      <div>(Nama / Tanda Tangan)</div>
    </div>
  </div>

  <div class="footer">
    Dicetak dari Hi.PRIMA WMS · ${escapePrintHtml(new Date().toLocaleString("id-ID"))}
  </div>
</body>
</html>`);
    printWindow.document.close();

    printWindow.focus();
    printWindow.onafterprint = () => {
      printWindow.close();
    };

    window.setTimeout(() => {
      printWindow.print();
    }, 250);
  }


  if (loading) {

    return (

      <div className="min-h-screen bg-slate-50">

        <div className="flex min-h-screen">

          <Sidebar />



          <main data-wms-v661="wms-v661-counting-ready" data-wms-module="opname" data-hp-v6="stock-opname" data-hp-v4-main="" className="flex-1 p-6 md:p-10">

            <div className="mx-auto max-w-[1500px] rounded-2xl border border-slate-200 bg-white p-10 text-center text-sm text-slate-500">

              Loading Stock Opname...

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



        <main data-wms-v661="wms-v661-counting-ready" data-wms-module="opname" data-hp-v6="stock-opname" data-hp-v4-main="" className="min-w-0 max-w-full flex-1 overflow-x-hidden p-4 pb-28 sm:p-6 sm:pb-28 md:p-10 md:pb-28">

          <div className="mx-auto w-full min-w-0 max-w-[1500px]">

            <header className={isCycleCount?"ccStageHero mb-3 rounded-xl border border-teal-200 p-3":"mb-6 rounded-2xl border border-slate-200 bg-white p-4"}>

              <p className="text-sm text-slate-500">

                Stock Opname

              </p>



              <div className={isCycleCount?"mt-1 flex flex-wrap items-center justify-between gap-2":"mt-1 flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between"}>

                <div>

                  <div className="flex flex-wrap items-center gap-2">

                    <h1 data-wms-page-title="" data-hp-v6-title="" data-hp-v4-title="" className="text-2xl font-bold sm:text-3xl">

                      {session?.session_code ??

                        "Counting"}

                    </h1>



                    {session && (

                      <span className="rounded-lg bg-slate-200 px-3 py-1 text-xs font-semibold text-slate-700">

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

                      {isCycleCount?<FxNum value={Number(session.counted_lines)} format={formatNumber} duration={600}/>:formatNumber(session.counted_lines)}

                      /

                      {formatNumber(

                        session.total_lines

                      )}{" "}

                      SKU selesai

                    </p>

                  )}

                </div>



                <Link data-hp-v4-link="opname"

                  href="/stock-opname"

                  className="shrink-0 rounded-xl border border-slate-300 bg-white px-5 py-3 text-center text-sm font-medium"

                >

                  {isCycleCount?"Kembali":"Back"}

                </Link>

              </div>

            </header>
<div role="status" className={(isCycleCount&&phase66==="LIVE"?"hidden ":"")+"mb-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900"}>{phase66==="LIVE"?"LIVE — Stock Opname tersedia sesuai hak akses":phase66==="PREPARATION"?"Persiapan — Transaksi stok terkunci — Sistem sedang dalam tahap persiapan operasional.":"Stock Opname terkunci — Fase: "+phase66}</div>



            {session&&isCycleCount&&<section className="ccStageKpis mb-3 grid grid-cols-3 gap-2" aria-label="Ringkasan Cycle Count">
              <div className="min-w-0 rounded-xl border border-slate-200 bg-white p-3"><p className="text-xs font-semibold text-slate-600">Rak selesai</p><p className="mt-1 text-lg font-bold text-teal-900"><FxNum value={markedRelayout?rackVisits?.done??null:completedRackCount} format={formatNumber} duration={500}/><span className="text-xs text-slate-500"> / {formatNumber(session.total_locations)}</span></p></div>
              <div className="min-w-0 rounded-xl border border-slate-200 bg-white p-3"><p className="text-xs font-semibold text-slate-600">Fisik rak aktif</p><p className="mt-1 text-lg font-bold text-teal-900">{activeRack&&!lineSearch.trim()&&lines.length===Number(activeRack.total_lines)?<><FxNum value={lines.reduce((n,l)=>n+Number(l.counted_qty??0),0)} format={formatNumber} duration={500}/><span className="text-xs text-slate-500"> pcs</span></>:"—"}</p></div>
              <div className="min-w-0 rounded-xl border border-slate-200 bg-white p-3"><p className="text-xs font-semibold text-slate-600">Perlu verifikasi</p><p className="mt-1 text-lg font-bold text-amber-800"><FxNum value={varianceStatus===null?null:Number(varianceStatus.pending_recount_lines)+Number(varianceStatus.pending_reason_lines)} format={formatNumber} duration={500}/><span className="text-xs text-slate-500"> SKU</span></p></div>
            </section>}
            {session && !isCycleCount && (

              <section className="mb-5 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">

                <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">

                  <div>

                    <div className="text-sm font-semibold">

                      Progress Counting

                    </div>



                    <div className="mt-1 text-xs text-slate-500">

                      {formatNumber(

                        completedRackCount

                      )}

                      /

                      {formatNumber(

                        session.total_locations

                      )}{" "}

                      rack selesai

                    </div>

                  </div>



                  <div className="text-2xl font-bold">

                    {Number(

                      session.progress_percent ??

                        0

                    )}

                    %

                  </div>

                </div>



                <div className="mt-3 h-2 overflow-hidden rounded-full bg-slate-100">

                  <div

                    className="h-full rounded-full bg-slate-900 transition-all"

                    style={{

                      width: `${Math.min(

                        Number(

                          session.progress_percent ??

                            0

                        ),

                        100

                      )}%`,

                    }}

                  />

                </div>



              </section>

            )}



            {errorMessage && (

              <div className="mb-5 rounded-2xl border border-red-200 bg-red-50 p-4 text-sm text-red-700">

                {errorMessage}

              </div>

            )}



            {session &&

              session.status ===

                "review" && (

                <div className="mb-5 rounded-2xl border border-blue-200 bg-blue-50 p-5">

                  <div className="font-semibold text-blue-900">

                    Counting sudah selesai

                  </div>



                  <p className="mt-1 text-sm text-blue-800">

                    Session ini sudah masuk tahap Review.

                    Inventory belum berubah.

                  </p>

                </div>

              )}



            <div className="grid min-w-0 gap-5 lg:grid-cols-[280px_minmax(0,1fr)]">

              <section className="min-w-0 overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">

                <div className={isCycleCount?"hidden border-b border-slate-200 p-3 lg:block":"border-b border-slate-200 p-4"}>

                  <div className="font-semibold">

                    {isCycleCount?"Rak":"Rack"}

                  </div>



                  <WmsSearchField

                    value={rackSearch}

                    onChange={(event) =>

                      setRackSearch(

                        event.target.value

                      )

                    }

                    placeholder="Cari rack..."

                    className="mt-3 h-10 w-full rounded-xl border border-slate-300 px-3 text-sm outline-none focus:border-slate-500"

                   onClear={()=>{setRackSearch(

                        ""

                      )

                    ;}}/>

                </div>



                <div className="hidden max-h-[60vh] overflow-y-auto lg:block">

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

                          disabled={scanBusy||scanPending}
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

                            <div className="text-xs font-semibold">

                              {markedRelayout?rackVisitLabel(rack.location_id):Number(rack.total_lines) === 0 ||

                              Number(rack.counted_lines) >= Number(rack.total_lines)

                                ? "✓ Selesai"

                                : `${formatNumber(

                                    rack.counted_lines

                                  )}/${formatNumber(

                                    rack.total_lines

                                  )}`}

                            </div>

                          </div>

                        </button>

                      );

                    }

                  )}

                </div>



                <div className={isCycleCount?"p-2 lg:hidden":"p-4 lg:hidden"}>
                  {isCycleCount&&<label className="mb-1 block text-xs font-semibold text-slate-600">Pilih / ganti rak</label>}
                  <select

                    value={activeRackId}
                    disabled={scanBusy||scanPending}

                    onChange={(event) =>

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

                          {markedRelayout?rackVisitLabel(rack.location_id):Number(rack.total_lines) === 0 ||

                          Number(rack.counted_lines) >= Number(rack.total_lines)

                            ? "✓ Selesai"

                            : `${rack.counted_lines}/${rack.total_lines}`}

                        </option>

                      )

                    )}

                  </select>

                </div>

              </section>



              <section className="min-w-0 overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">

                {!activeRack ? (

                  <div className="p-10 text-center text-sm text-slate-500">

                    Pilih rack untuk mulai counting.

                  </div>

                ) : (

                  <>

                    <div className="border-b border-slate-200 p-4 sm:p-5">

                      <div className="flex flex-col gap-4 xl:flex-row xl:items-center xl:justify-between">

                        <div className={isCycleCount&&canCount?"hidden":undefined}>

                          <div className="text-xs font-semibold uppercase tracking-wide text-slate-400">

                            Rack Aktif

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

                              activeRack.counted_lines

                            )}

                            /

                            {formatNumber(

                              activeRack.total_lines

                            )}{" "}

                            SKU

                          </p>

                        </div>


                      <div className={isCycleCount?"mb-3 flex flex-wrap items-center gap-2":"flex flex-wrap items-center gap-2"}>
                        <button
                          type="button"
                          onClick={handlePrintRack}
                          disabled={lines.length === 0||scanBusy||scanPending}
                          className="shrink-0 rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold disabled:cursor-not-allowed disabled:opacity-40"
                        >
                          {isCycleCount?<><WmsActionIcon name="print"/> Cetak form</>:"Print Form"}
                        </button>

                        {canCount && (
                          <button
                            type="button"
                            onClick={() =>
                              setShowAddSku(
                                (value) => !value
                              )
                            }
                            className="shrink-0 rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold"
                          >
                            {isCycleCount?"+ Tambah SKU": "+ SKU tidak ada di daftar"}
                          </button>
                        )}
                      </div>

                      </div>



                      {isCycleCount&&canCount&&<SmartCycleScan
                        key={sessionId+":"+activeRackId} db={supabase} sessionId={sessionId} rackId={activeRackId}
                        rackCode={activeRack.location_code} area={activeRack.area_name}
                        relayoutMarked={markedRelayout} visitState={visitFor(activeRackId)?.state} visitMine={visitFor(activeRackId)?.mine??null} visitReady={!lineSearch.trim()&&lines.length===Number(activeRack.total_lines)&&lines.every(l=>l.counted_qty!==null&&(l.counted_qty===l.system_qty||l.recount_qty!==null)&&(Number(l.recount_qty??l.counted_qty)===Number(l.system_qty)||!!l.variance_reason_category&&!!l.investigation_notes?.trim()))} onPendingChange={pending=>{scanPendingRef.current=pending;setScanPending(pending);}}
                        total={Number(activeRack.total_lines)} counted={Number(activeRack.counted_lines)}
                        physical={lineSearch.trim()||lines.length!==Number(activeRack.total_lines)?null:lines.reduce((n,l)=>n+Number(l.counted_qty??0),0)}
                        disabled={loadingLines||submitting||savingLineId!==null||addingVariantId!==null}
                        runExclusive={async work=>{
                          if(scanBusyRef.current)throw Error("Tunggu proses sebelumnya selesai.");
                          scanBusyRef.current=true;setScanBusy(true);
                          try{await saveQueueRef.current;await work();}finally{scanBusyRef.current=false;setScanBusy(false);}
                        }}
                        refresh={async()=>{setLineSearch("");await loadSummary(sessionId);await loadLines(sessionId,activeRackId);}}
                        onMissing={sku=>{setSkuSearch(sku);setShowAddSku(true);}}
                        filter={countFilter} setFilter={setCountFilter}
                        onRemaining={()=>{if(scanBusyRef.current||scanPendingRef.current)return;void(async()=>{await saveQueueRef.current;setLineSearch("");const result=await loadSummary(sessionId);await loadLines(sessionId,activeRackId);setCountFilter("pending");const rack=result.rackRows.find(r=>r.location_id===activeRackId);await appAlert(!rack||Number(rack.counted_lines)<Number(rack.total_lines)?"Rak belum selesai. Hitung semua SKU yang tersisa. Isi 0 hanya setelah memastikan fisik kosong.":"Semua SKU rak ini sudah dihitung. Lanjutkan rak berikut atau selesaikan Recount sebelum Review.");})();}}
                      />}

                      <form data-hp-v6-form=""

                        onSubmit={

                          handleLineSearch

                        }

                        className="mt-4 flex min-w-0 flex-col gap-2 sm:flex-row"

                      >

                        <WmsSearchField

                          value={

                            lineSearch

                          }

                          onChange={(

                            event

                          ) =>

                            setLineSearch(

                              event.target

                                .value

                            )

                          }

                          placeholder="Cari SKU / produk..."

                          className="h-11 min-w-0 flex-1 rounded-xl border border-slate-300 px-4 text-sm outline-none focus:border-slate-500"

                         onClear={()=>{setLineSearch(

                              ""

                            )

                          ;}}/>



                        <button

                          type="submit"

                          className="shrink-0 rounded-xl bg-slate-900 px-5 py-2.5 text-sm font-semibold text-white"

                        ><WmsActionIcon name="search"/>

                          {isCycleCount?"Cari":"Search"}

                        </button>



                        {lineSearch && (

                          <button

                            type="button"

                            onClick={

                              resetLineSearch

                            }

                            className="shrink-0 rounded-xl border border-slate-300 px-4 py-2.5 text-sm"

                          ><WmsActionIcon name="reset"/>

                            Reset

                          </button>

                        )}

                      </form>



                      {showAddSku &&

                        canCount && (

                          <div className="mt-4 rounded-xl border border-dashed border-slate-300 bg-slate-50 p-4">

                            <div className="font-semibold">

                              Barang fisik tidak ada di daftar?

                            </div>



                            <p className="mt-1 text-xs text-slate-500">

                              Cari SKU lalu tambahkan ke rack ini.

                            </p>



                            <form data-hp-v6-form=""

                              onSubmit={

                                handleSkuSearch

                              }

                              className="mt-3 flex flex-col gap-2 sm:flex-row"

                            >

                              <WmsSearchField

                                value={

                                  skuSearch

                                }

                                onChange={(

                                  event

                                ) =>

                                  setSkuSearch(

                                    event

                                      .target

                                      .value

                                  )

                                }

                                placeholder="Cari SKU..."

                                className="h-10 min-w-0 flex-1 rounded-xl border border-slate-300 bg-white px-3 text-sm"

                               onClear={()=>{setSkuSearch(

                                    ""

                                  )

                                ;}}/>



                              <button

                                type="submit"

                                disabled={

                                  searchingSku

                                }

                                className="shrink-0 rounded-xl bg-slate-900 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50"

                              >

                                {searchingSku

                                  ? "Searching..."

                                  : "Cari"}

                              </button>

                            </form>



                            {skuResults.length >

                              0 && (

                              <div className="mt-3 max-h-56 overflow-y-auto rounded-xl border border-slate-200 bg-white">

                                {skuResults.map(

                                  (

                                    item

                                  ) => (

                                    <div

                                      key={

                                        item.variant_id

                                      }

                                      className="flex flex-col gap-3 border-b border-slate-100 p-3 last:border-b-0 sm:flex-row sm:items-center sm:justify-between"

                                    >

                                      <div className="min-w-0">

                                        <div className="font-semibold">

                                          {

                                            item.sku

                                          }

                                        </div>



                                        <div className="mt-1 truncate text-xs text-slate-500">

                                          {

                                            item.product_name

                                          }

                                          {item.color

                                            ? ` • ${item.color}`

                                            : ""}

                                          {item.size

                                            ? ` • ${item.size}`

                                            : ""}

                                        </div>

                                      </div>



                                      <button

                                        type="button"

                                        disabled={

                                          addingVariantId ===

                                          item.variant_id

                                        }

                                        onClick={() =>

                                          addSkuToRack(

                                            item.variant_id

                                          )

                                        }

                                        className="shrink-0 rounded-lg border border-slate-300 px-3 py-2 text-xs font-semibold disabled:opacity-50"

                                      >

                                        {addingVariantId ===

                                        item.variant_id

                                          ? "Adding..."

                                          : "Tambah"}

                                      </button>

                                    </div>

                                  )

                                )}

                              </div>

                            )}

                          </div>

                        )}

                    </div>



                    {loadingLines ? (

                      <div className="p-10 text-center text-sm text-slate-500">

                        Loading SKU...

                      </div>

                    ) : visibleLines.length ===

                      0 ? (

                      <div className="p-10 text-center">

                        <div className="font-semibold">

                          Tidak ada SKU

                        </div>



                        <p className="mt-2 text-sm text-slate-500">

                          Rack ini kosong atau hasil pencarian tidak ditemukan.

                        </p>

                      </div>

                    ) : (

                      <>

                        <div className={isCycleCount

                          ? "hidden max-h-[53vh] overflow-y-auto overflow-x-hidden md:block"

                          : "hidden max-h-[53vh] overflow-auto md:block"}>

                          <table data-hp-v6-table="" className={isCycleCount

                            ? "w-full table-fixed text-left text-sm"

                            : "w-full min-w-[760px] text-left text-sm"}>

                            <thead className="sticky top-0 z-10 bg-slate-50 text-xs uppercase tracking-wide text-slate-500 shadow-[0_1px_0_0_rgba(226,232,240,1)]">

                              <tr>

                                <th className={isCycleCount ? "w-[19%] px-3 py-2" : "px-3 py-2"}>

                                  SKU

                                </th>



                                <th className={isCycleCount ? "w-[38%] px-3 py-2" : "px-3 py-2"}>

                                  Produk

                                </th>



                                <th className={isCycleCount ? "w-[22%] px-3 py-2" : "px-3 py-2"}>

                                  Variant

                                </th>



                                <th className={isCycleCount ? "w-[21%] px-3 py-2 text-center" : "w-44 px-3 py-2 text-center"}>

                                  Fisik

                                </th>

                              </tr>

                            </thead>



                            <tbody className="divide-y divide-slate-100">

                              {visibleLines.map(

                                (

                                  line

                                ) => (

                                  <Fragment key={line.line_id}>

                                  <tr

                                  >

                                    <td className={isCycleCount ? "break-all px-3 py-2 font-semibold" : "px-3 py-2 font-semibold"}>

                                      {

                                        line.sku

                                      }

                                    </td>



                                    <td className={isCycleCount ? "break-words px-3 py-2" : "px-3 py-2"}>

                                      <div className="font-medium">

                                        {

                                          line.product_name

                                        }

                                      </div>



                                      <div className="mt-1 text-xs text-slate-500">

                                        {

                                          line.product_code

                                        }

                                      </div>

                                    </td>



                                    <td className={isCycleCount ? "break-words px-3 py-2 text-slate-600" : "px-3 py-2 text-slate-600"}>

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

                                    </td>



                                    <td className="px-5 py-3">

                                      <div className="relative flex min-h-11 items-center justify-center">

                                        <input

                                          data-count-input="true" data-v66-count={line.line_id}

                                          type="text" pattern="[0-9]*"

                                          inputMode="numeric"

                                          disabled={

                                            !canCount || scanBusy || scanPending

                                          }

                                          value={

                                            draftCounts[

                                              line

                                                .line_id

                                            ] ??

                                            ""

                                          }

                                          onFocus={(

                                            event

                                          ) =>

                                            event.currentTarget.select()

                                          }

                                          onChange={(

                                            event

                                          ) =>

                                            setDraftCounts(

                                              (

                                                current

                                              ) => ({

                                                ...current,

                                                [line.line_id]:

                                                  normalizeQty661(event.target.value),

                                              })

                                            )

                                          }

                                          onBlur={(event) =>

                                            saveCount(

                                              line,

                                              event.currentTarget.value

                                            )

                                          }

                                          onKeyDown={

                                            handleCountKeyDown

                                          }

                                          placeholder={isCycleCount?"—":"0"}

                                          className="h-11 w-24 rounded-xl border border-slate-300 px-3 text-center text-base font-bold outline-none focus:border-slate-900 disabled:bg-slate-50"

                                        />



                                        <div className="absolute right-0 top-1/2 -translate-y-1/2 whitespace-nowrap text-xs">

                                          {savingLineId ===

                                          line.line_id ? (

                                            <span className="text-slate-400">

                                              {isCycleCount?"Menyimpan":"Saving"}

                                            </span>

                                          ) : lastSavedLineId ===

                                            line.line_id ? (

                                            <span className="font-semibold text-emerald-600">

                                              ✓

                                            </span>

                                          ) : line.counted_qty !==

                                            null ? (

                                            <span className="font-semibold text-emerald-600">

                                              ✓

                                            </span>

                                          ) : null}

                                        </div>

                                      </div>

                                    </td>

                                  </tr>

                                  {session?.opname_type === "cycle_count" &&

                                    line.counted_qty !== null &&

                                    (line.counted_qty !== line.system_qty ||

                                      (line.recount_qty !== null && line.recount_qty !== line.system_qty)) && (

                                    <tr><td colSpan={4} className="px-3 pb-4">

                                      <CycleCountVarianceEditor key={`${line.line_id}:${line.counted_qty}:${line.recount_qty}:${line.variance_reason_category}:${line.investigation_notes}`} line={line} sessionId={sessionId}

                                        editable={canCount} onChanged={() => refreshInvestigation(line.location_id)} />

                                    </td></tr>

                                  )}

                                  </Fragment>

                                )

                              )}

                            </tbody>

                          </table>

                        </div>



                        <div className="max-h-[53vh] space-y-3 overflow-y-auto p-3 md:hidden">

                          {visibleLines.map(

                            (

                              line

                            ) => (

                              <div

                                key={

                                  line.line_id

                                }

                                className="rounded-xl border border-slate-200 p-4"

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



                                <div className="mt-1 text-xs text-slate-500">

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



                                <div className="mt-4 flex items-center gap-3">

                                  <label className="text-xs font-semibold text-slate-500">

                                    Fisik

                                  </label>



                                  <input

                                    data-count-input="true" data-v66-count={line.line_id}

                                    type="text" pattern="[0-9]*"

                                    inputMode="numeric"

                                    disabled={

                                      !canCount || scanBusy || scanPending

                                    }

                                    value={

                                      draftCounts[

                                        line

                                          .line_id

                                      ] ?? ""

                                    }

                                    onFocus={(

                                      event

                                    ) =>

                                      event.currentTarget.select()

                                    }

                                    onChange={(

                                      event

                                    ) =>

                                      setDraftCounts(

                                        (

                                          current

                                        ) => ({

                                          ...current,

                                          [line.line_id]:

                                            normalizeQty661(event.target.value),

                                        })

                                      )

                                    }

                                    onBlur={(event) =>

                                      saveCount(

                                        line,

                                        event.currentTarget.value

                                      )

                                    }

                                    onKeyDown={

                                      handleCountKeyDown

                                    }

                                    placeholder={isCycleCount?"—":"0"}

                                    className="h-12 w-28 rounded-xl border border-slate-300 px-3 text-right text-lg font-bold outline-none focus:border-slate-900 disabled:bg-slate-50"

                                  />



                                  {savingLineId ===

                                  line.line_id ? (

                                    <span className="text-xs text-slate-400">

                                      {isCycleCount?"Menyimpan…":"Saving..."}

                                    </span>

                                  ) : line.counted_qty !==

                                    null ? (

                                    <span className="text-sm font-semibold text-emerald-600">

                                      {isCycleCount?"✓ Tersimpan":"✓ Saved"}

                                    </span>

                                  ) : null}

                                  </div>

                                  {session?.opname_type === "cycle_count" &&

                                    line.counted_qty !== null &&

                                    (line.counted_qty !== line.system_qty ||

                                      (line.recount_qty !== null && line.recount_qty !== line.system_qty)) && (

                                    <div className="mt-4">

                                      <CycleCountVarianceEditor key={`${line.line_id}:${line.counted_qty}:${line.recount_qty}:${line.variance_reason_category}:${line.investigation_notes}`} line={line} sessionId={sessionId}

                                        editable={canCount} onChanged={() => refreshInvestigation(line.location_id)} />

                                    </div>

                                  )}

                                </div>

                            )

                          )}

                        </div>

                      </>

                    )}

                  </>

                )}

              </section>

            </div>



            {session &&

              ["draft", "counting"].includes(

                session.status

              ) &&

              canCount && (

                <div className="sticky bottom-3 z-20 mt-5 rounded-2xl border border-slate-200 bg-white/95 p-4 shadow-lg backdrop-blur">

                  <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">

                    <div>

                      <div className="text-sm font-semibold">

                        {markedRelayout&&!allRacksConfirmed ? `${rackVisits?.done??0}/${rackVisits?.total??session.total_locations} rak dikonfirmasi fisik · selesaikan sebelum Review` : allCounted && !cycleInvestigationComplete

                          ? `${formatNumber(Number(varianceStatus?.pending_recount_lines ?? 0))} perlu Recount · ${formatNumber(Number(varianceStatus?.pending_reason_lines ?? 0))} perlu Alasan Selisih`

                          : allCounted

                          ? "Semua SKU sudah dihitung ✓"

                          : `${formatNumber(

                              Number(

                                session.total_lines

                              ) -

                                Number(

                                  session.counted_lines

                                )

                            )} SKU belum dihitung`}

                      </div>



                      <p className="mt-1 text-xs text-slate-500">

                        {session.opname_type === "cycle_count"

                          ? "SKU yang berbeda dari system wajib Recount. Jika masih selisih, isi alasan dan catatan sebelum Review."

                          : "Qty sistem dan selisih baru akan terlihat pada tahap Review."}

                      </p>

                    </div>



                    <button

                      type="button"

                      onClick={

                        submitForReview

                      }

                      disabled={

                        !allCounted ||

                        !cycleInvestigationComplete || !allRacksConfirmed ||

                        submitting || scanBusy || scanPending ||

                        savingLineId !==

                          null

                      }

                      className="shrink-0 rounded-xl bg-slate-900 px-6 py-3 text-sm font-semibold text-white disabled:cursor-not-allowed disabled:opacity-40"

                    >

                      {submitting

                        ? "Submitting..."

                        : "Kirim ke Review"}

                    </button>

                  </div>

                </div>

              )}

          </div>

        </main>

      </div>

    </div>

  );

}

