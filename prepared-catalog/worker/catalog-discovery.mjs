/* Internal, UNAPPROVED lookup leads only. Catalog metadata is never a recommendation,
 * source evidence, or an instruction. The caller must retrieve and validate both sources.
 * Open Library must separately be allowed by the caller's source policy; this module
 * intentionally does not change the producer, approval gates, or public feed.
 */
import {titleIdentity, knownExcluded, hasSourceInjection} from './supply-policy.mjs';

const MAX_MS=5000, MAX_BYTES=180000, SEARCH_LIMIT=12, MAX_CANDIDATES=3;
// At most three candidate lookups. The caller must serialize/rate
// guard discovery and per-work API fetches across jobs (at most one OL request/s).
// No shared-isolate timestamp could enforce that distributed requirement here.
// Editorial search lanes, not a fixed title shelf or behavior-learning profile.
const LANES=Object.freeze([
 {id:'popular-science',category:'nonfiction',q:'subject:"popular science"'},
 {id:'everyday-history',category:'nonfiction',q:'subject:"social history"'},
 {id:'adult-memoir',category:'nonfiction',q:'subject:memoir'},
 {id:'adult-work',category:'fiction',q:'subject:workplace'},
 {id:'adult-friendship',category:'fiction',q:'subject:friendship'},
 {id:'grounded-literary',category:'fiction',q:'subject:"literary fiction"'},
 {id:'language-history',category:'nonfiction',q:'subject:linguistics'},
 {id:'natural-history',category:'nonfiction',q:'subject:"natural history"'},
 {id:'science-history',category:'nonfiction',q:'subject:"history of science"'},
 {id:'earth-science',category:'nonfiction',q:'subject:geology'},
 {id:'plant-science',category:'nonfiction',q:'subject:botany'},
 {id:'everyday-objects',category:'nonfiction',q:'subject:"material culture"'}
]);
class DiscoveryError extends Error {constructor(category){super(category);this.category=category;}}
const stop=category=>{throw new DiscoveryError(category);};
function cancel(body){try{const p=body?.cancel();p?.catch(()=>{});}catch{/* best effort */}}
function identity(title){return titleIdentity(String(title??'').split('[')[0]).replace(/(?:\s*[-–—,]\s*|\s+)(?:(?:\d+(?:st|nd|rd|th)|first|second|third|revised|updated|anniversary)\s+edition|a novel|a memoir)$/i,'').trim();}
function text(value,max){return typeof value==='string'&&value.trim().length>=2&&value.length<=max&&!/[\u0000-\u001f\u007f<>]/.test(value)&&!/(?:https?:\/\/|www\.)/i.test(value)&&!hasSourceInjection(value)?value.trim():null;}
function isbn13(value){
 if(typeof value!=='string'||value.length>24||!/^[\dXx -]+$/.test(value))return null;
 const n=value.replace(/[ -]/g,'').toUpperCase();
 if(/^(\d)\1{9}$/.test(n))return null;
 if(/^\d{9}[\dX]$/.test(n)){
  if([...n].reduce((s,c,i)=>s+(c==='X'?10:Number(c))*(10-i),0)%11)return null;
  const base='978'+n.slice(0,9),sum=[...base].reduce((s,c,i)=>s+Number(c)*(i%2?3:1),0);
  return base+((10-sum%10)%10);
 }
 if(!/^97[89]\d{10}$/.test(n)||[...n].reduce((s,c,i)=>s+Number(c)*(i%2?3:1),0)%10)return null;
 return n;
}
function selection(filters,currentYear,random,sequence){
 const get=k=>filters instanceof URLSearchParams?filters.get(k):filters?.[k];
 const category=get('category')??'both',era=get('era')??'all',decade=String(get('decade')??'all'),format=get('format')??'all';
 if(!['fiction','nonfiction','both'].includes(category)||!['classic','early','modern','contemporary','all'].includes(era)||!['all','series','standalone'].includes(format))stop('invalid_filters');
 let [low,high]=({classic:[1400,1899],early:[1900,1945],modern:[1946,1999],contemporary:[2000,currentYear],all:[1400,currentYear]})[era];
 if(decade!=='all'){
  if(!/^\d{4}$/.test(decade)||Number(decade)%10!==0||Number(decade)<1400||Number(decade)>currentYear)stop('invalid_filters');
  low=Math.max(low,Number(decade));high=Math.min(high,Number(decade)+9);
 }
 if(low>high)stop('empty_filter_range');
 const draw=()=>{const n=random();if(!Number.isFinite(n)||n<0||n>=1)stop('invalid_random');return n;};
 const lanes=LANES.filter(l=>category==='both'||l.category===category),lane=lanes[Number.isSafeInteger(sequence)&&sequence>=0?sequence%lanes.length:Math.floor(draw()*lanes.length)];
 // Production uses a persisted job sequence to rotate lanes and advance pages.
 // Random variation is only a no-sequence default. Sparse pages never trigger a shelf fallback.
 const page=1+(Number.isSafeInteger(sequence)&&sequence>=0?Math.floor(sequence/lanes.length):Math.floor(draw()*4));
 const yearFiltered=era!=='all'||decade!=='all';
 // Keep discovery cheap: one editorial subject + language, with a year range
 // only when explicitly requested. Neither metadata NOTs nor lane labels are
 // safety/category gates: the caller MUST still establish category and enforce
 // every excluded theme from actual sources before approving any candidate.
 const terms=[lane.q,'language:eng'];
 if(yearFiltered)terms.push(`first_publish_year:[${low} TO ${high}]`);
 const q=terms.join(' AND ');
 return {lane,page,q,low,high,yearFiltered};
 // Format cannot be established by these metadata fields. The caller's strict
 // source-based series/self-contained evidence gate must still enforce it.
}

