/* EXPERIMENT ONLY. Source-described fit, not full-book content certification.
 * Fixed explicit reading constraints; no swipe learning, user ratings, training,
 * hosted inference, or external history upload. Requires a genuine LOCAL scorer.
 */
import {catalogCategory} from './catalog-stream.mjs';
import {knownExcluded} from '../worker/supply-policy.mjs';
export const CATALOG_HYPOTHESES=Object.freeze([
 ['children','The described book centers on children or teenagers, parenting, or family conflict.'],
 ['abuse','The described book centers on an abusive, toxic, or manipulative relationship.'],
 ['violence','The described book is a thriller or centers on attempted murder or extreme graphic violence.'],
 ['war','The described book centers on a bleak, depressing story of war and suffering.'],
 ['lgbtq','The described book centers on LGBTQ+ identity or a central LGBTQ+ romance.'],
 ['fantasy','The described book centers on fictional fantasy creatures or an elaborate invented world.'],
 ['children_format','The described book is primarily a children’s book, a school textbook, or a children’s picture book.'],
 ['self_help','The described book is primarily a self-help, motivational, or personal advice guide.'],
 ['business','The described book is primarily about business, finance, or investing.'],
 ['cooking_guide','The described book primarily provides recipes, practical cooking instructions, or dieting guidance rather than food history.'],
 ['travel_diy','The described book is primarily a travel guide or a practical do-it-yourself how-to manual.'],
 ['politics','The described book primarily focuses on politics.'],
 ['religion','The described book primarily focuses on religion or spirituality.'],
 ['game_guide','The described book primarily provides instructions or guides for playing video games.'],
 ['unrealistic','The described book centers on an over-the-top unrealistic fictional story.']
].map(([id,text])=>Object.freeze({id,text})));
const nfClue=/linguistic|etymolog|philolog|language and languages|natural history|ecolog|botan|geolog|oceanograph|astronom|cosmolog|physics|chemistr|popular science|science.{0,20}history|history of science|(?:culinary|food|cooking).{0,20}history|material culture|invention|technology.{0,30}history|history.{0,20}technology|design.{0,20}history|kitchen utensils|social history|cultural history|microhistory|biograph|memoir|personal narratives/i;
const fictionClue=/lexicograph|editor|librari|bookstore|booksell|conservat|museum|workplace|office|occupations|employment|friendship|interpersonal relations|community life|daily life|everyday life|slice.of.life|humorous fiction|small.town|science fiction|magical realism/i;
const explicitRisk=/\b(?:attempted murder|murder attempts?|graphic violence|domestic violence|emotional abuse|emotionally abusive|sexually abus\w*|child abuse|pedophil\w*|paedophil\w*|kidnapp\w*|abduct\w*|children in danger|child endangerment|children in peril|family separation)\b/gi;
function hasKnownRisk(text){
 for(const m of text.matchAll(explicitRisk)){
  const before=text.slice(Math.max(0,m.index-65),m.index).split(/[.!?]/).at(-1).replace(/not only/gi,'also');
  if(!/\b(?:no|without|never any|not any|does not depict|doesn['’]t depict|does not contain|lacks?)\s+(?:(?:any|depictions? of|scenes? of|explicit|actual)\s+){0,3}$/i.test(before))return true;
 }
 return false;
}
function possibleChildDanger(text){return /\b(?:child|children|boy|girl|teenager|daughter|son)\b.{0,110}\b(?:endangered|kidnapped|abducted|held captive|goes missing|in peril|in danger|threatened with|sexually abused)\b|\b(?:kidnapped|abducted|endangered|held captive)\b.{0,80}\b(?:child|children|boy|girl|daughter|son)\b/is.test(text);}
const hold=reason=>({eligible:false,reason,scope:'available_catalog_description_and_subjects_only',fullBookVerified:false});
export function createLocalCatalogAssessor({scorePairs,maxTokens=512}={}){
 return async function assess({metadata,description,subjects}={}){
  if(typeof scorePairs!=='function')return hold('local_assessor_unavailable');
  if(!metadata||typeof description!=='string'||!Array.isArray(subjects)||subjects.some(s=>typeof s!=='string'))return hold('invalid_catalog_context');
  const authors=metadata.author_name||[];if(authors.some(author=>knownExcluded(metadata.title,author)))return hold('known_excluded_work');
  const category=catalogCategory(subjects);if(!category)return hold('category_uncertain');
  // This is positive source evidence in an alternative interest lane, never a
  // requirement that all likes appear or a permission to override an exclusion.
  const clue=category==='fiction'?fictionClue:nfClue;
  const topics=[...new Set(subjects.filter(s=>clue.test(s)))].slice(0,5);
  if(!topics.length)return hold('no_clear_source_interest_clue');
  const all=description+'\nCatalog subjects: '+subjects.join('; ');
  if(hasKnownRisk(all))return hold('explicit_excluded_content_evidence');
  let rows;try{rows=await scorePairs({premise:all,hypotheses:CATALOG_HYPOTHESES});}catch{return hold('local_assessor_failed');}
  if(!Array.isArray(rows)||rows.length!==CATALOG_HYPOTHESES.length)return hold('invalid_local_assessment');
  let informative=false;
  for(let i=0;i<rows.length;i++){
   const row=rows[i];if(row?.id!==CATALOG_HYPOTHESES[i].id||!Number.isInteger(row.tokenCount)||row.tokenCount<1||row.tokenCount>maxTokens||row.truncated===true)return hold('incomplete_local_assessment');
   const values=[row.entailment,row.neutral,row.contradiction];if(values.some(v=>!Number.isFinite(v)||v<0||v>1)||Math.abs(values.reduce((a,b)=>a+b,0)-1)>.02)return hold('invalid_local_assessment');
   if(row.contradiction>=.5||row.entailment>=.25)informative=true;
   if(row.entailment>=.70&&row.entailment-Math.max(row.neutral,row.contradiction)>=.20)return {...hold('excluded_central_theme_evidenced'),axis:row.id};
   if(row.entailment>=.25)return {...hold('central_theme_fit_uncertain'),axis:row.id};
  }
  // NLI 'neutral' means not established from the premise, not a positive
  // warning and not a calibrated probability that an excluded theme occurs.
  // Do not demand proof of every unreported absence. Entirely uninformative
  // model outputs or actual child-danger cues still remain withheld.
  if(!informative)return hold('source_context_uninformative');
  if(possibleChildDanger(all))return hold('possible_child_danger_evidence');
  // No 'absence' result is inferred for unreported scenes. Known-mention checks
  // above use supplied evidence, not an NLI demand to prove full-book absence.
  return {eligible:true,category,topics,scope:'available_catalog_description_and_subjects_only',fullBookVerified:false,method:'fixed_profile_local_nli_and_known_evidence_checks',limitations:'Unreported scenes, omitted topics, and catalog errors remain unverified.'};
 };
}
