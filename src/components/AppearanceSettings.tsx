import React, { useState } from 'react';
type Prefs = {theme:string; workspace:string; base:string; accent:string; radius:number};
type Engine = {modes:string[];workspaces:string[];read:()=>Prefs;save:(p:Prefs)=>void;defaults:Prefs};
export default function AppearanceSettings() {
 const engine = (window as unknown as {minuAppearance:Engine}).minuAppearance;
 const [open,setOpen]=useState(false);
 const [prefs,setPrefs]=useState(()=>engine.read());
 const update=(patch:Partial<Prefs>)=>{const next={...prefs,...patch};engine.save(next);setPrefs(next);};
 return <><button type="button" className="auth-signout" onClick={()=>{setPrefs(engine.read());setOpen(true)}}>Settings</button>{open && <div role="dialog" aria-label="Appearance settings" style={{position:'fixed',inset:0,zIndex:9999,display:'grid',placeItems:'center',background:'#0008'}}><section style={{background:'var(--minu-panel,#202126)',color:'var(--minu-fg,#eee)',padding:24,borderRadius:12,width:'min(360px,90vw)',display:'grid',gap:12}}><h2>Settings / Appearance</h2><label>Theme <select value={prefs.theme} onChange={e=>update({theme:e.target.value})}>{engine.modes.map(t=><option key={t}>{t}</option>)}</select></label><label>Workspace <select value={prefs.workspace} onChange={e=>update({workspace:e.target.value})}>{engine.workspaces.map(t=><option key={t}>{t}</option>)}</select></label>{prefs.theme==='Custom' && <><label>Base <select value={prefs.base} onChange={e=>update({base:e.target.value})}>{['Studio Dark','Light','Obsidian'].map(t=><option key={t}>{t}</option>)}</select></label><label>Accent <input type="color" value={prefs.accent} onChange={e=>update({accent:e.target.value})}/></label><label>Radius <input type="range" min="0" max="20" value={prefs.radius} onChange={e=>update({radius:Number(e.target.value)})}/></label></>}<button onClick={()=>update(engine.defaults)}>Reset appearance</button><button onClick={()=>setOpen(false)}>Done</button></section></div>}</>;
}
