import {readFileSync,writeFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
import {identityKeys} from '../worker/supply-store.mjs';
const root=fileURLToPath(new URL('../',import.meta.url));const index=JSON.parse(readFileSync(join(root,'data/source-index.json'),'utf8'));const quote=value=>value===null||value===undefined?'NULL':typeof value==='number'?String(value):"'"+String(value).replaceAll("'","''")+"'";
const books=index.pages.flatMap(page=>JSON.parse(readFileSync(join(root,'data',page),'utf8')).books);
// Prioritize starting volumes inside the initial batch, then freeze ordinal order.
// Later supply appends must never reorder an already-issued numeric cursor.
books.sort((a,b)=>Number(a.volume>1)-Number(b.volume>1));
const statements=[readFileSync(join(root,'worker/schema.sql'),'utf8'),readFileSync(join(root,'worker/supply-schema.sql'),'utf8')];
for(const [key,value]of [['version',index.version],['built_at',index.built_at]])statements.push('INSERT INTO pt_prepared_metadata_v1(key,value) VALUES ('+[key,value].map(quote).join(',')+') ON CONFLICT(key) DO UPDATE SET value=excluded.value;');
for(const [ordinal,b]of books.entries()){
 if(b.confidence!=='supported')throw new Error('Unapproved record in prepared seed.');
 const values=[b.id,ordinal,b.title,b.author,b.original_year,b.category,b.format,b.format==='series'?b.volume:null,b.format_assessment?.status==='self_contained'?1:0,1,JSON.stringify(b)];
 statements.push('INSERT INTO pt_prepared_books_v1(id,ordinal,title,author,original_year,category,format,series_position,assessed_self_contained,is_ready,record_json) VALUES ('+values.map(quote).join(',')+') ON CONFLICT(id) DO UPDATE SET ordinal=excluded.ordinal,title=excluded.title,author=excluded.author,original_year=excluded.original_year,category=excluded.category,format=excluded.format,series_position=excluded.series_position,assessed_self_contained=excluded.assessed_self_contained,is_ready=excluded.is_ready,record_json=excluded.record_json;');
 for(const key of new Set(identityKeys(b)))statements.push('INSERT OR IGNORE INTO pt_supply_identities_v1(identity_key,owner_id,disposition,job_id) VALUES ('+[key,b.id,'ready',null].map(quote).join(',')+');');
}
writeFileSync(join(root,'worker/seed.sql'),statements.join('\n')+'\n');console.log(JSON.stringify({preparedSeed:books.length,destructiveStatements:false}));
