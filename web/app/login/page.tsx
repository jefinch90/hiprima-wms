"use client";

import Link from "next/link";
import { FormEvent, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { Eye, EyeOff, LockKeyhole, Mail, Target, Zap, ShieldCheck } from "lucide-react";
import "./login-split.css";
import { createClient } from "@/utils/supabase/client";

export default function LoginPage() {
  const router = useRouter();
  const supabase = useMemo(() => createClient(), []);

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [showPassword, setShowPassword] = useState(false);

  async function handleLogin(
    e: FormEvent<HTMLFormElement>
  ) {
    e.preventDefault();

    if (loading) return;
    setLoading(true);
    setError("");
    try {
      const { error } = await supabase.auth.signInWithPassword({
        email: email.trim(), password,
      });
      if (error) {
        setError("Email atau kata sandi salah, atau akses belum tersedia.");
        setLoading(false);
        return;
      }
      router.push("/");
      router.refresh();
    } catch {
      setError("Koneksi belum berhasil. Silakan coba kembali.");
      setLoading(false);
    }
  }

  return (
    <main id="hp-login" data-wms-module="auth" data-hp-login-split="">
      <aside className="hp-login-brand" aria-label="Hi.PRIMA WMS">
        <div className="hp-login-message">
          <span className="hp-login-kicker">HI.PRIMA · WAREHOUSE MANAGEMENT</span>
          <p className="hp-login-tagline">Smart Inventory.<br/><span>Stronger Operations.</span></p>
          <div className="hp-login-values" aria-label="Nilai sistem">
            <span><Target aria-hidden="true" size={19}/>Accuracy</span>
            <span><Zap aria-hidden="true" size={19}/>Efficiency</span>
            <span><ShieldCheck aria-hidden="true" size={19}/>Reliability</span>
          </div>
        </div>
        <p className="hp-login-company">PT Prima Berkah Mulia</p>
      </aside>
      <section className="hp-login-form-area" aria-labelledby="login-title">
        <div className="hp-login-card">
          <div className="hp-login-intro">
            <div className="hp-login-wordmark" aria-label="Hi.PRIMA">Hi.<strong>PRIMA</strong><small>WMS</small></div>
            <h1 id="login-title">Welcome back!</h1>
            <p>Masuk ke akun Hi.PRIMA WMS</p>
          </div>
          <form onSubmit={handleLogin} aria-busy={loading} className="hp-login-form">
            <div className="hp-login-field">
              <label htmlFor="login-email">Email</label>
              <div className="hp-login-input-wrap">
                <Mail aria-hidden="true" size={19}/>
                <input id="login-email" type="email" required autoComplete="email" disabled={loading}
                  value={email} onChange={(e)=>setEmail(e.target.value)}
                  placeholder="Alamat email" />
              </div>
            </div>
            <div className="hp-login-field">
              <label htmlFor="login-password">Kata sandi</label>
              <div className="hp-login-input-wrap hp-login-password">
                <LockKeyhole aria-hidden="true" size={19}/>
                <input id="login-password" type={showPassword?"text":"password"} required
                  disabled={loading} autoComplete="current-password" value={password}
                  onChange={(e)=>setPassword(e.target.value)} placeholder="Masukkan kata sandi"/>
                <button type="button" aria-controls="login-password" aria-pressed={showPassword}
                  aria-label={showPassword?"Sembunyikan kata sandi":"Tampilkan kata sandi"}
                  onClick={()=>setShowPassword(value=>!value)} disabled={loading}>
                  {showPassword?<EyeOff aria-hidden="true" size={20}/>:<Eye aria-hidden="true" size={20}/>}
                </button>
              </div>
            </div>
            {error&&<div role="alert" className="hp-login-error">{error}</div>}
            <button type="submit" className="hp-login-submit" disabled={loading}>
              {loading?<span role="status" className="hp-login-loading">Memproses...</span>:"Masuk"}
            </button>
          </form>
          <p className="hp-login-help"><Link href="/forgot-password">Lupa kata sandi?</Link></p>
          <div className="hp-login-scope"><span aria-hidden="true"/> Akses internal · Gudang Utama &amp; Offline Store</div>
        </div>
      </section>
    </main>
  );
}
