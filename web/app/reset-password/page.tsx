"use client";

import Link from "next/link";
import {
  FormEvent,
  useEffect,
  useMemo,
  useState,
} from "react";
import { useRouter } from "next/navigation";
import { WmsButton } from "@/components/wms/DesignSystem";
import { createClient } from "@/utils/supabase/client";

export default function ResetPasswordPage() {
  const router = useRouter();

  const supabase = useMemo(
    () => createClient(),
    []
  );

  const [password, setPassword] =
    useState("");
  const [
    confirmPassword,
    setConfirmPassword,
  ] = useState("");

  const [checking, setChecking] =
    useState(true);
  const [recoveryReady, setRecoveryReady] =
    useState(false);

  const [loading, setLoading] =
    useState(false);
  const [error, setError] =
    useState("");

  useEffect(() => {
    let mounted = true;

    const hashParams =
      new URLSearchParams(
        window.location.hash.replace(
          /^#/,
          ""
        )
      );

    const queryParams =
      new URLSearchParams(
        window.location.search
      );

    const urlError =
      hashParams.get(
        "error_description"
      ) ??
      queryParams.get(
        "error_description"
      );

    async function checkSession() {
      const {
        data: { session },
      } =
        await supabase.auth.getSession();

      if (!mounted) {
        return;
      }

      if (urlError) {
        setError(urlError);
      }

      if (session) {
        setRecoveryReady(true);
      }

      setChecking(false);
    }

    const {
      data: { subscription },
    } =
      supabase.auth.onAuthStateChange(
        (event, session) => {
          if (!mounted) {
            return;
          }

          if (
            event ===
              "PASSWORD_RECOVERY" ||
            session
          ) {
            setRecoveryReady(true);
            setChecking(false);
          }
        }
      );

    checkSession();

    return () => {
      mounted = false;
      subscription.unsubscribe();
    };
  }, [supabase]);

  async function handleReset(
    event: FormEvent<HTMLFormElement>
  ) {
    event.preventDefault();

    setError("");

    if (password.length < 8) {
      setError(
        "Kata sandi baru minimal 8 karakter."
      );
      return;
    }

    if (
      password !==
      confirmPassword
    ) {
      setError(
        "Konfirmasi kata sandi tidak sama."
      );
      return;
    }

    setLoading(true);

    const { error } =
      await supabase.auth.updateUser({
        password,
      });

    if (error) {
      setError(
        error.message ||
          "Password gagal diperbarui."
      );
      setLoading(false);
      return;
    }

    window.alert(
      [
        "Kata sandi berhasil diubah",
        "",
        "Silakan masuk kembali menggunakan kata sandi baru.",
      ].join("\n")
    );

    await supabase.auth.signOut();

    router.replace("/login");
    router.refresh();
  }

  if (checking) {
    return (
      <main data-wms-module="auth" className="flex min-h-screen items-center justify-center bg-slate-50 p-6">
        <div className="w-full max-w-md rounded-3xl border border-slate-200 bg-white p-8 text-center shadow-sm">
          <div className="text-sm text-slate-500">
            Memeriksa tautan reset kata sandi...
          </div>
        </div>
      </main>
    );
  }

  if (!recoveryReady) {
    return (
      <main data-wms-module="auth" className="flex min-h-screen items-center justify-center bg-slate-50 p-6">
        <div className="w-full max-w-md rounded-3xl border border-slate-200 bg-white p-8 shadow-sm">
          <p className="text-sm font-medium text-slate-500">
            PT Prima Berkah Mulia
          </p>

          <h1 data-wms-page-title="" className="mt-2 text-3xl font-bold text-slate-900">
            Tautan tidak valid
          </h1>

          <p className="mt-4 text-sm leading-6 text-slate-500">
            Tautan reset kata sandi
            tidak tersedia, sudah
            kedaluwarsa, atau sudah
            pernah digunakan.
          </p>

          {error && (
            <div role="alert" className="mt-5 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
              {error}
            </div>
          )}

          <div className="mt-6 space-y-3">
            <Link
              href="/forgot-password"
              className="block w-full rounded-xl bg-slate-900 px-4 py-3 text-center text-sm font-medium text-white"
            >
              Kirim tautan baru
            </Link>

            <Link
              href="/login"
              className="block w-full rounded-xl border border-slate-300 px-4 py-3 text-center text-sm font-medium text-slate-700"
            >
              Kembali ke Masuk
            </Link>
          </div>
        </div>
      </main>
    );
  }

  return (
    <main data-wms-module="auth" data-hp-v6-auth="" className="flex min-h-screen items-center justify-center bg-slate-50 p-6">
      <div data-hp-v6-auth-panel="" className="w-full max-w-md rounded-3xl border border-slate-200 bg-white p-8 shadow-sm">
        <div className="mb-8">
          <p className="text-sm font-medium text-slate-500">
            PT Prima Berkah Mulia
          </p>

          <h1 data-wms-page-title="" className="mt-2 text-3xl font-bold text-slate-900">
            Buat kata sandi baru
          </h1>

          <p className="mt-2 text-sm leading-6 text-slate-500">
            Masukkan kata sandi baru
            untuk akun Hi.PRIMA WMS.
          </p>
        </div>

        <form data-hp-v6-auth-form=""
          onSubmit={handleReset}
          className="space-y-5"
        >
          <div>
            <label htmlFor="reset-password" className="mb-2 block text-sm font-medium text-slate-700">
              Kata sandi baru
            </label>

            <input
              id="reset-password"
              type="password"
              required
              minLength={8}
              autoComplete="new-password"
              value={password}
              onChange={(event) =>
                setPassword(
                  event.target.value
                )
              }
              placeholder="Minimal 8 karakter"
              className="w-full rounded-xl border border-slate-300 px-4 py-3 outline-none focus:border-slate-900"
            />
          </div>

          <div>
            <label htmlFor="reset-password-confirm" className="mb-2 block text-sm font-medium text-slate-700">
              Konfirmasi kata sandi
            </label>

            <input
              id="reset-password-confirm"
              type="password"
              required
              minLength={8}
              autoComplete="new-password"
              value={
                confirmPassword
              }
              onChange={(event) =>
                setConfirmPassword(
                  event.target.value
                )
              }
              placeholder="Ulangi kata sandi baru"
              className="w-full rounded-xl border border-slate-300 px-4 py-3 outline-none focus:border-slate-900"
            />
          </div>

          {error && (
            <div role="alert" className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
              {error}
            </div>
          )}

          <WmsButton
            type="submit"
            disabled={loading}
            className="w-full"
          >
            {loading
              ? "Menyimpan..."
              : "Simpan kata sandi"}
          </WmsButton>
        </form>
      </div>
    </main>
  );
}
