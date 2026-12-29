import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {PreparedFeed} from '../client/prepared-feed.mjs';
const book=(id,extra={})=>({id:String(id),title:'Test book '+id,author:'Test Author',original_year:2010,category:'fiction',format:'unknown',summary:'An original source-reviewed test synopsis.',hook:'An explicit, checkable discovery hook.',source_urls:[{url:'https://example.com/review',type:'review'}],confidence:'supported',...extra});
const response=(data,status=200)=>({ok:status>=200&&status<300,status,json:async()=>data});
const tick=()=>new Promise(r=>setImmediate(r));
const delay=ms=>new Promise(r=>setTimeout(r,ms));
async function until(fn){for(let n=0;n<100;n++){if(fn())return;await delay(2);}assert.fail('mocked operation did not settle');}
const page=(books,replenishment={configured:true,state:'idle'},offset=0)=>({books,version:'base-v1',hasMore:false,nextCursor:null,resumeCursor:String(offset+books.length),replenishment,totalPrepared:offset+books.length});
const options={endpoint:'https://owned.example/api/feed',pollIntervalMs:1,pollBudgetMs:1000};

test('client and browser queue implementations remain identical',async()=>{
 assert.equal(await readFile(new URL('../client/prepared-feed.mjs',import.meta.url),'utf8'),await readFile(new URL('../ui/prepared-feed.mjs',import.meta.url),'utf8'));
});

test('low-water expansion starts before empty; existing cards survive and UNIQUE books continue beyond initial supply',async()=>{
 let supply=Array.from({length:16},(_,i)=>book(i)),release,posts=0,stockAtPost;
 const calls=[],states=[],completion=new Promise(resolve=>release=resolve);
 const feed=new PreparedFeed({...options,onState:s=>states.push(s),fetcher:async(url,opts)=>{
  calls.push({url,opts});const u=new URL(url);
  if(u.pathname==='/api/feed'){const cursor=Number(u.searchParams.get('cursor'));return response(page(supply.slice(cursor),{configured:true,state:'idle'},cursor));}
  if(u.pathname==='/api/replenish'){posts++;stockAtPost=feed.queue.length;return response(posts===1?{configured:true,state:'queued',jobId:'job-1',retryAfterMs:1}:{configured:true,state:'held_no_ready',heldCount:3,readyAdded:0});}
  if(u.pathname==='/api/supply'){await completion;supply.push(...Array.from({length:24},(_,i)=>book(i+16)),book('alias',{title:'Different edition title',aliases:['Test book 0']}));return response({configured:true,state:'ready_added',jobId:'job-1',readyAdded:25});}
  throw Error('Unexpected source');
 }});
 await feed.reset({category:'fiction'});const delivered=[];
 for(let i=0;i<5;i++)delivered.push(feed.next().id);
 await until(()=>posts===1);assert.equal(stockAtPost,11);assert.equal(feed.supplyPending,true);assert.equal(feed.queue.length,11);
 delivered.push(feed.next().id);assert.equal(feed.queue.length,10);assert.equal(delivered.at(-1),'5');
 release();await feed.supplyTask;
 assert(calls.some(c=>new URL(c.url).searchParams.get('cursor')==='16'));
 while(feed.queue.length)delivered.push(feed.next().id);
 if(feed.supplyTask)await feed.supplyTask;
 assert.equal(delivered.length,40);assert.equal(new Set(delivered).size,40);assert(!delivered.includes('alias'));
 assert(states.some(s=>s.replenishment.state==='ready_added'&&s.replenishment.readyAdded===25));
 assert.equal(feed.version,'base-v1');feed.dispose();
});

test('an initial queued job is polled without a POST even with a full queue; completion fetches appended records immediately',async()=>{
 let polls=0,posts=0,appended=false;const cursors=[];
 const feed=new PreparedFeed({...options,fetcher:async url=>{const u=new URL(url);
  if(u.pathname==='/api/feed'){cursors.push(u.searchParams.get('cursor'));return response(appended?page([book(24)],{configured:true,state:'idle'},24):page(Array.from({length:24},(_,i)=>book(i)),{configured:true,state:'running',jobId:'auto-job',retryAfterMs:1}));}
  if(u.pathname==='/api/replenish'){posts++;throw Error('Must not POST');}
  polls++;assert.equal(u.searchParams.get('jobId'),'auto-job');appended=true;return response({configured:true,state:'completed',readyAdded:1,jobId:'auto-job'});
 }});
 await feed.reset({});assert.equal(feed.queue.length,24);await feed.supplyTask;
 assert.equal(posts,0);assert.equal(polls,1);assert.deepEqual(cursors,['0','24']);assert.equal(feed.queue.length,25);assert.equal(feed.replenishment.state,'ready_added');feed.dispose();
});

