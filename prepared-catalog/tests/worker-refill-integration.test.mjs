import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {setImmediate as immediate} from 'node:timers/promises';
import {createWorker} from '../worker/index.mjs';
import {identityKeys} from '../worker/supply-store.mjs';
import {PreparedFeed,bookIdentityKeys} from '../client/prepared-feed.mjs';

// Integration fixtures only: the producer's review verdict is intentionally mocked.
// These reserved .example URLs and invented books are never fetched or deployed.
const seedSQL=readFileSync(new URL('../worker/seed.sql',import.meta.url),'utf8');
const supplySchema=readFileSync(new URL('../worker/supply-schema.sql',import.meta.url),'utf8');
const filters={category:'both',format:'all',decade:'all',era:'all'};
const fixture=(n,extra={})=>({
  title:`Fictitious Local Integration Work ${n}`,author:'Fictitious Integration Author',
  original_year:2014,category:'fiction',format:'unknown',series_name:null,volume:null,
  summary:'An invented adult archivist catalogs an imaginary collection of everyday objects while colleagues compare their quiet working routines. This synopsis is a local test fixture, not a real recommendation.',
  hook:'An invented archive organizes ordinary objects according to the working habits of its adult colleagues.',
  source_urls:[{url:`https://publisher.example/local-fixtures/${n}`,type:'publisher'},{url:`https://review.example/local-fixtures/${n}`,type:'review'}],
  topics:['invented archive','adult working routines'],content_flags:['Fictitious local test record.'],
  confidence:'supported',format_evidence:'Fixture sources intentionally leave formal series membership unconfirmed.',
  semantic_validation:{status:'supported',passed:true,validator:'mock-local-fixture'},...extra
});
const result=(readyRecords=[],holds=[],errorCategory=null)=>({readyRecords,holds,errorCategory});
const deferred=()=>{let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve};};

// Execute every statement in real SQLite. D1 batch semantics require a single
// atomic transaction, including rollback of earlier successful statements.
function sqliteD1(sqlite){
  const counters={writes:0,batches:0,rollbacks:0};
  const wrap=sql=>{
    const make=values=>({
      sql,values,
      bind(...bound){return make(bound);},
      async first(column){const row=sqlite.prepare(sql).get(...values);return column?(row?.[column]??null):(row??null);},
      async all(){return {success:true,results:sqlite.prepare(sql).all(...values),meta:{}};},
      execute(){counters.writes++;const out=sqlite.prepare(sql).run(...values);return {success:true,results:[],meta:{changes:Number(out.changes),last_row_id:Number(out.lastInsertRowid)}};},
      async run(){return this.execute();}
    });
    return make([]);
  };
  return {counters,prepare:wrap,async batch(statements){
    counters.batches++;sqlite.exec('BEGIN IMMEDIATE');
    try{const results=statements.map(statement=>statement.execute());sqlite.exec('COMMIT');return results;}
    catch(error){sqlite.exec('ROLLBACK');counters.rollbacks++;throw error;}
  }};
}
function harness(t,producer=async()=>result()){
  const sqlite=new DatabaseSync(':memory:');
  sqlite.exec(seedSQL);sqlite.exec(supplySchema);
  const d1=sqliteD1(sqlite),tasks=[],calls=[];let aiCalls=0,producerCalls=0;
  const env={CATALOG_DB:d1,SUPPLY_ENABLED:'true',WORKERS_FREE_CONFIRMED:'true',ALLOWED_ORIGINS:'https://lbdawg.github.io',AI:{run(){aiCalls++;throw new Error('Real inference is forbidden in this integration test.');}}};
  const context={waitUntil(task){tasks.push(task);}};
  const worker=createWorker({producer:async args=>{producerCalls++;return producer(args);}});
  const dispatch=async(path,options={},execution=context)=>{
    const request=new Request(new URL(path,'https://worker.example'),options);
    calls.push({url:request.url,method:request.method,body:options.body});
    return worker.fetch(request,env,execution);
  };
  const get=async(path,execution=context)=>{const response=await dispatch(path,{},execution);assert.equal(response.status,200,await response.clone().text());return response.json();};
  const post=async(body=filters,headers={},execution=context)=>dispatch('/api/replenish',{method:'POST',headers:{'Content-Type':'application/json',Origin:'https://lbdawg.github.io',...headers},body:JSON.stringify(body)},execution);
  const flush=async()=>{for(let index=0;index<tasks.length;index++)await tasks[index];};
  const unlock=()=>sqlite.exec('UPDATE pt_supply_lease_v1 SET lease_until=0,next_allowed_at=0');
  t.after(async()=>{await flush();assert.equal(aiCalls,0,'mock producer must never call AI.run');sqlite.close();});
  return {sqlite,d1,env,context,dispatch,get,post,flush,unlock,calls,tasks,producerCalls:()=>producerCalls};
}
const scalar=(s,sql)=>Object.values(s.sqlite.prepare(sql).get())[0];

