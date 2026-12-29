import test from 'node:test';
import assert from 'node:assert/strict';
import {buildReviewTransport} from '../worker/review-transport.mjs';
import {LIMITS,validateReviewedResult} from '../worker/supply-policy.mjs';

// Synthetic fixtures, not a prepared recommendation shelf.
const candidate={title:'The Specimen Workshop',author:'Alex Sample'};
const libraryURL='https://openlibrary.org/search.json?q=key%3A%2Fworks%2FOL123456W&fields=key%2Ctitle%2Cauthor_name%2Cfirst_publish_year&limit=1';
const reviewURL='https://www.publishersweekly.com/9781234567897';
const metadata=JSON.stringify({key:'/works/OL123456W',title:candidate.title,author_name:[candidate.author],first_publish_year:2018});
const prose=`${candidate.title} by ${candidate.author}. This nonfiction account describes adult museum specialists cataloguing unusual mineral specimens through practical observation and patient collaboration. The curator studies instruments used to measure the shapes of crystals. The narrative concerns daily laboratory work and adult professional friendships.`;
const sources=()=>[
  {url:libraryURL,type:'library',text:metadata,fetched:true},
  {url:reviewURL,type:'review',text:prose,fetched:true}
];
const bad={field:'invalid',url:'',quote:''};
const selection=(extra={})=>({field:'summary',source_id:'s1',segment:0,...extra});
const properties=t=>t.schema.properties.records.items.properties;
const gate=(record,ss=sources())=>validateReviewedResult({...candidate,...record},{candidate,sources:ss,currentYear:2026});

test('stable literal chunks contain at most fourteen whitespace words and preserve full bounded context',()=>{
  const text='  '+Array.from({length:63},(_,i)=>`word${i}${i%3===0?'—é':''}`).join(' \t\n ')+'  ';
  const input=[{url:reviewURL,type:'review',text}];
  const first=buildReviewTransport(candidate,input), second=buildReviewTransport(candidate,input);
  assert.deepEqual(first.payload,second.payload);
  assert.equal(first.payload.sources[0].id,'s0');
  const chunks=first.payload.sources[0].segments;
  assert.equal(chunks.length,5);
  chunks.forEach((segment,i)=>{
    assert.equal(segment.id,i);
    assert.ok(text.includes(segment.text));
    assert.equal(segment.text,segment.text.trim());
    assert.ok(segment.text.split(/\s+/u).length<=14);
  });
  assert.deepEqual(chunks.flatMap(s=>s.text.split(/\s+/u)),text.trim().split(/\s+/u));
});

test('ordinary source context covers the existing character cap without fabricated text',()=>{
  const text='literal witness and surrounding context '.repeat(800);
  const t=buildReviewTransport(candidate,[{url:reviewURL,type:'review',text}]);
  const chunks=t.payload.sources[0].segments;
  assert.deepEqual(chunks.flatMap(s=>s.text.split(/\s+/u)),text.slice(0,LIMITS.sourceChars).trim().split(/\s+/u));
  assert.ok(chunks.every(s=>text.slice(0,LIMITS.sourceChars).includes(s.text)));
});

test('narrow official metadata remains one verbatim JSON segment with a correctly quoted year',()=>{
  const t=buildReviewTransport(candidate,sources());
  assert.deepEqual(t.payload.sources[0].segments,[{id:0,text:metadata}]);
  assert.deepEqual(properties(t).original_year,{type:'integer',const:2018});
  const result=t.resolve({...candidate,original_year:2018,evidence:[selection({field:'original_year',source_id:'s0'})]});
  assert.deepEqual(result.evidence,[{field:'original_year',url:libraryURL,quote:metadata}]);
  assert.ok(result.evidence[0].quote.includes('"first_publish_year":2018'));
  assert.ok(!gate(result).reasons.includes('year_not_original_publication_witness'));
  assert.ok(!gate(result).reasons.includes('missing_original_year_witness'));
});

