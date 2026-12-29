import test from 'node:test';
import assert from 'node:assert/strict';
import {PreparedFeed,bookIdentityKeys} from '../client/prepared-feed.mjs';
const book=(id,extra={})=>({id:String(id),title:'Test book '+id,author:'Test Author',original_year:2010,category:'fiction',format:'unknown',summary:'An original source-reviewed test synopsis.',hook:'An explicit, checkable test discovery hook.',source_urls:[{url:'https://example.com/review',type:'review'}],confidence:'supported',...extra});
const response=data=>({ok:true,status:200,json:async()=>data});

test('prepared pages fill the queue without calls to catalog/search services',async()=>{
 const calls=[],states=[];const feed=new PreparedFeed({endpoint:'https://owned.example/api/feed',onState:s=>states.push(s),fetcher:async url=>{calls.push(url);const cursor=Number(new URL(url).searchParams.get('cursor'));return response({books:Array.from({length:24},(_,i)=>book(cursor+i)),version:'v1',totalPrepared:48,hasMore:cursor===0,nextCursor:cursor===0?'24':null,replenishment:{configured:false}});}});
 await feed.reset({category:'fiction'});assert.equal(feed.queue.length,24);assert.equal(calls.length,1);assert.equal(new URL(calls[0]).hostname,'owned.example');
 const ids=[];for(let i=0;i<13;i++)ids.push(feed.next().id);await new Promise(r=>setImmediate(r));assert.equal(calls.length,2);while(feed.queue.length)ids.push(feed.next().id);assert.equal(new Set(ids).size,48);assert.equal(feed.next(),null);assert.equal(states.at(-1).state,'end_of_prepared_catalog');
});
test('seen state stays client-side and aliases do not recycle a passed work',async()=>{
 const seen=new Set(['mornings with rosemary|libby page']),calls=[];const feed=new PreparedFeed({endpoint:'https://owned.example/api/feed',seen:b=>bookIdentityKeys(b).some(k=>seen.has(k)),fetcher:async u=>{calls.push(u);return response({books:[book(1,{title:'The Lido',author:'Libby Page',aliases:['Mornings with Rosemary']}),book(2)],version:'v1',totalPrepared:2,hasMore:false});}});
 await feed.reset({});assert.equal(feed.next().id,'2');assert(!calls[0].includes('seen'));assert(!calls[0].includes('mornings'));
});
test('missing format alone is not standalone evidence; assessed self-contained stays qualified',async()=>{
 const feed=new PreparedFeed({endpoint:'https://owned.example/api/feed',fetcher:async()=>response({books:[book(1),book(2,{format_assessment:{status:'self_contained',evidence_level:'editorial_assessment'},format_label:'Self-contained (editorial assessment)'})],version:'v1',totalPrepared:2,hasMore:false})});await feed.reset({format:'standalone'});assert.equal(feed.queue.length,1);assert.equal(feed.next().format,'unknown');
});
test('stale version retries once, not indefinitely',async()=>{
 let n=0;const feed=new PreparedFeed({endpoint:'https://owned.example/api/feed',fetcher:async()=>++n===1?{ok:false,status:409,json:async()=>({error:'version changed'})}:response({books:[book(1)],version:'v2',hasMore:false,totalPrepared:1})});await feed.reset({});assert.equal(n,2);assert.equal(feed.next().id,'1');
});
test('hung fetch settles into an error even if it ignores abort',async()=>{
 const states=[];const feed=new PreparedFeed({endpoint:'https://owned.example/api/feed',timeoutMs:30,onState:s=>states.push(s),fetcher:()=>new Promise(()=>{})});await feed.reset({});assert.equal(feed.busy,false);assert.equal(states.at(-1).state,'source_unavailable');
});
test('hung response body is bounded too',async()=>{
 const states=[];const feed=new PreparedFeed({endpoint:'https://owned.example/api/feed',timeoutMs:30,onState:s=>states.push(s),fetcher:async()=>({ok:true,status:200,json:()=>new Promise(()=>{})})});await feed.reset({});assert.equal(feed.busy,false);assert.equal(states.at(-1).state,'source_unavailable');
});
test('prepared snapshot remains usable during an API outage',async()=>{
 const states=[];const feed=new PreparedFeed({endpoint:'https://owned.example/api/feed',snapshot:{books:[book(1)]},onState:s=>states.push(s),fetcher:async()=>{throw new Error('offline');}});await feed.reset({});assert.equal(feed.next().id,'1');assert(states.some(s=>s.state==='ready_with_source_error'));
});
test('unapproved records cannot enter the queue merely by existing in a response',async()=>{
 const feed=new PreparedFeed({endpoint:'https://owned.example/api/feed',fetcher:async()=>response({books:[book(1,{confidence:'hold'}),book(2,{summary:null}),book(3)],version:'v1',hasMore:false})});await feed.reset({});assert.deepEqual(feed.queue.map(x=>x.id),['3']);
});
test('a server cursor that does not advance cannot create an infinite fetch loop',async()=>{
 let n=0;const feed=new PreparedFeed({endpoint:'https://owned.example/api/feed',fetcher:async()=>{n++;return response({books:[],version:'v1',hasMore:true,nextCursor:'0'});}});await feed.reset({});assert.equal(n,1);assert.match(feed.error,/non-advancing/);
});
