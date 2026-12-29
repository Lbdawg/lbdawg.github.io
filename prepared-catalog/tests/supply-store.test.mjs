import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {isSupplyConfigured,identityKeys,ensureSupply,getSupplyStatus} from '../worker/supply-store.mjs';
import {bookIdentityKeys} from '../client/prepared-feed.mjs';

function setup(){
  const sqlite=new DatabaseSync(':memory:');
  sqlite.exec(readFileSync(new URL('../worker/schema.sql',import.meta.url),'utf8'));
  sqlite.exec(readFileSync(new URL('../worker/supply-schema.sql',import.meta.url),'utf8'));
  sqlite.exec("INSERT INTO pt_prepared_metadata_v1 VALUES('version','fixed-base'); CREATE TABLE unrelated_user_data(value TEXT); INSERT INTO unrelated_user_data VALUES('untouched');");
  let writes=0;
  const d1={prepare(sql){let values=[];const s={sql,bind(...v){values=v;return s;},async first(){return sqlite.prepare(sql).get(...values)||null;},async all(){return {results:sqlite.prepare(sql).all(...values)};},async run(){writes++;const r=sqlite.prepare(sql).run(...values);return {success:true,meta:{changes:Number(r.changes),last_row_id:Number(r.lastInsertRowid)}};},execute(){writes++;return sqlite.prepare(sql).run(...values);}};return s;},async batch(statements){sqlite.exec('BEGIN');try{const out=statements.map(s=>{const r=s.execute();return {success:true,meta:{changes:Number(r.changes)}};});sqlite.exec('COMMIT');return out;}catch(e){sqlite.exec('ROLLBACK');throw e;}}};
  const env={SUPPLY_ENABLED:'true',WORKERS_FREE_CONFIRMED:'true',CATALOG_DB:d1,AI:{run(){throw new Error('Tests must not invoke AI');}}};
  const promises=[],context={waitUntil(p){promises.push(p);}},now=()=>1_000_000;
  const flush=async()=>{for(let i=0;i<promises.length;i++)await promises[i];};
  const seed=book=>{
    sqlite.prepare('INSERT INTO pt_prepared_books_v1 VALUES(?,?,?,?,?,?,?,?,?,?,?)').run(book.id,sqlite.prepare('SELECT COUNT(*) AS n FROM pt_prepared_books_v1').get().n,book.title,book.author,book.original_year,book.category,book.format,book.volume||null,book.format_assessment?.status==='self_contained'?1:0,1,JSON.stringify(book));
    for(const key of new Set(identityKeys(book)))sqlite.prepare("INSERT OR IGNORE INTO pt_supply_identities_v1 VALUES(?,?,'ready',NULL)").run(key,book.id);
  };
  return {sqlite,d1,env,context,now,flush,seed,writes:()=>writes};
}
const book=(title='A New Book',extra={})=>({title,author:'Test Author',original_year:2010,category:'fiction',format:'unknown',series_name:null,volume:null,summary:'A source-reviewed account of independent adults developing a fascinating project and discovering ordinary complications. Their working lives and friendships provide the concrete story.',hook:'The book explores unusual dictionary work through the daily decisions of adult colleagues.',source_urls:[{url:'https://publisher.example/books/new',type:'publisher'},{url:'https://review.example/books/new',type:'review'}],content_flags:['Adult professional and friendship themes are central.'],topics:['dictionary making','adult colleagues'],confidence:'supported',format_evidence:'The sources do not establish formal standalone or series membership.',...extra});
const output=(readyRecords=[],holds=[],errorCategory=null)=>({readyRecords,holds,errorCategory,stats:{}});
const rows=(s,table)=>s.sqlite.prepare(`SELECT * FROM ${table}`).all();