for(const state of ['held_no_ready','source_unavailable','quota_exhausted','timed_out','failed','ready_added']){
 test(`${state} with no actual additions never counts as a refill or silently retries`,async()=>{
  let posts=0,gets=0;const states=[];
  const feed=new PreparedFeed({...options,onState:s=>states.push(s),fetcher:async url=>{const path=new URL(url).pathname;if(path==='/api/feed'){gets++;return response(page([book(1),book(2)]));}posts++;return response({configured:true,state,readyAdded:0,heldCount:4});}});
  await feed.reset({});await feed.supplyTask;while(feed.next()){}await tick();
  assert.equal(posts,1);assert.equal(gets,1);assert.equal(feed.supplyPending,false);assert.equal(feed.replenishment.readyAdded,0);
  assert.equal(feed.replenishment.state,state==='ready_added'?'held_no_ready':state);
  assert(!states.some(s=>s.replenishment.state==='ready_added'));feed.dispose();
 });
}

test('pending jobs have a total time budget, not an infinite Finding state',async()=>{
 let polls=0;const feed=new PreparedFeed({...options,pollBudgetMs:24,fetcher:async url=>new URL(url).pathname==='/api/feed'?response(page([],{configured:true,state:'queued',jobId:'slow',retryAfterMs:1})):(polls++,response({configured:true,state:'running',jobId:'slow',retryAfterMs:1}))});
 const start=Date.now();await feed.reset({});await feed.supplyTask;
 assert(Date.now()-start<500);assert(polls>0);assert.equal(feed.supplyPending,false);assert.equal(feed.replenishment.state,'timed_out');feed.dispose();
});

for(const endpoint of ['replenish','supply']){
 test(`a hung ${endpoint} response body is bounded even when abort is ignored`,async()=>{
  const feed=new PreparedFeed({...options,timeoutMs:20,fetcher:async url=>new URL(url).pathname==='/api/feed'?response(page([book(1)],{configured:true,state:endpoint==='supply'?'queued':'idle',...(endpoint==='supply'?{jobId:'hung',retryAfterMs:1}:{})})):({ok:true,status:200,json:()=>new Promise(()=>{})})});
  await feed.reset({});await feed.supplyTask;
  assert.equal(feed.replenishment.state,'timed_out');assert.equal(feed.supplyPending,false);assert.equal(feed.next().id,'1');feed.dispose();
 });
}

test('switching generation aborts an in-flight poll; a late completion cannot alter new filters or queue',async()=>{
 let resolvePoll,pollSignal,polled=false;
 const feed=new PreparedFeed({...options,fetcher:async(url,opts)=>{
  const u=new URL(url);if(u.pathname==='/api/feed')return response(page([book(u.searchParams.get('category'),{category:u.searchParams.get('category')})],u.searchParams.get('category')==='fiction'?{configured:true,state:'queued',jobId:'old-job',retryAfterMs:1}:{configured:false,state:'disabled'}));
  polled=true;pollSignal=opts.signal;return new Promise(resolve=>resolvePoll=resolve);
 }});
 await feed.reset({category:'fiction'});await until(()=>polled);const oldTask=feed.supplyTask;
 await feed.reset({category:'nonfiction',decade:'2010'});assert.equal(pollSignal.aborted,true);
 resolvePoll(response({configured:true,state:'ready_added',readyAdded:8,jobId:'old-job'}));await oldTask;await tick();
 assert.deepEqual(feed.queue.map(b=>b.id),['nonfiction']);assert.equal(feed.filters.category,'nonfiction');assert.equal(feed.filters.decade,'2010');assert.equal(feed.replenishmentConfigured,false);feed.dispose();
});

