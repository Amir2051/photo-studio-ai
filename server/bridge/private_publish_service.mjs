// Explicit private-only provider integration. Default disabled. No OAuth tokens in this service:
// the existing owner-authorized YouTube plugin refreshes its own credentials and fails closed.
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile, lstat, realpath, rename, open } from 'node:fs/promises';
import path from 'node:path';
import { buildYouTubeInsertRequest } from './publish_guard.mjs';

const ID=/^[A-Za-z0-9_-]{1,64}$/;
const MEDIA=/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}\.mp4$/;
const CHANNEL=/^UC[A-Za-z0-9_-]{22}$/;
class PrivateUploadError extends Error { constructor(status,message){super(message);this.status=status;} }
const fail=(s,m)=>{throw new PrivateUploadError(s,m)};
function ownerValid(o){return o && typeof o.tenant_id==='string' && typeof o.owner_id==='string' && ID.test(o.tenant_id) && ID.test(o.owner_id)}
function sameOwner(a,b){return ownerValid(a)&&ownerValid(b)&&a.tenant_id===b.tenant_id&&a.owner_id===b.owner_id}
function isSafeMedia(n){return typeof n==='string' && MEDIA.test(n) && !n.includes('..')}
async function regularUnder(root,tenant,owner,name){
 const base=path.resolve(root);
 if(await realpath(base)!==base)fail(503,'Output directory is not configured safely.');
 const file=path.join(base,tenant,owner,name);
 if(!file.startsWith(base+path.sep))fail(403,'Media not authorized.');
 try{
  if(await realpath(file)!==file || !(await lstat(file)).isFile())fail(403,'Media not authorized.');
 }catch(e){if(e instanceof PrivateUploadError)throw e;fail(404,'Rendered media is unavailable.')}
 return file;
}
export async function createPrivatePublishService({outputRoot,receiptRoot,bindingFile,providerUrl,providerKey,fetchImpl=globalThis.fetch,now=Date.now}={}){
 if(![outputRoot,receiptRoot,bindingFile].every(x=>typeof x==='string'&&path.isAbsolute(x)))fail(503,'Private upload configuration incomplete.');
 const url=new URL(providerUrl);
 if(url.protocol!=='http:'||url.hostname!=='127.0.0.1'||!url.port||url.pathname!=='/'||url.search||url.hash||url.username||url.password)fail(503,'Provider must be explicit loopback.');
 if(typeof providerKey!=='string'||providerKey.length<32||new Set(providerKey).size<12||/\s/.test(providerKey))fail(503,'Provider API key is not configured.');
 const output=path.resolve(outputRoot), receipts=path.resolve(receiptRoot), binding=path.resolve(bindingFile);
 if(await realpath(output)!==output || output===receipts || receipts.startsWith(output+path.sep) || output.startsWith(receipts+path.sep))fail(503,'Separate output and receipt directories required.');
 await mkdir(receipts,{recursive:true,mode:0o700});
 if(await realpath(receipts)!==receipts || (await lstat(receipts)).mode&0o077)fail(503,'Receipt directory must be private.');
 if(await realpath(binding)!==binding || !(await lstat(binding)).isFile() || (await lstat(binding)).mode&0o077)fail(503,'Channel binding file must be private.');
 const raw=await readFile(binding,'utf8');if(Buffer.byteLength(raw)>1024*1024)fail(503,'Channel binding map too large.');
 const bindings=JSON.parse(raw);
 if(!bindings||typeof bindings!=='object'||Array.isArray(bindings))fail(503,'Invalid channel binding map.');
 for(const [t,owners] of Object.entries(bindings)){
  if(!ID.test(t)||!owners||typeof owners!=='object'||Array.isArray(owners))fail(503,'Invalid tenant channel map.');
  for(const [o,channels] of Object.entries(owners)){
   if(!ID.test(o)||!Array.isArray(channels)||!channels.length||channels.some(c=>typeof c!=='string'||!CHANNEL.test(c))||new Set(channels).size!==channels.length)fail(503,'Invalid owner channel map.');
  }
 }
 const endpoint=url.origin;
 async function provider(p,body){
  const ctrl=new AbortController(),timer=setTimeout(()=>ctrl.abort(),30_000);
  try{
   const r=await fetchImpl(endpoint+p,{method:body?'POST':'GET',headers:{authorization:`Bearer ${providerKey}`,...(body?{'content-type':'application/json'}:{})},body:body?JSON.stringify(body):undefined,signal:ctrl.signal});
   if(!r.ok)fail(r.status===401||r.status===403?503:502,'YouTube provider did not accept the request.');
   return await r.json();
  }catch(e){if(e instanceof PrivateUploadError)throw e;fail(502,'YouTube provider request outcome is unknown. Do not retry automatically.');}
  finally{clearTimeout(timer);}
 }
 function fileFor(o,job){
  if(!ownerValid(o)||typeof job!=='string'||!ID.test(job))fail(400,'Invalid render job.');
  return path.join(receipts,createHash('sha256').update(JSON.stringify([o.tenant_id,o.owner_id,job])).digest('hex')+'.json');
 }
 async function readReceipt(f){
  try{ return JSON.parse(await readFile(f,'utf8')); }
  catch(e){if(e.code==='ENOENT')return null;fail(503,'Upload receipt unavailable.');}
 }
 async function persist(f,obj){
  const tmp=f+'.tmp-'+process.pid+'-'+now();
  await writeFile(tmp,JSON.stringify(obj),{mode:0o600,flag:'wx'});await rename(tmp,f);
 }
 function safeReceipt(r){
  return {published:false,test_mode:false,private_upload:true,upload_status:r.state,render_job_id:r.render_job_id,upload_job_id:r.upload_job_id||null,privacy_status:r.privacy_status||'private',video_id:r.video_id||null,studio_url:r.video_id?`https://studio.youtube.com/video/${r.video_id}/edit`:null,message:r.state==='unknown'?'Upload outcome is unknown. Reconcile in YouTube Studio before retrying.':'Private upload receipt; not public.'};
 }
 return {
  async publish({owner,body,job}){
   if(!ownerValid(owner)||!job||job.status!=='succeeded'||job.job_id!==body?.job_id||!sameOwner(job.result?.owner,owner))fail(403,'A completed render owned by you is required.');
   const name=job.result.media_name;
   if(!isSafeMedia(name)||(body.media_name!==undefined&&body.media_name!==name))fail(403,'Media does not match completed render.');
   const mediaFile=await regularUnder(output,owner.tenant_id,owner.owner_id,name);
   if((body.visibility??'private')!=='private'||body.schedule!=null||body.confirmPublic===true||body.isRetry===true)fail(409,'Only immediate private uploads are enabled in this release.');
   if(typeof body.contains_synthetic_media!=='boolean'||typeof body.made_for_kids!=='boolean')fail(400,'AI disclosure and audience declaration must be explicit.');
   let guard;
   try{guard=buildYouTubeInsertRequest({title:body.title,description:body.description??'',tags:body.tags??[],categoryId:body.categoryId??'22',privacyStatus:'private'},now());}catch{fail(400,'Invalid upload metadata.');}
   const allowed=Object.hasOwn(bindings,owner.tenant_id)&&Object.hasOwn(bindings[owner.tenant_id],owner.owner_id)?bindings[owner.tenant_id][owner.owner_id]:[];
   const channel=body.channel_id??(allowed.length===1?allowed[0]:null);
   if(!channel||!allowed.includes(channel))fail(403,'No authorized YouTube channel for this owner.');
   const file=fileFor(owner,body.job_id);
   const signature=createHash('sha256').update(JSON.stringify([channel,name,guard.requestBody.snippet,body.contains_synthetic_media,body.made_for_kids])).digest('hex');
   let prior=await readReceipt(file);
   if(prior){if(prior.signature!==signature)fail(409,'Render already has a different upload receipt.');return safeReceipt(prior);}
   // Confirm the bound channel is connected before making a write. Plugin checks actual OAuth freshness when uploading.
   const list=await provider('/channels');
   const channels=Array.isArray(list)?list:list.channels;
   if(!Array.isArray(channels)||!channels.some(c=>c.channel_id===channel))fail(503,'Authorized YouTube channel is not connected.');
   const record={signature,owner,render_job_id:body.job_id,channel_id:channel,state:'unknown',privacy_status:'private',created_at:now()};
   // Durable exclusive reservation BEFORE provider dispatch. A crash or timeout is ambiguous, never auto-retried.
   try{const f=await open(file,'wx',0o600);try{await f.writeFile(JSON.stringify(record));await f.sync();}finally{await f.close();}}
   catch(e){if(e.code==='EEXIST'){prior=await readReceipt(file);if(prior?.signature!==signature)fail(409,'Render already has another upload receipt.');return safeReceipt(prior);}fail(503,'Could not reserve upload.');}
   try{
    const result=await provider('/videos/upload',{
     file_path:mediaFile,title:guard.requestBody.snippet.title,description:guard.requestBody.snippet.description,tags:guard.requestBody.snippet.tags??[],
     category_id:guard.requestBody.snippet.categoryId,privacy_status:'private',confirm_public:false,contains_synthetic_media:body.contains_synthetic_media,made_for_kids:body.made_for_kids,channel_id:channel,
    });
    if(typeof result.job_id!=='string'||!ID.test(result.job_id)||result.privacy_status!=='private'||result.publish_at!=null)fail(502,'Provider returned an unexpected upload receipt.');
    record.state='queued';record.upload_job_id=result.job_id;await persist(file,record);return safeReceipt(record);
   }catch(e){return safeReceipt(record);}
  },
  async status({owner,jobId}){
   const file=fileFor(owner,jobId);const r=await readReceipt(file);
   if(!r||!sameOwner(r.owner,owner))fail(404,'No upload receipt.');
   if(!r.upload_job_id||r.state==='succeeded'||r.state==='unknown'||r.state==='failed')return safeReceipt(r);
   const q=await provider('/jobs?job_id='+encodeURIComponent(r.upload_job_id));
   if(q.status==='succeeded'){
    const v=q.result||{};
    if(v.channel_id!==r.channel_id||v.privacy_status!=='private'||v.publish_at!=null||typeof v.video_id!=='string'||! /^[A-Za-z0-9_-]{11}$/.test(v.video_id)){r.state='unknown';}
    else{r.state='succeeded';r.video_id=v.video_id;}
   }else if(q.status==='failed'||q.status==='interrupted'){r.state='unknown';}
   else if(q.status==='queued'||q.status==='running'){r.state=q.status;}
   else r.state='unknown';
   await persist(file,r);return safeReceipt(r);
  }
 };
}
