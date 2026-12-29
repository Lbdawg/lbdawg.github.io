import {isCatalogRecordURL, LIMITS} from './supply-policy.mjs';

// Private inference transport only. IDs prove literal provenance, NOT that a
// witness entails a claim. The caller must retain every existing review gate.
const FIELDS = Object.freeze(['original_year','hook','summary','category','content_assessment','format','self_contained']);
const invalidEvidence = () => ({field:'invalid',url:'',quote:''});
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const string = (maxLength=1600) => ({type:'string',maxLength});
const nullable = schema => ({anyOf:[{type:'null'},schema]});

function segmentsOf(text, catalog) {
  if (!text.trim()) return [];
  if (catalog) return [{id:0,text:text.trim()}];
  const words = [...text.matchAll(/\S+/gu)], segments = [];
  for (let i=0;i<words.length;i+=14) {
    const last=words[Math.min(i+13,words.length-1)];
    segments.push({id:segments.length,text:text.slice(words[i].index,last.index+last[0].length).trim()});
  }
  return segments;
}

// Conservative lexical eligibility only, not semantic/formal format approval.
// Do not enable a self-contained assessment from a negated/uncertain qualifier.
function hasPositiveSelfContained(text) {
  return text.split(/[.!?\n]+/u).some(sentence =>
    /\b(?:self[ -]contained|stand[ -]?alone|independent (?:story|narrative)|complete (?:story|narrative)|bounded (?:project|narrative)|beginning and ending)\b/iu.test(sentence) &&
    !/\b(?:not|no|never|without|neither|unknown|uncertain|unclear|whether|may|might|could|cannot)\b|\b\w+n['’]t\b/iu.test(sentence)
  );
}

export function buildReviewTransport(candidate, sources, {idPrefix=''} = {}) {
  if(typeof idPrefix!=='string'||!/^[A-Za-z0-9_-]{0,30}$/.test(idPrefix))throw new Error('Invalid internal source prefix');
  const sourceMap=new Map(), years=new Set();
  const payload={title:candidate.title,author:candidate.author,sources:[]};
  let maxSegment=0, sourceText='';
  for (const [index,source] of sources.entries()) {
    const id=`${idPrefix}s${index}`, catalog=isCatalogRecordURL(source.url);
    const text=source.text.slice(0,LIMITS.sourceChars);
    const segments=segmentsOf(text,catalog);
    // Keep a separate, immutable-by-payload-copy mapping. Payload mutations or
    // model-supplied URLs/quotes must never become provenance.
    sourceMap.set(id,{url:source.url,segments:new Map(segments.map(s=>[s.id,s.text]))});
    payload.sources.push({id,type:source.type,segments});
    maxSegment=Math.max(maxSegment,segments.length-1);
    sourceText+='\n'+text;
    if (catalog) {
      try {
        const metadata=JSON.parse(text), year=metadata?.first_publish_year;
        if (Number.isInteger(year) && year>=1400 && year<=new Date().getUTCFullYear()) years.add(year);
      } catch { /* A malformed source cannot supply a verified year constant. */ }
    }
  }
  const formats=['unknown'];
  if (/\bstand[ -]?alone\b/iu.test(sourceText)) formats.push('standalone');
  if (/\bseries\b/iu.test(sourceText)) formats.push('series');
  const unknownOnly=formats.length===1;
  const assessmentShape={type:'object',properties:{
    status:{type:'string',enum:['self_contained']},
    evidence_level:{type:'string',enum:['editorial_assessment']},reason:string()
  },required:['status','evidence_level','reason'],additionalProperties:false};
  const properties={
    title:{type:'string',const:candidate.title},author:{type:'string',const:candidate.author},
    original_year:years.size===1?{type:'integer',const:[...years][0]}:{type:'integer'},
    category:{type:'string',enum:['fiction','nonfiction']},
    format:{type:'string',enum:formats},
    series_name:unknownOnly?{type:'null'}:nullable(string(240)),
    volume:unknownOnly?{type:'null'}:nullable({type:'number',minimum:1}),
    summary:{type:'string',minLength:300,maxLength:750},hook:{type:'string',minLength:70,maxLength:180},
    topics:{type:'array',minItems:2,maxItems:5,items:string(55)},
    content_flags:{type:'array',minItems:1,maxItems:2,items:{type:'string',minLength:75,maxLength:220}},
    format_evidence:{type:'string',minLength:75,maxLength:240},
    format_assessment:hasPositiveSelfContained(sourceText)?nullable(assessmentShape):{type:'null'},
    assessment:{type:'object',properties:{
      excluded_themes:{type:'boolean'},fit:{type:'string',enum:['supported','uncertain','excluded']},
      source_based:{type:'boolean'},reason:{type:'string',minLength:80,maxLength:280}
    },required:['excluded_themes','fit','source_based','reason'],additionalProperties:false},
    evidence:{type:'array',maxItems:sourceMap.size?7:0,items:{type:'object',properties:{
      field:{type:'string',enum:[...FIELDS]},
      source_id:sourceMap.size?{type:'string',enum:[...sourceMap.keys()]}:{type:'string'},
      segment:{type:'integer',minimum:0,maximum:maxSegment}
    },required:['field','source_id','segment'],additionalProperties:false}}
  };
  const schema={type:'object',properties:{records:{type:'array',maxItems:1,items:{
    type:'object',properties,required:Object.keys(properties),additionalProperties:false
  }}},required:['records'],additionalProperties:false};

  function resolve(record) {
    if (!object(record)) return {evidence:[invalidEvidence()]};
    const evidence=Array.isArray(record.evidence)?record.evidence.map(entry=>{
      if (!object(entry) || Object.keys(entry).length!==3 ||
          !Object.hasOwn(entry,'field') || !Object.hasOwn(entry,'source_id') || !Object.hasOwn(entry,'segment') ||
          !FIELDS.includes(entry.field) || typeof entry.source_id!=='string' || !Number.isInteger(entry.segment)) return invalidEvidence();
      const source=sourceMap.get(entry.source_id), quote=source?.segments.get(entry.segment);
      if (quote===undefined) return invalidEvidence();
      return {field:entry.field,url:source.url,quote};
    }):[invalidEvidence()];
    return {...record,evidence};
  }
  return {payload,resolve,schema};
}
