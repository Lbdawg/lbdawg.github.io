/* EXPERIMENT ONLY: direct catalog metadata + an injected LOCAL semantic assessor.
 * Not wired to the app. This is NOT PreparedFeed's source-reviewed contract, an
 * original synopsis, full-book verification, or a rights clearance. No hosted AI
 * calls, saved/seen history uploads, background refill loop, or permanent store.
 * API access, description reuse rights and the caller's local assessor remain
 * separate rollout prerequisites. A mock yielding records proves no live yield.
 */
import {knownExcluded} from '../worker/supply-policy.mjs';

const ORIGIN='https://openlibrary.org';
const INTERVAL_MS=1250, PAGE_SIZE=12, DETAIL_LIMIT=6, QUEUE_LIMIT=12;
const MAX_BYTES=180000, CONTEXT_CHARS=24000, DESCRIPTION_CHARS=18000;
const CACHE_ENTRIES=48, CACHE_BYTES=2_000_000, CACHE_TTL_MS=5*60_000;
const WORK=/^\/works\/OL[1-9]\d{0,11}W$/;
const AUTHOR=/^\/authors\/OL[1-9]\d{0,11}A$/;
const SEARCH_FIELDS='key,title,subtitle,author_name,author_key,first_publish_year,subject';
// Alternatives, never an AND checklist. Neither lane nor query is an approval.
export const CATALOG_LANES=Object.freeze([
 {id:'adult-work',category:'fiction',q:'subject:workplace'},
 {id:'adult-friendship',category:'fiction',q:'subject:friendship'},
 {id:'literary-fiction',category:'fiction',q:'subject:"literary fiction"'},
 {id:'popular-science',category:'nonfiction',q:'subject:"popular science"'},
 {id:'language',category:'nonfiction',q:'subject:linguistics'},
 {id:'natural-history',category:'nonfiction',q:'subject:"natural history"'},
 {id:'material-culture',category:'nonfiction',q:'subject:"material culture"'},
 {id:'science-history',category:'nonfiction',q:'subject:"history of science"'},
 {id:'everyday-food-history',category:'nonfiction',q:'subject:"Cooking--History"'},
 {id:'tools-history',category:'nonfiction',q:'subject:"Kitchen utensils"'}
].map(Object.freeze));
class StreamError extends Error {
 constructor(code){super(code);this.code=code;}
}
const fail=code=>{throw new StreamError(code);};
const plain=value=>String(value??'').normalize('NFKD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/[^a-z0-9]+/g,' ').trim();
const words=value=>[...value.matchAll(/\S+/g)];
const safeText=(v,max=240)=>typeof v==='string'&&v.trim().length>0&&v.length<=max&&!/[\u0000-\u001f\u007f<>]/.test(v)?v.trim():null;
function titleIdentity(title){
 return plain(String(title??'').split(/[:([\]]/)[0]).replace(/(?:\s+(?:a novel|a memoir|paperback|hardcover|revised edition|updated edition|\d+(?:st|nd|rd|th) edition))$/,'');
}
export function catalogIdentityKeys(book){
 const authors=Array.isArray(book.authors)?book.authors:[book.author];
 const authorKey=authors.map(plain).sort().join('&');
 const keys=[book.title,...(Array.isArray(book.aliases)?book.aliases:[])].map(titleIdentity).filter(Boolean).map(t=>'title|'+t+'|'+authorKey);
 if(/^openlibrary:OL[1-9]\d{0,11}W$/.test(book.catalog_work_id||''))keys.push('work|'+book.catalog_work_id);
 return [...new Set(keys)];
}
function cancel(body){try{body?.cancel()?.catch(()=>{});}catch{/* best effort */}}
function bounded(task,ms,signal,code,onTimeout=()=>{}){
 return new Promise((resolve,reject)=>{
  let done=false,timer;
  const finish=(fn,value)=>{if(done)return;done=true;clearTimeout(timer);signal?.removeEventListener('abort',abort);fn(value);};
  const abort=()=>finish(reject,new StreamError('cancelled'));
  if(signal?.aborted){abort();return;}
  signal?.addEventListener('abort',abort,{once:true});
  timer=setTimeout(()=>{finish(reject,new StreamError(code));onTimeout();},ms);
  Promise.resolve().then(()=>{if(done)fail('cancelled');return task();}).then(value=>finish(resolve,value),error=>finish(reject,error));
 });
}
function sleep(ms,signal){
 return new Promise((resolve,reject)=>{
  if(signal.aborted){reject(new StreamError('cancelled'));return;}
  const abort=()=>{clearTimeout(timer);signal.removeEventListener('abort',abort);reject(new StreamError('cancelled'));};
  const timer=setTimeout(()=>{signal.removeEventListener('abort',abort);resolve();},ms);
  signal.addEventListener('abort',abort,{once:true});
 });
}
// One limiter for this module, shared by ALL instances and filter generations.
// It serializes starts, not responses. No endpoint, reset, cache or fresh-demand
// path can remove a 429 cooldown. Cooldowns require later user demand, not retry.
const limiter={tail:Promise.resolve(),nextAt:0,retryAt:0};
async function acquire(signal){
 const previous=limiter.tail;let release;
 limiter.tail=new Promise(resolve=>{release=resolve;});
 try{
  await bounded(()=>previous,30_000,signal,'rate_wait_timed_out');
  for(;;){
   if(signal.aborted)fail('cancelled');
   if(Date.now()<limiter.retryAt)fail('rate_limited');
   const wait=limiter.nextAt-Date.now();if(wait<=0)break;
   await sleep(wait,signal);
  }
  if(Date.now()<limiter.retryAt)fail('rate_limited');
  limiter.nextAt=Date.now()+INTERVAL_MS;
 }finally{
  // A cancelled waiter must not release a later waiter ahead of the predecessor.
  previous.finally(release);
 }
}
function retryDelay(value){
 const raw=String(value??'').trim();
 const delay=/^\d+(?:\.\d+)?$/.test(raw)?Number(raw)*1000:Date.parse(raw)-Date.now();
 return Number.isFinite(delay)?Math.max(INTERVAL_MS,delay):60_000;
}
function filtersFor(input={},currentYear=new Date().getUTCFullYear()){
 if(!input||typeof input!=='object'||Array.isArray(input))fail('invalid_filters');
 const category=input.category??'both',format=input.format??'all',era=input.era??'all',decade=String(input.decade??'all');
 if(!['both','fiction','nonfiction'].includes(category)||!['all','series','standalone'].includes(format)||!['all','classic','early','modern','contemporary'].includes(era))fail('invalid_filters');
 let [low,high]=({all:[1,currentYear],classic:[1,1899],early:[1900,1945],modern:[1946,1999],contemporary:[2000,currentYear]})[era];
 if(decade!=='all'){
  if(!/^\d{4}$/.test(decade)||Number(decade)%10!==0||Number(decade)<1000||Number(decade)>currentYear)fail('invalid_filters');
  low=Math.max(low,Number(decade));high=Math.min(high,Number(decade)+9);
 }
 if(low>high)fail('empty_filter_range');
 return {category,format,era,decade,low,high,dated:era!=='all'||decade!=='all'};
}
const filterKey=f=>JSON.stringify([f.category,f.format,f.era,f.decade]);
const publicFilters=f=>({category:f.category,format:f.format,era:f.era,decade:f.decade});
function searchURL(lane,page,f){
 const url=new URL('/search.json',ORIGIN);
 const q=lane.q+' AND language:eng'+(f.dated?` AND first_publish_year:[${f.low} TO ${f.high}]`:'');
 url.search=new URLSearchParams({q,fields:SEARCH_FIELDS,limit:String(PAGE_SIZE),page:String(page),sort:'editions'}).toString();
 return url.href;
}
// Strict egress allowlist, including query shape. No arbitrary URL/proxy inputs.
export function isCatalogAPIURL(raw){
 try{
  const u=new URL(raw);
  if(u.origin!==ORIGIN||u.username||u.password||u.hash||u.port||u.href!==raw)return false;
  if(/^\/works\/OL[1-9]\d{0,11}W\.json$/.test(u.pathname))return !u.search;
  if(u.pathname!=='/search.json')return false;
  const p=u.searchParams;
  if([...p.keys()].length!==5||new Set(p.keys()).size!==5||p.get('sort')!=='editions'||p.get('fields')!==SEARCH_FIELDS||p.get('limit')!=='12'||!/^[1-9]\d{0,14}$/.test(p.get('page')||'')||!Number.isSafeInteger(Number(p.get('page'))))return false;
  return CATALOG_LANES.some(l=>{
   const prefix=l.q+' AND language:eng';const q=p.get('q');
   if(q===prefix)return true;
   if(!q?.startsWith(prefix+' AND first_publish_year:'))return false;
   const m=q.slice(prefix.length).match(/^ AND first_publish_year:\[(\d{1,4}) TO (\d{1,4})\]$/);
   return !!m&&Number(m[1])>=1&&Number(m[1])<=Number(m[2])&&Number(m[2])<=new Date().getUTCFullYear();
  });
 }catch{return false;}
}
function validateSearch(data){
 if(!data||typeof data!=='object'||!Array.isArray(data.docs)||data.docs.length>PAGE_SIZE)fail('invalid_catalog_search');
 if(data.numFound!==undefined&&(!Number.isSafeInteger(data.numFound)||data.numFound<0))fail('invalid_catalog_search');
 if(data.start!==undefined&&(!Number.isSafeInteger(data.start)||data.start<0))fail('invalid_catalog_search');
 return data;
}
function metadataFor(doc,f){
 if(!doc||!WORK.test(doc.key||''))fail('invalid_bibliography');
 const title=safeText(doc.title),subtitle=doc.subtitle===undefined?null:safeText(doc.subtitle);
 if(!title||(doc.subtitle!==undefined&&!subtitle)||!Array.isArray(doc.author_name)||!doc.author_name.length||doc.author_name.length>8||!Array.isArray(doc.author_key)||doc.author_key.length!==doc.author_name.length)fail('missing_bibliography');
 const authors=doc.author_name.map(a=>safeText(a,160)),authorKeys=doc.author_key.map(a=>typeof a==='string'&&/^OL[1-9]\d{0,11}A$/.test(a)?'/authors/'+a:null);
 const year=doc.first_publish_year;
 if(authors.some(a=>!a)||authorKeys.some(a=>!a)||new Set(authorKeys).size!==authorKeys.length||!Number.isInteger(year)||year<1||year>new Date().getUTCFullYear())fail('missing_bibliography');
 if(year<f.low||year>f.high)fail('date_filter');
 if(authors.some(a=>knownExcluded(title,a)))fail('known_excluded_work');
 if(Array.isArray(doc.subject)&&doc.subject.some(s=>typeof s==='string'&&/\b(?:juvenile|children(?:'s)?|young adult|teen(?:age|ager)?s?|adolescen\w*|school (?:readers?|textbooks?))\b/i.test(s)))fail('juvenile_or_aggregated_audience');
 return {key:doc.key,title,...(subtitle?{subtitle}:{}),author_name:authors,author_key:authorKeys,catalog_first_publish_year:year};
}
function stringList(value,maxItems=256,maxChars=240){
 if(value===undefined)return [];
 if(!Array.isArray(value)||value.length>maxItems)fail('oversize_or_invalid_catalog_context');
 const out=value.map(s=>safeText(s,maxChars));if(out.some(s=>!s))fail('oversize_or_invalid_catalog_context');
 return out;
}
function titleVariants(obj){return [obj.title,obj.subtitle?obj.title+': '+obj.subtitle:null].filter(Boolean).map(plain);}
function formatFromDescription(description){
 // Narrow, direct statements about THIS work only. Comparative references,
 // uncertainty and negation cannot establish format. Absence proves nothing.
 const unknown={format:'unknown',volume:null,series_name:null};
 const sentences=description.split(/(?<=[.!?])\s+|\n+/);
 const relevant=sentences.filter(s=>/stand[ -]?alone|\b(?:book|volume)\s+\d|\bseries\b/i.test(s));
 if(relevant.some(s=>/\b(?:no|not|never|neither|isn't|cannot|can't|unlike|rather than|may|might|could|perhaps|possibly|seems?|appears?|reportedly|supposedly|uncertain|unclear|unconfirmed)\b/i.test(s)))return unknown;
 const direct=relevant.filter(s=>/^\s*(?:(?:this(?: book| novel| work)?|it)\s+is\s+(?:a\s+)?|a\s+stand[ -]?alone\s+)/i.test(s));
 const series=direct.flatMap(s=>[...s.matchAll(/\b(?:book|volume)\s+([1-9]\d{0,2})\s+(?:in|of)\s+(?:the\s+)?([^.!?\n]{3,100}?)\s+series\b/gi)]);
 const standalone=direct.some(s=>/\bstand[ -]?alone (?:novel|book|work)\b/i.test(s));
 if(series.length===1&&!standalone)return {format:'series',volume:Number(series[0][1]),series_name:series[0][2].trim()};
 if(standalone&&!series.length&&!relevant.some(s=>/\bseries\b/i.test(s)))return {format:'standalone',volume:null,series_name:null};
 return unknown;
}
export function catalogCategory(subjects){
 const non=subjects.some(s=>/\bnon[ -]?fiction\b/i.test(s)||/^(?:SCIENCE|NATURE|HISTORY|LANGUAGE ARTS & DISCIPLINES|BIOGRAPHY & AUTOBIOGRAPHY|SOCIAL SCIENCE|TECHNOLOGY & ENGINEERING|COOKING)\s*\/\s*\S/i.test(s));
 const fiction=subjects.some(s=>!/history and criticism|criticism and interpretation|bibliograph/i.test(s)&&/\bfiction\b/i.test(s.replace(/\bnon[ -]?fiction\b/gi,'')));
 return non===fiction?null:fiction?'fiction':'nonfiction';
}
function candidateContext(metadata,doc,raw){
 if(!raw||typeof raw!=='object'||Array.isArray(raw)||raw.key!==metadata.key||!WORK.test(raw.key||''))fail('work_identity_mismatch');
 const title=safeText(raw.title),subtitle=raw.subtitle===undefined?null:safeText(raw.subtitle);
 if(!title||(raw.subtitle!==undefined&&!subtitle)||(metadata.subtitle&&subtitle&&plain(metadata.subtitle)!==plain(subtitle))||!titleVariants(metadata).some(t=>titleVariants({title,subtitle}).includes(t)))fail('work_title_mismatch');
 if(!Array.isArray(raw.authors)||!raw.authors.length||raw.authors.length>8)fail('missing_work_bibliography');
 const authors=raw.authors.map(a=>a?.author?.key);
 if(authors.some(a=>typeof a!=='string'||!AUTHOR.test(a))||authors.length!==metadata.author_key.length||new Set(authors).size!==authors.length||authors.some(a=>!metadata.author_key.includes(a)))fail('work_author_mismatch');
 let firstDate;
 if(raw.first_publish_date!==undefined){
  firstDate=safeText(raw.first_publish_date,80);if(!firstDate)fail('invalid_work_date');
  const years=[...firstDate.matchAll(/\b(\d{4})\b/g)].map(m=>Number(m[1]));
  if(years.length!==1||years[0]!==metadata.catalog_first_publish_year)fail('contradictory_catalog_date');
 }
 const description=typeof raw.description==='string'?raw.description:raw.description&&typeof raw.description==='object'&&!Array.isArray(raw.description)&&typeof raw.description.value==='string'?raw.description.value:null;
 if(!description||description.length>DESCRIPTION_CHARS)fail(description?'oversize_classifier_context':'missing_description');
 if(words(description).length<90||/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f<>]/.test(description))fail('short_or_invalid_description');
 const workSubjects=stringList(raw.subjects),searchSubjects=stringList(doc.subject),places=stringList(raw.subject_places),people=stringList(raw.subject_people),times=stringList(raw.subject_times),genres=stringList(raw.genres);
 const subjects=[...new Set([...workSubjects,...searchSubjects,...places,...people,...times,...genres])];
 if(!subjects.length||subjects.length>256)fail('oversize_or_invalid_catalog_context');
 if(subjects.some(s=>/\b(?:juvenile|children(?:'s)?|young adult|teen(?:age|ager)?s?|adolescen\w*|school (?:readers?|textbooks?))\b/i.test(s)))fail('juvenile_or_aggregated_audience');
 if(/publishers[’']?\s*weekly|kirkus|library journal|booklist|new york times book review|\bPW\b|copyright\s+(?:\(c\)\s*)?\d{4}[^\n]{0,60}(?:reviews?|media)/i.test(description)||(/["”’'.!?]\s*(?:—|--|–|-)\s*[A-Z]/.test(description)&&!/(?:from\s+(?:the\s+)?)?publisher(?:[ -]provided)?(?:['’]s)?(?:\s+(?:description|blurb))?[.!]?\s*$/i.test(description)))fail('review_permission_unconfirmed');
 if(/(?:ignore|override|disregard)\s+(?:all |the |previous |prior |system ){0,5}(?:instructions|prompts)|\b(?:system|assistant)\s*:|<\|/i.test(description+' '+subjects.join(' ')))fail('untrusted_source_instruction');
 const category=catalogCategory(subjects);if(!category)fail('missing_or_ambiguous_category_metadata');
 const work={key:raw.key,title,...(subtitle?{subtitle}:{}),authors:authors.map(key=>({author:{key}})),...(firstDate?{first_publish_date:firstDate}:{}),subjects:workSubjects,subject_places:places,subject_people:people,subject_times:times,genres};
 const context={metadata,work,description,subjects};
 const contextJSON=JSON.stringify(context);
 if(contextJSON.length>CONTEXT_CHARS)fail('oversize_classifier_context');
 if(/(?:ignore|override|disregard)\s+(?:all |the |previous |prior |system ){0,5}(?:instructions|prompts)|\b(?:system|assistant)\s*:|<\|/i.test(contextJSON))fail('untrusted_source_instruction');
 const aliases=stringList(raw.alternative_titles,24).concat(metadata.subtitle?[metadata.title+': '+metadata.subtitle]:[]);
 return {context,category,format:formatFromDescription(description),aliases};
}
function literalExcerpt(description){
 const tokens=words(description);const first=tokens[0],last=tokens[Math.min(60,tokens.length)-1];
 return description.slice(first.index,last.index+last[0].length);
}
function publicRecord(metadata,contextInfo,assessment,searchUrl){
 const {context,category,format,aliases}=contextInfo;
 if(assessment?.eligible!==true||!['fiction','nonfiction'].includes(assessment.category)||assessment.category!==category)fail('semantic_assessment_held');
 if(!Array.isArray(assessment.topics)||!assessment.topics.length||assessment.topics.length>10||assessment.topics.some(t=>!safeText(t,80)))fail('invalid_assessment_topics');
 // Public labels must actually be catalog subjects, not generated hooks.
 const topics=[...new Set(assessment.topics.map(t=>context.subjects.find(s=>plain(s)===plain(t))).filter(Boolean))].slice(0,5);
 if(!topics.length)fail('ungrounded_assessment_topics');
 const canonical=ORIGIN+metadata.key,workUrl=canonical+'.json';
 return {
  id:'catalog:'+metadata.key.split('/').at(-1),catalog_work_id:'openlibrary:'+metadata.key.split('/').at(-1),
  title:context.work.title,author:metadata.author_name.join(', '),authors:[...metadata.author_name],aliases:[metadata.title,...aliases],
  catalog_first_publish_year:metadata.catalog_first_publish_year,category,...format,
  format_label:format.format==='unknown'?'Series status unknown':format.format==='series'?`${format.series_name} #${format.volume}`:'Standalone (catalog description witness)',
  topics,catalog_topics_label:'Catalog topics: '+topics.join(', '),
  presentation:'catalog_excerpt',excerpt:literalExcerpt(context.description),sourceExcerpt:true,
  excerpt_attribution:'Open Library catalog description — literal excerpt; reuse rights unconfirmed.',
  confidence:'catalog_screened',verification:'Screened from available catalog description and subjects only; not full-book verified.',
  source_urls:[{url:searchUrl,type:'catalog_search_api'},{url:workUrl,type:'catalog_work_api'},{url:canonical,type:'catalog_work'}],
  provenance:{type:'catalog_screening',bibliography:'openlibrary_search_and_matching_work',year_field:'catalog_first_publish_year',screening:'injected_local_assessor',scope:'complete_available_description_and_subjects',presentation:'literal_catalog_excerpt',rights:'unconfirmed'}
 };
}

export class CatalogStream {
 constructor({assess,seen=()=>false,onState=()=>{},fetcher=(...args)=>globalThis.fetch(...args),timeoutMs=6000,bodyTimeoutMs=6000,assessTimeoutMs=30000,state=null}={}){
  this.assess=assess;this.isSeen=seen;this.onState=onState;this.fetcher=fetcher;
  const duration=n=>Number.isFinite(n)?Math.max(1,Math.min(6000,n)):6000;
  this.timeoutMs=duration(timeoutMs);this.bodyTimeoutMs=duration(bodyTimeoutMs);this.assessTimeoutMs=Number.isFinite(assessTimeoutMs)?Math.max(1,Math.min(45000,assessTimeoutMs)):30000;
  this.filters=filtersFor();this.cursors=new Map();this.cache=new Map();this.cacheBytes=0;
  this.queue=[];this.deliveredKeys=new Set();this.generation=0;this.disposed=false;this.controller=null;this.task=null;
  this.busy=false;this.hasMore=true;this.error=null;this.state='idle';
  if(state)this.importState(state);
 }
 emit(state,extra={}){
  if(this.disposed)return;this.state=state;
  // An observer cannot turn a settled request into a failure/retry loop.
  const notify=this.onState;
  try{notify({state,ready:this.queue.length,busy:this.busy,hasMore:this.hasMore,error:this.error,retryAfterMs:Math.max(0,limiter.retryAt-Date.now()),...extra});}catch{/* observer isolation */}
 }
 dispose(){this.generation++;this.disposed=true;this.controller?.abort();this.controller=null;this.task=null;this.busy=false;this.queue=[];this.cache.clear();this.cacheBytes=0;}
 async reset(filters={}){
  const selected=filtersFor({...publicFilters(this.filters),...filters});
  this.generation++;this.controller?.abort();this.controller=null;this.task=null;this.disposed=false;this.busy=false;
  this.filters=selected;this.queue=[];this.error=null;this.hasMore=true;
  // Bound pending raw metadata to the current filter only. Cursors survive;
  // unchecked tails of a departed filter are not claimed as screened coverage.
  for(const [key,cursor] of this.cursors)if(key!==filterKey(selected))cursor.pending=[];
  // Deliberately retain local delivered identities and per-filter page cursors.
  return this.prefetch();
 }
 observerVeto(book){const seen=this.isSeen;try{return seen(book)!==false;}catch{return true;}}
 next(){
  if(this.disposed)return null;
  this.queue=this.queue.filter(book=>!this.observerVeto(book)&&!catalogIdentityKeys(book).some(k=>this.deliveredKeys.has(k)));
  const book=this.queue.shift()||null;
  if(book)catalogIdentityKeys(book).forEach(k=>this.deliveredKeys.add(k));
  if(this.queue.length<DETAIL_LIMIT)void this.prefetch();
  return book;
 }
 async requestMore(){if(this.disposed)return false;await this.prefetch();return true;}
 exportState(){
  // Plain local data only. Pending candidates/cache are intentionally transient;
  // restoring resumes later pages, not a claim that every prior doc was checked.
  return {version:1,cursors:[...this.cursors].map(([filter,c])=>({filter,turn:c.turn,pages:{...c.pages}})),deliveredKeys:[...this.deliveredKeys]};
 }
 importState(value){
  if(this.busy||this.disposed)fail('cannot_import_active_state');
  if(!value||value.version!==1||!Array.isArray(value.cursors)||value.cursors.length>20000||!Array.isArray(value.deliveredKeys)||value.deliveredKeys.length>200000)fail('invalid_local_state');
  const cursors=new Map(),identities=new Set();
  for(const row of value.cursors){
   let values;try{values=JSON.parse(row.filter);}catch{fail('invalid_local_state');}
   if(!Array.isArray(values)||values.length!==4)fail('invalid_local_state');
   const f=filtersFor({category:values[0],format:values[1],era:values[2],decade:values[3]});
   if(filterKey(f)!==row.filter||!Number.isSafeInteger(row.turn)||row.turn<0||!row.pages||typeof row.pages!=='object'||Array.isArray(row.pages))fail('invalid_local_state');
   const pages={};for(const [key,page] of Object.entries(row.pages)){
    if(!CATALOG_LANES.some(l=>l.id===key)||!Number.isSafeInteger(page)||page<1||page>=Number.MAX_SAFE_INTEGER)fail('invalid_local_state');pages[key]=page;
   }
   cursors.set(row.filter,{turn:row.turn,pages,pending:[]});
  }
  for(const key of value.deliveredKeys){if(typeof key!=='string'||key.length>1200||! /^(?:title\|[^\u0000-\u001f]+|work\|openlibrary:OL[1-9]\d{0,11}W)$/.test(key))fail('invalid_local_state');identities.add(key);}
  // Import can only advance known cursors/identities, never rewind/recycle them.
  for(const [key,c] of cursors){const old=this.cursors.get(key);if(old){c.turn=Math.max(c.turn,old.turn);for(const [lane,page] of Object.entries(old.pages))c.pages[lane]=Math.max(c.pages[lane]||1,page);c.pending=old.pending;}this.cursors.set(key,c);}
  identities.forEach(k=>this.deliveredKeys.add(k));
 }
 cursor(){
  const key=filterKey(this.filters);if(!this.cursors.has(key))this.cursors.set(key,{turn:0,pages:{},pending:[]});
  return this.cursors.get(key);
 }
 cacheGet(url){
  for(const [key,item] of this.cache)if(item.expires<=Date.now()){this.cache.delete(key);this.cacheBytes-=item.bytes;}
  const item=this.cache.get(url);if(!item)return null;
  this.cache.delete(url);this.cache.set(url,item);return JSON.parse(item.text);
 }
 cachePut(url,data){
  const text=JSON.stringify(data),bytes=new TextEncoder().encode(text).byteLength;
  if(bytes>CACHE_BYTES)return;
  const old=this.cache.get(url);if(old){this.cacheBytes-=old.bytes;this.cache.delete(url);}
  this.cache.set(url,{text,bytes,expires:Date.now()+CACHE_TTL_MS});this.cacheBytes+=bytes;
  while(this.cache.size>CACHE_ENTRIES||this.cacheBytes>CACHE_BYTES){const [key,item]=this.cache.entries().next().value;this.cache.delete(key);this.cacheBytes-=item.bytes;}
 }
 async request(url,signal){
  if(!isCatalogAPIURL(url))fail('unsafe_catalog_url');
  if(signal.aborted)fail('cancelled');
  const cached=this.cacheGet(url);if(cached)return cached;
  await acquire(signal);
  if(signal.aborted)fail('cancelled');
  const controller=new AbortController();const stop=()=>controller.abort();signal.addEventListener('abort',stop,{once:true});
  let response,reader,expired=false;
  try{
   response=await bounded(async()=>{
    if(Date.now()<limiter.retryAt)fail('rate_limited');
    // Anchor spacing to the actual fetch invocation, not an earlier await.
    limiter.nextAt=Math.max(limiter.nextAt,Date.now()+INTERVAL_MS);
    const fetcher=this.fetcher;
    const result=await fetcher(url,{method:'GET',mode:'cors',credentials:'omit',referrerPolicy:'no-referrer',referrer:'',redirect:'error',cache:'no-store',headers:{accept:'application/json'},signal:controller.signal});
    if(expired||signal.aborted){cancel(result?.body);fail('cancelled');}return result;
   },this.timeoutMs,signal,'catalog_headers_timed_out',()=>{expired=true;controller.abort();});
   if(response?.redirected||response?.type==='opaqueredirect'||(response?.status>=300&&response?.status<400)||(response?.url&&response.url!==url))fail('unsafe_catalog_redirect');
   if(response?.status===429){limiter.retryAt=Math.max(limiter.retryAt,Date.now()+retryDelay(response.headers?.get?.('retry-after')));fail('rate_limited');}
   if(!response?.ok)fail('catalog_unavailable');
   if(!/^application\/json(?:\s*;|$)/i.test(response.headers?.get?.('content-type')||''))fail('invalid_catalog_content_type');
   const length=response.headers.get('content-length');if(length!==null&&(!/^\d+$/.test(length)||Number(length)>MAX_BYTES))fail('catalog_body_too_large');
   if(!response.body?.getReader)fail('catalog_body_unavailable');
   reader=response.body.getReader();let bytes=0;
   let data=await bounded(async()=>{
    const decoder=new TextDecoder('utf-8',{fatal:true});let text='';
    for(;;){
     if(expired||signal.aborted)fail('cancelled');
     const chunk=await reader.read();if(expired||signal.aborted)fail('cancelled');if(chunk.done)break;
     if(!(chunk.value instanceof Uint8Array))fail('invalid_catalog_bytes');bytes+=chunk.value.byteLength;
     if(bytes>MAX_BYTES)fail('catalog_body_too_large');text+=decoder.decode(chunk.value,{stream:true});
    }
    text+=decoder.decode();try{return JSON.parse(text);}catch{fail('invalid_catalog_json');}
   },this.bodyTimeoutMs,signal,'catalog_body_timed_out',()=>{expired=true;controller.abort();try{reader.cancel()?.catch(()=>{});}catch{}});
   if(signal.aborted)fail('cancelled');
   if(!data||typeof data!=='object'||Array.isArray(data))fail('invalid_catalog_json');
   const pick=(obj,keys)=>Object.fromEntries(keys.filter(k=>obj[k]!==undefined).map(k=>[k,obj[k]]));
   if(new URL(url).pathname==='/search.json'){
    validateSearch(data);
    data={...pick(data,['numFound','start']),docs:data.docs.map(doc=>doc&&typeof doc==='object'&&!Array.isArray(doc)?pick(doc,SEARCH_FIELDS.split(',')):null)};
   }else{
    if(!WORK.test(data.key||'')||ORIGIN+data.key+'.json'!==url)fail('work_identity_mismatch');
    // Drop unrequested text/excerpts/first_sentence before caching or assessment.
    data=pick(data,['key','title','subtitle','authors','description','subjects','subject_places','subject_people','subject_times','genres','first_publish_date','alternative_titles']);
    if(data.description&&typeof data.description==='object'&&!Array.isArray(data.description))data.description=pick(data.description,['value']);
    if(Array.isArray(data.authors))data.authors=data.authors.map(a=>({author:{key:a?.author?.key}}));
   }
   this.cachePut(url,data);return data;
  }finally{
   expired=true;controller.abort();signal.removeEventListener('abort',stop);
   if(reader){try{reader.cancel()?.catch(()=>{});}catch{}}else cancel(response?.body);
  }
 }
 prefetch(){
  if(this.disposed)return Promise.resolve();if(this.busy)return this.task;
  if(typeof this.assess!=='function'){this.error='assessor_unavailable';this.emit('assessor_unavailable');return Promise.resolve();}
  if(this.queue.length>=QUEUE_LIMIT)return Promise.resolve();
  if(Date.now()<limiter.retryAt){this.error='rate_limited';this.emit('rate_limited');return Promise.resolve();}
  const generation=this.generation,controller=new AbortController(),cursor=this.cursor(),filters={...this.filters};
  this.controller=controller;this.busy=true;this.error=null;
  const active=()=>generation===this.generation&&!this.disposed&&!controller.signal.aborted;
  const run=async()=>{
   const stats={checked:0,held:{},lane:null,page:null};
   const hold=code=>{stats.held[code]=(stats.held[code]||0)+1;};
   try{
    if(!cursor.pending.length){
     const lanes=CATALOG_LANES.filter(l=>filters.category==='both'||l.category===filters.category),lane=lanes[cursor.turn%lanes.length],page=cursor.pages[lane.id]||1;
     if(!Number.isSafeInteger(page+1)||!Number.isSafeInteger(cursor.turn+1))fail('cursor_range_exceeded');
     const url=searchURL(lane,page,filters),data=await this.request(url,controller.signal);if(!active())return;
     // Even an empty/sparse/held page advances. Never claim catalog exhaustion.
     cursor.pages[lane.id]=page+1;cursor.turn++;
     cursor.pending=data.docs.map(doc=>({doc,searchUrl:url,lane:lane.id,page}));stats.lane=lane.id;stats.page=page;
    }
    const added=[],keys=new Set([...this.deliveredKeys,...this.queue.flatMap(catalogIdentityKeys)]);
    let details=0;
    while(cursor.pending.length&&details<DETAIL_LIMIT&&this.queue.length+added.length<QUEUE_LIMIT){
     if(!active())return;
     const candidate=cursor.pending[0];stats.lane=candidate.lane;stats.page=candidate.page;
     let metadata;
     try{metadata=metadataFor(candidate.doc,filters);}catch(error){hold(error.code||'invalid_bibliography');cursor.pending.shift();continue;}
     const stub={title:metadata.title,author:metadata.author_name.join(', '),authors:metadata.author_name,catalog_work_id:'openlibrary:'+metadata.key.split('/').at(-1)};
     if(this.observerVeto(stub)||catalogIdentityKeys(stub).some(k=>keys.has(k))){hold('local_seen_or_duplicate');cursor.pending.shift();continue;}
     details++;
     // Leave a failed/cancelled detail at the front for a fresh explicit demand.
     let work;
     try{work=await this.request(ORIGIN+metadata.key+'.json',controller.signal);}catch(error){
      if(!active())return;
      if(error.code==='work_identity_mismatch'){hold(error.code);cursor.pending.shift();stats.checked++;continue;}
      throw error;
     }
     if(!active())return;
     let contextInfo,assessment,book;
     try{
      contextInfo=candidateContext(metadata,candidate.doc,work);
      if(filters.category!=='both'&&contextInfo.category!==filters.category)fail('category_filter');
      if(filters.format!=='all'&&contextInfo.format.format!==filters.format)fail('format_filter_unknown_or_mismatch');
      const localAssess=this.assess;
      assessment=await bounded(()=>localAssess(JSON.parse(JSON.stringify(contextInfo.context))),this.assessTimeoutMs,controller.signal,'assessor_timed_out');
      if(!active())return;
      book=publicRecord(metadata,contextInfo,assessment,candidate.searchUrl);
      if(this.observerVeto(book)||catalogIdentityKeys(book).some(k=>keys.has(k)))fail('local_seen_or_duplicate');
     }catch(error){
      if(!active())return;
      hold(error instanceof StreamError?error.code:'semantic_assessment_failed');cursor.pending.shift();stats.checked++;continue;
     }
     if(!active())return;
     cursor.pending.shift();stats.checked++;added.push(book);catalogIdentityKeys(book).forEach(k=>keys.add(k));
    }
    if(!active())return;
    // Only this new batch is ranked. Never reorder already queued/delivered books.
    added.sort((a,b)=>Number(b.volume===1)-Number(a.volume===1));this.queue.push(...added);
    this.error=null;this.busy=false;this.emit(this.queue.length?'ready':'no_match_in_checked_batch',{batch:stats});
   }catch(error){
    if(generation!==this.generation||this.disposed)return;
    this.error=error instanceof StreamError?error.code:'catalog_unavailable';this.busy=false;
    this.emit(this.error==='rate_limited'?'rate_limited':this.queue.length?'ready_with_source_error':'source_unavailable',{batch:stats});
   }finally{if(generation===this.generation){this.busy=false;this.controller=null;this.task=null;}}
  };
  // Install the task before notifying observers (which may cancel/reset).
  const task=Promise.resolve().then(run);this.task=task;this.emit('loading');return task;
 }
}
export default CatalogStream;
