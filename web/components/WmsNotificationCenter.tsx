"use client";

import { useEffect, useRef, useState } from "react";
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Info,
  ShieldAlert,
  X,
  type LucideIcon,
} from "lucide-react";
import {
  subscribeWmsConfirm,
  subscribeWmsToasts,
  type WmsConfirmRequest,
  type WmsToast,
  type WmsToastType
} from "@/utils/wmsNotifications";
import {
  WmsButton,
  WmsIconButton,
} from "@/components/wms/DesignSystem";

const toneClasses: Record<WmsToastType, string> = {
  success: "border-emerald-200 bg-white text-emerald-700",
  error: "border-rose-200 bg-white text-rose-700",
  warning: "border-amber-200 bg-white text-amber-700",
  info: "border-sky-200 bg-white text-sky-700"
};
const toastIcons: Record<WmsToastType, LucideIcon> = {
  success: CheckCircle2,
  error: AlertCircle,
  warning: AlertTriangle,
  info: Info,
};

export default function WmsNotificationCenter() {
  const [toasts, setToasts] = useState<WmsToast[]>([]);
  const [confirmation, setConfirmation] = useState<WmsConfirmRequest | null>(null);
  const timers = useRef<Map<number, ReturnType<typeof setTimeout>>>(new Map());

  useEffect(() => {
    const activeTimers = timers.current;
    const unsubscribeToasts = subscribeWmsToasts((toast) => {
      setToasts((previous) => [...previous.slice(-3), toast]);
      // Errors and warnings stay until dismissed to allow users to read them.
      if (toast.type === "success" || toast.type === "info") {
        const timer = setTimeout(() => {
          setToasts((previous) => previous.filter((item) => item.id !== toast.id));
          activeTimers.delete(toast.id);
        }, 4200);
        activeTimers.set(toast.id, timer);
      }
    });
    const unsubscribeConfirm = subscribeWmsConfirm((request) => {
      setConfirmation((old) => {
        if (old) old.resolve(false);
        return request;
      });
    });
    return () => {
      unsubscribeToasts();
      unsubscribeConfirm();
      activeTimers.forEach((timer) => clearTimeout(timer));
      activeTimers.clear();
    };
  }, []);

  const dismissToast = (id: number) => {
    const timer = timers.current.get(id);
    if (timer) clearTimeout(timer);
    timers.current.delete(id);
    setToasts((previous) => previous.filter((item) => item.id !== id));
  };

  const settleConfirm = (accepted: boolean) => {
    if (!confirmation) return;
    confirmation.resolve(accepted);
    setConfirmation(null);
  };

  return (
    <>
      <div className="pointer-events-none fixed right-3 top-4 z-[100] flex w-[min(420px,calc(100vw-24px))] flex-col gap-2 sm:right-5" aria-live="polite">
        {toasts.map((toast) => {
          const Icon = toastIcons[toast.type];
          return (
            <section
              key={toast.id}
              role={toast.type === "error" ? "alert" : "status"}
              className={`pointer-events-auto flex items-start gap-3 rounded-xl border p-4 shadow-lg ${toneClasses[toast.type]}`}
            >
              <span className="grid h-8 w-8 shrink-0 place-items-center rounded-xl bg-slate-100" aria-hidden="true">
                <Icon size={18} />
              </span>
              <div className="min-w-0 flex-1">
                <p className="text-sm font-bold text-slate-900">{toast.title}</p>
                {toast.message && <p className="mt-1 break-words text-xs leading-5 text-slate-600">{toast.message}</p>}
              </div>
              <WmsIconButton
                icon={X}
                label="Tutup notifikasi"
                onClick={() => dismissToast(toast.id)}
                className="h-8 w-8"
              />
            </section>
          );
        })}
      </div>
      {confirmation && (
        <div className="fixed inset-0 z-[90] flex items-center justify-center bg-slate-950/50 p-4">
          <section role="alertdialog" aria-modal="true" aria-labelledby="wms-confirm-title" aria-describedby="wms-confirm-desc" className="w-full max-w-md rounded-2xl bg-white p-6 shadow-2xl">
            <div className="flex items-start gap-3">
              <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-wms-lemon text-wms-ocean">
                <ShieldAlert aria-hidden="true" size={20} />
              </span>
              <h2 id="wms-confirm-title" className="pt-1 text-lg font-bold text-slate-900">{confirmation.options.title}</h2>
            </div>
            <p id="wms-confirm-desc" className="mt-2 whitespace-pre-wrap text-sm leading-6 text-slate-600">{confirmation.options.message}</p>
            <div className="mt-6 flex flex-wrap justify-end gap-2">
              <WmsButton variant="secondary" onClick={() => settleConfirm(false)} autoFocus>
                {confirmation.options.cancelLabel ?? "Batal"}
              </WmsButton>
              <WmsButton
                variant={confirmation.options.tone === "danger" ? "danger" : "primary"}
                onClick={() => settleConfirm(true)}
              >
                {confirmation.options.confirmLabel ?? "Ya, Lanjutkan"}
              </WmsButton>
            </div>
          </section>
        </div>
      )}
    </>
  );
}