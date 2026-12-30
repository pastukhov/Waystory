// Fixed, sponsored routes. Never strip :free, follow redirects or retry a paid ID.
const routes = {
  tregMaps: 'https://treg.to/call/treg.google.serp.maps:free',
  treg: 'https://treg.to/call/treg.web.search:free',
  tregGoogle: 'https://treg.to/call/treg.google.serp.organic:free',
  tregBing: 'https://treg.to/call/treg.bing.serp.organic:free'
};

function coordinates(row) {
  const point = row.gps_coordinates ?? row.coordinates ?? row;
  const lat = point.latitude ?? point.lat;
  const lon = point.longitude ?? point.lon ?? point.lng;
  if (Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat)<=90 && Math.abs(lon)<=180) {
    return {lat,lon};
  }
}

function normalize(row, maps) {
  const point = maps && coordinates(row);
  const title = row.title || row.name;
  const url = maps ? row.website || row.link || row.url ||
    (point && 'https://www.google.com/maps/search/?api=1&query='+point.lat+','+point.lon)
    : row.url || row.link;
  if (typeof url!=='string' || typeof title!=='string') return [];
  const snippet = maps ? [row.type,row.category,row.address].filter(v=>typeof v==='string').join(' ')
    : row.snippet || row.description || row.content || row.text;
  return [{url,title,snippet:typeof snippet==='string'?snippet:'',point}];
}

export function tregAdapters({env,fetchFn,readJson}) {
  const token = env.TREG_TOKEN?.trim();
  return Object.fromEntries(Object.entries(routes).map(([engine,url])=>{
    const maps = engine==='tregMaps';
    return [engine,{
      configured:!!token,
      usagePolicyId:'treg-discovery-only',
      async search(query,{signal,limit}) {
        const body = engine==='treg' ? {q:query,limit} : {q:query};
        const response = await fetchFn(url,{
          method:'POST',redirect:'error',signal,
          headers:{'X-Treg-Token':token,'X-Treg-Route-Max-Cost':'0','Content-Type':'application/json'},
          body:JSON.stringify(body)
        });
        const cost = response.headers.get('X-Treg-Cost-Micro');
        if (cost!==null && cost!=='0') {
          await response.body?.cancel().catch(()=>{});
          throw Object.assign(Error('Unexpected Treg charge'),{httpStatus:402});
        }
        const {output:data} = await readJson(response);
        const rows = maps ? data.places : data.results;
        if (!Array.isArray(rows)) throw Error('Invalid Treg response');
        return rows.slice(0,20).filter(Boolean).flatMap(row=>normalize(row,maps));
      }
    }];
  }));
}
