export function isRequestUuid(value:unknown):value is string {
  return typeof value==="string"&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
}
export function validAdjustmentReference(value:unknown):value is string {
  return typeof value==="string"&&/^ADJ-(WH01|STORE)-\d{6}-\d{3,9}$/.test(value);
}
