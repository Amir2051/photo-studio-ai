/** Real static editor browser integration, ephemeral signed JWT + fictional silent video.
 * No real account, provider secrets, or external network. */
import {createServer,request} from 'node:http';
import {spawn,execFileSync} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,statSync,rmSync} from 'node:fs';
import {join,resolve,extname} from 'node:path';
import {pathToFileURL} from 'node:url';
import assert from 'node:assert/strict';
import {generateKeyPair,exportJWK,SignJWT} from 'jose';
import {createBridgeGateway} from '../../minu-yt-gateway.mjs';
import {createLocalDirector} from '../local_director.mjs';
const repo=resolve(import.meta.dirname,'../../..');
const publicRoot=join(repo,'public');
const plugin=process.env.MINU_TEST_PLUGIN_ROOT;
const python=process.env.MINU_TEST_PYTHON;
const puppeteerPackage=process.env.MINU_TEST_PUPPETEER;
if(!plugin||!python||!puppeteerPackage)throw new Error('Test paths required');
const puppeteer=(await import(pathToFileURL(puppeteerPackage))).default;
const root=mkdtempSync(join(repo,'rc2-browser-fixture-'));
const receipts=join(repo,'rc2-browser-evidence');mkdirSync(receipts,{recursive:true,mode:0o700});
const key=randomBytes(48).toString('base64url');
const owner='owner-fixture-a',tenant='tenant-fixture',other='owner-fixture-b';
const servers=[];let endpoint,browser;const passes=[];let failure;
const check=(name,result=true)=>{assert.ok(result,name);passes.push(name);console.log('PASS',name)};
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const listen=async(s)=>{servers.push(s);await new Promise(r=>s.listen(0,'127.0.0.1',r));return s.address().port;};
const waitFor=async(fn,timeout=60000)=>{let last;for(const until=Date.now()+timeout;Date.now()<until;){try{const x=await fn();if(x)return x;}catch(e){last=e;}await sleep(250)}throw new Error('Timed out: '+(last?.message??'condition'));};
const mime={'.js':'text/javascript','.mjs':'text/javascript','.css':'text/css','.json':'application/json','.html':'text/html','.svg':'image/svg+xml','.png':'image/png','.woff2':'font/woff2','.wasm':'application/wasm','.ico':'image/x-icon','.mp4':'video/mp4'};
try{
 const media=join(root,'media',tenant,owner);mkdirSync(media,{recursive:true,mode:0o700});
 writeFileSync(join(root,'owners.json'),JSON.stringify({[tenant]:{[owner]:{'clip-a':'a.mp4'},[other]:{}}}),{mode:0o600});
 execFileSync('ffmpeg',['-y','-v','error','-f','lavfi','-i','testsrc2=s=320x240:r=30:d=12','-an','-threads','2','-c:v','libx264','-pix_fmt','yuv420p',join(media,'a.mp4')],{timeout:40000,stdio:'ignore'});
 const reserve=createServer();const port=await listen(reserve);await new Promise(r=>reserve.close(r));servers.pop();
 endpoint=spawn(python,[join(repo,'server/bridge/gateway/bridge_endpoint.py')],{env:{PATH:process.env.PATH,HOME:process.env.HOME,PYTHONUNBUFFERED:'1',MINU_BRIDGE_MODE:'test',MINU_BRIDGE_RUNTIME_ROOT:root,MINU_BRIDGE_PLUGIN_ROOT:plugin,MINU_BRIDGE_MANIFEST_FILE:join(root,'owners.json'),MINU_BRIDGE_BEARER_KEY:key,MINU_BRIDGE_PORT:String(port)},stdio:['ignore','pipe','pipe']});
 let endpointLog='';endpoint.stdout.on('data',d=>endpointLog+=d);endpoint.stderr.on('data',d=>endpointLog+=d);
 await waitFor(()=>endpointLog.includes('BRIDGE_ENDPOINT_LISTENING'),20000);
 const keys=await generateKeyPair('RS256'),pub=await exportJWK(keys.publicKey);pub.kid='fictional';pub.alg='RS256';
 const jwks=createServer((q,s)=>{s.writeHead(200,{'content-type':'application/json'});s.end(JSON.stringify({keys:[pub]}))});
 const jwtPort=await listen(jwks),issuer='http://127.0.0.1:'+jwtPort;
 const tokenFor=async(sub)=>new SignJWT({tenant_id:tenant}).setProtectedHeader({alg:'RS256',kid:'fictional'}).setIssuer(issuer).setAudience('fictional-minu').setSubject(sub).setIssuedAt().setExpirationTime('15m').sign(keys.privateKey);
 const tokenA=await tokenFor(owner),tokenB=await tokenFor(other);
 const director=createLocalDirector({url:'http://127.0.0.1:1/v1/chat/completions',key:'fixture-only-key-123456789',model:'fictional-director',fetchImpl:async()=>new Response(JSON.stringify({choices:[{message:{content:JSON.stringify({shots:[{asset_id:'clip-a',seconds:4,caption:'Fictional A'},{asset_id:'clip-a',seconds:4,caption:'Fictional B'},{asset_id:'clip-a',seconds:4,caption:'Fictional C'}]})}}]}))});
 const gateway=createBridgeGateway({config:{pluginApiKey:key,upstreamUrl:'http://127.0.0.1:'+port,authJwksUrl:issuer+'/jwks',authIssuer:issuer,authAudience:'fictional-minu',tenantClaim:'tenant_id',testMode:'1',maxRequestsPerMinute:120},directorService:director});
 const gwPort=await listen(gateway);
 const host=createServer((q,s)=>{
  const u=new URL(q.url,'http://localhost');
  if(u.pathname.startsWith('/api/bridge/')){
   const proxy=request({hostname:'127.0.0.1',port:gwPort,path:q.url,method:q.method,headers:q.headers},up=>{s.writeHead(up.statusCode,up.headers);up.pipe(s)});
   proxy.on('error',()=>{if(!s.headersSent)s.writeHead(502);s.end()});q.pipe(proxy);return;
  }
  if(u.pathname==='/owner-a'||u.pathname==='/owner-b'||u.pathname==='/anonymous'){
   const id=u.pathname==='/owner-a'?owner:other;
   const token=u.pathname==='/owner-a'?tokenA:u.pathname==='/owner-b'?tokenB:null;
   s.writeHead(200,{'content-type':'text/html','cache-control':'no-store'});
   s.end('<!doctype html><html><body style="margin:0"><script>window.addEventListener("message",e=>{if(e.origin!==location.origin||e.source!==document.querySelector("iframe").contentWindow||e.data?.type!=="studio-auth-token-request")return;e.source.postMessage({type:"studio-auth-token-response",requestId:e.data.requestId,token:'+JSON.stringify(token)+',user:'+JSON.stringify(token?{id,email:''}:null)+'},location.origin)})</script><iframe src="/video-studio/unified/" style="width:100vw;height:100vh;border:0"></iframe></body></html>');return;
  }
  if(u.pathname.endsWith('service-worker.js')){s.writeHead(200,{'content-type':'text/javascript'});s.end('self.addEventListener("install",()=>self.skipWaiting());self.addEventListener("activate",e=>e.waitUntil(self.registration.unregister()));');return}
  let f=resolve(publicRoot,'.'+u.pathname);
  if(!f.startsWith(publicRoot+'/')){s.writeHead(403);s.end();return}
  try{if(statSync(f).isDirectory())f=join(f,'index.html');const body=readFileSync(f);s.writeHead(200,{'content-type':mime[extname(f)]||'application/octet-stream','cache-control':'no-store','content-length':body.length});s.end(body)}catch{s.writeHead(404);s.end()}
 });
 const hp=await listen(host),base='http://127.0.0.1:'+hp;
 browser=await puppeteer.launch({executablePath:'/usr/bin/chromium',headless:true,args:['--no-sandbox','--disable-dev-shm-usage','--disable-gpu','--disable-background-networking','--no-first-run','--disable-features=Translate']});
 const page=await browser.newPage();await page.setViewport({width:1440,height:1000});await page.setBypassServiceWorker(true);
 await page.setRequestInterception(true);
 page.on('request',r=>{const url=r.url();if(url.startsWith(base+'/')||url.startsWith('blob:')||url.startsWith('data:'))r.continue().catch(()=>{});else r.abort().catch(()=>{})});
 const http=[];page.on('response',r=>{const p=new URL(r.url());if(p.pathname.startsWith('/api/bridge/'))http.push({path:p.pathname,status:r.status()});});
 const errors=[];page.on('pageerror',e=>errors.push(e.message.slice(0,200)));
 await page.goto(base+'/owner-a',{waitUntil:'domcontentloaded'});
 const frame=await waitFor(()=>page.frames().find(f=>f.url().includes('/video-studio/unified/')));
 await frame.waitForSelector('.unified-studio',{timeout:30000});check('authenticated genuine unified route');
 const click=async(label)=>frame.evaluate(t=>{const b=[...document.querySelectorAll('button')].find(x=>x.textContent.trim()===t&&!x.disabled);if(!b)throw Error('Missing '+t);b.click()},label);
 const text=()=>frame.evaluate(()=>document.body.innerText);
 check('single unified navigation',await frame.$$eval('nav[aria-label="Studio sections"]',els=>els.length===1));
 await click('Library');await waitFor(async()=> (await text()).includes('clip-a'));check('owner A library contains authorized clip');
 await click('AI Director');await frame.type('textarea','Fictional silent motion test');await click('Propose');
 await frame.waitForSelector('.proposal',{timeout:30000});check('director proposal has three shots',await frame.$$eval('.proposal li',x=>x.length===3));
 check('proposal is not rendered automatically',!http.some(x=>x.path==='/api/bridge/render'));
 await click('Edit proposed timeline');await frame.waitForSelector('.record-editor',{timeout:30000});
 await waitFor(async()=>!(await text()).includes('Editor surface is not mounted')&& (await text()).includes('Fictional'));check('real editor mounted with proposal timeline');
 await page.screenshot({path:join(receipts,'editor.png')});
 await click('Timeline');await click('Save draft');await waitFor(async()=> (await text()).includes('Draft saved'));check('real project exported to draft');
 await click('Export current edit → render');
 await frame.waitForSelector('video[src]',{timeout:150000});
 await waitFor(()=>frame.evaluate(()=>{const v=document.querySelector('.preview video');return v&&Number.isFinite(v.duration)&&v.duration>=11.5}),30000);check('real editor timeline native render');
 await click('Seek 9s');await waitFor(()=>frame.evaluate(()=>{const v=document.querySelector('.preview video');return v&&!v.seeking&&Math.abs(v.currentTime-9)<0.25}),30000);check('native video seek using ticket/range');
 check('range response observed',http.some(x=>x.path.startsWith('/api/bridge/media/')&&x.status===206));
 await click('Publish');await click('Publish (private)');await waitFor(async()=> (await text()).includes('Mock receipt'));check('mock publish explicitly not published',(await text()).includes('published: false'));
 await page.screenshot({path:join(receipts,'mock-publish.png')});
 await page.reload({waitUntil:'domcontentloaded'});const f2=await waitFor(()=>page.frames().find(f=>f.url().includes('/video-studio/unified/')));await f2.waitForSelector('.unified-studio',{timeout:30000});
 await f2.evaluate(()=>[...document.querySelectorAll('button')].find(x=>x.textContent.trim()==='Timeline').click());await f2.evaluate(()=>[...document.querySelectorAll('button')].find(x=>x.textContent.trim()==='Reopen draft').click());await waitFor(()=>f2.evaluate(()=>document.body.innerText.includes('Draft reopened')),30000);check('draft reopened after reload with reauthorized media');
 await page.goto(base+'/owner-b',{waitUntil:'domcontentloaded'});const f3=await waitFor(()=>page.frames().find(f=>f.url().includes('/video-studio/unified/')));await f3.waitForSelector('.unified-studio',{timeout:30000});
 await f3.evaluate(()=>[...document.querySelectorAll('button')].find(x=>x.textContent.trim()==='Library').click());await waitFor(()=>f3.evaluate(()=>document.body.innerText.includes('No authorized assets')));check('owner B has no owner A assets');
 const denied=await fetch(base+'/api/bridge/asset/clip-a',{headers:{Authorization:'Bearer '+tokenB}});check('owner B source rejected',denied.status===404);
 await page.goto(base+'/anonymous',{waitUntil:'domcontentloaded'});const f4=await waitFor(()=>page.frames().find(f=>f.url().includes('/video-studio/unified/')));await waitFor(()=>f4.evaluate(()=>document.body.innerText.includes('Could not verify your Studio session')),20000);check('anonymous unified UI fail closed');
 writeFileSync(join(receipts,'result.json'),JSON.stringify({passed:passes,http,errors,actual_publish:false,fictional:true},null,2));
}catch(e){failure=e;console.log('FAIL',String(e.message).slice(0,250));writeFileSync(join(receipts,'result.json'),JSON.stringify({passed:passes,failure:String(e.message).slice(0,250),actual_publish:false,fictional:true},null,2));}
finally{if(browser)await browser.close();if(endpoint){endpoint.kill('SIGTERM');await Promise.race([new Promise(r=>endpoint.once('exit',r)),sleep(2000)]);}for(const s of servers.reverse()){s.closeAllConnections();await new Promise(r=>s.close(r))}rmSync(root,{recursive:true,force:true});}
if(failure)process.exitCode=1;