test('year constant is never taken from arbitrary URLs, prose, malformed JSON, hints or conflicting metadata',()=>{
  for (const ss of [
    [{url:reviewURL,type:'review',text:metadata}],
    [{url:libraryURL.replace('limit=1','limit=2'),type:'library',text:metadata}],
    [{url:libraryURL,type:'library',text:'first_publish_year: 2018'}],
    [{url:libraryURL,type:'library',text:JSON.stringify({first_publish_year:'2018'})}],
    [sources()[0],{...sources()[0],text:metadata.replace('2018','2019')}]
  ]) assert.deepEqual(properties(buildReviewTransport({...candidate,originalYearHint:1999},ss)).original_year,{type:'integer'});
});

test('resolver preserves all other record fields without approval, defaults or mutation',()=>{
  const t=buildReviewTransport(candidate,sources());
  const record={...candidate,original_year:1999,assessment:{excluded_themes:true,fit:'excluded',source_based:false,reason:'Unresolved evidence.'},format:'standalone',evidence:[selection()]};
  const snapshot=structuredClone(record), resolved=t.resolve(record);
  assert.deepEqual(record,snapshot);
  assert.deepEqual({...resolved,evidence:record.evidence},record);
  assert.deepEqual(resolved.evidence,[{field:'summary',url:reviewURL,quote:t.payload.sources[1].segments[0].text}]);
  assert.equal(resolved.original_year,1999);
  assert.equal(resolved.format,'standalone');
});

test('unknown, malformed, injected and cross-source selectors remain explicit invalid witnesses',()=>{
  const t=buildReviewTransport(candidate,sources());
  const entries=[
    null,[],{},'s1:0',selection({field:'other'}),selection({source_id:'s999'}),
    selection({source_id:'toString'}),selection({source_id:1}),selection({segment:-1}),
    selection({segment:1.5}),selection({segment:'0'}),selection({segment:Infinity}),
    selection({segment:99999}),selection({source_id:'s0',segment:1}),
    selection({quote:'invented witness'}),selection({url:reviewURL}),
    selection({source_url:reviewURL}),selection({segment_id:0})
  ];
  const resolved=t.resolve({...candidate,evidence:[selection(),...entries]});
  assert.equal(resolved.evidence.length,entries.length+1);
  assert.ok(resolved.evidence[0].quote.length>0);
  assert.deepEqual(resolved.evidence.slice(1),entries.map(()=>bad));
  assert.ok(gate(resolved).reasons.includes('nonliteral_or_unfetched_evidence'));
  for (const value of [null,undefined,{},[],42]) {
    const r=t.resolve(value);
    assert.deepEqual(r.evidence,[bad]);
    assert.ok(gate(r).reasons.includes('nonliteral_or_unfetched_evidence'));
  }
  assert.deepEqual(t.resolve({evidence:[]}).evidence,[]);
  assert.ok(gate(t.resolve({...candidate,evidence:[]})).reasons.includes('missing_hook_witness'));
});

test('mutable payload and input objects cannot redirect private server provenance',()=>{
  const ss=sources(), t=buildReviewTransport(candidate,ss);
  const literal=t.payload.sources[1].segments[0].text;
  t.payload.sources[1].id='attacker';
  t.payload.sources[1].segments[0].text='changed payload';
  ss[1].url='https://example.invalid/redirect';ss[1].text='changed source';
  assert.deepEqual(t.resolve({evidence:[selection()]}).evidence,[{field:'summary',url:reviewURL,quote:literal}]);
});

test('payload omits URLs, history, credentials and arbitrary source/candidate extras',()=>{
  const ss=sources().map(s=>({...s,credentials:'DO_NOT_COPY',history:'DO_NOT_COPY'}));
  const t=buildReviewTransport({...candidate,history:'DO_NOT_COPY',credentials:'DO_NOT_COPY'},ss);
  assert.deepEqual(Object.keys(t.payload).sort(),['author','sources','title']);
  assert.deepEqual(Object.keys(t.payload.sources[0]).sort(),['id','segments','type']);
  assert.doesNotMatch(JSON.stringify(t.payload),/https:|DO_NOT_COPY/);
});

test('absence of format evidence keeps unknown format and null series metadata',()=>{
  const t=buildReviewTransport(candidate,sources()), p=properties(t);
  assert.deepEqual(p.format.enum,['unknown']);
  assert.deepEqual(p.series_name,{type:'null'});
  assert.deepEqual(p.volume,{type:'null'});
  assert.deepEqual(p.format_assessment,{type:'null'});
});

