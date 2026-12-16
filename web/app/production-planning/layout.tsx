"use client";
import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import { createClient } from "@/utils/supabase/client";
import Sidebar from "@/components/Sidebar";

export default function ProductionPlanningLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const path = usePathname();
  const [access, setAccess] = useState<{path:string; role:string; error:string} | null>(null);
  useEffect(() => {
    let live = true;
    async function check() {
      try {
        const db = createClient();
        const {data: auth, error: authError} = await db.auth.getUser();
        if (authError || !auth.user) throw new Error("Login diperlukan.");
        const {data: profile, error} = await db.from("profiles").select("role,is_active").eq("id",auth.user.id).single();
        if (error || !profile?.is_active) throw new Error("Akun tidak aktif atau akses ditolak.");
        if (live) setAccess({path,role:String(profile.role),error:""});
      } catch (e) { if (live) setAccess({path,role:"",error:e instanceof Error ? e.message : "Akses ditolak."}); }
    }
    void check(); return () => { live = false; };
  }, [path]);
  const current = access?.path === path ? access : null;
  const salesRoute = path.replace(/\/$/, "") === "/production-planning/supply";
  const allowed = current && !current.error && (salesRoute
    ? ["owner","admin","operational_manager","sales_coordinator"].includes(current.role)
    : ["owner","admin","warehouse_manager","operational_manager"].includes(current.role));
  return (
    <div className="min-h-screen w-full max-w-full overflow-x-hidden bg-slate-50 text-slate-900">
      <div className="flex min-h-screen w-full max-w-full">
        <Sidebar />
        <div className="min-w-0 flex-1">{allowed ? children : <div className="p-6 text-sm" role="status">{!current ? "Memeriksa akses…" : current.error || "Akses halaman ini tidak diberikan."}</div>}</div>
      </div>
    </div>
  );
}