// Only the poll delay is accelerated; HTTP responses, SQL, DTOs, paging,
// duplicate admission and the PreparedFeed state machine are the real modules.
function client(t,s,onState=()=>{},afterSupplyResponse=async()=>{}){
  const feed=new PreparedFeed({endpoint:'https://worker.example/api/feed',timeoutMs:1000,pollBudgetMs:1500,pollIntervalMs:1,onState,
    fetcher:async(url,options)=>{const response=await s.dispatch(url,options);if(new URL(url).pathname==='/api/supply')await afterSupplyResponse(response.clone());return response;}});
  feed.wait=async(ms,signal)=>{assert(ms>=0);assert.equal(signal.aborted,false);await immediate();};
  t.after(()=>feed.dispose());
  return feed;
}

test('real SQLite D1 shim rolls back a whole batch, not merely the failing statement',async t=>{
  const s=harness(t);s.sqlite.exec('CREATE TABLE local_atomicity_fixture(id INTEGER PRIMARY KEY)');
  await assert.rejects(s.d1.batch([s.d1.prepare('INSERT INTO local_atomicity_fixture VALUES(?)').bind(1),s.d1.prepare('INSERT INTO local_atomicity_fixture VALUES(?)').bind(1)]),/UNIQUE/);
  assert.equal(scalar(s,'SELECT COUNT(*) FROM local_atomicity_fixture'),0);
  assert.equal(s.d1.counters.rollbacks,1);
});

