"""Real render pipeline rehearsal. Native ffmpeg, fictional silent clips; isolated runtime only."""
import json,os,pathlib,secrets,subprocess,sys,tempfile,time,threading,urllib.request,urllib.error
from PIL import Image
ROOT=pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/"gateway"))
from bridge_runtime import load_runtime,configure_render_environment
from bridge_endpoint import create_server
from job_store import JobStore
def main():
 plugin=pathlib.Path(os.environ["MINU_TEST_PLUGIN_ROOT"]).resolve()
 with tempfile.TemporaryDirectory(prefix="minu-rc2-native-fictional-") as td:
  root=pathlib.Path(td)/"runtime";root.mkdir(mode=0o700)
  manifest=root/"owners.json"
  manifest.write_text(json.dumps({"tenant-fixture":{"owner-a":{"clip-a":"a.mp4"},"owner-b":{}}}));manifest.chmod(0o600)
  key=secrets.token_urlsafe(48)
  cfg=load_runtime({"MINU_BRIDGE_MODE":"test","MINU_BRIDGE_RUNTIME_ROOT":str(root),"MINU_BRIDGE_PLUGIN_ROOT":str(plugin),"MINU_BRIDGE_MANIFEST_FILE":str(manifest),"MINU_BRIDGE_BEARER_KEY":key})
  configure_render_environment(cfg)
  sys.path.insert(0,str(plugin));sys.path.insert(0,str(ROOT/"validator"))
  from youtube_plugin import jobs
  import bridge_render
  from title_layers import title_layout,rasterize_title
  from validate_project import validate_project
  p=cfg.media/"tenant-fixture"/"owner-a";p.mkdir(parents=True,mode=0o700)
  subprocess.run([cfg.ffmpeg,"-y","-hide_banner","-loglevel","error","-f","lavfi","-i","color=c=blue:s=320x240:r=30:d=4","-t","4","-an","-threads","2","-c:v","libx264","-pix_fmt","yuv420p",str(p/"a.mp4")],check=True,timeout=30)
  owner={"tenant_id":"tenant-fixture","owner_id":"owner-a"};other={"tenant_id":"tenant-fixture","owner_id":"owner-b"}
  canvas={"width":320,"height":240,"fps":30,"aspect_ratio":"4:3"};export={"container":"mp4","video_codec":"h264","audio_codec":"aac","width":320,"height":240,"fps":30}
  spec={"content":"Café 100%\nFictional title","font_family":"DejaVu Sans","font_weight":700,"font_size":28,"color":"#FFFFFF","align":"center","x":0.2,"y":0.65,"box_width":0.6,"line_height":1.2}
  doc={"schema_version":"minu-edit-project-v1","project_id":"fixture-title-01","owner":owner,"canvas":canvas,"assets":[{"asset_id":"clip-a","kind":"video","duration_s":4}],"timeline":{"duration_s":4,"tracks":[{"track_id":"track-video","kind":"video","clips":[{"clip_id":"clip-01","type":"media","asset_id":"clip-a","start_s":0,"end_s":4,"trim_in_s":0,"trim_out_s":4}]},{"track_id":"track-text","kind":"overlay","clips":[{"clip_id":"title-01","type":"text","start_s":1,"end_s":3,"text":spec}]}]},"export":export}
  good,errors=validate_project(doc);assert good,errors
  _,lines,positions,meta=title_layout(spec,canvas);assert meta["center"]==[160.0,156.0] and len(lines)>=2
  _,_,lft,_=title_layout(spec|{"align":"left"},canvas);_,_,rgt,_=title_layout(spec|{"align":"right"},canvas);assert lft!=rgt
  # Verify the editor's normalized box convention in portrait and landscape:
  # x is box-left; y is its vertical CENTER, not top.
  styled=spec|{"content":"Café long title\nÉ","font_size":64,"font_weight":700,"x":.125,"y":.625,"box_width":.60,"line_height":1.35,"align":"right"}
  for w,h in [(1080,1920),(1920,1080)]:
   f,ls,positions,meta=title_layout(styled,{"width":w,"height":h})
   assert len(ls)==2 and abs(meta["box_width_px"]-.6*w)<.001
   assert meta["center"]==[.425*w,.625*h],meta
   assert abs((positions[0][0]+f.getlength(ls[0]))-(positions[1][0]+f.getlength(ls[1])))<.001
  png=root/"title-preview.png";rasterize_title(spec,canvas,export,png)
  im=Image.open(png);assert im.mode=="RGBA" and im.size==(320,240) and im.getbbox()
  bad=json.loads(json.dumps(doc));bad["timeline"]["tracks"][1]["clips"][0]["text"]["x"]=50
  assert not validate_project(bad)[0]
  srv=create_server(cfg,bridge_render,jobs,JobStore(root/"ownership.sqlite"),("127.0.0.1",0))
  threading.Thread(target=srv.serve_forever,daemon=True).start()
  url=f"http://127.0.0.1:{srv.server_address[1]}"
  def req(path,body=None,principal=None,range_value=None,auth=True):
   h={"Authorization":"Bearer "+key} if auth else {}
   if principal:h|={"X-Owner-Tenant":principal["tenant_id"],"X-Owner-Id":principal["owner_id"]}
   if range_value:h["Range"]=range_value
   if body is not None:h["Content-Type"]="application/json"
   q=urllib.request.Request(url+path,data=json.dumps(body).encode() if body is not None else None,headers=h)
   try:
    with urllib.request.urlopen(q,timeout=10) as r:return r.status,r.read(),dict(r.headers)
   except urllib.error.HTTPError as e:
    try:return e.code,e.read(),dict(e.headers)
    finally:e.close()
  try:
   st,body,_=req("/tools/list_owner_assets",{"principal":owner});assert st==200
   assets=json.loads(body)["assets"];assert len(assets)==1 and assets[0]["asset_id"]=="clip-a" and "path" not in assets[0]
   assert json.loads(req("/tools/list_owner_assets",{"principal":other})[1])["assets"]==[]
   assert req("/assets/clip-a",principal=other)[0]==404
   assert req("/assets/clip-a",principal=owner,auth=False)[0]==401
   assert req("/assets/clip-a",principal=owner,range_value="bytes=0-99")[0]==206
   st,b,_=req("/tools/render_minu_project",{"project":doc,"principal":owner});assert st==200,(st,b)
   jid=json.loads(b)["job_id"]
   for _ in range(150):
    st,b,_=req("/tools/get_job_status",{"job_id":jid,"principal":owner});assert st==200
    j=json.loads(b)
    if j.get("status")=="succeeded":break
    if j.get("status")=="failed":raise AssertionError("render failed")
    time.sleep(.3)
   else:raise AssertionError("render timeout")
   result=j["result"];assert "preview_path" not in result
   f=cfg.output/"tenant-fixture"/"owner-a"/result["media_name"];assert f.is_file() and f.stat().st_size>100
   assert result["width"]==320 and result["height"]==240 and abs(result["duration_s"]-4)<.2
   assert result["video_codec"]=="h264" and result["audio_codec"]=="aac"
   assert req("/tools/get_job_status",{"job_id":jid,"principal":other})[0]==403
   assert req("/media/"+f.name,principal=other)[0]==404
   assert req("/media/"+f.name,principal=owner,auth=False)[0]==401
   st,bb,h=req("/media/"+f.name,principal=owner,range_value="bytes=0-99");assert st==206 and len(bb)==100 and h["Content-Range"].startswith("bytes 0-99/")
   assert req("/media/"+f.name,principal=owner,range_value="bytes=99999999-100000000")[0]==416
   # Compare actual frame with and without the title, count bright title pixels and location.
   counts=[]
   for when in (29/30,2.0,3.0):
    frame=root/f"frame-{when}.png"
    subprocess.run([cfg.ffmpeg,"-y","-v","error","-ss",str(when),"-i",str(f),"-frames:v","1","-threads","1",str(frame)],check=True,timeout=15)
    im=Image.open(frame).convert("RGB");coords=[(x,y) for y in range(im.height) for x in range(im.width) if min(im.getpixel((x,y)))>210]
    counts.append((len(coords),sum(x for x,y in coords)/len(coords) if coords else None,sum(y for x,y in coords)/len(coords) if coords else None))
   assert counts[0][0]<10 and counts[1][0]>100 and counts[2][0]<10,counts
   assert 125<counts[1][1]<195 and 110<counts[1][2]<190,counts
   print("NATIVE_RC2_RENDER_PASS",json.dumps({"size":[320,240],"seconds":result["duration_s"],"codecs":["h264","aac"],"title_white_pixels":[x[0] for x in counts],"title_centroid":counts[1][1:],"range":206,"invalid_range":416,"other_job":403,"other_media":404,"anonymous":401}))
  finally:srv.shutdown();srv.server_close()
if __name__=="__main__":main()
