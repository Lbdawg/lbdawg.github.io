import {createServer} from 'node:http';
import {PreparedCatalog,CatalogError} from './catalog.mjs';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
const publicRoot=fileURLToPath(new URL('../public/',import.meta.url));
const staticFiles=new Map([['/','index.html'],['/index.html','index.html'],['/app.js','app.js'],['/config.js','config.js'],['/prepared-feed.mjs','prepared-feed.mjs'],['/catalog-snapshot.json','catalog-snapshot.json']]);

export function createCatalogServer({catalog,allowedOrigins=['https://lbdawg.github.io']}={}){
  return createServer((request,response)=>{
    const origin=request.headers.origin;
    response.setHeader('Content-Type','application/json; charset=utf-8');
    response.setHeader('X-Content-Type-Options','nosniff');
    response.setHeader('Referrer-Policy','no-referrer');
    response.setHeader('Vary','Origin');
    if(origin&&allowedOrigins.includes(origin))response.setHeader('Access-Control-Allow-Origin',origin);
    if(request.method==='OPTIONS'){
      if(origin&&!allowedOrigins.includes(origin)){response.statusCode=403;response.end(JSON.stringify({error:'Origin not allowed.'}));return;}
      response.setHeader('Access-Control-Allow-Methods','GET, OPTIONS');response.statusCode=204;response.end();return;
    }
    if(request.method!=='GET'){response.statusCode=405;response.end(JSON.stringify({error:'Read-only prepared catalog endpoint.'}));return;}
    try{
      const url=new URL(request.url,'http://catalog.local');
      if(staticFiles.has(url.pathname)){
        const file=staticFiles.get(url.pathname);let data;
        try{data=readFileSync(publicRoot+file);}catch{throw new CatalogError('Prepared interface has not been built.',503);}
        response.setHeader('Content-Type',file.endsWith('.json')?'application/json; charset=utf-8':file.endsWith('.js')||file.endsWith('.mjs')?'text/javascript; charset=utf-8':'text/html; charset=utf-8');
        response.setHeader('Cache-Control','no-cache');response.statusCode=200;response.end(data);return;
      }
      if(!catalog)throw new CatalogError('Checked catalog not configured.',503);
      let body;
      if(url.pathname==='/api/feed')body=catalog.query(url.searchParams);
      else if(url.pathname==='/api/coverage'||url.pathname==='/api/health')body={ok:true,...catalog.coverage()};
      else throw new CatalogError('Not found.',404);
      response.setHeader('Cache-Control','public, max-age=30, stale-while-revalidate=30');
      response.statusCode=200;response.end(JSON.stringify(body));
    }catch(error){
      response.statusCode=error instanceof CatalogError?error.status:500;
      response.setHeader('Cache-Control','no-store');
      response.end(JSON.stringify({error:error instanceof CatalogError?error.message:'Catalog query failed.'}));
    }
  });
}

if(import.meta.url===new URL(process.argv[1]||'', 'file:').href){
  let catalog;try{catalog=new PreparedCatalog();}catch(error){console.error(error.message);}
  const server=createCatalogServer({catalog,allowedOrigins:(process.env.ALLOWED_ORIGINS||'https://lbdawg.github.io').split(',')});
  const port=Number(process.env.PORT||8080);
  server.listen(port,'0.0.0.0',()=>console.log(`Prepared catalog API listening on ${port}`));
}
