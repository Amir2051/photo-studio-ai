import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createBridgeGateway} from './minu-yt-gateway.mjs';
import {createLocalDirector} from './bridge/local_director.mjs';
const A={tenant_id:'tenant-a',owner_id:'owner-a'},B={tenant_id:'tenant-a',owner_id:'owner-b'};
async function fixture(t){
 let now=Date.now(),fwd=[];
 const fetchImpl=async (url,opts)=>{
  const u=new URL(url),body=opts.body?JSON.parse(opts.body):null;
  fwd.push({path:u.pathname,body,headers:opts.headers});
  if(u.pathname==='/tools/list_owner_assets')return new Response(JSON.stringify({assets:body.principal.owner_id==='owner-a'?[{asset_id:'clip-a',kind:'video',duration_s:6,label:'clip-a'}]:[],truncated:false}),{status:200});
  if(u.pathname==='/tools/get_job_status')return new Response(JSON.stringify(body.principal.owner_id==='owner-a'?{job_id:body.job_id,status:'succeeded',result:{owner:A,media_name:'fixture.mp4'}}:{error:'denied'}),{status:body.principal.owner_id==='owner-a'?200:403});
  if(u.pathname.startsWith('/media/')||u.pathname.startsWith('/assets/')){
   const owner=opts.headers['x-owner-id'];return new Response(owner==='owner-a'?new Uint8Array([1,2,3,4]):'missing',{status:owner==='owner-a'?206:404,headers:{'content-type':'video/mp4','content-range':'bytes 0-3/10','accept-ranges':'bytes','content-length':'4'}});
  }
  throw new Error('Unexpected fixture route');
 };
 const gw=createBridgeGateway({config:{pluginApiKey:'test-only-key',upstreamUrl:'http://fixture',publicOrigin:'https://studio.example'},verifyToken:async token=>token==='token-A'?A:token==='token-B'?B:null,fetchImpl,now:()=>now});
 await new Promise(r=>gw.listen(0,'127.0.0.1',r));t.after(()=>new Promise(r=>gw.close(r)));
 const base=`http://127.0.0.1:${gw.address().port}`;
 const request=async (p,{token,body,headers={}}={})=>fetch(base+p,{method:body?'POST':'GET',headers:{...(token?{authorization:`Bearer ${token}`}:{}),...(body?{'content-type':'application/json'}:{}),...headers},body:body?JSON.stringify(body):undefined});
 return {request,fwd,advance:ms=>now+=ms};
}
test('verified session enumerates only server-derived owner assets',async t=>{
 const f=await fixture(t);
 assert.equal((await f.request('/api/bridge/session')).status,401);
 const r=await f.request('/api/bridge/session',{token:'token-A'}),s=await r.json();
 assert.deepEqual(s.owner,A);assert.equal(s.authorized_assets.length,1);assert.equal(s.private_upload_enabled,false);assert.equal(s.director_available,false);
 const b=await (await f.request('/api/bridge/session',{token:'token-B'})).json();assert.deepEqual(b.owner,B);assert.deepEqual(b.authorized_assets,[]);
});
test('native video ticket minted only for owned successful render; bounded to exact filename and TTL',async t=>{
 const f=await fixture(t),body={job_id:'job-1'};
 assert.equal((await f.request('/api/bridge/media-ticket',{body})).status,401);
 assert.equal((await f.request('/api/bridge/media-ticket',{token:'token-B',body})).status,403);
 const response=await f.request('/api/bridge/media-ticket',{token:'token-A',body});
 assert.equal(response.status,200);const ticket=(await response.json()).media_url;
 assert.ok(ticket.startsWith('/api/bridge/media/fixture.mp4?ticket='));
 assert.equal((await f.request('/api/bridge/media/fixture.mp4')).status,401);
 const r=await f.request(ticket,{headers:{range:'bytes=0-3'}});assert.equal(r.status,206);assert.deepEqual([...new Uint8Array(await r.arrayBuffer())],[1,2,3,4]);
 assert.equal(f.fwd.at(-1).headers['x-owner-id'],'owner-a');
 assert.equal((await f.request(ticket.replace('fixture.mp4','other.mp4'))).status,401);
 f.advance(15*60*1000+1);assert.equal((await f.request(ticket)).status,401);
});
test('source assets are bearer-protected and cannot use output preview ticket',async t=>{
 const f=await fixture(t);
 assert.equal((await f.request('/api/bridge/asset/clip-a')).status,401);
 assert.equal((await f.request('/api/bridge/asset/clip-a',{token:'token-A'})).status,206);
 assert.equal((await f.request('/api/bridge/asset/clip-a',{token:'token-B'})).status,404);
});
test('local director validates authorized bounded JSON; no paid network calls',async ()=>{
 const A=[{asset_id:'clip-a',kind:'video',duration_s:4}];
 let answer='{"shots":[{"asset_id":"clip-a","seconds":3,"caption":"Fictional","transition":"none"}]}',called=0;
 const service=createLocalDirector({url:'http://127.0.0.1:8087/v1/chat/completions',key:'fictional-test-key-123456',model:'test-model',fetchImpl:async(u,b)=>{called++;return new Response(JSON.stringify({choices:[{message:{content:answer}}]}));}});
 assert.equal((await service.propose('Fictional video',A))[0].asset_id,'clip-a');
 answer='{"shots":[{"asset_id":"not-owned","seconds":3}]}';await assert.rejects(service.propose('x',A));
 answer='{"shots":[{"asset_id":"clip-a","seconds":5}]}';await assert.rejects(service.propose('x',A));
 answer='```json{"shots":[{"asset_id":"clip-a","seconds":1}]}```';await assert.rejects(service.propose('x',A));
 assert.equal(called,4);
 assert.throws(()=>createLocalDirector({url:'https://public-provider.example/v1/chat/completions',key:'fixture-key-123456789',model:'m'}));
});
