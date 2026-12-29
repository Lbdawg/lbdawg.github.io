/* Persistent, on-demand free-tier supply coordination. No provider or user-history access. */
import {parseFilters} from '../server/filters.mjs';
import {isCatalogRecordURL} from './supply-policy.mjs';

const LEASE_MS=60_000, PRODUCER_MS=25_000, DEBOUNCE_MS=5_000, BACKOFF_MS=15_000;
const MAX_READY=16, MAX_HOLDS=16, EXISTING_LIMIT=512;
const TERMINAL=new Set(['ready_added','held_no_ready','source_unavailable','quota_exhausted','failed','timed_out']);
const ACTIVE="EXISTS(SELECT 1 FROM pt_supply_lease_v1 WHERE singleton=1 AND job_id=? AND lease_until>?)";

export function isSupplyConfigured(env){
  return !!(env?.SUPPLY_ENABLED==='true'&&env?.WORKERS_FREE_CONFIRMED==='true'&&env?.CATALOG_DB&&typeof env?.AI?.run==='function');
}
export function identityKeys(book){
  const plain=value=>String(value||'').normalize('NFKD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/[^a-z0-9]+/g,' ').trim();
  const keys=[book.title,...(Array.isArray(book.aliases)?book.aliases:[])].map(title=>plain(title)+'|'+plain(book.author));
  if(typeof book.catalog_work_id==='string'&&/^openlibrary:OL\d+W$/.test(book.catalog_work_id))keys.push('work|'+book.catalog_work_id);
  return keys;
}
function stmt(db,sql,...values){return db.prepare(sql).bind(...values);}
function cleanFilters(filters){
  const params=new URLSearchParams();
  for(const key of ['category','format','decade','era']){
    const value=filters instanceof URLSearchParams?filters.get(key):filters?.[key];
    if(value!=null)params.set(key,String(value));
  }
  return parseFilters(params);
}
function matching(f){
  const clauses=['is_ready=1','original_year>=?','original_year<=?'],values=[f.low,f.high];
  if(f.category!=='both'){clauses.push('category=?');values.push(f.category);}
  if(f.format==='standalone')clauses.push("(format='standalone' OR (format='unknown' AND assessed_self_contained=1))");
  if(f.format==='series')clauses.push("format='series'");
  return {where:clauses.join(' AND '),values};
}
function dto(job,time){
  if(!job)return {configured:true,state:'idle'};
  const expired=['queued','running'].includes(job.state)&&job.lease_until<=time;
  const state=expired?'timed_out':(['queued','running',...TERMINAL].includes(job.state)?job.state:'failed');
  const retryAt=expired?0:Number(job.retry_at)||0;
  return {configured:true,state,jobId:job.id,readyAdded:Number(job.ready_added)||0,heldCount:Number(job.held_count)||0,
    ...((retryAt>time||['queued','running'].includes(state))?{retryAfterMs:retryAt>time?retryAt-time:1000}:{})};
}
export async function getSupplyStatus({env,jobId,now=Date.now}={}){
  if(!isSupplyConfigured(env))return {configured:false,state:'disabled'};
  try{
    const db=env.CATALOG_DB;
    const row=jobId?await stmt(db,'SELECT * FROM pt_supply_jobs_v1 WHERE id=?',String(jobId).slice(0,128)).first():await db.prepare('SELECT * FROM pt_supply_jobs_v1 ORDER BY created_at DESC,rowid DESC LIMIT 1').first();
    return row?dto(row,now()):{configured:true,state:jobId?'not_found':'idle'};
  }catch{return {configured:true,state:'failed'};}
}

export async function ensureSupply({env,filters,context,force=false,producer,now=Date.now}={}){
  if(!isSupplyConfigured(env)||typeof context?.waitUntil!=='function'||typeof producer!=='function')return {configured:false,state:'disabled'};
  const f=cleanFilters(filters),db=env.CATALOG_DB,time=now();
  try{
    if(!force){
      const {where,values}=matching(f);
      const count=await stmt(db,`SELECT COUNT(*) AS count FROM pt_prepared_books_v1 WHERE ${where}`,...values).first();
      if(Number(count.count)>=48)return {configured:true,state:'inventory_sufficient'};
    }
    const id=crypto.randomUUID();
    // Key only normalized explicit choices, never history, pagination or derived years.
    const filterKey=JSON.stringify([f.category,f.format,f.decade,f.era]);
    // D1 batch is transactional. Only the winning global lease can create its job
    // and consume exactly one durable discovery position for these explicit filters.
    await db.batch([
      stmt(db,`INSERT INTO pt_supply_lease_v1(singleton,job_id,lease_until,next_allowed_at) VALUES(1,?,?,?)
        ON CONFLICT(singleton) DO UPDATE SET job_id=excluded.job_id,lease_until=excluded.lease_until,next_allowed_at=excluded.next_allowed_at
        WHERE pt_supply_lease_v1.lease_until<=? AND pt_supply_lease_v1.next_allowed_at<=?`,id,time+LEASE_MS,time+DEBOUNCE_MS,time,time),
      stmt(db,`UPDATE pt_supply_jobs_v1 SET state='timed_out',updated_at=?,retry_at=0 WHERE state IN ('queued','running') AND lease_until<=? AND ${ACTIVE}`,time,time,id,time),
      stmt(db,`INSERT INTO pt_supply_jobs_v1(id,state,created_at,updated_at,lease_until) SELECT ?,'queued',?,?,? WHERE ${ACTIVE}`,id,time,time,time+LEASE_MS,id,time),
      stmt(db,`INSERT OR IGNORE INTO pt_supply_filter_cursors_v1(filter_key,next_sequence)
        SELECT ?,0 WHERE ${ACTIVE} AND EXISTS(SELECT 1 FROM pt_supply_jobs_v1 WHERE id=? AND state='queued')`,filterKey,id,time,id),
      stmt(db,`INSERT INTO pt_supply_job_discovery_v1(job_id,filter_key,discovery_sequence)
        SELECT ?,filter_key,next_sequence FROM pt_supply_filter_cursors_v1 WHERE filter_key=? AND ${ACTIVE}
        AND EXISTS(SELECT 1 FROM pt_supply_jobs_v1 WHERE id=? AND state='queued')
        AND NOT EXISTS(SELECT 1 FROM pt_supply_job_discovery_v1 WHERE job_id=?)`,id,filterKey,id,time,id,id),
      stmt(db,`UPDATE pt_supply_filter_cursors_v1 SET next_sequence=next_sequence+1 WHERE filter_key=? AND ${ACTIVE}
        AND EXISTS(SELECT 1 FROM pt_supply_job_discovery_v1 WHERE job_id=? AND filter_key=? AND discovery_sequence=next_sequence)`,filterKey,id,time,id,filterKey)
    ]);
    const claimed=await stmt(db,`SELECT j.*,d.discovery_sequence FROM pt_supply_jobs_v1 j
      JOIN pt_supply_job_discovery_v1 d ON d.job_id=j.id WHERE j.id=?`,id).first();
    if(!claimed){
      const lease=await db.prepare('SELECT job_id,lease_until,next_allowed_at FROM pt_supply_lease_v1 WHERE singleton=1').first();
      const status=await getSupplyStatus({env,jobId:lease?.job_id,now});
      if(lease&&lease.lease_until<=time&&lease.next_allowed_at>time)status.retryAfterMs=lease.next_allowed_at-time;
      return status;
    }
    // Rejections are consumed; waitUntil owns completion after the response returns.
    const work=runJob({env,filters:f,producer,id,now,discoverySequence:Number(claimed.discovery_sequence)}).catch(()=>finishFailure(db,id,'failed',now()).catch(()=>{}));
    try{context.waitUntil(work);}catch{await finishFailure(db,id,'failed',now());return {configured:true,state:'failed',jobId:id};}
    return dto(claimed,time);
  }catch{return {configured:true,state:'failed'};}
}

function text(value,max=1000){return typeof value==='string'?value.trim().slice(0,max):'';}
function strings(value,maxItems=24,maxLength=200){return Array.isArray(value)?value.filter(x=>typeof x==='string').slice(0,maxItems).map(x=>text(x,maxLength)).filter(Boolean):[];}
function publicURL(value){
  try{const url=new URL(value);if(url.protocol!=='https:'||url.username||url.password)return null;
    // Do not retain fragments, signed queries or credential-bearing source URLs.
    return isCatalogRecordURL(url.href)?url.href:url.origin+url.pathname;
  }catch{return null;}
}
function sources(value){
  if(!Array.isArray(value))return [];
  const seen=new Set(),out=[];
  for(const source of value.slice(0,12)){
    const url=publicURL(typeof source==='string'?source:source?.url);
    const type=text(source?.type,32);
    if(!url||seen.has(url)||!['publisher','library','review','author','bibliographic'].includes(type))continue;
    seen.add(url);out.push({url,type,...(Array.isArray(source.supports)?{supports:strings(source.supports,12,200)}:{})});
  }
  return out;
}
function assessment(value){
  if(!value||value.status!=='self_contained'||value.evidence_level!=='editorial_assessment'||text(value.reason,3000).length<60)return null;
  const urls=(Array.isArray(value.source_urls)?value.source_urls:[]).map(publicURL).filter(Boolean).slice(0,8);
  return urls.length?{status:'self_contained',evidence_level:'editorial_assessment',reason:text(value.reason,3000),source_urls:urls}:null;
}
// The injected producer owns semantic/source review. Preserve its structured verdict,
// never arbitrary raw prompts, proofs, provider responses, articles or candidate fields.
function semanticVerdict(value){
  if(!value||typeof value!=='object'||Array.isArray(value))return null;
  const result={};
  for(const key of ['status','decision','verdict','version','validator','reason'])if(typeof value[key]==='string')result[key]=text(value[key],key==='reason'?1000:100);
  for(const key of ['ok','approved','passed','source_supported','preferences_match'])if(typeof value[key]==='boolean')result[key]=value[key];
  for(const key of ['reasons','content_flags','warnings'])if(Array.isArray(value[key]))result[key]=strings(value[key],16,300);
  return Object.keys(result).length?result:null;
}
function readyProjection(raw){
  if(!raw||typeof raw!=='object'||raw.confidence!=='supported')return null;
  const title=text(raw.title,300),author=text(raw.author,300),summary=text(raw.summary,6000),hook=text(raw.hook,1500),source_urls=sources(raw.source_urls);
  if(!title||!author||summary.length<60||hook.length<30||source_urls.length<2)return null;
  if(!source_urls.some(s=>['publisher','library'].includes(s.type))||!source_urls.some(s=>['review','library'].includes(s.type)))return null;
  if(!Number.isInteger(raw.original_year)||raw.original_year<1||raw.original_year>new Date().getFullYear()||!['fiction','nonfiction'].includes(raw.category)||!['standalone','series','unknown'].includes(raw.format))return null;
  const format_evidence=text(raw.format_evidence,3000);
  if(raw.format!=='unknown'&&!format_evidence)return null;
  if(raw.format==='series'&&(!text(raw.series_name,300)||!Number.isFinite(raw.volume)||raw.volume<=0))return null;
  if(raw.format==='unknown'&&(raw.series_name!=null||raw.volume!=null))return null;
  if(!Array.isArray(raw.content_flags))return null;
  const format_assessment=raw.format_assessment==null?null:assessment(raw.format_assessment);
  if(raw.format_assessment!=null&&!format_assessment)return null;
  const record={title,author,original_year:raw.original_year,category:raw.category,format:raw.format,summary,hook,source_urls,
    ...(typeof raw.catalog_work_id==='string'&&/^openlibrary:OL\d+W$/.test(raw.catalog_work_id)?{catalog_work_id:raw.catalog_work_id}:{}),aliases:strings(raw.aliases,20,300),topics:strings(raw.topics),content_flags:strings(raw.content_flags),confidence:'supported',
    format_evidence,...(format_assessment?{format_assessment}:{}),
    series_name:raw.format==='series'?text(raw.series_name,300):null,volume:raw.format==='series'?raw.volume:null,
    format_label:raw.format==='series'?`Series: book ${raw.volume}`:raw.format==='standalone'?'Standalone (explicit source evidence)':format_assessment?'Self-contained (editorial assessment)':'Format unconfirmed',
    verification:'Evidence-screened from cited sources; not full-book content verification.'};
  for(const key of ['semantic_validation','semantic_review','review_validation','validation']){
    const verdict=semanticVerdict(raw[key]);if(verdict)record[key]=verdict;
  }
  return record;
}
async function stableId(prefix,book){
  const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(identityKeys(book)[0]));
  return prefix+Array.from(new Uint8Array(bytes)).map(x=>x.toString(16).padStart(2,'0')).join('').slice(0,24);
}
async function existingTitles(db){
  const ready=await db.prepare(`SELECT title,author,record_json FROM pt_prepared_books_v1 ORDER BY CASE WHEN id LIKE 'supply-%' THEN 1 ELSE 0 END,ordinal DESC LIMIT ${EXISTING_LIMIT}`).all();
  const held=await db.prepare(`SELECT title,author,aliases_json FROM pt_supply_holds_v1 ORDER BY created_at DESC LIMIT ${EXISTING_LIMIT}`).all();
  return [...ready.results.map(row=>{let record={};try{record=JSON.parse(row.record_json);}catch{}
    return {title:row.title,author:row.author,aliases:strings(record.aliases,20,300),status:'ready'};}),
    ...held.results.map(row=>{let aliases=[];try{aliases=JSON.parse(row.aliases_json);}catch{}
      return {title:row.title,author:row.author,aliases:strings(aliases,20,300),status:'held'};})];
}
const HOLD_REASONS=new Set([
  'source_permission_unconfirmed','review_not_available','invalid_ready_record','known_excluded_work','duplicate','unsafe_or_insufficient_source_urls','insufficient_distinct_sources',
  'unsafe_source_url','unsafe_source_redirect','source_rate_limited','source_inaccessible','source_content_type','source_too_large',
  'source_body_unavailable','source_paywalled','source_identity_or_evidence_missing','source_prompt_injection','insufficient_actual_sources',
  'review_missing_or_ambiguous','deadline_exceeded','free_quota_exhausted','provider_unavailable','invalid_model_output',
  'title_author_mismatch','invalid_category','filter_category','invalid_original_year','filter_year','incomplete_synopsis','vague_hook',
  'vague_topics','missing_candid_content_notes','unsupported_full_book_guarantee','nonliteral_or_unfetched_evidence',
  'year_not_original_publication_witness','hook_not_grounded','excessive_source_quotation','missing_original_year_witness',
  'missing_hook_witness','missing_summary_witness','missing_category_witness','missing_content_assessment_witness',
  'conflicting_original_year','uncertain_content_assessment','blocked_theme_evidence','invalid_format_evidence',
  'missing_formal_format_witness','invalid_series_order','unknown_series_must_stay_unknown','unsupported_self_contained_assessment',
  'filter_series','filter_self_contained','copied_source_prose','unresolved_source_or_editorial_review'
]);
function holdReasons(raw){
  const reasons=Array.isArray(raw?.reasons)?raw.reasons:typeof raw?.reason==='string'?raw.reason.split(','):[];
  const safe=[...new Set(reasons.filter(reason=>HOLD_REASONS.has(reason)))].slice(0,12);
  return safe.length?safe:['unresolved_source_or_editorial_review'];
}
function errorState(error){
  const category=typeof error==='string'?error:error?.errorCategory||error?.category||error?.code;
  if(['quota_exhausted','quota','rate_limited','free_quota_exhausted'].includes(category))return 'quota_exhausted';
  if(['timed_out','timeout','deadline_exceeded'].includes(category))return 'timed_out';
  if(['source_unavailable','sources_unavailable','network_error','provider_unavailable','source_fetch_unavailable','source_inaccessible','source_rate_limited','source_body_unavailable','no_candidates'].includes(category))return 'source_unavailable';
  return 'failed';
}
async function finishFailure(db,id,state,time){
  const retry=time+BACKOFF_MS;
  await db.batch([
    stmt(db,`UPDATE pt_supply_jobs_v1 SET state=?,updated_at=?,retry_at=? WHERE id=? AND state IN ('queued','running') AND ${ACTIVE}`,state,time,retry,id,id,time),
    stmt(db,'UPDATE pt_supply_lease_v1 SET lease_until=?,next_allowed_at=? WHERE singleton=1 AND job_id=? AND lease_until>?',time,retry,id,time)
  ]);
}
async function runJob({env,filters,producer,id,now,discoverySequence}){
  const db=env.CATALOG_DB,time=now();
  const started=await stmt(db,`UPDATE pt_supply_jobs_v1 SET state='running',updated_at=? WHERE id=? AND ${ACTIVE}`,time,id,id,time).run();
  if(started.meta?.changes===0)return;
  const titles=await existingTitles(db);
  const controller=new AbortController();let timer;
  const timeout=new Promise((_,reject)=>{timer=setTimeout(()=>{controller.abort();reject({category:'timed_out'});},PRODUCER_MS);});
  let output;
  try{
    output=await Promise.race([Promise.resolve().then(()=>producer({env,filters,existingTitles:titles,deadlineMs:PRODUCER_MS,signal:controller.signal,maxCandidates:MAX_READY,discoverySequence})),timeout]);
  }catch(error){await finishFailure(db,id,errorState(error),now());return;}
  finally{clearTimeout(timer);}
  if(!output||typeof output!=='object'){await finishFailure(db,id,'failed',now());return;}
  const records=[],holds=[];
  for(const raw of (Array.isArray(output.readyRecords)?output.readyRecords:[]).slice(0,MAX_READY)){
    const record=readyProjection(raw);
    if(record){record.id=await stableId('supply-',record);records.push(record);}
    else if(raw?.title&&raw?.author)holds.push({title:raw.title,author:raw.author,aliases:raw.aliases,source_urls:raw.source_urls,reason:'invalid_ready_record'});
  }
  holds.push(...(Array.isArray(output.holds)?output.holds:[]).slice(0,MAX_HOLDS));
  let category=output.errorCategory;
  if(category==='no_supported_candidates'&&holds.length&&holds.every(hold=>holdReasons(hold).every(reason=>/^(?:source_|unsafe_source|insufficient_actual_sources|insufficient_distinct_sources|review_not_available)/.test(reason))))category='source_unavailable';
  await persistResult({db,id,records,holds:holds.slice(0,MAX_HOLDS),category,now});
}
async function persistResult({db,id,records,holds,category,now}){
  const time=now(),statements=[];
  const reserve=(book,owner,kind)=>{
    const keys=JSON.stringify([...new Set(identityKeys(book))]);
    // One INSERT reserves the entire identity set or none. A UNIQUE index also
    // protects against other writers, not only this process's in-memory snapshot.
    statements.push(stmt(db,`INSERT INTO pt_supply_identities_v1(identity_key,owner_id,disposition,job_id)
      SELECT value,?,?,? FROM json_each(?) WHERE ${ACTIVE}
      AND NOT EXISTS(SELECT 1 FROM pt_supply_identities_v1 WHERE identity_key IN (SELECT value FROM json_each(?)))`,owner,kind,id,keys,id,time,keys));
  };
  // Explicit holds win over accidental ready/held overlap from the same producer.
  for(const raw of holds){
    const book={title:text(raw?.title,300),author:text(raw?.author,300),aliases:strings(raw?.aliases,20,300)};
    if(!book.title||!book.author)continue;
    const owner=await stableId('hold-',book);
    reserve(book,owner,'held');
    const urls=(Array.isArray(raw.source_urls)?raw.source_urls:[]).map(x=>publicURL(typeof x==='string'?x:x?.url)).filter(Boolean).slice(0,8);
    // Hold reasons are intentionally categorical. Do not save raw source excerpts.
    const reasons=holdReasons(raw);
    statements.push(stmt(db,`INSERT INTO pt_supply_holds_v1(id,job_id,title,author,aliases_json,reasons_json,source_urls_json,created_at)
      SELECT ?,?,?,?,?,?,?,? WHERE ${ACTIVE} AND EXISTS(SELECT 1 FROM pt_supply_identities_v1 WHERE owner_id=? AND job_id=? AND disposition='held')
      AND NOT EXISTS(SELECT 1 FROM pt_supply_holds_v1 WHERE id=?)`,owner,id,book.title,book.author,JSON.stringify(book.aliases),JSON.stringify(reasons),JSON.stringify(urls),time,id,time,owner,id,owner));
  }
  // Prefer entry volumes within each new batch without moving previously paged rows.
  records.sort((a,b)=>Number(a.volume>1)-Number(b.volume>1));
  for(const book of records){
    reserve(book,book.id,'ready');
    statements.push(stmt(db,`INSERT INTO pt_prepared_books_v1(id,ordinal,title,author,original_year,category,format,series_position,assessed_self_contained,is_ready,record_json)
      SELECT ?,COALESCE((SELECT MAX(ordinal)+1 FROM pt_prepared_books_v1),0),?,?,?,?,?,?,?,1,?
      WHERE ${ACTIVE} AND EXISTS(SELECT 1 FROM pt_supply_identities_v1 WHERE owner_id=? AND job_id=? AND disposition='ready')
      AND NOT EXISTS(SELECT 1 FROM pt_prepared_books_v1 WHERE id=?)`,book.id,book.title,book.author,book.original_year,book.category,book.format,book.volume,book.format_assessment?.status==='self_contained'?1:0,JSON.stringify(book),id,time,book.id,id,book.id));
  }
  const added="(SELECT COUNT(*) FROM pt_prepared_books_v1 b WHERE EXISTS(SELECT 1 FROM pt_supply_identities_v1 i WHERE i.owner_id=b.id AND i.job_id=? AND i.disposition='ready'))";
  const held="(SELECT COUNT(*) FROM pt_supply_holds_v1 WHERE job_id=?)";
  const zeroState=category&&category!=='no_supported_candidates'?errorState(category):'held_no_ready',retry=time+(records.length?DEBOUNCE_MS:BACKOFF_MS);
  statements.push(stmt(db,`UPDATE pt_supply_jobs_v1 SET ready_added=${added},held_count=${held},
    state=CASE WHEN ${added}>0 THEN 'ready_added' ELSE ? END,
    updated_at=?,retry_at=? WHERE id=? AND ${ACTIVE}`,id,id,id,zeroState,time,retry,id,id,time));
  statements.push(stmt(db,`INSERT INTO pt_supply_metadata_v1(singleton,revision,updated_at)
    SELECT 1,1,? WHERE ${ACTIVE} AND ${added}>0
    ON CONFLICT(singleton) DO UPDATE SET revision=pt_supply_metadata_v1.revision+1,updated_at=excluded.updated_at`,time,id,time,id));
  statements.push(stmt(db,'UPDATE pt_supply_lease_v1 SET lease_until=?,next_allowed_at=? WHERE singleton=1 AND job_id=? AND lease_until>?',time,retry,id,time));
  await db.batch(statements);
}