test('dispose cancels a scheduled poll timer without a later request or state notification',async()=>{
 let polls=0;const states=[];
 const feed=new PreparedFeed({...options,onState:s=>states.push(s),fetcher:async url=>new URL(url).pathname==='/api/feed'?response(page([],{configured:true,state:'queued',jobId:'cancel',retryAfterMs:60})):(polls++,response({}))});
 await feed.reset({});const task=feed.supplyTask;feed.dispose();const previous=states.length;await task;await delay(75);
 assert.equal(polls,0);assert.equal(states.length,previous);assert.equal(feed.supplyPending,false);
});

for(const dto of [undefined,{configured:false,state:'disabled'}]){
 test(`${dto?'disabled':'legacy missing configuration'} preserves finite behavior without any job calls`,async()=>{
  let calls=0;const feed=new PreparedFeed({...options,fetcher:async url=>{calls++;assert.equal(new URL(url).pathname,'/api/feed');const result=page([book(1)],dto);if(dto===undefined)delete result.replenishment;return response(result);}});
  await feed.reset({});assert.equal(feed.next().id,'1');assert.equal(feed.next(),null);await tick();assert.equal(calls,1);assert.equal(feed.replenishmentConfigured,false);assert.equal(feed.hasMore,false);feed.dispose();
 });
}

test('unsupported replenish endpoint disables the feature and is not POSTed repeatedly',async()=>{
 let posts=0;const feed=new PreparedFeed({...options,fetcher:async url=>new URL(url).pathname==='/api/feed'?response(page([book(1)])):(posts++,response({error:'not installed'},404))});
 await feed.reset({});await feed.supplyTask;while(feed.next()){}await feed.prefetch();
 assert.equal(posts,1);assert.equal(feed.replenishmentConfigured,false);assert.equal(feed.replenishment.state,'disabled');feed.dispose();
});

test('only selected filters/cursor or job id leave the device; failed expansion does not alter local data',async()=>{
 const calls=[],saved=[{title:'My Earlier Saved Book',author:'A. Person'}],seen=['private reader history'];
 const feed=new PreparedFeed({...options,seen:()=>false,fetcher:async(url,opts)=>{calls.push({url,opts});return new URL(url).pathname==='/api/feed'?response(page([])) : response({configured:true,state:'queued',jobId:'public-job',retryAfterMs:1});}});
 // Supply fails without any access to saved/seen storage.
 feed.fetcher=async(url,opts)=>{calls.push({url,opts});const path=new URL(url).pathname;if(path==='/api/feed')return response(page([]));if(path==='/api/replenish')return response({configured:true,state:'queued',jobId:'public-job',retryAfterMs:1});throw Error('Offline');};
 const filters={category:'fiction',format:'all',decade:'2010',era:'contemporary'};
 await feed.reset({...filters,saved,seen,score:123});await feed.supplyTask;
 assert.deepEqual(feed.filters,filters);assert.deepEqual(saved,[{title:'My Earlier Saved Book',author:'A. Person'}]);assert.deepEqual(seen,['private reader history']);
 for(const {url,opts} of calls){const u=new URL(url);assert.equal(opts.credentials,'omit');assert.equal(opts.referrerPolicy,'no-referrer');if(opts.method==='POST')assert.deepEqual(JSON.parse(opts.body),filters);else assert([...u.searchParams.keys()].every(k=>['category','format','decade','era','limit','cursor','version','jobId'].includes(k)));assert(!url.includes('private'));}
 assert.equal(feed.replenishment.state,'source_unavailable');feed.dispose();
});

test('version conflicts during append get at most one restart and retain unique ready cards',async()=>{
 let reads=0;const feed=new PreparedFeed({...options,fetcher:async url=>{if(new URL(url).pathname!=='/api/feed')return response({configured:true,state:'ready_added',readyAdded:1});reads++;if(reads===1)return response(page([book(1)]));if(reads===2||reads===4)return response({error:'version changed'},409);return response({...page([book(1),book(2)]),version:'new-version'});}});
 await feed.reset({});await feed.supplyTask;assert.equal(feed.versionRestarts,1);assert.deepEqual(feed.queue.map(b=>b.id),['1','2']);
 // The second expansion is a new cursor but a second conflict must not restart again.
 feed.next();await feed.supplyTask;assert.equal(reads,4);assert.match(feed.error,/version changed/);assert.equal(feed.next().id,'2');feed.dispose();
});

