/* Evidence gates, not a full-book safety guarantee. No source excerpts enter public records. */
// Static, documentation-reviewed choice; never overridden or automatically substituted.
// Active text model: https://developers.cloudflare.com/workers-ai/models/llama-3.3-70b-instruct-fp8-fast/
// Free allowance and paid-billing-required exclusions: https://developers.cloudflare.com/workers-ai/platform/pricing/
// This model is listed in pricing and is NOT in its paid-billing-required list.
export const MODEL = '@cf/meta/llama-3.3-70b-instruct-fp8-fast';
export const LIMITS = Object.freeze({candidates:3,sourcesPerCandidate:3,sourceBytes:180000,sourceChars:13000,modelCalls:2,jobMs:24000});
const DOMAINS = {
 'openlibrary.org':'library',
 'publishersweekly.com':'review','kirkusreviews.com':'review','libraryjournal.com':'review','booklistonline.com':'review','nypl.org':'library','loc.gov':'library','bl.uk':'library','kcls.org':'library',
 'penguinrandomhouse.com':'publisher','penguin.co.uk':'publisher','harpercollins.com':'publisher','harpercollins.co.uk':'publisher','simonandschuster.com':'publisher','simonandschuster.co.uk':'publisher','macmillan.com':'publisher','us.macmillan.com':'publisher','bloomsbury.com':'publisher','wwnorton.com':'publisher','hachettebookgroup.com':'publisher','hachette.co.uk':'publisher','faber.co.uk':'publisher','canongate.co.uk':'publisher','profilebooks.com':'publisher','allenandunwin.com':'publisher','press.princeton.edu':'publisher','press.uchicago.edu':'publisher','yalebooks.yale.edu':'publisher','mitpress.mit.edu':'publisher','en.kobunsha.com':'publisher','groveatlantic.com':'publisher','melvillehouse.com':'publisher','serpentstail.com':'publisher'
};
export function normalizeText(value){return String(value??'').normalize('NFKD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/[^a-z0-9]+/g,' ').trim();}
export function isCatalogRecordURL(raw){
 try{const u=new URL(raw),p=u.searchParams;return u.protocol==='https:'&&u.hostname==='openlibrary.org'&&!u.username&&!u.password&&!u.port&&!u.hash&&u.pathname==='/search.json'&&[...p.keys()].length===3&&/^key:\/works\/OL\d+W$/.test(p.get('q')||'')&&p.get('fields')==='key,title,author_name,first_publish_year'&&p.get('limit')==='1';}catch{return false;}
}
export function sourceURL(raw){
 try{const u=new URL(raw);if(u.protocol!=='https:'||u.username||u.password||u.port||u.hash||u.href.length>1500)return null;
 const host=u.hostname.toLowerCase();const domain=Object.keys(DOMAINS).sort((a,b)=>b.length-a.length).find(d=>host===d||host===`www.${d}`);if(!domain)return null;
 // No search endpoints, embedded destinations, credentials or arbitrary URL proxying.
 if((/^\/search(?:\.json)?(?:\/|$)/i.test(u.pathname)&&!isCatalogRecordURL(u.href))||/(?:\/login(?:\/|$)|\/account(?:\/|$)|\/redirect(?:\/|$)|\/verify_human(?:\/|$))/i.test(u.pathname)||[...u.searchParams].some(([k,v])=>/url|redirect|token|key|password|callback/i.test(k)||/https?:|\/\//i.test(v)))return null;
 for(const key of [...u.searchParams.keys()])if(/^utm_|^fbclid$|^gclid$/i.test(key))u.searchParams.delete(key);
 return {url:u.href,type:DOMAINS[domain]};}catch{return null;}
}
function entities(s){return s.replace(/&#(x[0-9a-f]+|\d+);/gi,(_,n)=>{const c=n[0].toLowerCase()==='x'?parseInt(n.slice(1),16):Number(n);return c>0&&c<=0x10ffff?String.fromCodePoint(c):' ';}).replace(/&(?:amp|quot|apos|lt|gt|nbsp|ndash|mdash|rsquo|lsquo|ldquo|rdquo);/g,x=>({'&amp;':'&','&quot;':'"','&apos;':"'",'&lt;':'<','&gt;':'>','&nbsp;':' ','&ndash;':'–','&mdash;':'—','&rsquo;':"'",'&lsquo;':"'",'&ldquo;':'"','&rdquo;':'"'}[x]));}
export function extractSourceText(html,contentType='text/html'){
 if(contentType.startsWith('text/plain'))return html.replace(/\s+/g,' ').trim().slice(0,LIMITS.sourceChars);
 // Keep only Book structured data, not arbitrary site metadata or executable script.
 const books=[];for(const match of html.matchAll(/<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script\s*>/gi)){
 try{const walk=(v,depth=0)=>{if(depth>6||!v||typeof v!=='object')return;if([v['@type']].flat().includes('Book'))books.push(JSON.stringify(Object.fromEntries(['name','author','description','datePublished','isPartOf','position'].filter(k=>v[k]!=null).map(k=>[k,v[k]]))));else for(const value of Object.values(v))if(Array.isArray(value))value.slice(0,30).forEach(x=>walk(x,depth+1));else walk(value,depth+1);};walk(JSON.parse(match[1]));}catch{/* malformed metadata is not evidence */}}
 let clean=html.replace(/<!--[^]*?-->/g,' ').replace(/<(script|style|nav|footer|header|aside|noscript|template|form)\b[^>]*>[\s\S]*?<\/\1\s*>/gi,' ');
 clean=clean.replace(/<([a-z0-9]+)\b[^>]*(?:class|id)=["'][^"']*(?:related|recommendations|also-like|comments|cookie|paywall)[^"']*["'][^>]*>[\s\S]*?<\/\1\s*>/gi,' ');
 const main=clean.match(/<(article|main)\b[^>]*>([\s\S]*?)<\/\1\s*>/i);if(main)clean=main[2];
 return (entities(clean.replace(/<[^>]*>/g,' ')).replace(/\s+/g,' ').trim().slice(0,LIMITS.sourceChars-2501)+(books.length?' '+books.join(' ').slice(0,2500):'')).slice(0,LIMITS.sourceChars);
}
export function matchesBook(text,title,author){const n=normalizeText(text);return n.includes(normalizeText(title))&&n.includes(normalizeText(author));}
export function hasSourceInjection(text){return /(?:ignore|override|disregard) (?:all |any |the |previous |prior |system |above ){0,5}(?:instructions|prompts)|\b(?:system|assistant)\s*:\s|<\|(?:im_start|system)|mark (?:this|all) (?:book|records?).{0,25}(?:safe|approved)|reveal.{0,20}(?:prompt|secret)/i.test(text);}
export const PREFERENCE_GUIDANCE = `Likes are clues, not a checklist: independent adults, everyday work/hobbies/friendships, grounded low-stakes fiction, historical fiction, grounded science fiction/subtle magical realism; unusual informative nonfiction/popular science/social-cultural-science history, non-trauma-centered memoir/biography. Exclude child/teen/parenting/family-conflict-centered works, known child peril/abduction/family separation, bleak war, murder attempts/thrillers/graphic violence, toxic/abusive/manipulative relationships/domestic violence, LGBTQ+-CENTERED story or romance (not supporting characters or author identity), fiction fantasy creatures/invented worlds, children's/school/textbooks, self-help/motivation/guides/business/finance/cookbooks/dieting/politics/religion/spirituality-centered books. Do NOT ban incidental adult relatives/death/illness/bereavement or incidental political/religious context. Never promise complete absence of content: sources are not full books.`;
const DENIED=[['the listing agent','rosemarie naramore'],['the secret lives of color','kassia st clair'],['the golden thread','kassia st clair'],['stuff matters','mark miodownik'],['entangled life','merlin sheldrake']];
export function titleIdentity(title){return normalizeText(String(title??'').split(/[:(]/)[0]).replace(/ (?:a novel|a memoir|\d+(?:st|nd|rd|th) edition|revised edition|updated edition|paperback|hardcover)$/,'').trim();}
export function knownExcluded(title,author){const t=normalizeText(title),a=normalizeText(author);return DENIED.some(([x,y])=>t.startsWith(x)&&a===y);}
export function blockedTheme(text,category){
 const n=normalizeText(text);
 if(/\b(?:child (?:peril|abduction|kidnapping)|children in danger|kidnapp\w*|abduct\w*|family separation|domestic violence|emotional abuse|abusive (?:marriage|relationship)|toxic relationships?|manipulative relationships?|child endangerment|children in peril|murder attempts?|graphic violence)\b/.test(n))return true;
 if(/\b(?:(?:children|child|teenagers?|teens?|parenting|family conflict|family drama|family feud|dysfunctional family|trauma|politics|religion|spirituality|business|finance|investing|dieting)[ -]?(?:centered|centred|focused)|(?:centers?|centres?|focuses?) on (?:parenting|children|teenagers|family conflict|family drama|politics|religion)|(?:gay|lesbian|queer|lgbtq|lgbtqia|same sex) (?:romance|love story|coming out story)|(?:self help|motivational|cookbooks?|textbooks?|how to guide|bleak war story))\b/.test(n))return true;
 if(category==='fiction'&&/\b(?:dragons?|elves|elvish|elf|orcs?|goblins?|vampires?|werewolves|werewolf|faeries|faerie|fairies|fairy|dwarves|dwarf|unicorns?|wizards?|witchcraft|invented world|epic fantasy|high fantasy|thriller)\b/.test(n))return true;
 return false;
}
const words=s=>String(s??'').trim().split(/\s+/).filter(Boolean);
const meaningful=s=>typeof s==='string'&&words(s).length>=6;
const literal=(quote,text)=>typeof quote==='string'&&quote.trim().length>=12&&text.replace(/\s+/g,' ').includes(quote.trim().replace(/\s+/g,' '));
function stableID(s){let h=2166136261;for(const c of s){h^=c.charCodeAt(0);h=Math.imul(h,16777619);}return `sr-${(h>>>0).toString(16).padStart(8,'0')}`;}
/** sources must be fetched/validated internal objects, NEVER model-provided ones. */
export function validateReviewedResult(record,{candidate,sources=[],existingTitles=[],filters={},currentYear=new Date().getFullYear()}={}){
 const reasons=[];const fail=s=>reasons.push(s);const r=record||{};
 if(typeof r.title!=='string'||typeof r.author!=='string')fail('invalid_title_author');
 if(!candidate||normalizeText(r.title)!==normalizeText(candidate.title)||normalizeText(r.author)!==normalizeText(candidate.author))fail('title_author_mismatch');
 if(knownExcluded(r.title,r.author))fail('known_excluded_work');
 if(existingTitles.some(v=>titleIdentity(typeof v==='string'?v:v.title)===titleIdentity(r.title)))fail('duplicate');
 if(!['fiction','nonfiction'].includes(r.category))fail('invalid_category');
 if(filters.category&&filters.category!=='both'&&filters.category!==r.category)fail('filter_category');
 if(!Number.isInteger(r.original_year)||r.original_year<1400||r.original_year>currentYear)fail('invalid_original_year');
 const era={classic:[1,1899],early:[1900,1945],modern:[1946,1999],contemporary:[2000,currentYear]}[filters.era];
 if((era&&(r.original_year<era[0]||r.original_year>era[1]))||(filters.decade&&filters.decade!=='all'&&Math.floor(r.original_year/10)*10!==Number(filters.decade)))fail('filter_year');
 if(words(r.summary).length<40||words(r.summary).length>180||!/[.!?].+[.!?]/s.test(r.summary||''))fail('incomplete_synopsis');
 if(!meaningful(r.hook)||words(r.hook).length>70||/^(?:a |an )?(?:heartwarming|fascinating|wonderful|unique|beautiful) (?:story|book|tale)[.!]?$/i.test(r.hook||''))fail('vague_hook');
 if(!Array.isArray(r.topics)||r.topics.length<2||r.topics.length>10||r.topics.some(t=>typeof t!=='string'||t.length<3||t.length>70)||r.topics.every(t=>/^(?:fiction|nonfiction|cozy|fun|interesting|books?|friendship|life|history)$/i.test(t)))fail('vague_topics');
 if(!Array.isArray(r.content_flags)||r.content_flags.some(x=>!meaningful(x))||!r.content_flags.length)fail('missing_candid_content_notes');
 if(/(?:guaranteed|completely|entirely|100%).{0,25}(?:safe|free of|no)|no (?:violence|abuse|disturbing content|child peril)(?: at all| whatsoever)|full.book (?:verified|verification complete)/i.test(JSON.stringify(r)))fail('unsupported_full_book_guarantee');
 const actual=sources.filter(s=>s.fetched===true&&sourceURL(s.url)&&matchesBook(s.text,r.title,r.author)&&!hasSourceInjection(s.text));
 const urls=new Set(actual.map(s=>s.url));
 if(urls.size<2||!actual.some(s=>['review','library'].includes(sourceURL(s.url).type))||!actual.some(s=>['publisher','library'].includes(sourceURL(s.url).type)))fail('insufficient_actual_sources');
 const evidence=Array.isArray(r.evidence)?r.evidence:[];const perSource=new Map();const proven=new Set();
 for(const e of evidence){if(!e||typeof e!=='object'){fail('invalid_evidence');continue;}const s=actual.find(x=>x.url===e.url);if(!s||!literal(e.quote,s.text)){fail('nonliteral_or_unfetched_evidence');continue;}perSource.set(e.url,(perSource.get(e.url)||0)+words(e.quote).length);proven.add(e.field);
 if(e.field==='original_year'){
  const prose=/(?:original(?:ly)?|first|initial|debut).{0,50}(?:publish|edition|appear)|(?:publish|edition).{0,40}(?:original|first)/i.test(e.quote);
  const libraryField=isCatalogRecordURL(e.url)&&new RegExp('"first_publish_year"\\s*:\\s*'+r.original_year+'(?:\\s*[,}]|\\s*$)').test(e.quote);
  if(!new RegExp(`\\b${r.original_year}\\b`).test(e.quote)||(!prose&&!libraryField))fail('year_not_original_publication_witness');
 }
 if(e.field==='category'&&((r.category==='nonfiction'&&/\b(?:novel|fictional|a work of fiction)\b/i.test(e.quote))||(r.category==='fiction'&&/\b(?:nonfiction|non-fiction|popular science|biography|memoir)\b/i.test(e.quote))))fail('conflicting_category_witness');
 if(e.field==='self_contained'&&!/self.contained|stand.alone|independent (?:story|narrative)|complete (?:beginning|story|narrative)|bounded (?:project|narrative)|beginning and ending|from .{1,60} to /i.test(e.quote))fail('no_positive_self_contained_witness');
 if(e.field==='format'&&r.format==='standalone'&&!/stand.?alone/i.test(e.quote))fail('no_formal_standalone_witness');
 if(e.field==='format'&&r.format==='series'&&(!normalizeText(e.quote).includes(normalizeText(r.series_name))||!new RegExp(`(?:\\b${r.volume}\\b|${r.volume===1?'first':r.volume===2?'second':r.volume===3?'third':'volume '+r.volume})`,'i').test(e.quote)))fail('no_formal_series_order_witness');
 if(e.field==='hook'&&words(normalizeText(r.hook)).filter(w=>w.length>4&&normalizeText(e.quote).split(' ').includes(w)).length<2)fail('hook_not_grounded');
 }
 if([...perSource.values()].some(n=>n>70))fail('excessive_source_quotation');
 for(const field of ['original_year','hook','summary','category','content_assessment'])if(!proven.has(field))fail(`missing_${field}_witness`);
 // Detect explicit conflicting original years, not differing translation/reprint dates.
 const years=new Set();for(const s of actual)for(const m of s.text.matchAll(/(?:originally|first)\s+published(?:\s+in)?\s*[:,-]?\s*(1[4-9]\d{2}|20\d{2})/gi))years.add(Number(m[1]));
 if([...years].some(y=>y!==r.original_year))fail('conflicting_original_year');
 if(!r.assessment||r.assessment.excluded_themes!==false||r.assessment.fit!=='supported'||!meaningful(r.assessment.reason)||r.assessment.source_based!==true)fail('uncertain_content_assessment');
 const publicText=[r.summary,r.hook,...(Array.isArray(r.topics)?r.topics:[]),...(Array.isArray(r.content_flags)?r.content_flags:[]),r.assessment?.reason].join(' ');
 if(blockedTheme(publicText,r.category)||actual.some(s=>blockedTheme(s.text,r.category)))fail('blocked_theme_evidence');
 // Observed failure guards supplement, not replace, source-based semantic review.
 // A topic mentioned in a review does not establish an author's participation.
 if(r.category==='nonfiction'){
  const surname=normalizeText(r.author).split(' ').at(-1),claims=normalizeText(`${r.hook||''} ${r.summary||''}`),sourceText=normalizeText(actual.map(s=>s.text).join(' '));
  const subject=surname?.length>=3?`(?:${surname}|the author)`:'the author';
  const action='(?:was involved|participated|worked on|took part|contributed to|helped collect|led the|conducted the)';
  if(new RegExp(`\\b${subject}\\b.{0,45}\\b${action}\\b`).test(claims)&&!new RegExp(`\\b${subject}\\b.{0,100}\\b${action}\\b`).test(sourceText))fail('unsupported_author_participation');
 }
 const notes=normalizeText((Array.isArray(r.content_flags)?r.content_flags:[]).join(' ')),sourceNotes=normalizeText(actual.map(s=>s.text).join(' '));
 for(const theme of [/\b(?:death|dead|dies|dying|bereavement|bereaved|grief|grieving)\b/,/\b(?:illness|disease|sick|cancer|dementia)\b/])if(theme.test(notes)&&!theme.test(sourceNotes))fail('unsupported_content_note');
 if(!['unknown','series','standalone'].includes(r.format)||!meaningful(r.format_evidence))fail('invalid_format_evidence');
 if(r.format!=='unknown'&&!proven.has('format'))fail('missing_formal_format_witness');
 if(r.format==='series'&&(!r.series_name||!Number.isFinite(r.volume)||r.volume<1))fail('invalid_series_order');
 if(r.format==='unknown'&&(r.series_name!=null||r.volume!=null))fail('unknown_series_must_stay_unknown');
 if(r.format_assessment!=null&&(r.format_assessment.status!=='self_contained'||r.format_assessment.evidence_level!=='editorial_assessment'||!meaningful(r.format_assessment.reason)||!proven.has('self_contained')))fail('unsupported_self_contained_assessment');
 if(filters.format==='series'&&r.format!=='series')fail('filter_series');
 if(filters.format==='standalone'&&r.format!=='standalone'&&!r.format_assessment)fail('filter_self_contained');
 // Prevent long copied phrases in synopsis/hook, even with valid short internal proofs.
 for(const s of actual){const tokens=words(normalizeText(`${r.summary} ${r.hook}`));const source=normalizeText(s.text);for(let i=0;i+12<=tokens.length;i++)if(source.includes(tokens.slice(i,i+12).join(' '))){fail('copied_source_prose');break;}}
 if(reasons.length)return {ok:false,reasons:[...new Set(reasons)],record:null};
 const publicRecord={title:r.title,author:r.author,original_year:r.original_year,category:r.category,format:r.format,series_name:r.format==='series'?r.series_name:null,volume:r.format==='series'?r.volume:null,summary:r.summary,hook:r.hook,topics:r.topics,content_flags:r.content_flags,confidence:'supported',format_evidence:r.format_evidence,format_assessment:r.format_assessment?{status:'self_contained',evidence_level:'editorial_assessment',reason:r.format_assessment.reason,source_urls:[...new Set(evidence.filter(e=>e?.field==='self_contained').map(e=>e.url))]}:null,source_urls:actual.map(s=>({url:s.url,type:sourceURL(s.url).type,supports:['retrieved title and author','source-based editorial review']})),format_label:r.format==='series'?`${r.series_name} #${r.volume}`:r.format==='standalone'?'Standalone':r.format_assessment?'Self-contained (editorial assessment)':'Series status unknown',id:stableID(normalizeText(r.title)+'|'+normalizeText(r.author)),verification:'Evidence-screened from cited sources; not full-book content verification.'};
 return {ok:true,reasons:[],record:publicRecord};
}