for(const [name,change]of [['missing free confirmation',e=>delete e.WORKERS_FREE_CONFIRMED],['false confirmation',e=>e.WORKERS_FREE_CONFIRMED='false'],['no AI',e=>delete e.AI],['nonfunction AI',e=>e.AI={run:true}],['disabled',e=>e.SUPPLY_ENABLED='false'],['no DB',e=>delete e.CATALOG_DB]]){
 test(`${name}: disabled without writes or producer calls`,async()=>{const s=setup();change(s.env);let calls=0;
   assert.equal(isSupplyConfigured(s.env),false);
   assert.deepEqual(await ensureSupply({...s,producer:async()=>{calls++;return output();}}),{configured:false,state:'disabled'});
   assert.deepEqual(await getSupplyStatus(s),{configured:false,state:'disabled'});assert.equal(calls,0);assert.equal(s.writes(),0);s.sqlite.close();});
}
test('missing execution context or injected producer never fabricates a queue',async()=>{const s=setup();assert.deepEqual(await ensureSupply({env:s.env,producer:()=>output()}),{configured:false,state:'disabled'});assert.deepEqual(await ensureSupply({env:s.env,context:s.context}),{configured:false,state:'disabled'});assert.equal(s.writes(),0);s.sqlite.close();});
test('identity normalization exactly matches client, including aliases and accents',()=>{for(const b of [book('Café: Déjà-vu!',{author:'José M. Smith',aliases:['CAFE deja vu','A Different Édition','']}),book('日本語',{author:'A. Writer'}),book('  Work & Life  ')])assert.deepEqual(identityKeys(b),bookIdentityKeys(b));});

test('concurrent feed calls claim one global job, one producer invocation and one filter position',async()=>{const s=setup();let calls=0,release;const paused=new Promise(r=>release=r);const producer=async args=>{calls++;assert.ok(args.signal instanceof AbortSignal);assert.equal(args.maxCandidates,16);assert.equal(args.discoverySequence,0);await paused;return output([book()]);};
 const responses=await Promise.all(Array.from({length:12},(_,i)=>ensureSupply({...s,filters:{category:i%2?'nonfiction':'fiction'},producer})));
 assert.equal(new Set(responses.map(x=>x.jobId)).size,1);assert.equal(calls,1);assert.equal(rows(s,'pt_supply_jobs_v1').length,1);
 assert.equal(rows(s,'pt_supply_job_discovery_v1').length,1);assert.deepEqual(rows(s,'pt_supply_filter_cursors_v1').map(r=>[JSON.parse(r.filter_key),r.next_sequence]),[[['fiction','all','all','all'],1]]);
 release();await s.flush();const status=await getSupplyStatus(s);assert.equal(status.state,'ready_added');assert.equal(status.readyAdded,1);assert.equal(rows(s,'pt_prepared_books_v1').length,1);s.sqlite.close();});

test('new source-supported records append stably, preserve qualified format and trusted review result',async()=>{const s=setup();s.seed(book('Earlier Book',{id:'earlier'}));
 const newBook=book('Different Work',{aliases:['Other Edition','Une autre édition'],format_assessment:{status:'self_contained',evidence_level:'editorial_assessment',reason:'The cited review describes a complete narrative with an independently introduced cast and a bounded project, supporting this qualified editorial assessment.',source_urls:['https://review.example/books/new']},semantic_validation:{status:'supported',passed:true,version:'review-v1',prompt:'do not retain'},prompt:'secret prompt',credentials:'password',evidence:[{quote:'a copyrighted source excerpt'}]});
 const r=await ensureSupply({...s,producer:async()=>output([newBook])});assert.equal(r.state,'queued');await s.flush();
 const saved=rows(s,'pt_prepared_books_v1');assert.equal(saved.length,2);assert.deepEqual(saved.map(x=>x.ordinal),[0,1]);const publicBook=JSON.parse(saved[1].record_json);
 assert.equal(publicBook.format,'unknown');assert.equal(saved[1].assessed_self_contained,1);assert.equal(publicBook.format_assessment.status,'self_contained');assert.match(publicBook.format_label,/editorial assessment/);assert.deepEqual(publicBook.semantic_validation,{status:'supported',version:'review-v1',passed:true});
 for(const key of identityKeys(newBook))assert.ok(s.sqlite.prepare('SELECT * FROM pt_supply_identities_v1 WHERE identity_key=?').get(key));
 assert.equal(s.sqlite.prepare("SELECT value FROM pt_prepared_metadata_v1 WHERE key='version'").get().value,'fixed-base');assert.equal(rows(s,'pt_supply_metadata_v1')[0].revision,1);
 assert.equal(rows(s,'unrelated_user_data')[0].value,'untouched');assert.doesNotMatch(JSON.stringify(saved),/secret prompt|password|copyrighted source excerpt/);s.sqlite.close();});

