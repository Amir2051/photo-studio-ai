<script lang="ts">
  import { writable } from 'svelte/store';
  import { get } from 'svelte/store';
  import { project, loadProject } from '#lib/project/store.ts';
  import { createBridgeClient } from '#lib/bridge/render-client.ts';
  import { createDefaultDirectorRegistry, type DirectorContext } from '#lib/bridge/director.ts';
  import { createStudioShell, SECTIONS, type Section } from '#lib/bridge/studio-shell.ts';
  import { exportProject, importProject, type AssetResolver } from '#lib/bridge/adapter.ts';
  import { ASPECTS, aspectToCanvas } from '#lib/bridge/cinema-presets.ts';
  import type { SharedAsset, Owner, MinuEditProjectV1 } from '#lib/bridge/shared-project.ts';

  // The host supplies the verified owner, the authorized asset manifest, and an asset resolver
  // (maps a local media item → its opaque authorized asset_id). In preview these come from the
  // dev session; in production the Node gateway derives the owner itself and re-stamps it.
  export let owner: Owner;
  export let authorizedAssets: SharedAsset[] = [];
  export let resolveAsset: AssetResolver = () => null;
  export let getAuthToken: (() => string | null | Promise<string | null>) | undefined = undefined;

  const client = createBridgeClient({ getAuthToken });
  export let testMode = true;
  export let privateUploadEnabled = false;
  export let directorAvailable = false;
  export let onImportAuthorized: ((asset:SharedAsset)=>Promise<void>) | undefined = undefined;
  export let onRehydrateDraftAsset: ((asset:SharedAsset)=>Promise<{id:string,name:string,kind:SharedAsset['kind'],duration:number,width:number,height:number,mimeType:string}>) | undefined = undefined;
  const registry = createDefaultDirectorRegistry({serverPropose: directorAvailable ? (brief) => client.proposeDirector(brief) : undefined});

  let aspectId = 'vertical';
  $: canvas = aspectToCanvas(aspectId);
  // Build the director context eagerly (not in a reactive `$:`), because the shell is created
  // during top-level script init — before reactive statements run. Props (owner, authorizedAssets)
  // are already bound here.
  const context: DirectorContext = { owner, authorizedAssets, canvas: { ...aspectToCanvas(aspectId), fps: 30 } };

  const shell = createStudioShell({ client, registry, context, defaultProvider: 'rz-local' });
  const ui = writable(shell.getState());
  shell.subscribe((s) => ui.set(s));
  $: shell && (shell as any); // keep reference

  let brief = '';
  let syntheticChoice = '';
  let audienceChoice = '';
  let libraryMsg = '';
  async function importAuthorized(a:SharedAsset){
    try{if(!onImportAuthorized)return;await onImportAuthorized(a);libraryMsg='Asset imported into the editor.';shell.setSection('record');}catch(e){libraryMsg=e instanceof Error?e.message:'Import failed.';}
  }
  $: context.canvas={ ...canvas, fps:30 };
  let videoEl: HTMLVideoElement | undefined;

  function pick(section: Section) { shell.setSection(section); }
  async function propose() { if (brief.trim()) await shell.propose(brief.trim()); }
  async function approve() { await shell.approveRender(); }
  async function exportTimeline() {
    const p = get(project);
    if (!p) { return; }
    const res = exportProject(p, { owner, resolveAsset });
    await shell.renderProject(res.doc as any, res.issues);
  }
  async function publish() {
    if(!testMode && (!privateUploadEnabled || !syntheticChoice || !audienceChoice))return;
    await shell.publish({ title:brief || 'Untitled',visibility:'private',contains_synthetic_media:syntheticChoice==='yes',made_for_kids:audienceChoice==='yes' });
  }
  function seek(t: number) { if (videoEl) videoEl.currentTime = t; }

  // Genuine save/reopen: export the REAL braincut project to the shared format and persist it
  // per-owner in localStorage; reopen imports it back into the store. Survives a page reload.
  let draftMsg = '';
  const draftKey = `minu-draft-${owner.tenant_id}-${owner.owner_id}`;
  function saveDraft() {
    const p = get(project);
    if (!p) { draftMsg = 'Nothing to save'; return; }
    const res = exportProject(p, { owner, resolveAsset });
    if (!res.ok || !res.doc) { draftMsg = 'Cannot save: ' + (res.issues[0]?.message ?? 'invalid project'); return; }
    try { localStorage.setItem(draftKey, JSON.stringify(res.doc)); draftMsg = `Draft saved (${res.doc.timeline.tracks.reduce((n, t) => n + t.clips.length, 0)} clips)`; }
    catch (e) { draftMsg = 'Save failed: ' + (e instanceof Error ? e.message : String(e)); }
  }
  async function restoreDocument(doc:MinuEditProjectV1){
    if(doc.owner.tenant_id!==owner.tenant_id||doc.owner.owner_id!==owner.owner_id)throw new Error('Draft belongs to a different owner.');
    if(doc.assets.some(a=>!authorizedAssets.some(x=>x.asset_id===a.asset_id)))throw new Error('Draft contains an asset no longer authorized.');
    const info=new Map<string,{id:string,name:string,kind:SharedAsset['kind'],duration:number,width:number,height:number,mimeType:string}>();
    for(const a of doc.assets){
      const item=onRehydrateDraftAsset ? await onRehydrateDraftAsset(a) : {id:a.asset_id,name:a.label??a.asset_id,kind:a.kind,duration:a.duration_s??0,width:a.width??0,height:a.height??0,mimeType:a.mime??''};
      info.set(a.asset_id,item);
    }
    loadProject(importProject(doc,a=>info.get(a.asset_id) ?? null));
  }
  async function editProposal(){
    if(!$ui.proposal)return;
    try{await restoreDocument($ui.proposal.project);shell.setSection('record');}catch(e){draftMsg=e instanceof Error?e.message:'Cannot open proposal.';}
  }
  async function reopenDraft() {
    let raw: string | null = null;
    try { raw = localStorage.getItem(draftKey); } catch { /* storage blocked */ }
    if (!raw) { draftMsg = 'No saved draft'; return; }
    try {
      const doc = JSON.parse(raw);
      await restoreDocument(doc);
      draftMsg = `Draft reopened (${doc.timeline.tracks.reduce((n: number, t: { clips: unknown[] }) => n + t.clips.length, 0)} clips)`;
    } catch (e) { draftMsg = 'Reopen failed: ' + (e instanceof Error ? e.message : String(e)); }
  }
