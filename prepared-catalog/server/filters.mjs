export class CatalogError extends Error {
  constructor(message,status=400){super(message);this.status=status;}
}

export function parseFilters(params){
  const category=params.get('category')||'both';
  const format=params.get('format')||'all';
  const decade=params.get('decade')||'all';
  const era=params.get('era')||'all';
  const limit=Number(params.get('limit')||12),offset=Number(params.get('cursor')||0);
  if(!['both','fiction','nonfiction'].includes(category))throw new CatalogError('Unsupported category.');
  if(!['all','standalone','series'].includes(format))throw new CatalogError('Unsupported book format.');
  if(!['all','classic','early','modern','contemporary'].includes(era))throw new CatalogError('Unsupported publication era.');
  const year=new Date().getFullYear(),latest=Math.floor(year/10)*10;
  if(decade!=='all'&&(!/^\d{4}$/.test(decade)||Number(decade)<1400||Number(decade)>latest||Number(decade)%10!==0))throw new CatalogError('Unsupported publication decade.');
  if(!Number.isInteger(limit)||limit<1||limit>24)throw new CatalogError('Page size must be 1–24.');
  if(!Number.isInteger(offset)||offset<0||offset>1000000)throw new CatalogError('Invalid catalog cursor.');
  let low=1,high=year;
  if(decade!=='all'){low=Number(decade);high=Math.min(high,low+9);}
  const eras={classic:[1,1899],early:[1900,1945],modern:[1946,1999],contemporary:[2000,year]};
  if(eras[era]){low=Math.max(low,eras[era][0]);high=Math.min(high,eras[era][1]);}
  return {category,format,decade,era,limit,offset,low,high};
}