test('real worker API and PreparedFeed poll a mocked review, preserve all original 35, and deliver unseen supported fixture books beyond them',async t=>{
  const gate=deferred();t.after(()=>gate.resolve());let suppliedExisting;
  const added=Array.from({length:14},(_,n)=>fixture(n,n===0?{format:'series',series_name:'Fictitious Test Sequence',volume:2,format_evidence:'The local fixture explicitly declares this to be volume two.'}:{}));
  const s=harness(t,async args=>{suppliedExisting=args.existingTitles;await gate.promise;return result(added);});
  const original=s.sqlite.prepare('SELECT id FROM pt_prepared_books_v1 ORDER BY ordinal').all().map(row=>row.id);
  assert.equal(original.length,35,'integration must begin with the generated original 35-book seed');
  const states=[],polled=[];
  const feed=client(t,s,state=>states.push(state),async response=>{
    const dto=await response.json();polled.push(dto);
    if(polled.length===1){assert(['queued','running'].includes(dto.state));gate.resolve();await s.flush();}
  });
  await feed.reset(filters);const baseVersion=feed.version;
  assert.equal(feed.queue.length,24);assert.equal(feed.supplyPending,true);
  await feed.supplyTask;
  assert(polled.some(dto=>dto.state==='ready_added'&&dto.readyAdded===14));
  assert.equal(s.producerCalls(),1);assert.equal(suppliedExisting.length,35);
  assert.equal(feed.version,baseVersion);assert.equal(feed.error,null);
  const delivered=Array.from({length:36},()=>feed.next());
  assert(delivered.every(Boolean));assert.deepEqual(delivered.slice(0,35).map(book=>book.id),original);
  assert.equal(new Set(delivered.map(book=>book.id)).size,36);
  const deliveredIdentities=new Set();
  for(const book of delivered){for(const key of new Set(bookIdentityKeys(book))){assert(!deliveredIdentities.has(key),'no edition or alias may repeat a delivered work');deliveredIdentities.add(key);}}
  assert.match(delivered[35].title,/Fictitious Local Integration Work/);
  assert(delivered.every(book=>book.confidence==='supported'));
  assert(states.some(state=>state.replenishment.state==='ready_added'&&state.replenishment.readyAdded===14));
  assert(!states.some(state=>state.replenishment.state==='failed'),'inventory_sufficient is idle, not a failed refill');
  const health=await s.get('/api/health');assert.equal(health.totalPrepared,49);assert.equal(health.revision,1);assert.equal(health.version,baseVersion);
  const page=await s.get('/api/feed?cursor=35&limit=24&version='+encodeURIComponent(baseVersion));
  assert.equal(page.books.length,14);assert.equal(page.revision,1);assert.equal(page.version,baseVersion);assert.equal(page.resumeCursor,'49');
  // Later series volumes are deliberately moved behind first/unknown volumes
  // within the incoming batch before stable append-only ordinals are assigned.
  assert.deepEqual(page.books.map(book=>book.title),[...added.slice(1),added[0]].map(book=>book.title));
  assert.equal(s.calls.filter(call=>call.method==='POST').length,0,'initial queued job is polled without posting history or a redundant refill');
  assert(s.calls.filter(call=>new URL(call.url).pathname==='/api/supply').every(call=>new URL(call.url).searchParams.has('jobId')));
  feed.dispose();
});

test('concurrent API GETs and POSTs share one durable job and one mocked producer invocation',async t=>{
  const gate=deferred();t.after(()=>gate.resolve());
  const s=harness(t,async()=>{await gate.promise;return result([fixture('concurrent')]);});
  const responses=await Promise.all(Array.from({length:12},(_,n)=>n%2?s.post().then(response=>response.json()):s.get('/api/feed?limit=1').then(data=>data.replenishment)));
  assert.equal(new Set(responses.map(dto=>dto.jobId)).size,1);assert(responses.every(dto=>dto.configured&&['queued','running'].includes(dto.state)));
  assert.equal(s.producerCalls(),1);assert.equal(scalar(s,'SELECT COUNT(*) FROM pt_supply_jobs_v1'),1);assert.equal(s.tasks.length,1);
  const jobId=responses[0].jobId;const running=await s.get('/api/supply?jobId='+jobId);assert(['queued','running'].includes(running.state));
  gate.resolve();await s.flush();
  const completed=await s.get('/api/supply?jobId='+jobId);assert.equal(completed.jobId,jobId);assert.equal(completed.state,'ready_added');assert.equal(completed.readyAdded,1);
  assert.equal(scalar(s,'SELECT COUNT(*) FROM pt_prepared_books_v1'),36);
});

test('two successful API refills increment exposed revision while base version and append cursor stay stable',async t=>{
  let sequence=0;const s=harness(t,async()=>result([fixture('revision-'+(++sequence))]));
  const base=await s.get('/api/health');
  for(let revision=1;revision<=2;revision++){
    s.unlock();const response=await s.post();assert.equal(response.status,200);const queued=await response.json();assert.equal(queued.state,'queued');await s.flush();
    const status=await s.get('/api/supply?jobId='+queued.jobId);assert.equal(status.state,'ready_added');assert.equal(status.readyAdded,1);
    // No background inference while inspecting the newly persisted inventory.
    const feed=await s.get('/api/feed?cursor=35&version='+encodeURIComponent(base.version),null);
    assert.equal(feed.version,base.version);assert.equal(feed.revision,revision);assert.equal(feed.books.length,revision);assert.equal(feed.resumeCursor,String(35+revision));
    const health=await s.get('/api/health');assert.equal(health.revision,revision);assert.equal(health.version,base.version);assert.equal(health.totalPrepared,35+revision);
  }
  assert.equal(s.producerCalls(),2);
});