test('rendered UI auto-displays appended matches, preserves saved/filter state, and reports quota honestly',async()=>{
 const require=createRequire(import.meta.url);let playwright;
 try{playwright=require('playwright');}catch{playwright=require('/data/Developer/bookstream-test/node_modules/playwright');}
 const browser=await playwright.chromium.launch({headless:true,args:['--no-sandbox']});
 try{
  const context=await browser.newContext({viewport:{width:1280,height:900}}),p=await context.newPage();let release,appended=false,posts=0;const calls=[],errors=[],gate=new Promise(r=>release=r);p.on('pageerror',e=>errors.push(e.message));
  const old={title:'My Earlier Saved Book',author:'A. Person',note:'Keep me'};
  await context.addInitScript(old=>localStorage.setItem('plot-twist.library.v2',JSON.stringify({saved:[old],seen:['old private history|reader'],filters:{category:'fiction',format:'all',decade:'2010',era:'contemporary'}})),old);
  await p.route('https://plot.test/**',async route=>{
   const req=route.request(),u=new URL(req.url());let data;
   if(u.pathname.startsWith('/api/')){
    calls.push({path:u.pathname,query:Object.fromEntries(u.searchParams),body:req.postDataJSON()});
    if(u.pathname==='/api/feed')data=appended?page([book('new')],{configured:true,state:'idle'},2):page([book(1),book(2)]);
    else if(u.pathname==='/api/replenish'){posts++;data=posts===1?{configured:true,state:'queued',jobId:'ui-job',retryAfterMs:1}:{configured:true,state:'quota_exhausted',readyAdded:0};}
    else{await gate;appended=true;data={configured:true,state:'ready_added',readyAdded:1,jobId:'ui-job'};}
    await route.fulfill({status:200,contentType:'application/json',body:JSON.stringify(data)});return;
   }
   const filename=u.pathname==='/'?'index.html':u.pathname.slice(1);
   if(!['index.html','app.js','prepared-feed.mjs','config.js'].includes(filename)){await route.fulfill({status:404,body:'Not found'});return;}
   await route.fulfill({status:200,contentType:filename.endsWith('.html')?'text/html':'text/javascript',body:await readFile(new URL('../ui/'+filename,import.meta.url),'utf8')});
  });
  await p.goto('https://plot.test/');await p.waitForFunction(()=>document.getElementById('book-title').textContent==='Test book 1');
  await p.waitForFunction(()=>document.getElementById('network-status').textContent.includes('requested'));
  assert.doesNotMatch(await p.locator('#network-status').textContent(),/finite|not configured|no automatic replenishment/i);
  assert.equal(await p.locator('#saved-count').textContent(),'1');await p.locator('#pass-button').click();assert.equal(await p.locator('#book-title').textContent(),'Test book 2');
  await p.locator('#pass-button').click();assert.match(await p.locator('#empty-title').textContent(),/Checking sources/);release();
  await p.waitForFunction(()=>document.getElementById('book-title').textContent==='Test book new'&&!document.getElementById('book-card').classList.contains('hidden'));
  await p.waitForFunction(()=>document.getElementById('network-status').textContent.includes('1 source-reviewed book added'));
  await p.locator('#pass-button').click();await p.waitForFunction(()=>document.getElementById('empty-title').textContent==='Free-provider limit reached.');
  assert.match(await p.locator('#network-status').textContent(),/No books were added by this attempt/);assert.doesNotMatch(await p.locator('#empty-title').textContent(),/Finding/);
  const stored=await p.evaluate(()=>JSON.parse(localStorage.getItem('plot-twist.library.v2')));assert.deepEqual(stored.saved,[old]);assert.equal(stored.filters.decade,'2010');assert.equal(stored.filters.era,'contemporary');assert.equal(stored.filters.category,'fiction');assert(stored.seen.includes('old private history|reader'));
  const post=calls.find(c=>c.path==='/api/replenish');assert.deepEqual(Object.keys(post.body).sort(),['category','decade','era','format']);assert(!JSON.stringify(calls).includes('Earlier Saved'));assert(!JSON.stringify(calls).includes('private history'));assert.deepEqual(errors,[]);await context.close();
 }finally{await browser.close();}
});

