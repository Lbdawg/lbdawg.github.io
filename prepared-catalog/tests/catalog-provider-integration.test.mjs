import test from 'node:test';
import assert from 'node:assert/strict';
import {produceReviewedCandidates} from '../worker/supply-provider.mjs';
import {MODEL} from '../worker/supply-policy.mjs';
const title='The Paper Laboratory',author='Jane Example';
const text=`The Paper Laboratory by Jane Example is an original novel. A humidity chamber restores a nautical chart while adult conservators test their methods. The novel follows adult conservators repairing damaged maps in a museum. The colleagues cultivate patient friendships through their daily conservation work. An older colleague experiences illness. This is a focused story of a bounded professional project, described in this review rather than a complete account of every page.`;
const doc={key:'/works/OL123W',title,author_name:[author],first_publish_year:2014,isbn:['9780802713124']};
function setup(change=()=>{}){
 const requests=[],calls=[];
 const fetcher=async(url,options)=>{requests.push({url,options});if(new URL(url).hostname==='openlibrary.org')return Response.json({docs:[doc]});return new Response('<main>'+text+'</main>',{headers:{'content-type':'text/html'}});};
 const env={WORKERS_FREE_CONFIRMED:'true',DISCOVERY_MODE:'catalog',AI:{async run(model,input){
  calls.push({model,input});assert.equal(model,MODEL);assert.equal('response_format' in input,false);assert.equal('guided_json' in input,false);
  const candidate=JSON.parse(input.messages[1].content).candidates[0];
  const source=candidate.sources.find(s=>s.type==='review');
  const pick=(field,word)=>({field,source_id:source.id,segment:(source.segments.find(s=>s.text.includes(word))||source.segments[0]).id});
  const record={title,author,original_year:2014,category:'fiction',format:'unknown',series_name:null,volume:null,format_assessment:null,
   summary:'Two adult specialists spend their working days preserving the maps that help a museum explain its collection. While an ambitious restoration brings their different methods into focus, their friendship develops through practical decisions, shared routines and small professional setbacks. The emphasis rests on patient craft and the relationships built around a common occupation.',
   hook:'Conservators improvise a humidity chamber to recover a nautical chart.',topics:['museum conservation','map restoration','adult workplace'],
   content_flags:['An older museum colleague experiences an illness in the described narrative.'],
   assessment:{excluded_themes:false,fit:'supported',source_based:true,reason:'The actual sources describe adult occupational friendships and conservation craft, with illness candidly noted.'},
   evidence:[{field:'original_year',source_id:'s0',segment:0},pick('hook','humidity'),pick('summary','conservators'),pick('category','novel'),pick('content_assessment','friendships')]};
  change(record,candidate);return {response:{records:[record]}};
 }}};
 return {env,fetcher,requests,calls,sourcePermission:()=>true};
}
test('catalog strictly parsed JSON + exact source IDs retains evidence gates and supplies only an honest unknown-format status',async()=>{
 const s=setup();const out=await produceReviewedCandidates({...s,filters:{category:'fiction'},discoverySequence:0});
 assert.equal(out.readyRecords.length,1,JSON.stringify(out));assert.equal(s.calls.length,1);
 const b=out.readyRecords[0];assert.equal(b.format,'unknown');assert.match(b.format_evidence,/unconfirmed/);assert.equal(b.format_assessment,null);
 assert.equal('evidence' in b,false);assert.equal('assessment' in b,false);
 assert.ok(b.source_urls.some(s=>s.url.includes('first_publish_year')));
 assert.equal(s.requests.filter(r=>new URL(r.url).searchParams.get('fields')?.includes('isbn')).length,1);
});
test('unknown status normalization cannot rescue an unsupported standalone claim',async()=>{
 const s=setup(r=>{r.format='standalone';r.format_evidence='No series information appears, so this must be a standalone book.';});
 const out=await produceReviewedCandidates({...s,filters:{category:'fiction'},discoverySequence:0});assert.equal(out.readyRecords.length,0);assert.match(out.holds[0].reason,/missing_formal_format_witness/);
});
test('valid source IDs cannot rescue invented author participation',async()=>{
 const s=setup(r=>{r.category='nonfiction';r.hook='Jane Example participated in museum conservation and map restoration work.';});
 const out=await produceReviewedCandidates({...s,discoverySequence:0});assert.equal(out.readyRecords.length,0);assert.match(out.holds[0].reason,/unsupported_author_participation/);
});
