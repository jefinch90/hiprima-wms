"use client";

import Link from "next/link";
import { FormEvent, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { WmsButton } from "@/components/wms/DesignSystem";
import { createClient } from "@/utils/supabase/client";

export default function LoginPage() {
  const router = useRouter();
  const supabase = useMemo(() => createClient(), []);

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  async function handleLogin(
    e: FormEvent<HTMLFormElement>
  ) {
    e.preventDefault();

    setLoading(true);
    setError("");

    const { error } =
      await supabase.auth.signInWithPassword({
        email: email.trim(),
        password,
      });

    if (error) {
      setError("Email atau password salah.");
      setLoading(false);
      return;
    }

    router.push("/");
    router.refresh();
  }

  const inputClass =
    "w-full rounded-xl border border-slate-300 bg-white px-4 py-3 text-slate-900 caret-slate-900 outline-none placeholder:text-slate-400 focus:border-slate-900";

  const inputStyle = {
    WebkitTextFillColor: "#0f172a",
    caretColor: "#0f172a",
  };

  return (
    <main data-wms-module="auth" data-hp-v4-login="" className="flex min-h-screen items-center justify-center bg-slate-50 p-6">
      <div data-hp-v4-login-panel="" className="w-full max-w-md rounded-3xl border border-slate-200 bg-white p-8 shadow-sm">
        <div className="mb-8">
          <p className="text-sm font-medium text-slate-500">
            PT Prima Berkah Mulia
          </p>

          <h1 data-wms-page-title="" className="mt-2 text-3xl font-bold text-slate-900">
            Hi.PRIMA WMS
          </h1>

          <p className="mt-2 text-sm text-slate-500">
            Masuk ke sistem manajemen gudang
          </p>
        </div>

        <form data-hp-v4-login-form=""
          onSubmit={handleLogin}
          className="space-y-5"
        >
          <div>
            <label htmlFor="login-email" className="mb-2 block text-sm font-medium text-slate-700">
              Email
            </label>

            <input
              id="login-email"
              type="email"
              required
              autoComplete="email"
              value={email}
              onChange={(e) =>
                setEmail(e.target.value)
              }
              className={inputClass}
              style={inputStyle}
              placeholder="email@company.com"
            />
          </div>

          <div>
            <div className="mb-2 flex items-center justify-between gap-4">
              <label htmlFor="login-password" className="block text-sm font-medium text-slate-700">
                Kata sandi
              </label>

              <Link
                href="/forgot-password"
                className="text-sm font-medium text-slate-600 hover:text-slate-900"
              >
                Lupa kata sandi?
              </Link>
            </div>

            <input
              id="login-password"
              type="password"
              required
              autoComplete="current-password"
              value={password}
              onChange={(e) =>
                setPassword(e.target.value)
              }
              className={inputClass}
              style={inputStyle}
              placeholder="••••••••"
            />
          </div>

          {error && (
            <div role="alert" className="rounded-xl bg-red-50 px-4 py-3 text-sm text-red-700">
              {error}
            </div>
          )}

          <WmsButton
            type="submit"
            disabled={loading}
            className="w-full"
          >
            {loading
              ? "Memproses..."
              : "Masuk"}
          </WmsButton>
        </form>
      </div>
    </main>
  );
}
