import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, chmod, writeFile, symlink, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createPrivatePublishService } from './private_publish_service.mjs';

async function fixture(t,{failUpload=false,wrongChannel=false,disconnected=false}={}){
 const root=await mkdtemp(path.join(os.tmpdir(),'minu-private-fixture-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const output=path.join(root,'out'),receipts=path.join(root,'receipts'),bindingFile=path.join(root,'bindings.json');
 const owner={tenant_id:'tenant-a',owner_id:'owner-a'},other={tenant_id:'tenant-a',owner_id:'owner-b'};
 const ch='UC'+'A'.repeat(22),otherCh='UC'+'B'.repeat(22);
 await mkdir(path.join(output,'tenant-a','owner-a'),{recursive:true,mode:0o700});
 await writeFile(path.join(output,'tenant-a','owner-a','fixture.mp4'),Buffer.from('FICTIONAL NO UPLOAD'),{mode:0o600});
 await writeFile(bindingFile,JSON.stringify({'tenant-a':{'owner-a':[ch]}}),{mode:0o600});
 const requests=[];const fetchImpl=async(url,options)=>{
  const u=new URL(url),b=options.body?JSON.parse(options.body):null;
  requests.push({path:u.pathname,method:options.method,body:b});
  if(u.pathname==='/channels')return new Response(JSON.stringify({channels:disconnected?[]:[{channel_id:ch}]}),{status:200});
  if(u.pathname==='/videos/upload'){
   if(failUpload)throw new Error('simulated timeout');
   return new Response(JSON.stringify({job_id:'upload-test-01',privacy_status:'private',publish_at:null}),{status:200});
  }
  if(u.pathname==='/jobs')return new Response(JSON.stringify({status:'succeeded',result:{video_id:'aBcd12345XY',privacy_status:'private',publish_at:null,channel_id:wrongChannel?otherCh:ch}}),{status:200});
  throw new Error('Unexpected fixture route');
 };
 const service=await createPrivatePublishService({outputRoot:output,receiptRoot:receipts,bindingFile,providerUrl:'http://127.0.0.1:8765',providerKey:'test-only-random-key-aZxYwV1234567890',fetchImpl});
 const job={job_id:'render-01',status:'succeeded',result:{owner,media_name:'fixture.mp4'}};
 const body={job_id:'render-01',media_name:'fixture.mp4',title:'Fictional clip',visibility:'private',contains_synthetic_media:true,made_for_kids:false};
 return {root,output,receipts,bindingFile,owner,other,ch,otherCh,requests,service,job,body};
}
test('owner-scoped completed private upload: exact server path and channel, no schedule or public flag',async t=>{
 const f=await fixture(t),r=await f.service.publish(f);
 assert.equal(r.published,false);assert.equal(r.upload_status,'queued');
 const b=f.requests.find(x=>x.path==='/videos/upload').body;
 assert.equal(b.channel_id,f.ch);assert.equal(b.privacy_status,'private');assert.equal(b.confirm_public,false);assert.equal(b.contains_synthetic_media,true);
 assert.equal(b.publish_at,undefined);assert.equal(b.file_path,path.join(f.output,'tenant-a','owner-a','fixture.mp4'));
 const s=await f.service.status({owner:f.owner,jobId:'render-01'});assert.equal(s.upload_status,'succeeded');assert.equal(s.privacy_status,'private');assert.equal(s.published,false);
});
test('other owner and unapproved channel fail closed; no provider requests',async t=>{
 const f=await fixture(t);
 await assert.rejects(f.service.publish({...f,owner:f.other}),{status:403});
 await assert.rejects(f.service.publish({...f,body:{...f.body,channel_id:f.otherCh}}),{status:403});
 assert.equal(f.requests.length,0);
});
test('media spoof, unfinished render, symlink, and traversal denied',async t=>{
 const f=await fixture(t);
 await assert.rejects(f.service.publish({...f,body:{...f.body,media_name:'other.mp4'}}),{status:403});
 await assert.rejects(f.service.publish({...f,job:{...f.job,status:'running'}}),{status:403});
 await assert.rejects(f.service.publish({...f,job:{...f.job,result:{...f.job.result,media_name:'../../etc/secret.mp4'}}}),{status:403});
 await symlink(path.join(f.output,'tenant-a','owner-a','fixture.mp4'),path.join(f.output,'tenant-a','owner-a','link.mp4'));
 await assert.rejects(f.service.publish({...f,body:{...f.body,media_name:'link.mp4'},job:{...f.job,result:{...f.job.result,media_name:'link.mp4'}}}),{status:403});
 assert.equal(f.requests.length,0);
});
test('public, unlisted, schedule and missing disclosures never send provider calls',async t=>{
 const f=await fixture(t);
 for(const p of [{visibility:'public'},{visibility:'unlisted'},{schedule:'2029-01-01T00:00:00Z'},{contains_synthetic_media:undefined},{made_for_kids:undefined}]){
  await assert.rejects(f.service.publish({...f,body:{...f.body,...p}}));
 }
 assert.equal(f.requests.length,0);
});
test('durable exactly-one reservation: same render, even concurrent submits, invokes provider once',async t=>{
 const f=await fixture(t);
 await Promise.all([f.service.publish(f),f.service.publish(f)]);
 const prior=await f.service.publish(f);assert.equal(prior.published,false);
 assert.equal(f.requests.filter(x=>x.path==='/videos/upload').length,1);
 await assert.rejects(f.service.publish({...f,body:{...f.body,title:'Other title'}}),{status:409});
 await assert.rejects(f.service.status({owner:f.other,jobId:'render-01'}),{status:404});
});
test('timeout is unknown and never retries provider write',async t=>{
 const f=await fixture(t,{failUpload:true});
 assert.equal((await f.service.publish(f)).upload_status,'unknown');
 assert.equal((await f.service.publish(f)).upload_status,'unknown');
 assert.equal(f.requests.filter(x=>x.path==='/videos/upload').length,1);
});
test('disconnected channel refused before writing',async t=>{
 const f=await fixture(t,{disconnected:true});
 await assert.rejects(f.service.publish(f),{status:503});
 assert.equal(f.requests.filter(x=>x.path==='/videos/upload').length,0);
});
test('job reporting wrong channel is not presented as successful',async t=>{
 const f=await fixture(t,{wrongChannel:true});
 await f.service.publish(f);
 const r=await f.service.status({owner:f.owner,jobId:'render-01'});
 assert.equal(r.upload_status,'unknown');assert.equal(r.video_id,null);assert.equal(r.published,false);
});