test('generated seed reserves every original title and alias; renamed editions cannot enter ready inventory',async t=>{
  let candidates;const s=harness(t,async()=>result(candidates));
  const originals=s.sqlite.prepare('SELECT record_json FROM pt_prepared_books_v1').all().map(row=>JSON.parse(row.record_json));
  for(const book of originals)for(const key of new Set(identityKeys(book))){
    const identity=s.sqlite.prepare('SELECT owner_id,disposition,job_id FROM pt_supply_identities_v1 WHERE identity_key=?').get(key);
    assert(identity,`generated seed must reserve original/alias identity: ${key}`);assert.equal(identity.owner_id,book.id);assert.equal(identity.disposition,'ready');assert.equal(identity.job_id,null);
  }
  const original=originals.find(book=>book.aliases?.some(alias=>alias!==book.title));assert(original,'seed needs a known alternate-title fixture');
  candidates=[fixture('renamed',{author:original.author,aliases:[original.title]}),fixture('alias',{title:original.aliases.find(alias=>alias!==original.title),author:original.author}),fixture('unique')];
  const response=await s.post();assert.equal(response.status,200);const queued=await response.json();await s.flush();
  const status=await s.get('/api/supply?jobId='+queued.jobId);assert.equal(status.readyAdded,1);assert.equal(scalar(s,'SELECT COUNT(*) FROM pt_prepared_books_v1'),36);
  assert.equal(scalar(s,"SELECT title FROM pt_prepared_books_v1 WHERE ordinal=35"),fixture('unique').title);
  s.sqlite.exec(seedSQL);assert.equal(scalar(s,'SELECT COUNT(*) FROM pt_prepared_books_v1'),36);
  assert.equal(scalar(s,'SELECT revision FROM pt_supply_metadata_v1'),1);
});

test('POST rejects private history, malformed filters and unapproved origins without scheduling work',async t=>{
  const s=harness(t);const before=s.d1.counters.writes;
  for(const body of [{...filters,seen:['private history']},{...filters,saved:[{title:'private saved book'}]},{...filters,score:1},[],null,{category:23},{category:'invalid'}]){
    const response=await s.post(body);assert.equal(response.status,400,JSON.stringify(body));assert(!JSON.stringify(await response.json()).includes('private'));
  }
  assert.equal((await s.post(filters,{Origin:'https://unapproved.example'})).status,403);
  assert.equal((await s.post(filters,{'Content-Type':'text/plain'})).status,415);
  assert.equal((await s.post({...filters,category:'x'.repeat(2100)})).status,413);
  assert.equal((await s.dispatch('/api/replenish',{method:'POST',headers:{'Content-Type':'application/json'},body:'{broken'})).status,400);
  const preflight=await s.dispatch('/api/replenish',{method:'OPTIONS',headers:{Origin:'https://unapproved.example'}});assert.equal(preflight.status,403);
  assert.equal(s.tasks.length,0);assert.equal(s.producerCalls(),0);assert.equal(s.d1.counters.writes,before);
});

test('missing execution context truthfully disables feed and POST instead of advertising queued work',async t=>{
  const s=harness(t),before=s.d1.counters.writes;
  const page=await s.get('/api/feed',null);assert.equal(page.replenishment.configured,false);assert(!['queued','running'].includes(page.replenishment.state));
  const response=await s.post(filters,{},null);assert.equal(response.status,200);assert.deepEqual(await response.json(),{configured:false,state:'disabled'});
  assert.equal((await s.get('/api/health',null)).replenishmentConfigured,false);
  assert.equal(s.d1.counters.writes,before);assert.equal(s.producerCalls(),0);assert.equal(s.tasks.length,0);
});

