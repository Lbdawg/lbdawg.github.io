import {DatabaseSync} from 'node:sqlite';
import {fileURLToPath} from 'node:url';
import {existsSync} from 'node:fs';

import {CatalogError,parseFilters} from './filters.mjs';
export {CatalogError,parseFilters} from './filters.mjs';

export class PreparedCatalog {
  constructor(path=process.env.CATALOG_PATH||fileURLToPath(new URL('../data/catalog.sqlite',import.meta.url))){
    if(!existsSync(path))throw new CatalogError('The checked catalog has not been prepared yet.',503);
    this.db=new DatabaseSync(path,{readOnly:true});
    this.version=this.db.prepare('SELECT value FROM metadata WHERE key=?').get('version')?.value;
    this.builtAt=this.db.prepare('SELECT value FROM metadata WHERE key=?').get('built_at')?.value;
  }
  close(){this.db.close();}
  query(params){
    const f=parseFilters(params),requestedVersion=params.get('version');
    if(requestedVersion&&requestedVersion!==this.version)throw new CatalogError('The checked catalog changed. Restart pagination without clearing saved or seen books.',409);
    const clauses=['original_year>=?','original_year<=?'],values=[f.low,f.high];
    if(f.category!=='both'){clauses.push('category=?');values.push(f.category);}
    if(f.format==='standalone')clauses.push("(format='standalone' OR (format='unknown' AND assessed_self_contained=1))");
    else if(f.format==='series'){clauses.push('format=?');values.push(f.format);}
    const where=clauses.join(' AND ');
    const total=Number(this.db.prepare(`SELECT COUNT(*) AS count FROM books WHERE ${where}`).get(...values).count);
    const rows=this.db.prepare(`SELECT record_json FROM books WHERE ${where} ORDER BY CASE WHEN series_position>1 THEN 1 ELSE 0 END, ordinal LIMIT ? OFFSET ?`).all(...values,f.limit,f.offset);
    const books=rows.map(row=>JSON.parse(row.record_json));
    return {
      version:this.version,builtAt:this.builtAt,books,totalPrepared:total,
      nextCursor:f.offset+books.length<total?String(f.offset+books.length):null,
      hasMore:f.offset+books.length<total,filters:{category:f.category,format:f.format,decade:f.decade,era:f.era},
      state:f.low>f.high?'incompatible_dates':books.length?'ready':'no_prepared_matches',
      replenishment:{configured:false,state:'awaiting_production_ingestion_setup'},
      verification:'Evidence-screened candidates; not a full-book content guarantee.'
    };
  }
  coverage(){
    return {version:this.version,builtAt:this.builtAt,totalPrepared:Number(this.db.prepare('SELECT COUNT(*) AS count FROM books').get().count),
      categories:this.db.prepare('SELECT category,COUNT(*) AS count FROM books GROUP BY category').all(),
      formats:this.db.prepare('SELECT format,COUNT(*) AS count FROM books GROUP BY format').all(),
      formatCoverage:this.db.prepare("SELECT SUM(CASE WHEN format='standalone' THEN 1 ELSE 0 END) AS confirmedStandalone, SUM(CASE WHEN format='unknown' AND assessed_self_contained=1 THEN 1 ELSE 0 END) AS assessedSelfContained, SUM(CASE WHEN format='series' THEN 1 ELSE 0 END) AS confirmedSeries, SUM(CASE WHEN format='unknown' AND assessed_self_contained=0 THEN 1 ELSE 0 END) AS unconfirmed FROM books").get(),
      decades:this.db.prepare('SELECT (original_year/10)*10 AS decade,COUNT(*) AS count FROM books GROUP BY decade ORDER BY decade').all(),
      replenishmentConfigured:false};
  }
}
