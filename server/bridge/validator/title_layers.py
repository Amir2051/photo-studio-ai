"""Deterministic server-side rasterization for the explicitly supported Minu title subset.
Text is rendered to a transparent PNG (never interpolated into FFmpeg expressions).
The box coordinates are normalized and its center matches the editor's anchor.
Pixel-exact browser font metrics are not claimed; use the same packaged DejaVu faces.
"""
from __future__ import annotations
import re
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont

FONT_DIR=Path(__file__).resolve().parents[3]/"vendor"/"braincut"/"static"/"fonts"

def title_layout(spec, canvas):
    w,h=int(canvas["width"]),int(canvas["height"])
    size=int(spec.get("font_size",48));weight=spec.get("font_weight",600)
    family=spec.get("font_family","DejaVu Sans")
    if family!="DejaVu Sans" or weight not in (400,500,600,700):
        raise ValueError("Unsupported server title font")
    face=FONT_DIR/("DejaVuSans-Bold.ttf" if weight>=600 else "DejaVuSans.ttf")
    if not face.is_file():raise ValueError("Packaged title font missing")
    font=ImageFont.truetype(str(face),size)
    bw=float(spec.get("box_width",0.8));x=float(spec.get("x",0.1));y=float(spec.get("y",0.1))
    line_height=max(1,round(size*float(spec.get("line_height",1.2))))
    if not 0<bw<=1 or not 0<=x<=1 or not 0<=y<=1 or x+bw>1+1e-6:raise ValueError("Invalid normalized title box")
    text=str(spec.get("content",""))
    if any(ord(c)<32 and c not in "\t\n\r" for c in text):raise ValueError("Unsupported control character")
    # Pixi title style uses pre-line: preserve line breaks, normalize spaces, wrap at word boundaries.
    lines=[]
    limit=max(1,bw*w)
    for paragraph in text.replace("\r\n","\n").replace("\r","\n").split("\n"):
        words=re.sub(r"[ \t]+"," ",paragraph).strip().split(" ")
        current=""
        for word in words:
            proposed=word if not current else current+" "+word
            if current and font.getlength(proposed)>limit:
                lines.append(current);current=word
            else:current=proposed
        lines.append(current)
    if len(lines)>64:raise ValueError("Title has too many wrapped lines")
    widths=[font.getlength(s) for s in lines]
    max_width=max(widths,default=0.0)
    # Same normalized block center, alignment within block; line advance follows editor setting.
    cx=(x+bw/2)*w;cy=y*h
    top=cy-((len(lines)-1)*line_height+size)/2
    align=spec.get("align","center")
    if align not in ("left","center","right"):raise ValueError("Unsupported alignment")
    offsets=[]
    for n,width in enumerate(widths):
        shift=0 if align=="left" else max_width-width if align=="right" else (max_width-width)/2
        offsets.append((cx-max_width/2+shift,top+n*line_height))
    return font,lines,offsets,{"center":[cx,cy],"line_height":line_height,"box_width_px":bw*w,"line_count":len(lines)}

def rasterize_title(spec,canvas,export,path):
    font,lines,positions,meta=title_layout(spec,canvas)
    image=Image.new("RGBA",(int(canvas["width"]),int(canvas["height"])),(0,0,0,0))
    drawing=ImageDraw.Draw(image)
    color=spec.get("color","#FFFFFF")
    for line,(x,y) in zip(lines,positions):
        if line:drawing.text((x,y),line,font=font,fill=color,anchor="lt")
    size=(int(export["width"]),int(export["height"]))
    if image.size!=size:image=image.resize(size,Image.Resampling.LANCZOS)
    image.save(path,format="PNG")
    return meta
