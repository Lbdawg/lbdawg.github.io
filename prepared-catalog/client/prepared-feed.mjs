/* Prepared, source-reviewed book delivery. No catalog search or behavioral scoring here. */
export function bookIdentityKeys(book){
  const plain=value=>String(value||'').normalize('NFKD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/[^a-z0-9]+/g,' ').trim();
  const keys=[book.title,...(Array.isArray(book.aliases)?book.aliases:[])].map(title=>plain(title)+'|'+plain(book.author));
  if(typeof book.catalog_work_id==='string'&&/^openlibrary:OL\d+W$/.test(book.catalog_work_id))keys.push('work|'+book.catalog_work_id);
  return keys;
}
const pending=state=>state==='queued'||state==='running';
const count=value=>Number.isFinite(Number(value))?Math.max(0,Math.floor(Number(value))):0;
function supplyDTO(value){
  const dto=value&&typeof value==='object'?value:{};
  let state=String(dto.state||'idle').toLowerCase().replace(/[ -]/g,'_');
  const aliases={pending:'queued',preparing:'running',processing:'running',in_progress:'running',completed:'ready_added',complete:'ready_added',ready:'ready_added',succeeded:'ready_added',success:'ready_added',held:'held_no_ready',no_ready:'held_no_ready',no_matches:'held_no_ready',unavailable:'source_unavailable',quota:'quota_exhausted',rate_limited:'quota_exhausted',timeout:'timed_out',error:'failed',not_configured:'disabled',unconfigured:'disabled',not_enabled:'disabled',not_needed:'idle',sufficient_stock:'idle',inventory_sufficient:'idle',available:'idle'};
  state=aliases[state]||state;
  const readyAdded=count(dto.readyAdded),heldCount=count(dto.heldCount);
  if(state==='ready_added'&&!readyAdded)state='held_no_ready';
  if(!['idle','queued','running','ready_added','held_no_ready','source_unavailable','quota_exhausted','timed_out','failed','disabled'].includes(state))state='failed';
  return {configured:dto.configured===true&&state!=='disabled',state,readyAdded:state==='ready_added'?readyAdded:0,heldCount,...(typeof dto.jobId==='string'&&dto.jobId?{jobId:dto.jobId}:{}),...(Number.isFinite(Number(dto.retryAfterMs))?{retryAfterMs:Math.max(0,Number(dto.retryAfterMs))}:{})};
}
export class PreparedFeed {
  constructor({endpoint,seen=()=>false,onState=()=>{},fetcher=(...args)=>globalThis.fetch(...args),snapshot=null,timeoutMs=6000,pollBudgetMs=45000,pollIntervalMs=1000}){
    if(typeof endpoint!=='string'||!endpoint)throw new Error('Prepared catalog endpoint is required.');
    this.endpoint=endpoint;this.isSeen=seen;this.onState=onState;this.fetcher=fetcher;this.snapshot=snapshot;
    this.timeoutMs=Math.max(1,Math.min(6000,timeoutMs));this.pollBudgetMs=Math.max(1,Math.min(45000,pollBudgetMs));this.pollIntervalMs=Math.max(1,pollIntervalMs);
    this.generation=0;this.queue=[];this.delivered=new Set();this.deliveredKeys=new Set();this.cursor='0';this.version=null;
    this.hasMore=true;this.busy=false;this.filters={category:'both',format:'all',decade:'all',era:'all'};
    this.controller=null;this.supplyController=null;this.supplyTask=null;this.disposed=false;this.error=null;
    this.replenishmentConfigured=false;this.replenishment=supplyDTO(null);this.supplyAttempts=new Set();this.finishedJobs=new Set();this.versionRestarts=0;this.supplyRetryAt=0;
  }
  get supplyPending(){return this.replenishmentConfigured&&pending(this.replenishment.state);}
  emit(state,extra={}){if(!this.disposed)this.onState({state,ready:this.queue.length,replenishmentConfigured:this.replenishmentConfigured,replenishment:{...this.replenishment},supplyPending:this.supplyPending,...extra});}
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
    const queuedKeys=new Set(this.queue.flatMap(bookIdentityKeys));
    for(const book of books){
      if(!this.valid(book)||!this.matches(book)||this.isSeen(book)||this.delivered.has(book.id)||this.queue.some(x=>x.id===book.id))continue;
      const keys=bookIdentityKeys(book);if(keys.some(k=>this.deliveredKeys.has(k)||queuedKeys.has(k)))continue;
      this.queue.push(book);keys.forEach(k=>queuedKeys.add(k));
    }
  }
  dispose(){
    this.generation++;this.disposed=true;this.controller?.abort();this.supplyController?.abort();
    this.controller=null;this.supplyController=null;this.supplyTask=null;this.busy=false;
    if(pending(this.replenishment.state))this.replenishment={...this.replenishment,state:'idle'};
  }
  async reset(filters={}){
    this.dispose();this.disposed=false;
    for(const name of ['category','format','decade','era'])if(filters[name]!==undefined)this.filters[name]=filters[name];
    this.queue=[];this.cursor='0';this.version=null;this.hasMore=true;this.error=null;this.versionRestarts=0;
    this.replenishmentConfigured=false;this.replenishment=supplyDTO(null);this.supplyAttempts.clear();this.finishedJobs.clear();
    if(this.snapshot?.books)this.admit(this.snapshot.books);
    this.emit(this.queue.length?'ready':'loading');
    return this.prefetch();
  }
  next(){
    if(this.disposed)return null;
    this.queue=this.queue.filter(b=>!this.isSeen(b));
    const book=this.queue.shift()||null;if(book){this.delivered.add(book.id);bookIdentityKeys(book).forEach(k=>this.deliveredKeys.add(k));}
    if(!book&&!this.hasMore)this.emit(this.supplyPending?'preparing_supply':'end_of_prepared_catalog');
    if(this.queue.length<12)void this.prefetch();
    return book;
  }
  // Explicit fresh demand only. Never reset filters, delivered identities or local history.
  async requestMore(){
    if(this.disposed)return false;
    if(this.busy||this.supplyTask){await this.supplyTask;return false;}
    if(this.hasMore){await this.prefetch();return true;}
    return this.retrySupply();
  }
  async retrySupply(){
    if(this.disposed||this.busy||this.supplyTask||!this.replenishmentConfigured||Date.now()<this.supplyRetryAt)return false;
    const task=this.ensureSupply({freshDemand:true});
    if(!task)return false;
    await task;return true;
  }
  async request(url,controller,options={},deadlineMs=this.timeoutMs){
    if(controller.signal.aborted)throw new Error('Request cancelled');
    let timer,stop;
    const guard=new Promise((resolve,reject)=>{
      stop=()=>reject(new Error('Request cancelled'));
      controller.signal.addEventListener('abort',stop,{once:true});
      timer=setTimeout(()=>{reject(new Error('Prepared source timed out'));controller.abort();},Math.max(1,Math.min(this.timeoutMs,deadlineMs)));
    });
    const work=Promise.resolve().then(()=>this.fetcher(url,{...options,signal:controller.signal,credentials:'omit',referrerPolicy:'no-referrer'})).then(async response=>({response,data:[404,405,429,501].includes(response.status)?{}:await response.json()}));
    try{return await Promise.race([work,guard]);}
    finally{clearTimeout(timer);controller.signal.removeEventListener('abort',stop);}
  }
  sibling(name){return this.endpoint.split(/[?#]/)[0].replace(/\/[^/]*$/,'/'+name);}
  acceptSupply(value){
    const dto=supplyDTO(value);
    if(dto.configured&&pending(dto.state)&&this.finishedJobs.has(dto.jobId))return;
    this.replenishment=dto;this.replenishmentConfigured=dto.configured;
    // A terminal result for this cursor must not silently start another job.
    if(this.replenishmentConfigured&&!pending(dto.state)&&dto.state!=='idle'&&dto.state!=='ready_added'){
      this.supplyAttempts.add(this.cursor);
      // No timer starts new work. This timestamp only gates a future user request.
      this.supplyRetryAt=Math.max(this.supplyRetryAt,Date.now()+Math.max(1,dto.retryAfterMs??this.pollIntervalMs));
    }
  }
  async prefetch({append=false}={}){
    if(this.disposed||this.busy)return;
    if(!this.hasMore){this.ensureSupply();return;}
    if(this.queue.length>=24&&!append)return;
    const generation=this.generation;this.busy=true;const controller=new AbortController();this.controller=controller;
    let pages=0;
    try{
      while(this.hasMore&&(this.queue.length<24||(append&&pages===0))&&pages<6){
        const params=new URLSearchParams({...this.filters,limit:'24',cursor:this.cursor});if(this.version)params.set('version',this.version);
        const {response,data}=await this.request(this.endpoint+(this.endpoint.includes('?')?'&':'?')+params,controller);
        if(generation!==this.generation)return;
        if(response.status===409&&this.versionRestarts++===0){this.cursor='0';this.version=null;continue;}
        if(!response.ok||!Array.isArray(data.books))throw new Error(data.error||'Prepared catalog unavailable.');
        if(data.hasMore&&(!data.nextCursor||data.nextCursor===this.cursor))throw new Error('Prepared catalog returned a non-advancing cursor.');
        this.version=data.version;this.admit(data.books);this.hasMore=data.hasMore===true;
        // End cursors remain usable when reviewed records are appended to the same version.
        this.cursor=/^\d+$/.test(String(data.resumeCursor??''))?String(data.resumeCursor):data.nextCursor||this.cursor;
        pages++;this.acceptSupply(data.replenishment);this.error=null;
        this.emit(this.queue.length?'ready':this.hasMore?'checking_next_page':'no_prepared_matches',{totalPrepared:data.totalPrepared});
      }
      if(!this.queue.length&&this.hasMore)this.emit('no_unseen_matches_in_checked_pages');
    }catch(error){if(generation===this.generation){this.error=error.message;this.emit(this.queue.length?'ready_with_source_error':'source_unavailable',{error:this.error});}}
    finally{if(generation===this.generation){this.busy=false;this.controller=null;this.ensureSupply();this.emit(this.error?(this.queue.length?'ready_with_source_error':'source_unavailable'):this.queue.length?'ready':this.supplyPending?'preparing_supply':'no_prepared_matches');}}
  }
  ensureSupply({freshDemand=false}={}){
    if(this.disposed||this.busy||this.supplyTask||!this.replenishmentConfigured)return;
    const job=pending(this.replenishment.state)?this.replenishment.jobId:null;
    // A pending DTO without an id cannot be polled; don't leave the UI finding forever.
    if(!job&&pending(this.replenishment.state)){this.acceptSupply({...this.replenishment,state:'failed'});this.emit('failed');return;}
    if(!job&&(this.hasMore||this.queue.length>=12||Date.now()<this.supplyRetryAt||(!freshDemand&&this.supplyAttempts.has(this.cursor))))return;
    this.supplyAttempts.add(this.cursor);
    const generation=this.generation,controller=new AbortController();this.supplyController=controller;
    this.replenishment={...this.replenishment,state:job?this.replenishment.state:'queued',readyAdded:0,heldCount:0};this.emit('preparing_supply');
    this.supplyTask=this.runSupply(job,generation,controller).finally(()=>{if(generation===this.generation){this.supplyTask=null;this.supplyController=null;this.emit(this.queue.length?'ready':this.replenishment.state);if(this.supplyPending)this.ensureSupply();}});
    return this.supplyTask;
  }
  async wait(ms,signal){
    if(signal.aborted)throw new Error('Request cancelled');
    await new Promise((resolve,reject)=>{const stop=()=>{clearTimeout(timer);reject(new Error('Request cancelled'));};const timer=setTimeout(()=>{signal.removeEventListener('abort',stop);resolve();},ms);signal.addEventListener('abort',stop,{once:true});});
  }
  supplyHTTPError(response){
    const error=new Error(response.status===429?'quota_exhausted':'source_unavailable');
    const value=response.headers?.get?.('Retry-After');
    if(value!==null&&value!==undefined){
      const ms=/^\d+(?:\.\d+)?$/.test(value)?Number(value)*1000:Date.parse(value)-Date.now();
      if(Number.isFinite(ms))error.retryAfterMs=Math.max(0,ms);
    }
    return error;
  }
  async runSupply(job,generation,controller){
    const deadline=Date.now()+this.pollBudgetMs;
    try{
      let dto;
      if(job)dto=this.replenishment;
      else{
        const result=await this.request(this.sibling('replenish'),controller,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(this.filters)},deadline-Date.now());
        if(generation!==this.generation)return;
        if([404,405,501].includes(result.response.status)){this.acceptSupply({configured:false,state:'disabled'});return;}
        if(!result.response.ok)throw this.supplyHTTPError(result.response);
        dto=supplyDTO(result.data.replenishment||result.data);
        // A global lease can briefly return the success we already consumed.
        // Honor its cooldown, then request new work instead of freezing this cursor.
        while(dto.state==='ready_added'&&dto.jobId&&this.finishedJobs.has(dto.jobId)){
          const remaining=deadline-Date.now();if(remaining<=0)throw new Error('timed_out');
          await this.wait(Math.min(Math.max(1,dto.retryAfterMs??this.pollIntervalMs),remaining),controller.signal);
          if(generation!==this.generation)return;
          if(Date.now()>=deadline)throw new Error('timed_out');
          const retried=await this.request(this.sibling('replenish'),controller,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(this.filters)},deadline-Date.now());
          if(generation!==this.generation)return;
          if(!retried.response.ok)throw this.supplyHTTPError(retried.response);
          dto=supplyDTO(retried.data.replenishment||retried.data);
        }
        this.acceptSupply(dto);this.emit(dto.state);
      }
      while(pending(dto.state)&&dto.configured){
        if(!dto.jobId)throw new Error('failed');
        const remaining=deadline-Date.now();if(remaining<=0)throw new Error('timed_out');
        await this.wait(Math.min(Math.max(1,dto.retryAfterMs??this.pollIntervalMs),remaining),controller.signal);
        if(generation!==this.generation)return;
        if(Date.now()>=deadline)throw new Error('timed_out');
        const result=await this.request(this.sibling('supply')+'?'+new URLSearchParams({jobId:dto.jobId}),controller,{},deadline-Date.now());
        if(generation!==this.generation)return;
        if([404,405,501].includes(result.response.status)){this.acceptSupply({configured:false,state:'disabled'});return;}
        if(!result.response.ok)throw this.supplyHTTPError(result.response);
        dto=supplyDTO(result.data.replenishment||result.data);this.acceptSupply(dto);this.emit(dto.state);
      }
      if(generation!==this.generation)return;
      if(dto.state==='idle')throw new Error('failed');
      if(dto.jobId||job)this.finishedJobs.add(dto.jobId||job);
      if(dto.configured&&dto.state==='ready_added'&&dto.readyAdded>0){
        this.hasMore=true;await this.prefetch({append:true});
        if(generation===this.generation&&this.replenishmentConfigured&&this.replenishment.state==='idle')this.replenishment=dto;
      }
    }catch(error){
      if(generation!==this.generation)return;
      if(this.replenishment.jobId||job)this.finishedJobs.add(this.replenishment.jobId||job);
      const state=/timed out|timed_out/i.test(error.message)?'timed_out':['quota_exhausted','failed'].includes(error.message)?error.message:'source_unavailable';
      this.acceptSupply({...this.replenishment,state,readyAdded:0,...(error.retryAfterMs!==undefined?{retryAfterMs:error.retryAfterMs}:{})});this.emit(state);
    }
  }
}
