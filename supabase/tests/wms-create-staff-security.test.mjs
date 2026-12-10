import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const functionPath = new URL("../functions/wms-create-staff/index.ts", import.meta.url);
const sqlPath = new URL("../migrations/20261210_wms_staff_provision_v1.sql", import.meta.url);

const [edge, sql] = await Promise.all([
  readFile(functionPath, "utf8"),
  readFile(sqlPath, "utf8"),
]);

assert.match(edge, /caller\.auth\.getUser\(token\)/, "JWT validation must use getUser");
assert.match(edge, /!token/, "Anonymous requests must be denied");
assert.match(edge, /profile\.data\?\.is_active !== true/, "Inactive profiles must be denied");
assert.match(edge, /\["owner", "admin"\]/, "Only owner/admin profiles may provision");
assert.match(edge, /new Set\(ids\)\.size !== ids\.length/, "Duplicate warehouse assignments must be rejected");
assert.match(edge, /SUPABASE_SERVICE_ROLE_KEY/, "Service role must be read server-side");
assert.doesNotMatch(edge, /reply\([^)]*secret/i, "Service role must not be returned by the handler");
assert.match(edge, /req\.method !== "POST"/, "Unsupported methods must be denied");
assert.match(edge, /allowedOrigins/, "CORS origin allowlist must exist");
assert.match(edge, /admin\.auth\.admin\.deleteUser\(user\.id\)/, "Partial provisioning must clean up the newly created Auth user");
assert.match(edge, /admin\.rpc\("wms_provision_staff_v1"/, "Provisioning must execute through the audited RPC");

assert.match(sql, /SECURITY DEFINER/, "RPC must execute with controlled database privileges");
assert.match(sql, /SET search_path = ''/, "RPC must have an empty search_path");
assert.match(sql, /p_role NOT IN \('warehouse_staff','warehouse_manager','viewer'\)/, "Owner/admin privilege escalation must be denied");
assert.match(sql, /role::text IN \('owner','admin'\)/, "Privileged target profiles must be protected");
assert.match(sql, /FROM auth\.users WHERE id=p_user FOR UPDATE/, "The target Auth user must be locked");
assert.match(sql, /FROM public\.profiles WHERE id=p_user FOR UPDATE/, "The target profile must be locked");
assert.match(sql, /REVOKE ALL ON FUNCTION[\s\S]*FROM PUBLIC,anon,authenticated,service_role/, "RPC execute privileges must be reset");
assert.match(sql, /GRANT EXECUTE[\s\S]*TO service_role/, "Only service_role may execute the RPC");
assert.match(sql, /REVOKE ALL ON public\.wms_staff_provision_audit_v1 FROM PUBLIC, anon, authenticated, service_role/, "Audit table must deny browser and public roles");
assert.match(sql, /ALTER TABLE public\.wms_staff_provision_audit_v1 ENABLE ROW LEVEL SECURITY/, "Audit table RLS must be enabled");
assert.match(sql, /p_actor=p_user/, "An actor must not provision itself");

console.log("PASS - staff Edge and SQL static security assertions");
