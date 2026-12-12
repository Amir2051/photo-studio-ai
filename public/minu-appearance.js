/* Shared, opt-in appearance engine. No project or media state is touched. */
(() => {
  const key = 'minu.appearance.v1';
  const palettes = {
    'Studio Dark':['#101114','#202126','#08090b','#e8e9ed','#92959e','#53e0df'],
    Midnight:['#0c1220','#17243a','#080d17','#e3ebff','#899dbb','#669cff'],
    Light:['#e9ebef','#ffffff','#cbd0d8','#20242d','#656d7b','#007e8b'],
    Obsidian:['#080808','#161616','#000000','#eeeeee','#888888','#b8b8b8'],
    Cyber:['#110c1d','#21172f','#090611','#f0e6ff','#a498b7','#b77aff'],
    Graphite:['#282a2d','#373a40','#161719','#f0f0f0','#aeb0b5','#e8a65b'],
    'Carbon Pro':['#141619','#24272c','#08090b','#dfe4eb','#a4abb5','#edb45d'],
    'Ocean Pro':['#091b27','#142e3e','#06121a','#e1f4ff','#8ba8ba','#38c9e7'],
    Titanium:['#30343a','#454b53','#181b20','#f2f4f7','#b9c0c8','#b5d2ed'],
    Emerald:['#0c1915','#182d25','#07100d','#e0f5e8','#92b5a2','#4cdb91'],
    'Royal Purple':['#171125','#2a203e','#0b0813','#f0e7ff','#b2a3cb','#a88aff'],
    Crimson:['#1b1114','#302026','#0e080a','#ffe8eb','#c3a1aa','#f45c70'],
    Arctic:['#e5edf5','#f9fcff','#c8d7e5','#193247','#597185','#287bd4'],
    Champagne:['#eee8df','#fffaf2','#d6cbbc','#393027','#82766a','#a67b42'],
    'Neon Matrix':['#060e09','#102219','#020704','#d5ffe2','#78a68a','#42ff79'],
    'Solar Flare':['#20150e','#35251a','#100a06','#fff0de','#c5a78d','#ff963e'],
    Aurora:['#101c28','#203345','#080f1a','#e5f9ff','#9eb8c8','#6ce6c6'],
    Monochrome:['#111111','#252525','#000000','#f5f5f5','#999999','#eeeeee']
  };
  const modes=['Original','System',...Object.keys(palettes),'Custom'];
  const workspaces=['Original','Creator Studio','Cinema Studio','Podcast Studio','AI Studio','Broadcast Studio'];
  const defaults={workspace:'Original',theme:'Original',base:'Studio Dark',accent:'#53e0df',radius:6};
  const media=matchMedia('(prefers-color-scheme: light)');
  function normalize(v) {
    v=v||{};
    return {workspace:workspaces.includes(v.workspace)?v.workspace:'Original',theme:modes.includes(v.theme)?v.theme:defaults.theme,
      base:['Studio Dark','Light','Obsidian'].includes(v.base)?v.base:defaults.base,
      accent:/^#[0-9a-f]{6}$/i.test(v.accent||'')?v.accent:defaults.accent,
      radius:Number.isFinite(v.radius)?Math.max(0,Math.min(20,v.radius)):6};
  }
  function read(){try{return normalize(JSON.parse(localStorage.getItem(key)));}catch{return {...defaults};}}
  let state=read();
  const root=document.documentElement;
  function apply(){
    root.dataset.minuWorkspace=state.workspace;
    const theme=state.theme==='System'?(media.matches?'Light':'Studio Dark'):state.theme==='Custom'?state.base:state.theme;
    if(theme==='Original'){delete root.dataset.minuTheme;for(const k of ['bg','panel','canvas','fg','muted','accent','radius'])root.style.removeProperty('--minu-'+k);return;}
    const [bg,panel,canvas,fg,muted,accent]=palettes[theme];
    const values={bg,panel,canvas,fg,muted,accent:state.theme==='Custom'?state.accent:accent,radius:(state.theme==='Custom'?state.radius:6)+'px'};
    Object.entries(values).forEach(([k,v])=>root.style.setProperty('--minu-'+k,v));
    root.dataset.minuTheme=['Light','Arctic','Champagne'].includes(theme)?'light':'dark';
  }
  function save(v){const previous=state.workspace;state=normalize(v);try{localStorage.setItem(key,JSON.stringify(state));}catch{}apply();if(previous!==state.workspace)dispatchEvent(new CustomEvent('minu:workspace',{detail:state.workspace}));}
  apply();
  media.addEventListener('change',apply);
  addEventListener('storage',e=>{if(e.key===key||e.key===null){const previous=state.workspace;state=read();apply();if(previous!==state.workspace)dispatchEvent(new CustomEvent('minu:workspace',{detail:state.workspace}));}});
  function mount(target){
    const host=document.createElement('div');
    host.id='minu-appearance-control';
    const shadow=host.attachShadow({mode:'open'});
    shadow.innerHTML='<style>:host{display:block;font:13px system-ui;color:var(--minu-fg,#eee)}button,select,input{font:inherit}button,select{background:var(--minu-panel,#202126);color:inherit;border:1px solid #8888;border-radius:6px;padding:7px}button{cursor:pointer}dialog{background:var(--minu-panel,#202126);color:inherit;border:1px solid #8888;border-radius:10px;padding:16px;max-width:calc(100vw - 48px);width:280px}dialog::backdrop{background:#0007}label{display:grid;gap:5px;margin:10px 0}footer{display:flex;justify-content:space-between;gap:8px}</style><button type="button" aria-label="Appearance settings">Settings: Appearance</button><dialog aria-label="Appearance settings"><h2>Appearance</h2><label>Theme<select id="theme"></select></label><label>Workspace<select id="workspace"></select></label><section id="custom"><label>Base<select id="base"><option>Studio Dark</option><option>Light</option><option>Obsidian</option></select></label><label>Accent<input id="accent" type="color"></label><label>Corner radius<input id="radius" type="range" min="0" max="20"></label></section><footer><button id="reset">Reset appearance</button><button id="close">Done</button></footer></dialog>';
    const q=id=>shadow.getElementById(id), dialog=shadow.querySelector('dialog');
    for(const name of modes){const option=document.createElement('option');option.textContent=name;q('theme').append(option);}
    for(const name of workspaces){const option=document.createElement('option');option.textContent=name;q('workspace').append(option);}
    function sync(){for(const k of ['theme','workspace','base','accent','radius'])q(k).value=state[k];q('custom').hidden=state.theme!=='Custom';}
    shadow.querySelector('button').onclick=()=>{sync();dialog.showModal();};
    for(const k of ['theme','workspace','base','accent','radius'])q(k).addEventListener('input',()=>{save({...state,[k]:k==='radius'?Number(q(k).value):q(k).value});sync();});
    q('reset').onclick=()=>{save(defaults);sync();};
    q('close').onclick=()=>dialog.close();
    target.append(host);
  }
  function reconcile(){
    const target=document.querySelector('[data-minu-appearance-settings]');
    if(target && !target.querySelector('#minu-appearance-control')) mount(target);
  }
  function start(){reconcile();new MutationObserver(reconcile).observe(document.body,{childList:true,subtree:true});}
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',start,{once:true});else start();
})();
