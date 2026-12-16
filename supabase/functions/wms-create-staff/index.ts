import { createClient } from "npm:@supabase/supabase-js@2";

const allowedOrigins = new Set(["https://wms.hiprima.id", "http://localhost:3000"]);
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const roles = new Set(["warehouse_staff", "warehouse_manager", "viewer", "operational_manager", "sales_coordinator"]);
const redirectTo = "https://wms.hiprima.id/reset-password/";

Deno.serve(async (req: Request) => {
  const origin = req.headers.get("origin") ?? "";
  const headers = { "Content-Type": "application/json", "Cache-Control": "no-store", "Vary": "Origin", ...(allowedOrigins.has(origin) ? { "Access-Control-Allow-Origin": origin, "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type", "Access-Control-Allow-Methods": "POST, OPTIONS" } : {}) };
  const reply = (status: number, body: Record<string, unknown>) => new Response(JSON.stringify(body), { status, headers });
  if (origin && !allowedOrigins.has(origin)) return reply(403, { message: "Origin tidak diizinkan." });
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers });
  if (req.method !== "POST") return reply(405, { message: "Metode tidak diizinkan." });
  const token = req.headers.get("authorization")?.match(/^Bearer\s+(\S+)$/i)?.[1];
  if (!token) return reply(401, { message: "Silakan login kembali." });
  const url = Deno.env.get("SUPABASE_URL");
  const anon = Deno.env.get("SUPABASE_ANON_KEY");
  const secret = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !anon || !secret) return reply(503, { message: "Backend akun belum siap." });
  const opts = { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } };
  const caller = createClient(url, anon, { ...opts, global: { headers: { Authorization: `Bearer ${token}` } } });
  const admin = createClient(url, secret, opts);
  try {
    const identity = await caller.auth.getUser(token);
    const actor = identity.data.user;
    if (identity.error || !actor) return reply(401, { message: "Sesi tidak valid." });
    const profile = await caller.from("profiles").select("role,is_active").eq("id", actor.id).single();
    if (profile.error || profile.data?.is_active !== true || !["owner", "admin"].includes(profile.data.role)) return reply(403, { message: "Hanya Owner/Admin aktif yang dapat membuat akun staf." });
    const text = await req.text();
    if (text.length > 4096) return reply(413, { message: "Permintaan terlalu besar." });
    let input: Record<string, unknown>;
    try { input = JSON.parse(text); } catch { return reply(400, { message: "Format permintaan tidak valid." }); }
    if (!input || typeof input !== "object" || Array.isArray(input)) return reply(400, { message: "Format permintaan tidak valid." });
    const name = typeof input.full_name === "string" ? input.full_name.trim() : "";
    const email = typeof input.email === "string" ? input.email.trim().toLowerCase() : "";
    const role = typeof input.role === "string" ? input.role : "";
    const ids = input.warehouse_ids;
    if (name.length < 2 || name.length > 100 || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !roles.has(role) || !Array.isArray(ids) || ids.length > 2 || ids.some(x => typeof x !== "string" || !uuid.test(x)) || new Set(ids).size !== ids.length || (["viewer", "sales_coordinator"].includes(role) ? ids.length !== 0 : role === "operational_manager" ? ids.length !== 2 : ids.length < 1)) return reply(400, { message: "Nama, email, role atau gudang tidak valid." });
    const list = await caller.rpc("wms_list_warehouses");
    if (list.error || !Array.isArray(list.data)) return reply(503, { message: "Daftar gudang tidak dapat diverifikasi." });
    if (ids.some(id => !list.data.some((w: {warehouse_id:string; warehouse_key:string; is_active:boolean}) => w.warehouse_id === id && w.is_active && ["UTAMA", "STORE"].includes(w.warehouse_key)))) return reply(400, { message: "Gudang tidak aktif atau tidak valid." });
    const nonce = crypto.randomUUID() + crypto.randomUUID();
    // Unknown high-entropy password. Keep it within Auth's bcrypt-safe limit and never send it to the browser.
    const password = crypto.randomUUID().replaceAll("-", "") + crypto.randomUUID().replaceAll("-", "") + "Aa1!";
    const created = await admin.auth.admin.createUser({ email, password, email_confirm: false, app_metadata: { wms_provision_nonce: nonce }, user_metadata: { full_name: name } });
    const user = created.data.user;
    if (created.error || !user) {
      const authCode = created.error?.code ?? "unknown";
      const authStatus = created.error?.status ?? null;
      console.error("Staff Auth create failed", {
        code: authCode,
        status: authStatus,
      });
      return reply(409, { message: "Akun tidak dapat dibuat. Periksa apakah email sudah terdaftar atau pengaturan Auth belum siap.", auth_code: authCode, auth_status: authStatus });
    }
    // The new account has no usable password and has received no email yet.
    const provision = await admin.rpc("wms_provision_staff_v1", { p_actor: actor.id, p_user: user.id, p_full_name: name, p_role: role, p_warehouses: ids, p_nonce: nonce });
    if (provision.error || provision.data?.created !== true) {
      const removed = await admin.auth.admin.deleteUser(user.id);
      if (removed.error) {
        // Best effort containment if Auth deletion failed. Do not report success.
        await admin.auth.admin.updateUserById(user.id, { ban_duration: "876000h" });
        console.error("Staff provisioning cleanup required", user.id);
      }
      return reply(503, { message: removed.error ? "Provisioning gagal. Hubungi Owner untuk memeriksa akun yang belum selesai; jangan ulangi." : "Pengaturan profil/gudang gagal. Akun baru dibatalkan." });
    }
    // A recovery link is sent only after the atomic profile/warehouse transaction succeeds.
    // Existing reset-password route handles the resulting recovery session.
    try {
      const delivery = await createClient(url, anon, { ...opts, auth: { ...opts.auth, flowType: "implicit" } }).auth.resetPasswordForEmail(email, { redirectTo });
      return reply(200, { created: true, email_sent: !delivery.error, message: delivery.error ? "Akun dan akses gudang berhasil dibuat, tetapi pengiriman email belum berhasil. Minta staf menggunakan Lupa kata sandi setelah layanan email siap." : "Akun dan akses gudang berhasil dibuat. Permintaan email pengaturan kata sandi diterima; minta staf memeriksa inbox dan spam." });
    } catch {
      return reply(200, { created: true, email_sent: false, message: "Akun berhasil dibuat, tetapi email belum dapat dikonfirmasi. Jangan buat ulang; gunakan Lupa kata sandi." });
    }
  } catch {
    return reply(500, { message: "Permintaan belum dapat dikonfirmasi. Periksa daftar pengguna sebelum mencoba lagi." });
  }
});