</script>

<div class="unified-studio">
  <nav class="nav" aria-label="Studio sections">
    {#each SECTIONS as s}
      <button class="nav-item" class:active={$ui.section === s.id} on:click={() => pick(s.id)}>{s.label}</button>
    {/each}
  </nav>

  <main class="panel" class:editor-panel={$ui.section === 'record'}>
    {#if $ui.section === 'record'}
      <section class="record-editor"><slot name="editor"><h2>Record &amp; Edit</h2><p class="hint">Editor surface is not mounted in this test shell.</p></slot></section>
    {:else if $ui.section === 'director'}
      <section>
        <h2>AI Director</h2>
        <label>Model
          <select bind:value={$ui.providerId} on:change={(e) => shell.setProvider((e.target as HTMLSelectElement).value)}>
            {#each registry.list() as p}
              <option value={p.id} disabled={!p.available()}>{p.label}{p.available() ? '' : ' — disabled'}</option>
            {/each}
          </select>
        </label>
        <textarea bind:value={brief} placeholder="Describe the cut you want…" rows="3"></textarea>
        <button on:click={propose} disabled={$ui.status === 'proposing'}>Propose</button>
        {#if draftMsg}<p class="draft-msg">{draftMsg}</p>{/if}
        {#if $ui.status === 'proposed' && $ui.proposal}
          <div class="proposal">
            <p>{$ui.proposal.shots.length} shots proposed. Review, then approve to render.</p>
            <ol>{#each $ui.proposal.shots as sh}<li>{sh.asset_id} · {sh.seconds}s{sh.caption ? ` — “${sh.caption}”` : ''}</li>{/each}</ol>
            <button class="approve" on:click={approve}>Approve & render</button>
            <button on:click={editProposal}>Edit proposed timeline</button>
            <button on:click={() => shell.discardProposal()}>Discard</button>
          </div>
        {/if}
      </section>
    {:else if $ui.section === 'cinema'}
      <section>
        <h2>Cinema Studio</h2>
        <label>Aspect
          <select bind:value={aspectId}>{#each ASPECTS as a}<option value={a.id}>{a.label}</option>{/each}</select>
        </label>
        <p>Canvas: {canvas.width}×{canvas.height} ({canvas.aspect_ratio})</p>
        <p class="hint">Tag shots with camera / framing / color / lighting, then hand the board to the Director.</p>
      </section>
    {:else if $ui.section === 'library'}
      <section>
        <h2>Media Library</h2>
        <ul>{#each authorizedAssets as a}<li>{a.label ?? a.asset_id} · {a.kind}{a.duration_s ? ` · ${a.duration_s}s` : ''}{#if onImportAuthorized}<button on:click={() => importAuthorized(a)}>Import into editor</button>{/if}</li>{/each}</ul>
        {#if !authorizedAssets.length}<p class="hint">No authorized assets yet. A server-side owner asset registration is required.</p>{/if}
        {#if libraryMsg}<p>{libraryMsg}</p>{/if}
      </section>
    {:else if $ui.section === 'timeline'}
      <section>
        <h2>Timeline</h2>
        <button on:click={exportTimeline}>Export current edit → render</button>
        <button on:click={saveDraft}>Save draft</button>
        <button on:click={reopenDraft}>Reopen draft</button>
        {#if draftMsg}<p class="draft-msg">{draftMsg}</p>{/if}
        {#if $ui.issues?.length}<ul class="issues">{#each $ui.issues as i}<li>{i.message}</li>{/each}</ul>{/if}
      </section>
    {:else if $ui.section === 'publish'}
      <section>
        <h2>Publish</h2>
        {#if !testMode}
          <label>Realistic AI-generated or altered media? <select bind:value={syntheticChoice}><option value="">Choose</option><option value="yes">Yes — disclose</option><option value="no">No</option></select></label>
          <label>Made for kids? <select bind:value={audienceChoice}><option value="">Choose</option><option value="yes">Yes</option><option value="no">No</option></select></label>
          {#if !privateUploadEnabled}<p class="hint">Private YouTube upload is not enabled by the administrator.</p>{/if}
        {/if}
        <button on:click={publish} disabled={!$ui.mediaName || (!testMode && (!privateUploadEnabled || !syntheticChoice || !audienceChoice)) || $ui.status==='publishing'}>Publish (private)</button>
        {#if $ui.receipt}
          {#if $ui.receipt.test_mode}<p class="mock">Mock receipt — published: {String($ui.receipt.published)}, test mode: {String($ui.receipt.test_mode)}</p>
          {:else}<p>Private upload: {$ui.receipt.upload_status ?? 'unknown'}. Not public.</p>
          {#if $ui.receipt.studio_url}<a href={$ui.receipt.studio_url} target="_blank" rel="noopener noreferrer">Open in YouTube Studio</a>{/if}
          {#if $ui.receipt.upload_status==='queued'||$ui.receipt.upload_status==='running'}<button on:click={() => shell.refreshUpload()}>Refresh upload status</button>{/if}
          {#if $ui.receipt.upload_status==='unknown'}<p class="err">Check YouTube Studio before retrying. Do not create a duplicate upload.</p>{/if}
          {/if}
        {/if}
      </section>
    {:else}
      <section><h2>{SECTIONS.find((s) => s.id === $ui.section)?.label}</h2><p class="hint">Record and edit tools live here (existing Minu surfaces).</p></section>
    {/if}

    {#if $ui.section !== 'record'}<aside class="preview">
      <h3>Preview</h3>
      {#if $ui.status === 'rendering'}<p>Rendering… {$ui.job?.stage ?? $ui.job?.status ?? ''}</p>{/if}
      {#if $ui.status === 'error'}<p class="err">{$ui.error}</p>{/if}
      {#if $ui.mediaUrl}
        <video bind:this={videoEl} src={$ui.mediaUrl} controls preload="metadata" playsinline>
          <track kind="captions" />
        </video>
        <div class="seek"><button on:click={() => seek(0)}>⏮ Start</button><button on:click={() => seek(9)}>Seek 9s</button>{#if !testMode}<button on:click={() => shell.refreshPreview()}>Refresh private preview</button>{/if}</div>
      {/if}
    </aside>{/if}
  </main>
</div>

<style>
  .unified-studio { display: grid; grid-template-columns: 200px 1fr; gap: 1rem; min-height: 100%; }
  .nav { display: flex; flex-direction: column; gap: .25rem; }
  .nav-item { text-align: left; padding: .5rem .75rem; border: 0; background: transparent; border-radius: 8px; cursor: pointer; }
  .nav-item.active { background: var(--accent, #2b2b3a); color: #fff; }
  .panel { display: grid; grid-template-columns: 1fr 360px; gap: 1rem; }
  .editor-panel { grid-template-columns: minmax(0,1fr); }
  .record-editor { min-width:0; overflow:auto; min-height:600px; }
  .approve { background: #1f8f4e; color: #fff; }
  .err { color: #c0392b; } .hint { opacity: .7; } .mock { color: #1f8f4e; }
  video { width: 100%; border-radius: 10px; background: #000; }
  @media (max-width: 820px) { .unified-studio { grid-template-columns: 1fr; } .panel { grid-template-columns: 1fr; } }
</style>