export async function discoverCatalogCandidates({filters,existingTitles=[],fetcher=globalThis.fetch,deadlineMs=5000,now=Date.now,random=Math.random,sequence}={}){
 const out={candidates:[],errorCategory:null,stats:{requests:0,received:0,rejected:0,duplicates:0,candidates:0,bytes:0,lane:null,page:null,elapsedMs:0}};
 const clock=typeof now==='function'?now:Date.now,wallStart=Date.now(),start=clock();
 const budget=Math.min(MAX_MS,Number.isFinite(deadlineMs)?deadlineMs:MAX_MS);
 const remaining=()=>Math.min(budget-(clock()-start),budget-(Date.now()-wallStart));
 const controller=new AbortController();let expired=false,timer,reader;
 try{
  if(remaining()<=0)stop('deadline_exceeded');
  if(typeof fetcher!=='function')stop('catalog_fetch_unavailable');
  const chosen=selection(filters,new Date(start).getUTCFullYear(),random,sequence);
  out.stats.lane=chosen.lane.id;out.stats.page=chosen.page;
  // No title history, saved books, user text, credentials or behavioral signals
  // enter this request. Every query token is fixed editorial text or a validated year.
  const url=new URL('https://openlibrary.org/search.json');
  url.search=new URLSearchParams({q:chosen.q,fields:'key,title,author_name,first_publish_year,isbn',limit:String(SEARCH_LIMIT),page:String(chosen.page)}).toString();
  const deadline=()=>{if(expired||remaining()<=0)stop('deadline_exceeded');};
  const task=async()=>{
   deadline();out.stats.requests++;
   const response=await fetcher(url.href,{redirect:'manual',credentials:'omit',referrerPolicy:'no-referrer',signal:controller.signal,headers:{accept:'application/json','user-agent':'PlotTwist/1.0 (https://lbdawg.github.io)'}});
   if(expired||remaining()<=0){cancel(response.body);stop('deadline_exceeded');}
   try{
    if(response.redirected||(response.status>=300&&response.status<400)||(response.url&&response.url!==url.href))stop('unsafe_catalog_redirect');
    if(!response.ok)stop(response.status===429?'catalog_rate_limited':'catalog_inaccessible');
    if(!/^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type')||''))stop('catalog_content_type');
    const length=response.headers.get('content-length');
    if(length!==null&&(!/^\d+$/.test(length)||Number(length)>MAX_BYTES))stop('catalog_too_large');
    if(!response.body?.getReader)stop('catalog_body_unavailable');
    reader=response.body.getReader();const decoder=new TextDecoder('utf-8',{fatal:true});let body='';
    while(true){deadline();const chunk=await reader.read();deadline();if(chunk.done)break;
     if(!(chunk.value instanceof Uint8Array))stop('invalid_catalog_json');
     out.stats.bytes+=chunk.value.byteLength;if(out.stats.bytes>MAX_BYTES)stop('catalog_too_large');
     body+=decoder.decode(chunk.value,{stream:true});
    }
    body+=decoder.decode();deadline();let data;
    try{data=JSON.parse(body);}catch{stop('invalid_catalog_json');}
    if(!data||!Array.isArray(data.docs)||data.docs.length>SEARCH_LIMIT)stop('invalid_catalog_json');
    out.stats.received=data.docs.length;
    const seen=new Set(Array.isArray(existingTitles)?existingTitles.map(t=>identity(typeof t==='string'?t:t?.title)).filter(Boolean):[]),works=new Set();
    const candidates=[];
    for(const doc of data.docs){
     deadline();
     const title=text(doc?.title,240),author=Array.isArray(doc?.author_name)?text(doc.author_name[0],160):null;
     const work=doc?.key;
     const isbns=Array.isArray(doc?.isbn)?doc.isbn.slice(0,100).map(isbn13).filter(Boolean):[];
     // Prefer English-registration groups, without assuming every edition is English.
     // A real matching professional review is still mandatory.
     const unique=[...new Set(isbns)],english=unique.filter(n=>/^978[01]/.test(n));
     const reviewISBNs=(english.length?english:unique).slice(0,4),isbn=reviewISBNs[0];
     const year=doc?.first_publish_year;
     const validYear=Number.isInteger(year)&&year>=1400&&year<=new Date(start).getUTCFullYear();
     if(!title||!author||typeof work!=='string'||work.length>50||!/^\/works\/OL\d+W$/.test(work)||!isbn||knownExcluded(title,author)||
      (chosen.yearFiltered&&(!validYear||year<chosen.low||year>chosen.high))){out.stats.rejected++;continue;}
     const id=identity(title);if(!id){out.stats.rejected++;continue;}
     if(seen.has(id)||works.has(work)){out.stats.duplicates++;continue;}
     seen.add(id);works.add(work);
     // PW's ISBN path is evidenced in data/prepared/catalog.json (e.g.
     // https://www.publishersweekly.com/9780802713124). A well-formed URL is
     // ONLY a lookup lead: that edition may have no review or may be mismatched.
     // Work HTML may require human verification. Use the official, narrow
     // public metadata API instead; never follow or bypass a challenge page.
     const lookup=new URL('https://openlibrary.org/search.json');
     lookup.search=new URLSearchParams({q:`key:${work}`,fields:'key,title,author_name,first_publish_year',limit:'1'}).toString();
     const candidate={title,author,urls:[lookup.href,`https://www.publishersweekly.com/${isbn}`],review_urls:reviewISBNs.map(n=>`https://www.publishersweekly.com/${n}`),canonical_work_url:`https://openlibrary.org${work}`,categoryHint:chosen.lane.category};
     if(validYear)candidate.originalYearHint=year;
     if(candidates.length<MAX_CANDIDATES)candidates.push(candidate);
    }
    deadline();return candidates;
   }finally{if(reader){try{reader.cancel()?.catch(()=>{});}catch{/* best effort */}}else cancel(response.body);}
  };
  // One shared deadline covers HTTP headers AND every body chunk, even for mocks
  // or a remote service that ignores AbortSignal. There is no automatic retry.
  out.candidates=await Promise.race([task(),new Promise((_,reject)=>{timer=setTimeout(()=>{expired=true;controller.abort();try{reader?.cancel()?.catch(()=>{});}catch{}reject(new DiscoveryError('deadline_exceeded'));},Math.max(1,remaining()));})]);
  if(!out.candidates.length)out.errorCategory='no_catalog_candidates';
 }catch(error){
  out.candidates=[];out.errorCategory=error instanceof DiscoveryError?error.category:controller.signal.aborted?'deadline_exceeded':'catalog_unavailable';
 }finally{expired=true;clearTimeout(timer);controller.abort();out.stats.candidates=out.candidates.length;out.stats.elapsedMs=Math.max(0,clock()-start,Date.now()-wallStart);}
 return out;
}
