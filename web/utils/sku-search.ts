/** SKU/barcode lookup only: ignore whitespace and case; keep punctuation and stored identifiers. */
export const skuSearchKey=(value:unknown)=>String(value??"").replace(/\s+/gu,"").toLowerCase();
export function sameSkuCode(value:unknown,query:unknown){const q=skuSearchKey(query);return q!==""&&skuSearchKey(value)===q;}
export function skuCodeContains(value:unknown,query:unknown){const q=skuSearchKey(query);return q!==""&&skuSearchKey(value).includes(q);}
export function validSkuInput(value:string){return value.trim().length<=80&&skuSearchKey(value)!==""&&!/[\u0000-\u001f\u007f]/u.test(skuSearchKey(value));}

export type CodeRow={sku:string;barcode?:string|null;aliases?:string[]};
export function rowSkuCodes(row:CodeRow){return [row.sku,row.barcode,...(row.aliases??[])];}
export function rowSkuMatches(row:CodeRow,raw:unknown){return rowSkuCodes(row).some(code=>sameSkuCode(code,raw));}
