"""Fictional config and real loopback HTTP tests. No production state/OAuth/network."""
import json, os, pathlib, secrets, sys, tempfile, threading, unittest, urllib.request, urllib.error
from types import SimpleNamespace
G=pathlib.Path(__file__).resolve().parents[1]/"gateway"
sys.path.insert(0,str(G))
from bridge_runtime import load_runtime, load_manifest, RuntimeConfigError
from bridge_endpoint import create_server
from job_store import JobStore

class ConfigEndpointTests(unittest.TestCase):
 def setUp(self):
  self.temp=tempfile.TemporaryDirectory(prefix="minu-rc2-offline-")
  self.base=pathlib.Path(self.temp.name)
  self.root=self.base/"runtime";self.root.mkdir(mode=0o700)
  self.plugin=self.base/"plugin";(self.plugin/"youtube_plugin").mkdir(parents=True)
  for n in ("jobs.py","config.py"):(self.plugin/"youtube_plugin"/n).touch()
  self.man=self.root/"owners.json"
  self.man.write_text(json.dumps({"tenant-a":{"owner-a":{"clip-a":"a.mp4"},"owner-b":{}}}))
  self.man.chmod(0o600)
  self.key=secrets.token_urlsafe(40)
  self.env={"MINU_BRIDGE_MODE":"test","MINU_BRIDGE_RUNTIME_ROOT":str(self.root),"MINU_BRIDGE_PLUGIN_ROOT":str(self.plugin),"MINU_BRIDGE_MANIFEST_FILE":str(self.man),"MINU_BRIDGE_BEARER_KEY":self.key}
  self.calls=[];self.srv=None
 def tearDown(self):
  if self.srv:self.srv.shutdown();self.srv.server_close()
  self.temp.cleanup()
 def startup(self):
  self.cfg=load_runtime(self.env)
  self.store=JobStore(self.root/"jobs.sqlite")
  class Denied(Exception):pass
  def submit(project,owner,manifest,media,out):
   self.calls.append((project,owner))
   return {"job_id":"job-fiction-01","status":"queued"}
  br=SimpleNamespace(submit_render=submit,AuthzError=Denied)
  jobs=SimpleNamespace(status=lambda jid: {"job_id":jid,"status":"succeeded","result":{"media_name":"a.mp4"}})
  self.srv=create_server(self.cfg,br,jobs,self.store,("127.0.0.1",0))
  threading.Thread(target=self.srv.serve_forever,daemon=True).start()
  self.url=f"http://127.0.0.1:{self.srv.server_address[1]}"
 def req(self,path,method="GET",body=None,auth=True,headers=None):
  h=({"Authorization":"Bearer "+self.key} if auth else {}) | (headers or {})
  if body is not None:
   h.setdefault("Content-Type","application/json")
   if not isinstance(body,bytes):body=json.dumps(body).encode()
  q=urllib.request.Request(self.url+path,data=body,headers=h,method=method)
  try:
   with urllib.request.urlopen(q,timeout=5) as r:return r.status,r.read(),dict(r.headers)
  except urllib.error.HTTPError as e:return e.code,e.read(),dict(e.headers)
 def test_config_missing_and_weak_key(self):
  for k in self.env:
   if k=="MINU_BRIDGE_MODE":
    x=dict(self.env);x.pop(k)
   else:x=self.env|{k:""}
   with self.subTest(k=k),self.assertRaises(RuntimeConfigError):load_runtime(x)
  with self.assertRaises(RuntimeConfigError):load_runtime(self.env|{"MINU_BRIDGE_BEARER_KEY":"SECRET-KEY"})
 def test_manifest_duplicates_and_unsafe_name(self):
  self.man.write_text('{"tenant-a":{"owner-a":{"clip-a":"a.mp4","clip-a":"b.mp4"}}}')
  with self.assertRaises(RuntimeConfigError):load_runtime(self.env)
  self.man.write_text('{"tenant-a":{"owner-a":{"clip-a":"../a.mp4"}}}')
  with self.assertRaises(RuntimeConfigError):load_runtime(self.env)
 def test_runtime_and_nonempty_env(self):
  self.root.chmod(0o755)
  with self.assertRaises(RuntimeConfigError):load_runtime(self.env)
  self.root.chmod(0o700);(self.root/"empty.env").write_text("DUMMY=fixture")
  with self.assertRaises(RuntimeConfigError):load_runtime(self.env)
 def test_immutable_store(self):
  self.startup();self.store.put("j","tenant-a","owner-a");self.store.put("j","tenant-a","owner-a")
  with self.assertRaises(ValueError):self.store.put("j","tenant-a","owner-b")
  self.assertEqual(self.store.get("j"),("tenant-a","owner-a"))
 def test_endpoint_auth_owner_and_bounds(self):
  self.startup();a={"tenant_id":"tenant-a","owner_id":"owner-a"};b={"tenant_id":"tenant-a","owner_id":"owner-b"}
  path="/tools/render_minu_project"
  self.assertEqual(self.req(path,"POST",{"principal":a,"project":{"owner":a}},False)[0],401)
  self.assertEqual(self.req(path,"POST",{"principal":b,"project":{"owner":a}})[0],403)
  self.assertEqual(self.req(path,"POST",{"principal":{"tenant_id":"../","owner_id":"x"},"project":{}})[0],403)
  self.assertEqual(self.req(path,"POST",b'{"broken":')[0],400)
  self.assertEqual(self.req(path,"POST",b'{"principal":{},"principal":{}}')[0],400)
  self.assertEqual(self.req(path,"POST",b"x"*(512*1024+1))[0],413)
  self.assertEqual(self.req(path,"POST",{},headers={"Content-Type":"text/plain"})[0],415)
  self.assertEqual(len(self.calls),0)
  self.assertEqual(self.req(path,"POST",{"principal":a,"project":{"owner":a}})[0],200)
  self.assertEqual(self.req("/tools/get_job_status","POST",{"principal":b,"job_id":"job-fiction-01"})[0],403)
  self.assertEqual(self.req("/tools/get_job_status","POST",{"principal":a,"job_id":"job-fiction-01"})[0],200)
 def test_streaming_range_and_cross_owner_symlink(self):
  self.startup();out=self.cfg.output/"tenant-a"/"owner-a";out.mkdir(parents=True)
  (out/"a.mp4").write_bytes(bytes(range(100)))
  headers={"X-Owner-Tenant":"tenant-a","X-Owner-Id":"owner-a"}
  self.assertEqual(self.req("/media/a.mp4",auth=False,headers=headers)[0],401)
  s,b,h=self.req("/media/a.mp4",headers=headers|{"Range":"bytes=10-19"})
  self.assertEqual(s,206);self.assertEqual(b,bytes(range(10,20)));self.assertEqual(h["Content-Range"],"bytes 10-19/100")
  self.assertEqual(self.req("/media/a.mp4",headers=headers|{"Range":"bytes=999-1000"})[0],416)
  self.assertEqual(self.req("/media/a.mp4",headers=headers|{"X-Owner-Id":"owner-b"})[0],404)
  (out.parent/"owner-b").symlink_to(out,target_is_directory=True)
  self.assertEqual(self.req("/media/a.mp4",headers=headers|{"X-Owner-Id":"owner-b"})[0],403)
  self.assertEqual(self.req("/media/a.mp4",headers=headers|{"X-Owner-Id":".."})[0],401)
 def test_manifest_failclosed_after_change(self):
  self.startup();a={"tenant_id":"tenant-a","owner_id":"owner-a"}
  self.man.write_text('broken')
  self.assertEqual(self.req("/tools/render_minu_project","POST",{"principal":a,"project":{"owner":a}})[0],503)
  self.assertEqual(len(self.calls),0)
if __name__=="__main__":unittest.main(verbosity=2)