test('explicit source format keywords alone open relevant schema choices, never auto-fill a record',()=>{
  const withText=text=>buildReviewTransport(candidate,[{url:reviewURL,type:'review',text}]);
  assert.deepEqual(properties(withText('This standalone nonfiction account concerns mineral conservation.')).format.enum,['unknown','standalone']);
  assert.deepEqual(properties(withText('This book belongs to the Workshop series.')).format.enum,['unknown','series']);
  assert.deepEqual(properties(withText('This standalone story is also described in a series discussion.')).format.enum,['unknown','standalone','series']);
  assert.equal(withText('The Workshop series.').resolve({evidence:[]}).format,undefined);
});

test('qualified self-contained schema requires an explicit non-negated lexical qualifier',()=>{
  const pFor=text=>properties(buildReviewTransport(candidate,[{url:reviewURL,type:'review',text}]));
  for (const text of ['A self-contained narrative about adult work.','An independent narrative about laboratory collaboration.','A bounded project anchors the narrative.']) {
    const assessment=pFor(text).format_assessment;
    assert.equal(assessment.anyOf[0].type,'null');
    assert.deepEqual(assessment.anyOf[1].properties.status.enum,['self_contained']);
    assert.deepEqual(assessment.anyOf[1].properties.evidence_level.enum,['editorial_assessment']);
  }
  for (const text of ['No self-contained narrative is established.','It is not standalone.','It might be self-contained.','The review gives no information about sequels.']) {
    assert.deepEqual(pFor(text).format_assessment,{type:'null'});
  }
});

test('schema permits omissions and unfavorable assessments, with bounded short evidence selectors',()=>{
  const t=buildReviewTransport(candidate,sources()), p=properties(t);
  assert.equal(t.schema.properties.records.maxItems,1);
  assert.equal(t.schema.properties.records.minItems,undefined);
  assert.deepEqual(p.assessment.properties.excluded_themes,{type:'boolean'});
  assert.deepEqual(p.assessment.properties.source_based,{type:'boolean'});
  assert.deepEqual(p.assessment.properties.fit.enum,['supported','uncertain','excluded']);
  assert.ok(!('const' in p.assessment.properties.excluded_themes));
  const item=p.evidence.items;
  assert.deepEqual(item.required,['field','source_id','segment']);
  assert.equal(item.additionalProperties,false);
  assert.deepEqual(item.properties.source_id.enum,['s0','s1']);
  assert.equal(item.properties.segment.minimum,0);
  assert.equal(item.properties.segment.maximum,t.payload.sources[1].segments.length-1);
  assert.deepEqual(item.properties.field.enum,['original_year','hook','summary','category','content_assessment','format','self_contained']);
  assert.equal('response_format' in t.schema,false);
  assert.deepEqual(t.schema.properties.records.items.required,Object.keys(p));
});

test('valid IDs do not pretend to establish entailment for invented hook or content notes',()=>{
  const t=buildReviewTransport(candidate,sources());
  const record={...candidate,hook:'The author personally flew a space mission.',content_flags:['An adult colleague dies during the narrative.'],evidence:[selection({field:'hook'}),selection({field:'content_assessment'})]};
  const resolved=t.resolve(record);
  assert.equal(resolved.hook,record.hook);
  assert.deepEqual(resolved.content_flags,record.content_flags);
  assert.ok(resolved.evidence.every(e=>sources()[1].text.includes(e.quote)));
  assert.ok(resolved.evidence.every(e=>e.field!=='invalid'));
  // Provenance is valid but claims are unsupported. The transport does not
  // judge meaning; downstream review/manual negative-fixture checks are needed.
});

test('book-prefixed IDs cannot select another candidate’s otherwise valid source segment',()=>{
 const a=buildReviewTransport(candidate,sources(),{idPrefix:'b0_'}),b=buildReviewTransport(candidate,sources(),{idPrefix:'b1_'});
 assert.equal(a.payload.sources[0].id,'b0_s0');assert.equal(b.payload.sources[0].id,'b1_s0');
 assert.deepEqual(a.resolve({evidence:[{field:'summary',source_id:'b1_s1',segment:0}]}).evidence,[bad]);
 assert.ok(b.resolve({evidence:[{field:'summary',source_id:'b1_s1',segment:0}]}).evidence[0].quote.length>0);
});