test('known editions, aliases and duplicates within one batch never repeat',async()=>{const s=setup();s.seed(book('Original Title',{id:'old',aliases:['Translated Title']}));
 await ensureSupply({...s,producer:async()=>output([book('Translated Title'),book('Original Title'),book('Different',{aliases:['Translated Title']}),book('New Unique',{aliases:['Another Unique']}),book('Another Unique'),book('New Unique')])});await s.flush();
 assert.deepEqual(rows(s,'pt_prepared_books_v1').map(x=>x.title),['Original Title','New Unique']);assert.equal((await getSupplyStatus(s)).readyAdded,1);s.sqlite.close();});

test('explicit unresolved holds win overlap, never enter feed, and reserve aliases',async()=>{const s=setup();await ensureSupply({...s,producer:async()=>output([book('Unsafe Unresolved')],[{...book('Unsafe Unresolved'),aliases:['Other Hold Title'],reason:'Ambiguous content assessment: full article must not be retained',source_urls:['https://review.example/hold?token=SECRET']}])});await s.flush();
 const status=await getSupplyStatus(s);assert.equal(status.state,'held_no_ready');assert.equal(status.readyAdded,0);assert.equal(status.heldCount,1);assert.equal(rows(s,'pt_prepared_books_v1').length,0);assert.equal(rows(s,'pt_supply_metadata_v1').length,0);
 assert.doesNotMatch(JSON.stringify(rows(s,'pt_supply_holds_v1')),/SECRET|full article/);
 await ensureSupply({...s,now:()=>1_020_000,force:true,producer:async()=>output([book('Other Hold Title')])});await s.flush();assert.equal(rows(s,'pt_prepared_books_v1').length,0);s.sqlite.close();});

test('invalid/unreviewed records cannot become ready',async()=>{const s=setup();await ensureSupply({...s,producer:async()=>output([book('Raw hold',{confidence:'hold'}),book('One source',{source_urls:[{url:'https://publisher.example/book',type:'publisher'}]}),book('Guessed standalone',{format:'standalone',format_evidence:''}),book('Incomplete',{summary:''}),book('Missing series order',{format:'series'})])});await s.flush();assert.equal(rows(s,'pt_prepared_books_v1').length,0);assert.equal((await getSupplyStatus(s)).state,'held_no_ready');assert.equal((await getSupplyStatus(s)).heldCount,5);s.sqlite.close();});

test('expired lease is recoverable; old work cannot persist after lease loss',async()=>{const s=setup();s.sqlite.prepare('INSERT INTO pt_supply_lease_v1 VALUES(1,?,?,?)').run('expired',900_000,900_000);s.sqlite.prepare("INSERT INTO pt_supply_jobs_v1 VALUES(?,'running',0,0,?,0,0,0)").run('expired',900_000);
 assert.equal((await getSupplyStatus({...s,jobId:'expired'})).state,'timed_out');await ensureSupply({...s,producer:async()=>output([book()])});await s.flush();assert.equal((await getSupplyStatus(s)).state,'ready_added');assert.equal(rows(s,'pt_supply_jobs_v1')[0].state,'timed_out');s.sqlite.close();});

test('a stale slow job cannot write after another lease owner wins',async()=>{const s=setup();let release;const paused=new Promise(r=>release=r);const first=await ensureSupply({...s,producer:async()=>{await paused;return output([book('Obsolete')]);}});
 const second=await ensureSupply({...s,now:()=>1_061_000,producer:async()=>output([book('Current')])});release();await s.flush();assert.notEqual(first.jobId,second.jobId);assert.deepEqual(rows(s,'pt_prepared_books_v1').map(x=>x.title),['Current']);assert.equal((await getSupplyStatus({...s,jobId:first.jobId,now:()=>1_061_000})).state,'timed_out');s.sqlite.close();});

for(const category of ['quota_exhausted','free_quota_exhausted','source_unavailable','timed_out','deadline_exceeded'])test(`provider category ${category} stays explicit, with short retry backoff`,async()=>{const s=setup();let calls=0;const producer=async()=>{calls++;return output([],[],category);};await ensureSupply({...s,producer});await s.flush();const status=await getSupplyStatus(s);assert.equal(status.state,category==='free_quota_exhausted'?'quota_exhausted':category==='deadline_exceeded'?'timed_out':category);assert.equal(status.readyAdded,0);assert.ok(status.retryAfterMs>0&&status.retryAfterMs<=15_000);
 await ensureSupply({...s,producer,force:true});assert.equal(calls,1);await ensureSupply({...s,producer,force:true,now:()=>1_016_000});await s.flush();assert.equal(calls,2);s.sqlite.close();});

