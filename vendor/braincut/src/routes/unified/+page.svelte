<script lang="ts">
  import { onMount } from 'svelte';
  import UnifiedStudio from '#lib/bridge/UnifiedStudio.svelte';
  import EditorPage from '#lib/EditorPage.svelte';
  import { createBridgeClient, type StudioSession } from '#lib/bridge/render-client.ts';
  import { getStudioAuth } from '#lib/ui/studioAuth.ts';
  import { importFiles } from '#lib/media/import.ts';
  import { ensureProjectForImport } from '#lib/editor/project-actions.ts';
  import { registerSource } from '#lib/media/sources.ts';
  import { get, set } from 'idb-keyval';
  import { scopedStore } from '#lib/storage/accountScope.ts';
  import type { SharedAsset } from '#lib/bridge/shared-project.ts';
  let session: StudioSession | null = null;
  let error = '';
  let loading = true;
  const getAuthToken = async () => (await getStudioAuth()).token;
  const client = createBridgeClient({ getAuthToken });
  // Mapping comes only from files actually downloaded from the verified owner's server library.
  const bindings = new Map<string,string>();
  const bindingStore=scopedStore("minu-bridge-bindings","bindings");
  async function bind(localId:string,assetId:string){bindings.set(localId,assetId);await set("asset-map",Object.fromEntries(bindings),bindingStore);}
  const resolveAsset = (m: { id: string }) => {
    const assetId=bindings.get(m.id);
    return assetId && session?.authorized_assets.some(a=>a.asset_id===assetId) ? { assetId } : null;
  };
  async function initialize(){
    loading=true;error='';
    try {
      const verified=await client.getSession();
      const auth=await getStudioAuth();
      if(auth.user.id!==verified.owner.owner_id)throw new Error('Session identity mismatch');
      const saved=await get<Record<string,string>>("asset-map",bindingStore);
      bindings.clear();
      for(const [id,assetId] of Object.entries(saved??{}))if(verified.authorized_assets.some(a=>a.asset_id===assetId))bindings.set(id,assetId);
      session=verified;
    }
    catch { error='Could not verify your Studio session. Sign in from the Minu Studio host, or ask the administrator to configure the bridge.';session=null; }
    finally { loading=false; }
  }
  async function importAuthorized(asset: SharedAsset) {
    if(!session?.authorized_assets.some(a=>a.asset_id===asset.asset_id))throw new Error('Asset is not in your authorized library.');
    const file=await client.downloadAsset(asset);
    ensureProjectForImport('Created project for authorized server asset.');
    const items=await importFiles([file]);
    const item=items.find(m=>m.status==='ready');
    if(!item)throw new Error('Editor could not decode the authorized file.');
    await bind(item.id,asset.asset_id);
  }
  async function rehydrateDraftAsset(asset:SharedAsset){
    if(!session?.authorized_assets.some(a=>a.asset_id===asset.asset_id))throw new Error('Draft contains an unauthorized asset.');
    const file=await client.downloadAsset(asset);
    const mediaId=crypto.randomUUID();
    registerSource(mediaId,{file});
    await bind(mediaId,asset.asset_id);
    return {id:mediaId,name:asset.label??asset.asset_id,kind:asset.kind,duration:asset.duration_s??0,width:asset.width??0,height:asset.height??0,mimeType:file.type};
  }
  onMount(()=>{void initialize();});
</script>
<svelte:head><title>Minu Unified Studio</title><meta name="referrer" content="no-referrer" /></svelte:head>
{#if loading}
  <main class="unified-gate" aria-live="polite"><h1>Minu Studio</h1><p>Verifying your studio session…</p></main>
{:else if !session}
  <main class="unified-gate"><h1>Minu Studio</h1><p role="alert">{error}</p><button on:click={initialize}>Retry sign-in</button><a href="../">Open the local editor instead</a></main>
{:else}
  <main class="production-unified">
    <UnifiedStudio owner={session.owner} authorizedAssets={session.authorized_assets} {resolveAsset} {getAuthToken}
      testMode={session.test_mode} privateUploadEnabled={session.private_upload_enabled} directorAvailable={session.director_available}
      onImportAuthorized={importAuthorized} onRehydrateDraftAsset={rehydrateDraftAsset}>
      <svelte:fragment slot="editor"><EditorPage /></svelte:fragment>
    </UnifiedStudio>
  </main>
{/if}
<style>
  .unified-gate{max-width:640px;margin:3rem auto;padding:1rem;display:grid;gap:.8rem}
  .production-unified{min-height:100vh;padding:.5rem}
</style>
