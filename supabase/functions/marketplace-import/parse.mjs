const MAX_ROWS=25000;
const MAX_LEN=500;
const iso=(s)=>{const m=String(s).trim().match(/^(\d\d)\/(\d\d)\/(\d{4})$/);if(!m)throw Error('Tanggal tidak valid');const t=m[3]+'-'+m[2]+'-'+m[1];if(!Number.isFinite(Date.parse(t))||new Date(t).toISOString().slice(0,10)!==t)throw Error('Tanggal kalender tidak valid');return t};
function csv(text) {
 if(text.length>5*1024*1024)throw Error('File melebihi 5 MB');
 const out=[];let row=[],v='',q=false,after=false;
 for(let i=0;i<text.length;i++){const c=text[i];if(q){if(c==='"'){if(text[i+1]==='"'){v+='"';i++}else{q=false;after=true}}else v+=c}
 else if(c==='"'&&!v.length&&!after){q=true}
 else if(c===','){row.push(v);v='';after=false}
 else if(c==='\r'||c==='\n'){if(c==='\r'&&text[i+1]==='\n')i++;row.push(v);out.push(row);row=[];v='';after=false}
 else {if(after||c==='"')throw Error('Struktur CSV rusak; minta file asli');v+=c}
 if(v.length>20000||row.length>150||out.length>MAX_ROWS+10)throw Error('Batas file terlampaui')}
 if(q)throw Error('CSV terpotong');if(v||row.length){row.push(v);out.push(row)}
 return out;
}
const money=(s)=>{let t=String(s??'').trim();if(/^\d{1,3}(,\d{3})+(\.\d{1,2})?$/.test(t))t=t.replace(/,/g,'');if(!/^\d+(\.\d{1,2})?$/.test(t))throw Error('Nominal kosong atau tidak valid');const n=Number(t);if(!Number.isFinite(n)||n>1e12)throw Error('Nominal di luar batas');return n};
const count=s=>{const n=money(s);if(!Number.isSafeInteger(n))throw Error('Jumlah harus bilangan bulat');return n};
const req=['Urutan','Nama Iklan','Status','Jenis Iklan','Kode Produk','Mode Bidding','Dilihat','Jumlah Klik','Konversi','Konversi Langsung','Produk Terjual','Terjual Langsung','Omzet Penjualan','Penjualan Langsung (GMV Langsung)','Biaya'];
export function parseAds(text){
 const all=csv(text.replace(/^\uFEFF/,''));if(all[0]?.[0]!=='Semua Laporan Iklan CPC - Shopee Indonesia')throw Error('Bukan Data Keseluruhan Iklan Shopee asli');
 const meta=new Map();for(let i=1;i<6;i++){const cells=all[i];if(cells?.length!==2||meta.has(cells[0]))throw Error('Metadata ekspor tidak valid');meta.set(cells[0],cells[1].trim())}
 const username=meta.get('Username'),shopId=meta.get('ID Toko');if(username!=='hi.prima'||shopId!=='418930528'||meta.get('Nama Toko')!=='hi.prima')throw Error('Toko belum terdaftar untuk impor otomatis');
 const period=meta.get('Periode')?.split(' - ');if(period?.length!==2)throw Error('Periode tidak ditemukan');const from=iso(period[0]),to=iso(period[1]);const days=(Date.parse(to)-Date.parse(from))/86400000+1;if(days<1||days>31)throw Error('Periode maksimal 31 hari');
 const gm=meta.get('Waktu Laporan Dibuat')?.match(/^(\d\d\/\d\d\/\d{4}) (\d\d):(\d\d)(?::(\d\d))?$/);if(!gm||Number(gm[2])>23||Number(gm[3])>59||Number(gm[4]??0)>59)throw Error('Waktu ekspor tidak valid');const generated=iso(gm[1])+'T'+gm[2]+':'+gm[3]+':'+(gm[4]??'00')+'+07:00';
 if(iso(gm[1])<=to)throw Error('Impor hanya periode yang sudah tutup (H-1)');
 const idx=all.findIndex((r,i)=>i>=6&&r[0]==='Urutan');if(idx<0||idx>8)throw Error('Header laporan tidak ditemukan');
 const header=all[idx];if(new Set(header).size!==header.length||req.some(k=>!header.includes(k)))throw Error('Kolom wajib kurang/duplikat');
 const dayType=days===1?'daily':days===7?'weekly':from.endsWith('-01')&&from.slice(0,7)===to.slice(0,7)?'monthly':'custom';
 const rows=[],errors=[],seen=new Map(),conflicted=new Set();let actual=0,exactDup=0;
 for(let i=idx+1;i<all.length;i++){const a=all[i];if(a.every(c=>!c.trim()))continue;actual++;try{
  if(a.length!==header.length)throw Error('Kolom baris tidak lengkap');const g=k=>a[header.indexOf(k)]?.trim();
  const n=count(g('Urutan')),name=g('Nama Iklan'),status=g('Status'),kind0=g('Jenis Iklan'),pid=g('Kode Produk'),mode=g('Mode Bidding');
  if(!n||!name||name.length>MAX_LEN||!status||status.length>100)throw Error('Identitas campaign tidak valid');
  const kind=mode==='Iklan Produk Otomatis'&&name==='Iklan Produk Otomatis'?'auto_total':kind0==='Iklan Produk'?'individual':kind0==='Iklan Produk Grup'||mode.toLowerCase().includes('grup')?'group':null;
  if(!kind)throw Error('Jenis kampanye tidak dikenali');
  if(kind==='individual'&&!/^\d{4,30}$/.test(pid))throw Error('ID produk tidak valid');
  const row={n,name,kind,product_id:/^\d{4,30}$/.test(pid)?pid:null,status,spend:money(g('Biaya')),gmv:money(g('Omzet Penjualan')),direct_gmv:money(g('Penjualan Langsung (GMV Langsung)')),impressions:count(g('Dilihat')),clicks:count(g('Jumlah Klik')),conv:count(g('Konversi')),direct_conv:count(g('Konversi Langsung')),units:count(g('Produk Terjual')),direct_units:count(g('Terjual Langsung'))};
  if(row.direct_gmv>row.gmv||row.direct_conv>row.conv||row.direct_units>row.units||row.clicks>row.impressions)throw Error('Metrik langsung/klik melebihi total');
  const key=JSON.stringify([row.kind,row.product_id,row.name]);const comparable=JSON.stringify({...row,n:0});
  if(conflicted.has(key)){errors.push({line:i+1,reason:'Identitas kampanye konflik'});continue}
  if(seen.has(key)){const prior=seen.get(key);if(prior.comparable===comparable){exactDup++;continue}conflicted.add(key);rows.splice(rows.indexOf(prior.row),1);errors.push({line:prior.line,reason:'Identitas kampanye konflik'},{line:i+1,reason:'Identitas kampanye konflik'});continue}
  seen.set(key,{row,comparable,line:i+1});rows.push(row);
 }catch(e){errors.push({line:i+1,reason:e.message})}}
 if(!actual)throw Error('File tidak berisi baris kampanye');
 return {platform:'shopee',account:'shopee - hi.prima',shopId,report:'ads',periodType:dayType,from,to,generated,actual,exactDup,rows,errors,complete:errors.length===0,summary:rows.reduce((a,r)=>({spend:a.spend+r.spend,gmv:a.gmv+r.gmv,direct:a.direct+r.direct_gmv}),{spend:0,gmv:0,direct:0})}
}