for(const mode of ['held_no_ready','quota_exhausted'])test(`real worker/client ${mode} remains truthful and never exposes unresolved fixture leads`,async t=>{
  const gate=deferred();t.after(()=>gate.resolve());const held=fixture('unresolved-'+mode);
  const s=harness(t,async()=>{await gate.promise;return result([],[{...held,reason:mode==='quota_exhausted'?'free_quota_exhausted':'unresolved_source_or_editorial_review'}],mode==='quota_exhausted'?'free_quota_exhausted':null);});
  const states=[];const feed=client(t,s,state=>states.push(state),async()=>{gate.resolve();await s.flush();});
  await feed.reset({category:'fiction',format:'all',decade:'1400',era:'all'});await feed.supplyTask;
  assert.equal(feed.supplyPending,false);assert.equal(feed.replenishment.state,mode);assert.equal(feed.replenishment.readyAdded,0);assert.equal(feed.replenishment.heldCount,1);assert.equal(feed.queue.length,0);assert.equal(feed.next(),null);
  assert(!states.some(state=>state.replenishment.state==='ready_added'));assert.equal(scalar(s,'SELECT COUNT(*) FROM pt_prepared_books_v1'),35);assert.equal(scalar(s,'SELECT COUNT(*) FROM pt_supply_holds_v1'),1);
  const health=await s.get('/api/health');assert.equal(health.revision,0);assert.equal(health.totalPrepared,35);
  const response=await s.post();assert.equal(response.status,200);assert.equal((await response.json()).state,mode);assert.equal(s.producerCalls(),1,'backoff prevents immediate automatic retries');feed.dispose();
});

test('a second cursor retries a briefly replayed completed job after debounce and receives genuinely new inventory',async t=>{
  let sequence=0;
  const s=harness(t,async()=>result([fixture('sequential-'+(++sequence),{original_year:1401})]));
  const dispatch=s.dispatch;const posted=[];let firstJob;
  s.dispatch=async(path,options={},execution=s.context)=>{
    const response=await dispatch(path,options,execution);
    if(new URL(path,'https://worker.example').pathname==='/api/replenish'&&options.method==='POST'){
      const dto=await response.clone().json();posted.push(dto);
      if(posted.length===1){
        assert.equal(dto.jobId,firstJob);assert.equal(dto.state,'ready_added');assert.equal(dto.readyAdded,1);assert(dto.retryAfterMs>0);
        // Simulate only expiry of the real SQLite lease's cooldown. The first
        // POST really returned the already-consumed job; the next POST must win
        // a different job. No sleep, synthetic HTTP DTO, or client-state rewrite.
        s.unlock();
      }
    }
    return response;
  };
  const states=[],feed=client(t,s,state=>states.push(state));
  await feed.reset({category:'fiction',format:'all',decade:'1400',era:'all'});await feed.supplyTask;
  assert.equal(sequence,1);assert.equal(feed.cursor,'1');assert.equal(feed.queue.length,1);
  firstJob=feed.replenishment.jobId;assert(firstJob);assert(feed.finishedJobs.has(firstJob));
  const first=feed.next();assert.equal(first.title,fixture('sequential-1').title);
  const secondTask=feed.supplyTask;assert(secondTask,'a distinct exhausted cursor must request more supply');await secondTask;
  assert.equal(posted.length,2,'completed-job replay must lead to a cooldown retry, not a zero-addition append and permanent stop');
  assert.notEqual(posted[1].jobId,firstJob);assert(['queued','running'].includes(posted[1].state));
  assert.equal(sequence,2);assert.equal(s.producerCalls(),2);assert.equal(feed.cursor,'2');assert.equal(feed.queue.length,1);
  assert.equal(feed.queue[0].title,fixture('sequential-2').title);assert.notEqual(feed.queue[0].id,first.id);
  assert.equal(feed.replenishment.state,'ready_added');assert.equal(feed.replenishment.readyAdded,1);assert.equal(feed.supplyPending,false);
  assert.equal(scalar(s,'SELECT COUNT(*) FROM pt_supply_jobs_v1'),2);assert.equal(scalar(s,'SELECT revision FROM pt_supply_metadata_v1'),2);
  assert(!states.some(state=>['failed','timed_out'].includes(state.replenishment.state)));feed.dispose();
});
