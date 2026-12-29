import {DatabaseSync} from 'node:sqlite';
import {readFileSync,mkdirSync,existsSync,unlinkSync,renameSync,writeFileSync,copyFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
const root=fileURLToPath(new URL('../',import.meta.url));
const index=JSON.parse(readFileSync(join(root,'data/source-index.json'),'utf8'));
const books=[];
for(const page of index.pages){if(!/^pages\/catalog-\d{3}\.json$/.test(page))throw new Error('Invalid prepared source page.');const data=JSON.parse(readFileSync(join(root,'data',page),'utf8'));books.push(...data.books);}
if(books.length!==index.ready_count)throw new Error('Prepared source count does not match its manifest.');
const ids=new Set();for(const book of books){if(!book.id||ids.has(book.id)||book.confidence!=='supported'||!book.summary||!book.hook||!book.source_urls?.length)throw new Error('Unapproved, incomplete or duplicate source record.');ids.add(book.id);}
const temporary=join(root,'data/catalog.sqlite.new'),target=join(root,'data/catalog.sqlite');if(existsSync(temporary))unlinkSync(temporary);
const db=new DatabaseSync(temporary);
try{db.exec('BEGIN');db.exec('CREATE TABLE metadata (key TEXT PRIMARY KEY,value TEXT NOT NULL)');const meta=db.prepare('INSERT INTO metadata VALUES (?,?)');meta.run('version',index.version);meta.run('built_at',index.built_at);
db.exec("CREATE TABLE books (id TEXT PRIMARY KEY,ordinal INTEGER NOT NULL,title TEXT NOT NULL,author TEXT NOT NULL,original_year INTEGER NOT NULL,category TEXT NOT NULL CHECK(category IN ('fiction','nonfiction')),format TEXT NOT NULL CHECK(format IN ('standalone','series','unknown')),series_position REAL,assessed_self_contained INTEGER NOT NULL DEFAULT 0,record_json TEXT NOT NULL)");
const insert=db.prepare('INSERT INTO books VALUES (?,?,?,?,?,?,?,?,?,?)');for(const [ordinal,b]of books.entries())insert.run(b.id,ordinal,b.title,b.author,b.original_year,b.category,b.format,b.format==='series'?b.volume:null,b.format_assessment?.status==='self_contained'?1:0,JSON.stringify(b));db.exec('CREATE INDEX by_filters ON books(category,format,original_year,ordinal)');db.exec('COMMIT');}finally{db.close();}
renameSync(temporary,target);mkdirSync(join(root,'public'),{recursive:true});writeFileSync(join(root,'public/catalog-status.json'),JSON.stringify({version:index.version,prepared:books.length,replenishmentConfigured:false}));
const snapshot=JSON.stringify({version:index.version,built_at:index.built_at,books});
mkdirSync(join(root,'data/prepared'),{recursive:true});writeFileSync(join(root,'data/prepared/catalog.json'),snapshot);
for(const file of ['index.html','app.js','config.js','prepared-feed.mjs']){if(existsSync(join(root,'ui',file)))copyFileSync(join(root,'ui',file),join(root,'public',file));}
writeFileSync(join(root,'public/catalog-snapshot.json'),snapshot);
if(existsSync(join(root,'ui')))writeFileSync(join(root,'ui/catalog-snapshot.json'),snapshot);
console.log(JSON.stringify({version:index.version,prepared:books.length,database:target,replenishmentConfigured:false}));
