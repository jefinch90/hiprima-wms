import FinanceWorkspace,{type FinanceView} from "../FinanceWorkspace";
export const dynamicParams=false;
export function generateStaticParams(){return ["transactions","sales","stock","movements","products","access"].map(view=>({view}));}
export default async function Page({params}:{params:Promise<{view:string}>}){return <FinanceWorkspace view={(await params).view as FinanceView}/>}