test('a malformed pending DTO without job id settles explicitly even while many cards are ready',async()=>{
 let calls=0;const feed=new PreparedFeed({...options,fetcher:async()=>{calls++;return response(page(Array.from({length:24},(_,i)=>book(i)),{configured:true,state:'queued'}));}});
 await feed.reset({});assert.equal(feed.supplyPending,false);assert.equal(feed.replenishment.state,'failed');assert.equal(calls,1);assert.equal(feed.queue.length,24);feed.dispose();
});

test('HTTP quota and unsupported HTML endpoint responses do not require JSON bodies',async()=>{
 for(const status of [429,404]){
  let jobs=0;const feed=new PreparedFeed({...options,fetcher:async url=>new URL(url).pathname==='/api/feed'?response(page([book(1)])):(jobs++,{ok:false,status,json:()=>{throw Error('HTML, not JSON');}})});
  await feed.reset({});await feed.supplyTask;assert.equal(jobs,1);assert.equal(feed.replenishment.state,status===429?'quota_exhausted':'disabled');assert.equal(feed.supplyPending,false);assert.equal(feed.next().id,'1');feed.dispose();
 }
});

test('stale queued DTO for an already completed job does not restart polling',async()=>{
 let reads=0,polls=0;
 const feed=new PreparedFeed({...options,fetcher:async url=>{const path=new URL(url).pathname;if(path==='/api/feed'){reads++;return response(page(reads===1?[book(1)]:[book(2)],{configured:true,state:'queued',jobId:'same-job',retryAfterMs:1},reads===1?0:1));}if(path==='/api/supply'){polls++;return response({configured:true,state:'ready_added',jobId:'same-job',readyAdded:1});}return response({configured:true,state:'held_no_ready'});}});
 await feed.reset({});await feed.supplyTask;feed.next();await tick();assert.equal(polls,1);assert.equal(reads,2);assert.equal(feed.supplyPending,false);feed.dispose();
});

for(const state of ['held_no_ready','source_unavailable','quota_exhausted','timed_out','failed']){
 test(`${state} can retry the same cursor on fresh demand after backoff, never automatically`,async()=>{
  let posts=0,reads=0,added=false;
  const feed=new PreparedFeed({...options,fetcher:async url=>{
   if(new URL(url).pathname==='/api/feed'){reads++;return response(page(added?[book('fresh')]:[]));}
   posts++;if(posts===1)return response({configured:true,state,jobId:'unsuccessful',retryAfterMs:35});
   added=true;return response({configured:true,state:'ready_added',jobId:'new-job',readyAdded:1});
  }});
  await feed.reset({category:'fiction',decade:'2010'});await feed.supplyTask;
  assert.equal(feed.cursor,'0');assert.equal(feed.supplyPending,false);
  assert.deepEqual(await Promise.all(Array.from({length:10},()=>feed.requestMore())),Array(10).fill(false));
  await feed.prefetch();feed.next();assert.equal(posts,1);assert.equal(reads,1);
  await delay(50);await feed.prefetch();assert.equal(posts,1,'expiry and background prefetch cannot create demand');
  assert.equal(await feed.requestMore(),true);assert.equal(posts,2);assert.equal(reads,2);
  assert.equal(feed.next().id,'fresh');feed.dispose();
 });
}

test('requestMore/retrySupply keep filters, delivered identities, seen and saved history; concurrent demand is bounded',async()=>{
 const filters={category:'fiction',format:'standalone',decade:'2010',era:'contemporary'};
 const saved=[book('saved',{format:'standalone'})],seen=new Set(['earlier']),calls=[];
 let posts=0,release,entered=false;const gate=new Promise(resolve=>release=resolve);
 const feed=new PreparedFeed({...options,seen:b=>seen.has(b.id)||saved.some(s=>s.id===b.id),fetcher:async(url,opts)=>{
  calls.push({url,body:opts.body});
  if(new URL(url).pathname==='/api/feed')return response(page(posts>1?[
   book('delivered',{format:'standalone'}),book('alias',{title:'Renamed edition',aliases:['Test book delivered'],format:'standalone'}),
   book('saved',{format:'standalone'}),book('earlier',{format:'standalone'}),book('fresh',{format:'standalone'})
  ]:[book('delivered',{format:'standalone'})]));
  posts++;if(posts===1)return response({configured:true,state:'held_no_ready',retryAfterMs:1});
  entered=true;await gate;return response({configured:true,state:'ready_added',readyAdded:5,jobId:'retry-job'});
 }});
 await feed.reset(filters);await feed.supplyTask;assert.equal(feed.next().id,'delivered');
 await delay(5);const delivered=feed.delivered,keys=feed.deliveredKeys;
 const retry=feed.retrySupply();await until(()=>entered);
 await Promise.all(Array.from({length:10},()=>feed.prefetch()));assert.equal(posts,2);
 const concurrent=feed.requestMore();release();assert.equal(await retry,true);assert.equal(await concurrent,false);
 assert.equal(feed.delivered,delivered);assert.equal(feed.deliveredKeys,keys);assert.deepEqual(feed.filters,filters);
 assert.deepEqual(feed.queue.map(b=>b.id),['fresh']);assert.deepEqual([...seen],['earlier']);assert.deepEqual(saved,[book('saved',{format:'standalone'})]);
 for(const call of calls.filter(c=>c.body))assert.deepEqual(JSON.parse(call.body),filters);
 feed.dispose();assert.equal(await feed.requestMore(),false);assert.equal(posts,2);
});

