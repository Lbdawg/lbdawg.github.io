/* Prepared, source-reviewed book delivery. No catalog search or behavioral scoring here. */
export function bookIdentityKeys(book){
  const plain=value=>String(value||'').normalize('NFKD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/[^a-z0-9]+/g,' ').trim();
  return [book.title,...(Array.isArray(book.aliases)?book.aliases:[])].map(title=>plain(title)+'|'+plain(book.author));
}

export class PreparedFeed {
  constructor({endpoint,seen=()=>false,onState=()=>{},fetcher=(...args)=>globalThis.fetch(...args),snapshot=null,timeoutMs=6000}){
    if(typeof endpoint!=='string'||!endpoint)throw new Error('Prepared catalog endpoint is required.');
    this.endpoint=endpoint;this.isSeen=seen;this.onState=onState;this.fetcher=fetcher;this.snapshot=snapshot;this.timeoutMs=timeoutMs;
    this.generation=0;this.queue=[];this.delivered=new Set();this.cursor='0';this.version=null;
    this.hasMore=true;this.busy=false;this.filters={category:'both',format:'all',decade:'all',era:'all'};
    this.controller=null;this.error=null;this.replenishmentConfigured=false;
  }
  valid(book){return book&&typeof book.id==='string'&&typeof book.title==='string'&&typeof book.author==='string'&&typeof book.summary==='string'&&typeof book.hook==='string'&&Array.isArray(book.source_urls)&&book.source_urls.length>0&&book.confidence==='supported';}
  matches(book){
    const f=this.filters,year=book.original_year;
    if(f.category!=='both'&&book.category!==f.category)return false;
    if(f.format==='series'&&book.format!=='series')return false;
    if(f.format==='standalone'&&book.format!=='standalone'&&book.format_assessment?.status!=='self_contained')return false;
    if(f.decade!=='all'&&(year<Number(f.decade)||year>Number(f.decade)+9))return false;
    const ranges={classic:[1,1899],early:[1900,1945],modern:[1946,1999],contemporary:[2000,new Date().getFullYear()]};
    if(ranges[f.era]&&(year<ranges[f.era][0]||year>ranges[f.era][1]))return false;
    return true;
  }
  admit(books){
    for(const book of books){
      if(!this.valid(book)||!this.matches(book)||this.isSeen(book)||this.delivered.has(book.id)||this.queue.some(x=>x.id===book.id))continue;
      this.queue.push(book);
    }
  }
  async reset(filters){
    this.generation++;this.controller?.abort();this.filters={...this.filters,...filters};this.queue=[];
    this.cursor='0';this.version=null;this.hasMore=true;this.busy=false;this.error=null;
    if(this.snapshot?.books)this.admit(this.snapshot.books);
    this.onState({state:this.queue.length?'ready':'loading',ready:this.queue.length});
    return this.prefetch();
  }
  next(){
    this.queue=this.queue.filter(b=>!this.isSeen(b));
    const book=this.queue.shift()||null;if(book)this.delivered.add(book.id);
    if(!book&&!this.hasMore)this.onState({state:'end_of_prepared_catalog',ready:0,replenishmentConfigured:this.replenishmentConfigured});
    if(this.queue.length<12)this.prefetch();
    return book;
  }
  async request(url,controller){
    let timer,stop;
    const guard=new Promise((resolve,reject)=>{
      stop=()=>reject(new Error('Request cancelled'));
      controller.signal.addEventListener('abort',stop,{once:true});
      timer=setTimeout(()=>{reject(new Error('Prepared catalog timed out'));controller.abort();},this.timeoutMs);
    });
    const work=Promise.resolve().then(()=>this.fetcher(url,{signal:controller.signal,credentials:'omit',referrerPolicy:'no-referrer'})).then(async response=>({response,data:await response.json()}));
    try{return await Promise.race([work,guard]);}
    finally{clearTimeout(timer);controller.signal.removeEventListener('abort',stop);}
  }
  async prefetch(){
    if(this.busy||!this.hasMore||this.queue.length>=24)return;
    const generation=this.generation;this.busy=true;const controller=new AbortController();this.controller=controller;
    let changedVersions=0,pages=0;
    try{
      while(this.hasMore&&this.queue.length<24&&pages<6){
        const params=new URLSearchParams({...this.filters,limit:'24',cursor:this.cursor});if(this.version)params.set('version',this.version);
        const {response,data}=await this.request(this.endpoint+'?'+params,controller);
        if(generation!==this.generation)return;
        if(response.status===409&&changedVersions++===0){this.cursor='0';this.version=null;continue;}
        if(!response.ok||!Array.isArray(data.books))throw new Error(data.error||'Prepared catalog unavailable.');
        if(data.hasMore&&(!data.nextCursor||data.nextCursor===this.cursor))throw new Error('Prepared catalog returned a non-advancing cursor.');
        this.version=data.version;this.admit(data.books);this.hasMore=data.hasMore===true;this.cursor=data.nextCursor||'0';pages++;
        this.replenishmentConfigured=data.replenishment?.configured===true;
        this.error=null;
        this.onState({state:this.queue.length?'ready':this.hasMore?'checking_next_page':'no_prepared_matches',ready:this.queue.length,totalPrepared:data.totalPrepared,replenishmentConfigured:this.replenishmentConfigured});
      }
      if(!this.queue.length&&this.hasMore)this.onState({state:'no_unseen_matches_in_checked_pages',ready:0,replenishmentConfigured:this.replenishmentConfigured});
    }catch(error){if(generation===this.generation){this.error=error.message;this.onState({state:this.queue.length?'ready_with_source_error':'source_unavailable',ready:this.queue.length,error:this.error});}}
    finally{if(generation===this.generation)this.busy=false;}
  }
}