test('an uncooperative producer is bounded to 25 seconds and cannot write late',async t=>{t.mock.timers.enable({apis:['setTimeout']});const s=setup();let started,release;const signal=new Promise(r=>started=r),paused=new Promise(r=>release=r);let aborted=false;
 await ensureSupply({...s,producer:async args=>{args.signal.addEventListener('abort',()=>aborted=true);started();await paused;return output([book('Too Late')]);}});await signal;t.mock.timers.tick(25_000);await s.flush();assert.equal((await getSupplyStatus(s)).state,'timed_out');assert.equal(aborted,true);release();await Promise.resolve();assert.equal(rows(s,'pt_prepared_books_v1').length,0);s.sqlite.close();});

test('inventory threshold uses matching filters; force bypasses threshold but not global lease',async()=>{const s=setup();for(let i=0;i<48;i++)s.seed(book('Prepared '+i,{id:'p'+i,category:'nonfiction'}));let calls=0;const producer=async()=>{calls++;return output();};assert.equal((await ensureSupply({...s,filters:{category:'nonfiction'},producer})).state,'inventory_sufficient');assert.equal(calls,0);await ensureSupply({...s,filters:{category:'fiction'},producer});await s.flush();assert.equal(calls,1);await ensureSupply({...s,filters:{category:'nonfiction'},force:true,producer,now:()=>1_016_000});await s.flush();assert.equal(calls,2);s.sqlite.close();});

test('existing-title metadata is bounded and excludes saved, seen, provider credentials and proofs',async()=>{const s=setup();s.seed(book('Existing',{id:'existing',aliases:['Edition'],secret:'bad',evidence:['copyright']}));let metadata;await ensureSupply({...s,filters:{seen:['private'],saved:['private'],apiKey:'SECRET'},producer:async args=>{metadata=args;return output();}});await s.flush();assert.deepEqual(metadata.existingTitles,[{title:'Existing',author:'Test Author',aliases:['Edition'],status:'ready'}]);assert.doesNotMatch(JSON.stringify(metadata.filters),/private|SECRET/);const status=await getSupplyStatus(s);assert.deepEqual(Object.keys(status).sort(),['configured','heldCount','jobId','readyAdded','retryAfterMs','state'].sort());assert.equal((await getSupplyStatus({...s,jobId:'unknown'})).state,'not_found');s.sqlite.close();});

test('source failures do not record raw exceptions, and migrations preserve unrelated tables',async()=>{const s=setup();await ensureSupply({...s,producer:async()=>{throw new Error('password=NEVER_STORE article text');}});await s.flush();assert.equal((await getSupplyStatus(s)).state,'failed');s.sqlite.exec(readFileSync(new URL('../worker/supply-schema.sql',import.meta.url),'utf8'));assert.equal(rows(s,'unrelated_user_data')[0].value,'untouched');assert.doesNotMatch(JSON.stringify(rows(s,'pt_supply_jobs_v1')),/NEVER_STORE|article text/);s.sqlite.close();});

test('quota and timeout states are not hidden by accompanying held proposals',async()=>{for(const [category,state]of [['free_quota_exhausted','quota_exhausted'],['deadline_exceeded','timed_out'],['provider_unavailable','source_unavailable']]){const s=setup();await ensureSupply({...s,producer:async()=>output([],[{title:'Unresolved',author:'Test Writer',reason:category}],category)});await s.flush();const status=await getSupplyStatus(s);assert.equal(status.state,state);assert.equal(status.heldCount,1);assert.equal(status.readyAdded,0);s.sqlite.close();}});

test('source retrieval failures with held leads remain source_unavailable, not successful review',async()=>{const s=setup();await ensureSupply({...s,producer:async()=>output([],[{title:'Unreachable',author:'Test Writer',reason:'source_paywalled'}],'no_supported_candidates')});await s.flush();assert.equal((await getSupplyStatus(s)).state,'source_unavailable');assert.deepEqual(JSON.parse(rows(s,'pt_supply_holds_v1')[0].reasons_json),['source_paywalled']);s.sqlite.close();});

