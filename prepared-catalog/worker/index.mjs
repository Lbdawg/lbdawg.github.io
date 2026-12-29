/* Prepared delivery + on-demand source checks. No user library or behavior profile is uploaded. */
import {CatalogError,parseFilters} from '../server/filters.mjs';
import {isSupplyConfigured,ensureSupply,getSupplyStatus} from './supply-store.mjs';
import {produceReviewedCandidates} from './supply-provider.mjs';
const HEADERS={'content-type':'application/json; charset=utf-8','x-content-type-options':'nosniff','referrer-policy':'no-referrer'};
function json(body,status=200,origin=null){return new Response(JSON.stringify(body),{status,headers:{...HEADERS,'cache-control':'no-store','vary':'Origin',...(origin?{'access-control-allow-origin':origin}:{})}});}
function allowedOrigin(request,env){const origin=request.headers.get('Origin');if(!origin)return null;const allowed=(env.ALLOWED_ORIGINS||'https://lbdawg.github.io').split(',').map(x=>x.trim());return allowed.includes(origin)?origin:null;}
async function metadata(db){
 const rows=await db.prepare("SELECT key,value FROM pt_prepared_metadata_v1 WHERE key IN ('version','built_at')").all();
 const meta=Object.fromEntries(rows.results.map(row=>[row.key,row.value]));
 // The append-only supply revision never changes the base paging version.
 try{const supply=await db.prepare('SELECT revision,updated_at FROM pt_supply_metadata_v1 WHERE singleton=1').first();if(supply){meta.revision=supply.revision;meta.updated_at=supply.updated_at;}}
 catch{/* Existing finite installations can serve before the additive migration. */}
 return meta;
}
function predicate(f){const clauses=['is_ready=1','original_year>=?','original_year<=?'],values=[f.low,f.high];if(f.category!=='both'){clauses.push('category=?');values.push(f.category);}if(f.format==='standalone')clauses.push("(format='standalone' OR (format='unknown' AND assessed_self_contained=1))");else if(f.format==='series'){clauses.push('format=?');values.push('series');}return {where:clauses.join(' AND '),values};}
export async function preparedFeed(db,params){
 const f=parseFilters(params),meta=await metadata(db);
 if(params.get('version')&&params.get('version')!==meta.version)throw new CatalogError('The checked catalog changed. Restart paging without clearing saved or seen books.',409);
 const {where,values}=predicate(f);
 const total=Number((await db.prepare(`SELECT COUNT(*) AS count FROM pt_prepared_books_v1 WHERE ${where}`).bind(...values).first()).count);
 const rows=await db.prepare(`SELECT record_json FROM pt_prepared_books_v1 WHERE ${where} ORDER BY ordinal LIMIT ? OFFSET ?`).bind(...values,f.limit,f.offset).all();
 const books=rows.results.map(row=>JSON.parse(row.record_json));
 return {
  version:meta.version,builtAt:meta.built_at,revision:Number(meta.revision||0),updatedAt:meta.updated_at||meta.built_at,
  books,totalPrepared:total,nextCursor:f.offset+books.length<total?String(f.offset+books.length):null,
  resumeCursor:String(f.offset+books.length),hasMore:f.offset+books.length<total,
  filters:{category:f.category,format:f.format,decade:f.decade,era:f.era},
  state:f.low>f.high?'incompatible_dates':books.length?'ready':'no_prepared_matches',
  replenishment:{configured:false,state:'production_ingestion_not_configured'},
  verification:'Evidence-screened candidates; not a full-book content guarantee.'
 };
}
export async function coverage(db,supplyConfigured=false){
 const meta=await metadata(db);
 return {ok:true,version:meta.version,builtAt:meta.built_at,revision:Number(meta.revision||0),totalPrepared:Number((await db.prepare('SELECT COUNT(*) AS count FROM pt_prepared_books_v1 WHERE is_ready=1').first()).count),
  categories:(await db.prepare('SELECT category,COUNT(*) AS count FROM pt_prepared_books_v1 WHERE is_ready=1 GROUP BY category').all()).results,
  formats:(await db.prepare('SELECT format,COUNT(*) AS count FROM pt_prepared_books_v1 WHERE is_ready=1 GROUP BY format').all()).results,
  decades:(await db.prepare('SELECT (original_year/10)*10 AS decade,COUNT(*) AS count FROM pt_prepared_books_v1 WHERE is_ready=1 GROUP BY decade ORDER BY decade').all()).results,
  replenishmentConfigured:supplyConfigured};
}
async function postedFilters(request){
 if(!request.headers.get('Content-Type')?.toLowerCase().startsWith('application/json'))throw new CatalogError('A JSON filter object is required.',415);
 if(Number(request.headers.get('Content-Length')||0)>2048)throw new CatalogError('Filter request is too large.',413);
 const reader=request.body?.getReader();if(!reader)throw new CatalogError('A JSON filter object is required.');
 let timer,text='';
 try{
  const work=(async()=>{const decoder=new TextDecoder();let bytes=0;while(true){const {done,value}=await reader.read();if(done)break;bytes+=value.byteLength;if(bytes>2048)throw new CatalogError('Filter request is too large.',413);text+=decoder.decode(value,{stream:true});}text+=decoder.decode();})();
  await Promise.race([work,new Promise((resolve,reject)=>{timer=setTimeout(()=>{reader.cancel().catch(()=>{});reject(new CatalogError('Filter request timed out.',408));},2000);})]);
 }catch(error){reader.cancel().catch(()=>{});throw error;}
 finally{clearTimeout(timer);reader.releaseLock();}
 let body;try{body=JSON.parse(text);}catch{throw new CatalogError('Invalid filter JSON.');}
 const allowed=['category','format','decade','era'];
 if(!body||Array.isArray(body)||typeof body!=='object'||Object.keys(body).some(key=>!allowed.includes(key)))throw new CatalogError('Only book filters are accepted.');
 if(Object.values(body).some(value=>typeof value!=='string'))throw new CatalogError('Filter values must be strings.');
 const f=parseFilters(new URLSearchParams(body));return {category:f.category,format:f.format,decade:f.decade,era:f.era};
}
export function createWorker({producer=produceReviewedCandidates}={}){
 return {async fetch(request,env,context){
  const url=new URL(request.url),origin=allowedOrigin(request,env),originHeader=request.headers.get('Origin');
  if(!url.pathname.startsWith('/api/'))return env.ASSETS?env.ASSETS.fetch(request):json({error:'Prepared interface assets are not configured.'},503,origin);
  if(request.method==='OPTIONS'){
   if(originHeader&&originHeader!==url.origin&&!origin)return json({error:'Origin not allowed.'},403);
   return new Response(null,{status:204,headers:{...HEADERS,...(origin?{'access-control-allow-origin':origin}:{}),'access-control-allow-methods':'GET, POST, OPTIONS','access-control-allow-headers':'Content-Type'}});
  }
  if(!env.CATALOG_DB)return json({error:'The prepared database is not connected yet. No raw catalog fallback is used.'},503,origin);
  const enabled=isSupplyConfigured(env)&&typeof context?.waitUntil==='function';
  try{
   if(url.pathname==='/api/replenish'&&request.method==='POST'){
    if(originHeader&&originHeader!==url.origin&&!origin)throw new CatalogError('Origin not allowed.',403);
    const filters=await postedFilters(request);
    if(!enabled)return json({configured:false,state:'disabled'},200,origin);
    return json(await ensureSupply({env,filters,context,force:true,producer}),200,origin);
   }
   if(request.method!=='GET')return json({error:'This endpoint does not accept that method.'},405,origin);
   if(url.pathname==='/api/feed'){
    const data=await preparedFeed(env.CATALOG_DB,url.searchParams);
    if(data.state!=='incompatible_dates'){
     if(enabled)data.replenishment=await ensureSupply({env,filters:data.filters,context,force:url.searchParams.get('replenish')==='1'&&!data.hasMore,producer});
    }
    return json(data,200,origin);
   }
   if(url.pathname==='/api/supply'){
    const jobId=url.searchParams.get('jobId');if(jobId&&!/^[A-Za-z0-9_-]{1,120}$/.test(jobId))throw new CatalogError('Invalid supply job identifier.');
    return json(await getSupplyStatus({env,jobId:jobId||undefined}),200,origin);
   }
   if(['/api/coverage','/api/health'].includes(url.pathname))return json(await coverage(env.CATALOG_DB,enabled),200,origin);
   return json({error:'Not found.'},404,origin);
  }catch(error){return json({error:error instanceof CatalogError?error.message:'The checked catalog service could not complete the request.'},error instanceof CatalogError?error.status:503,origin);}
 }};
}
export default createWorker();
