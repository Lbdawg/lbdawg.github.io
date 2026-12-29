import {PreparedCatalog} from '../server/catalog.mjs';
import {createCatalogServer} from '../server/index.mjs';
let router;
export default function handler(request,response){
 if(!router){try{router=createCatalogServer({catalog:new PreparedCatalog(),allowedOrigins:(process.env.ALLOWED_ORIGINS||'https://lbdawg.github.io').split(',')});}catch{response.statusCode=503;response.setHeader('Content-Type','application/json');response.end(JSON.stringify({error:'Prepared catalog is not configured.'}));return;}}
 router.emit('request',request,response);
}
