import hashlib,json, pathlib,sys,tempfile,unittest
from concurrent.futures import ThreadPoolExecutor
sys.path.insert(0,str(pathlib.Path(__file__).resolve().parents[1]/"gateway"))
from bridge_runtime import load_runtime,RuntimeConfigError
from register_asset import register
class TestRegistration(unittest.TestCase):
 def test_atomic_registration(self):
  with tempfile.TemporaryDirectory(prefix="minu-reg-fictional-") as t:
   root=pathlib.Path(t);runtime=root/"runtime";runtime.mkdir(mode=0o700)
   plugin=root/"plugin";(plugin/"youtube_plugin").mkdir(parents=True)
   for f in ("jobs.py","config.py"):(plugin/"youtube_plugin"/f).touch()
   manifest=runtime/"owners.json";manifest.write_text("{}");manifest.chmod(0o600)
   cfg=load_runtime({"MINU_BRIDGE_MODE":"test","MINU_BRIDGE_BEARER_KEY":"fictional-test-key-0123456789-ABCD","MINU_BRIDGE_RUNTIME_ROOT":str(runtime),"MINU_BRIDGE_PLUGIN_ROOT":str(plugin),"MINU_BRIDGE_MANIFEST_FILE":str(manifest)})
   source=root/"fictional.mp4";source.write_bytes(b"fictional bytes")
   with ThreadPoolExecutor(max_workers=4) as pool:
    records=list(pool.map(lambda i:register(cfg,"tenant","owner",f"asset-{i}",str(source)),range(6)))
   self.assertEqual(len(json.loads(manifest.read_text())["tenant"]["owner"]),6)
   self.assertEqual(records[0]["sha256"],hashlib.sha256(source.read_bytes()).hexdigest())
   self.assertEqual((cfg.media/"tenant/owner/asset-0.mp4").read_bytes(),source.read_bytes())
   for args in [("tenant","owner","asset-0",str(source)),("../tenant","owner","x",str(source))]:
    with self.assertRaises(RuntimeConfigError):register(cfg,*args)
   link=root/"symlink.mp4";link.symlink_to(source)
   with self.assertRaises(RuntimeConfigError):register(cfg,"tenant","owner","x",str(link))
   self.assertFalse((cfg.media/"tenant/owner/x.mp4").exists())
if __name__=="__main__":unittest.main()