test('a fresh-demand POST completing after a filter reset cannot cross the generation',async()=>{
 let posts=0,resolvePost,signal,entered=false;
 const feed=new PreparedFeed({...options,fetcher:async(url,opts)=>{
  const u=new URL(url);if(u.pathname==='/api/feed')return response(page([],u.searchParams.get('category')==='nonfiction'?{configured:false,state:'disabled'}:{configured:true,state:'idle'}));
  posts++;if(posts===1)return response({configured:true,state:'held_no_ready',retryAfterMs:1});
  entered=true;signal=opts.signal;return new Promise(resolve=>resolvePost=resolve);
 }});
 await feed.reset({category:'fiction'});await feed.supplyTask;await delay(5);
 const retry=feed.requestMore();await until(()=>entered);
 await feed.reset({category:'nonfiction',era:'modern'});assert.equal(signal.aborted,true);
 resolvePost(response({configured:true,state:'ready_added',readyAdded:3,jobId:'stale-retry'}));await retry;await tick();
 assert.equal(posts,2);assert.equal(feed.replenishmentConfigured,false);assert.equal(feed.filters.category,'nonfiction');assert.equal(feed.filters.era,'modern');assert.deepEqual(feed.queue,[]);feed.dispose();
});

test('HTTP Retry-After is honored without JSON, including across filter resets',async()=>{
 let posts=0;
 const feed=new PreparedFeed({...options,fetcher:async url=>new URL(url).pathname==='/api/feed'?response(page([])):(posts++,{ok:false,status:429,headers:new Headers({'Retry-After':'60'}),json:()=>{throw Error('not JSON');}})});
 await feed.reset({category:'fiction'});await feed.supplyTask;
 assert.equal(feed.replenishment.state,'quota_exhausted');assert.equal(feed.replenishment.retryAfterMs,60000);
 const retryAt=feed.supplyRetryAt;assert(retryAt>Date.now()+59000);
 assert.equal(await feed.retrySupply(),false);await feed.reset({category:'nonfiction'});
 assert.equal(feed.supplyRetryAt,retryAt);assert.equal(await feed.requestMore(),false);assert.equal(posts,1);feed.dispose();
});

test('fresh-demand retries still enforce response-body deadlines and stop without new automatic attempts',async()=>{
 let posts=0;
 const feed=new PreparedFeed({...options,timeoutMs:15,fetcher:async url=>{
  if(new URL(url).pathname==='/api/feed')return response(page([]));
  if(++posts===1)return response({configured:true,state:'source_unavailable',retryAfterMs:1});
  return {ok:true,status:200,json:()=>new Promise(()=>{})};
 }});
 await feed.reset({});await feed.supplyTask;await delay(5);
 assert.equal(await feed.requestMore(),true);assert.equal(feed.replenishment.state,'timed_out');assert.equal(feed.supplyPending,false);
 await delay(20);await feed.prefetch();assert.equal(posts,2);feed.dispose();
});