test('persistence batch rolls back identities and ready rows together if insert fails',async()=>{const s=setup();s.sqlite.exec("CREATE TRIGGER simulate_storage_failure BEFORE INSERT ON pt_prepared_books_v1 BEGIN SELECT RAISE(ABORT,'fixture failure'); END;");await ensureSupply({...s,producer:async()=>output([book()])});await s.flush();assert.equal((await getSupplyStatus(s)).state,'failed');assert.equal(rows(s,'pt_prepared_books_v1').length,0);assert.equal(rows(s,'pt_supply_identities_v1').length,0);assert.equal(rows(s,'pt_supply_metadata_v1').length,0);s.sqlite.close();});

test('subsequent successful jobs increment separate revision without changing base version',async()=>{const s=setup();await ensureSupply({...s,producer:async()=>output([book('First Added')])});await s.flush();await ensureSupply({...s,now:()=>1_016_000,producer:async()=>output([book('Second Added')])});await s.flush();assert.deepEqual(rows(s,'pt_prepared_books_v1').map(x=>[x.title,x.ordinal]),[['First Added',0],['Second Added',1]]);assert.equal(rows(s,'pt_supply_metadata_v1')[0].revision,2);assert.equal(rows(s,'pt_prepared_metadata_v1')[0].value,'fixed-base');s.sqlite.close();});


test('discovery sequence persists per normalized explicit filters across interleaving, reloads and schema reapplication',async()=>{const s=setup(),sequences=[];let tick=1_000_000;
 const producer=async args=>{sequences.push([args.filters.category,args.discoverySequence]);return output();};
 const run=async(filters,ensure=ensureSupply)=>{await ensure({...s,env:{...s.env},filters,now:()=>tick,producer,force:true});await s.flush();tick+=16_000;};
 await run({category:'fiction',seen:['private'],saved:['private'],cursor:'99'});
 await run({category:'nonfiction'});
 const assignments=rows(s,'pt_supply_job_discovery_v1'),cursors=rows(s,'pt_supply_filter_cursors_v1');
 for(let i=0;i<2;i++)s.sqlite.exec(readFileSync(new URL('../worker/supply-schema.sql',import.meta.url),'utf8'));
 assert.deepEqual(rows(s,'pt_supply_job_discovery_v1'),assignments);assert.deepEqual(rows(s,'pt_supply_filter_cursors_v1'),cursors);
 const fresh=await import('../worker/supply-store.mjs?filter-cursor-reload');
 await run(new URLSearchParams('category=fiction&format=all&decade=all&era=all&limit=1&cursor=4'),fresh.ensureSupply);
 await run({category:'nonfiction',format:'',decade:'',era:''},fresh.ensureSupply);
 assert.deepEqual(sequences,[['fiction',0],['nonfiction',0],['fiction',1],['nonfiction',1]]);
 assert.deepEqual(rows(s,'pt_supply_filter_cursors_v1').map(r=>r.next_sequence),[2,2]);
 assert.equal(rows(s,'pt_supply_job_discovery_v1').length,4);assert.doesNotMatch(JSON.stringify(rows(s,'pt_supply_filter_cursors_v1')),/private|cursor|limit|seen|saved/);s.sqlite.close();});

test('category, format, decade and era each define independent exact discovery cursors',async()=>{const s=setup(),sequences=[];let tick=1_000_000;
 const filters=[{}, {category:'fiction'}, {format:'standalone'}, {format:'series'}, {decade:'1930'}, {era:'early'}, {decade:'1930',era:'early'}, {}];
 for(const filter of filters){await ensureSupply({...s,filters:filter,now:()=>tick,producer:async args=>{sequences.push(args.discoverySequence);return output();}});await s.flush();tick+=16_000;}
 assert.deepEqual(sequences,[0,0,0,0,0,0,0,1]);assert.equal(rows(s,'pt_supply_filter_cursors_v1').length,7);s.sqlite.close();});

