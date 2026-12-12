<script lang="ts">
 import { onMount } from 'svelte';
 type Prefs={theme:string;workspace:string;base:string;accent:string;radius:number};
 type Engine={modes:string[];workspaces:string[];read:()=>Prefs;save:(p:Prefs)=>void;defaults:Prefs};
 let engine=$state<Engine>();
 let prefs=$state<Prefs>();
 onMount(async()=>{await import('../../../../../../src/lib/minu-appearance.js');engine=(window as unknown as {minuAppearance:Engine}).minuAppearance;prefs=engine.read();});
 function update(patch:Partial<Prefs>){if(engine&&prefs){prefs={...prefs,...patch};engine.save(prefs);}}
</script>
{#if engine && prefs}
<div style="display:grid;gap:8px">
<label>Theme <select value={prefs.theme} onchange={e=>update({theme:e.currentTarget.value})}>{#each engine.modes as t}<option>{t}</option>{/each}</select></label>
<label>Workspace <select value={prefs.workspace} onchange={e=>update({workspace:e.currentTarget.value})}>{#each engine.workspaces as t}<option>{t}</option>{/each}</select></label>
{#if prefs.theme==='Custom'}
<label>Base <select value={prefs.base} onchange={e=>update({base:e.currentTarget.value})}>{#each ['Studio Dark','Light','Obsidian'] as t}<option>{t}</option>{/each}</select></label>
<label>Accent <input type="color" value={prefs.accent} oninput={e=>update({accent:e.currentTarget.value})}/></label>
<label>Radius <input type="range" min="0" max="20" value={prefs.radius} oninput={e=>update({radius:Number(e.currentTarget.value)})}/></label>
{/if}
<button onclick={()=>engine&&update(engine.defaults)}>Reset appearance</button>
</div>
{/if}