test('rendered Find more books retries without resetting filters, saved books, seen identities or undo history',async()=>{
 const require=createRequire(import.meta.url);let playwright;
 try{playwright=require('playwright');}catch{playwright=require('/data/Developer/bookstream-test/node_modules/playwright');}
 const browser=await playwright.chromium.launch({headless:true,args:['--no-sandbox']});
 try{
  const context=await browser.newContext({viewport:{width:1280,height:900}}),p=await context.newPage();
  await p.clock.install();let posts=0,appended=false;const calls=[],errors=[];p.on('pageerror',e=>errors.push(e.message));
  const old={title:'My Earlier Saved Book',author:'A. Person',note:'Keep me'},filters={category:'fiction',format:'standalone',decade:'2010',era:'contemporary'};
  await context.addInitScript(({old,filters})=>localStorage.setItem('plot-twist.library.v2',JSON.stringify({saved:[old],seen:['old private history|reader'],filters})),{old,filters});
  await p.route('https://plot.test/**',async route=>{
   const req=route.request(),u=new URL(req.url());
   if(u.pathname.startsWith('/api/')){
    calls.push({path:u.pathname,body:req.postDataJSON(),query:Object.fromEntries(u.searchParams)});let data;
    if(u.pathname==='/api/feed')data=page(appended?[book(1,{format:'standalone'}),book('new',{format:'standalone'})]:[book(1,{format:'standalone'})]);
    else if(u.pathname==='/api/replenish'){posts++;if(posts===1)data={configured:true,state:'held_no_ready',jobId:'held-job',retryAfterMs:60000};else{appended=true;data={configured:true,state:'ready_added',jobId:'retry-job',readyAdded:1};}}
    else throw Error('No poll expected');
    await route.fulfill({status:200,contentType:'application/json',body:JSON.stringify(data)});return;
   }
   const filename=u.pathname==='/'?'index.html':u.pathname.slice(1);
   if(!['index.html','app.js','prepared-feed.mjs','config.js'].includes(filename)){await route.fulfill({status:404,body:'Not found'});return;}
   await route.fulfill({status:200,contentType:filename.endsWith('.html')?'text/html':'text/javascript',body:await readFile(new URL('../ui/'+filename,import.meta.url),'utf8')});
  });
  await p.goto('https://plot.test/');await p.waitForFunction(()=>document.getElementById('book-title').textContent==='Test book 1'&&document.getElementById('network-status').textContent.includes('no ready books'));
  await p.locator('#pass-button').click();assert.equal(await p.locator('#empty-reset').textContent(),'Find more books');assert.equal(await p.locator('#empty-reset').isEnabled(),true);
  await p.locator('#empty-reset').click();assert.equal(posts,1);assert.equal(await p.locator('#empty-title').textContent(),'No reviewed match ready.');
  assert.equal(await p.locator('#filters').evaluate(el=>el.classList.contains('open')),false);
  await p.clock.fastForward(60001);assert.equal(posts,1,'cooldown expiry alone never starts source work');
  await p.locator('#empty-reset').click();await p.waitForFunction(()=>document.getElementById('book-title').textContent==='Test book new');
  assert.equal(posts,2);assert.equal(await p.locator('#saved-count').textContent(),'1');assert.equal(await p.locator('#undo-button').isEnabled(),true);
  assert.equal(await p.locator('#decade').inputValue(),'2010');assert.equal(await p.locator('#era').inputValue(),'contemporary');assert.equal(await p.locator('[data-format="standalone"]').getAttribute('aria-pressed'),'true');
  const stored=await p.evaluate(()=>JSON.parse(localStorage.getItem('plot-twist.library.v2')));
  assert.deepEqual(stored.filters,filters);assert.deepEqual(stored.saved,[old]);assert(stored.seen.includes('old private history|reader'));assert(stored.seen.includes('test book 1|test author'));
  for(const call of calls.filter(c=>c.path==='/api/replenish'))assert.deepEqual(call.body,filters);
  assert(!JSON.stringify(calls).includes('private history'));assert.deepEqual(errors,[]);await context.close();
 }finally{await browser.close();}
});


test('canonical work keys prevent an edition/author variant returning as a fresh card',async()=>{const feed=new PreparedFeed({...options,fetcher:async()=>response(page([book('original',{catalog_work_id:'openlibrary:OL123W'}),book('edition',{title:'Translated edition title',author:'Another author rendering',catalog_work_id:'openlibrary:OL123W'}),book('new',{catalog_work_id:'openlibrary:OL456W'})],{configured:false,state:'disabled'}))});await feed.reset();assert.equal(feed.queue.length,2);assert.equal(feed.next().id,'original');assert.equal(feed.next().id,'new');feed.dispose();});