test('legacy global jobs do not skip a new filter and discovery has no fixed four-page cap',async()=>{const s=setup(),sequences=[];let tick=1_000_000;
 for(let i=0;i<100;i++)s.sqlite.prepare("INSERT INTO pt_supply_jobs_v1 VALUES(?,'held_no_ready',0,0,0,0,0,0)").run('legacy-'+i);
 for(let i=0;i<7;i++){await ensureSupply({...s,filters:{category:'nonfiction',decade:'1930'},now:()=>tick,producer:async args=>{sequences.push(args.discoverySequence);return output();}});await s.flush();tick+=16_000;}
 assert.deepEqual(sequences,[0,1,2,3,4,5,6]);assert.equal(rows(s,'pt_supply_jobs_v1').length,107);assert.equal(rows(s,'pt_supply_job_discovery_v1').length,7);s.sqlite.close();});

test('claim and filter position roll back together when assignment storage fails',async()=>{const s=setup();let calls=0;const sequences=[];
 const producer=async args=>{calls++;sequences.push(args.discoverySequence);return output();};
 s.sqlite.exec("CREATE TRIGGER simulate_assignment_failure BEFORE INSERT ON pt_supply_job_discovery_v1 BEGIN SELECT RAISE(ABORT,'fixture failure'); END;");
 assert.equal((await ensureSupply({...s,producer})).state,'failed');await s.flush();assert.equal(calls,0);
 for(const table of ['pt_supply_lease_v1','pt_supply_jobs_v1','pt_supply_filter_cursors_v1','pt_supply_job_discovery_v1'])assert.equal(rows(s,table).length,0);
 s.sqlite.exec('DROP TRIGGER simulate_assignment_failure');await ensureSupply({...s,producer});await s.flush();assert.deepEqual(sequences,[0]);s.sqlite.close();});

test('failed sources consume only their claimed filter position and debounce losers consume none',async()=>{const s=setup(),sequences=[];
 const producer=async args=>{sequences.push(args.discoverySequence);throw {category:'source_unavailable'};};
 await ensureSupply({...s,producer});await s.flush();assert.equal((await getSupplyStatus(s)).state,'source_unavailable');
 await ensureSupply({...s,producer,force:true});await s.flush();
 await ensureSupply({...s,filters:{category:'nonfiction'},producer,force:true});await s.flush();
 assert.deepEqual(rows(s,'pt_supply_filter_cursors_v1').map(r=>r.next_sequence),[1]);assert.equal(rows(s,'pt_supply_job_discovery_v1').length,1);
 await ensureSupply({...s,now:()=>1_016_000,producer});await s.flush();assert.deepEqual(sequences,[0,1]);s.sqlite.close();});

test('stale lease failure cannot reassign or advance discovery after replacement wins',async()=>{const s=setup(),sequences=[];let release;
 const paused=new Promise(r=>release=r);
 const first=await ensureSupply({...s,producer:async args=>{sequences.push(args.discoverySequence);await paused;throw {category:'source_unavailable'};}});
 const firstAssignment=rows(s,'pt_supply_job_discovery_v1')[0];
 const second=await ensureSupply({...s,now:()=>1_061_000,producer:async args=>{sequences.push(args.discoverySequence);return output([book('Replacement')]);}});
 release();await s.flush();assert.notEqual(first.jobId,second.jobId);
 assert.deepEqual(rows(s,'pt_supply_job_discovery_v1')[0],firstAssignment);assert.deepEqual(rows(s,'pt_supply_filter_cursors_v1').map(r=>r.next_sequence),[2]);
 assert.equal((await getSupplyStatus({...s,jobId:first.jobId,now:()=>1_061_000})).state,'timed_out');
 await ensureSupply({...s,now:()=>1_077_000,producer:async args=>{sequences.push(args.discoverySequence);return output();}});await s.flush();assert.deepEqual(sequences,[0,1,2]);s.sqlite.close();});


test('canonical work identity prevents recycling across titles, editions and author variants',async()=>{const s=setup();s.seed(book('Initial title',{id:'initial',catalog_work_id:'openlibrary:OL123W'}));await ensureSupply({...s,producer:async()=>output([book('Different edition title',{author:'Different Author Rendering',catalog_work_id:'openlibrary:OL123W'}),book('Truly new work',{catalog_work_id:'openlibrary:OL456W'})])});await s.flush();assert.deepEqual(rows(s,'pt_prepared_books_v1').map(r=>r.title),['Initial title','Truly new work']);assert.equal((await getSupplyStatus(s)).readyAdded,1);assert.equal(JSON.parse(rows(s,'pt_prepared_books_v1')[1].record_json).catalog_work_id,'openlibrary:OL456W');s.sqlite.close();});
