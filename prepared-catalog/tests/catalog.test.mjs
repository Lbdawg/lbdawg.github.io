import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {spawnSync} from 'node:child_process';
import {PreparedCatalog,parseFilters} from '../server/catalog.mjs';
import {createCatalogServer} from '../server/index.mjs';

const directory=mkdtempSync(join(tmpdir(),'plot-twist-catalog-test-'));
const records=[
 {title:'Test independent work',author:'Test Writer',original_year:1988,category:'fiction',format:'standalone',format_evidence:'Fixture evidence',summary:'A fixture synopsis long enough to validate the complete record without being published.',hook:'A concrete editorial hook for a test fixture only.',source_urls:[{url:'https://example.com/test-book',type:'publisher'}],content_flags:[],confidence:'supported'},
 {title:'Test sequence entry',author:'Test Writer',original_year:1970,category:'nonfiction',format:'series',series_name:'Test sequence',volume:1,format_evidence:'Fixture sequence source',summary:'A fixture synopsis long enough to validate the complete record without being published.',hook:'A concrete editorial hook for a test fixture only.',source_urls:[{url:'https://example.com/test-one',type:'publisher'}],content_flags:[],confidence:'supported'},
 {title:'Test sequence followup',author:'Test Writer',original_year:1973,category:'nonfiction',format:'series',series_name:'Test sequence',volume:2,format_evidence:'Fixture sequence source',summary:'A fixture synopsis long enough to validate the complete record without being published.',hook:'A concrete editorial hook for a test fixture only.',source_urls:[{url:'https://example.com/test-two',type:'publisher'}],content_flags:[],confidence:'supported'},
 {title:'Test unknown format',author:'Test Writer',original_year:2020,category:'fiction',format:'unknown',summary:'A fixture synopsis long enough to validate the complete record without being published.',hook:'A concrete editorial hook for a test fixture only.',source_urls:[{url:'https://example.com/test-unknown',type:'review'}],content_flags:[],confidence:'supported'},
 {title:'Test excluded work',author:'Test Writer',original_year:2020,category:'fiction',format:'unknown',summary:'A fixture synopsis long enough to validate the complete record without being published.',hook:'A concrete editorial hook for a test fixture only.',source_urls:[{url:'https://example.com/test-excluded',type:'review'}],content_flags:['child_centered'],confidence:'supported'},
 {title:'Test unsupported',author:'Test Writer',original_year:2020,category:'fiction',format:'unknown',summary:'A fixture synopsis long enough to validate the complete record without being published.',hook:'A concrete editorial hook for a test fixture only.',source_urls:[{url:'https://example.com/test-hold',type:'review'}],content_flags:[],confidence:'hold'},
];
writeFileSync(join(directory,'records.json'),JSON.stringify(records));
const preparation=spawnSync('python',['-c',`import sys,json;sys.path.insert(0,${JSON.stringify(resolve('scripts'))});from compile_catalog import identifier,compile_catalog;from pathlib import Path;r=json.loads(Path(${JSON.stringify(join(directory,'records.json'))}).read_text());Path(${JSON.stringify(join(directory,'approvals.json'))}).write_text(json.dumps({'approved_ids':[identifier(x) for x in r]}));print(json.dumps(compile_catalog([${JSON.stringify(join(directory,'records.json'))}],${JSON.stringify(join(directory,'approvals.json'))},${JSON.stringify(directory)})))`],{encoding:'utf8'});
assert.equal(preparation.status,0,preparation.stderr);
const compiled=JSON.parse(preparation.stdout);assert.equal(compiled.ready_count,4);assert.equal(compiled.held_count,2);
const catalog=new PreparedCatalog(join(directory,'catalog.sqlite'));

test('only explicitly approved, supported, non-excluded records become ready',()=>{const feed=catalog.query(new URLSearchParams());assert.equal(feed.books.length,4);assert(!feed.books.some(b=>/excluded|unsupported/.test(b.title)));assert.equal(feed.replenishment.configured,false);});
test('category, format, decade and era are hard filters',()=>{const feed=catalog.query(new URLSearchParams({category:'nonfiction',format:'series',decade:'1970',era:'modern'}));assert.deepEqual(feed.books.map(b=>b.volume),[1,2]);});
test('unknown format does not turn into a standalone',()=>{const feed=catalog.query(new URLSearchParams({format:'standalone'}));assert.deepEqual(feed.books.map(b=>b.title),['Test independent work']);});
test('pagination is stable and does not depend on swipes',()=>{const one=catalog.query(new URLSearchParams({limit:'2'}));assert(one.hasMore);const two=catalog.query(new URLSearchParams({limit:'2',cursor:one.nextCursor,version:one.version}));assert.equal(new Set([...one.books,...two.books].map(b=>b.id)).size,4);assert.equal(two.nextCursor,null);});
test('incompatible dates are explicit, not an endless search',()=>{const feed=catalog.query(new URLSearchParams({decade:'1980',era:'classic'}));assert.equal(feed.state,'incompatible_dates');assert.equal(feed.books.length,0);});
test('SQL/input injection is rejected',()=>{for(const params of [{category:"fiction' OR 1=1--"},{decade:'1988'},{cursor:'-1'},{limit:'1000'}])assert.throws(()=>catalog.query(new URLSearchParams(params)));});
test('stale catalog cursor is explicit without erasing client history',()=>assert.throws(()=>catalog.query(new URLSearchParams({version:'old'})),e=>e.status===409));
test('coverage is based on actual ready records',()=>{const c=catalog.coverage();assert.equal(c.totalPrepared,4);assert.equal(c.formats.find(x=>x.format==='unknown').count,1);});
test('HTTP API returns prepared data without external network dependency',async()=>{const server=createCatalogServer({catalog});await new Promise(r=>server.listen(0,'127.0.0.1',r));const base='http://127.0.0.1:'+server.address().port;
 try{const response=await fetch(base+'/api/feed?category=nonfiction',{headers:{Origin:'https://lbdawg.github.io'}});assert.equal(response.status,200);assert.equal(response.headers.get('access-control-allow-origin'),'https://lbdawg.github.io');const data=await response.json();assert.equal(data.totalPrepared,2);const denied=await fetch(base+'/api/feed',{method:'OPTIONS',headers:{Origin:'https://unrelated.example'}});assert.equal(denied.status,403);}finally{await new Promise(r=>server.close(r));}
});
test.after(()=>{catalog.close();rmSync(directory,{recursive:true,force:true});});
