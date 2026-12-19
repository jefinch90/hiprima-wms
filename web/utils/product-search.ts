import type {createClient} from "@/utils/supabase/client";
type DB=ReturnType<typeof createClient>;
/** Server ranks the whole authorized master before the picker limit. */
export async function findRankedVariants(db:DB,q:string,limit:number,activeOnly:boolean){
 let request=db.rpc("wms_product_search_v1",{p_search:q.trim()}).select("variant_id,sku,color,size,relevance").not("variant_id","is",null);
 if(activeOnly)request=request.eq("is_active",true);
 const {data,error}=await request.order("relevance").order("sku").limit(limit);
 if(error||!Array.isArray(data))return {data:[],error:error??{message:"Respons pencarian tidak valid."}};
 return {data:data.map((v:{variant_id:string;sku:string;color:string|null;size:string|null})=>({id:v.variant_id,sku:v.sku,color:v.color,size:v.size})),error:null};
}
