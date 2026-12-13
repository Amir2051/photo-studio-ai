<script lang="ts">
  import { onMount } from 'svelte';

  type RangeCapability = { min: number; max: number; step?: number; value: number };
  type ChoiceCapability = { choices: string[]; value: string };
  type Capability = RangeCapability | ChoiceCapability;
  type CompanionDevice = {
    id: string;
    adapterId: string;
    label: string;
    model: string;
    connected: boolean;
    capabilities: Record<string, Capability>;
  };
  type DeviceResponse = { devices: CompanionDevice[]; adapters: Array<{ id: string; name: string }> };

  const baseUrl = 'http://127.0.0.1:43820';
  const storageKey = 'minu-camera-companion-token-v1';
  let token = $state('');
  let pairingCode = $state('');
  let devices = $state<CompanionDevice[]>([]);
  let adapters = $state<Array<{ id: string; name: string }>>([]);
  let available = $state(false);
  let busy = $state(false);
  let message = $state('Checking for the local camera companion…');

  onMount(() => {
    token = localStorage.getItem(storageKey) || '';
    void refresh();
  });

  async function request(path: string, init: RequestInit = {}, authenticate = true) {
    const headers = new Headers(init.headers);
    if (init.body) headers.set('content-type', 'application/json');
    if (authenticate && token) headers.set('authorization', `Bearer ${token}`);
    const response = await fetch(baseUrl + path, { ...init, headers, mode: 'cors', credentials: 'omit', cache: 'no-store' });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(body.error || `Companion request failed (${response.status}).`);
    return body;
  }

  async function refresh() {
    busy = true;
    try {
      await request('/v1/status', {}, false);
      available = true;
    } catch (error) {
      available = false;
      devices = [];
      message = error instanceof Error
        ? `${error.message} Start Minu Camera Companion on this computer.`
        : 'Could not reach the local camera companion. Start it on this computer.';
      busy = false;
      return;
    }
    if (!token) {
      devices = [];
      message = 'Companion found. Enter its one-time code to pair this browser.';
      busy = false;
      return;
    }
    try {
      const result = await request('/v1/devices') as DeviceResponse;
      devices = result.devices;
      adapters = result.adapters;
      message = devices.length ? 'Paired with the local camera companion.' : 'Paired. No camera adapters are connected yet.';
    } catch (error) {
      devices = [];
      const detail = error instanceof Error ? error.message : 'Companion authorization failed.';
      if (detail.includes('Pair this Studio browser')) {
        localStorage.removeItem(storageKey);
        token = '';
        message = 'This browser pairing expired or was revoked. Enter a new one-time code to pair again.';
      } else message = detail;
    } finally {
      busy = false;
    }
  }

  async function pair() {
    if (!pairingCode.trim()) return;
    busy = true;
    try {
      const result = await request('/v1/pair', {
        method: 'POST',
        body: JSON.stringify({ code: pairingCode.trim() }),
      }, false);
      token = result.token;
      localStorage.setItem(storageKey, token);
      pairingCode = '';
      await refresh();
    } catch (error) {
      message = error instanceof Error ? error.message : 'Could not pair with the local companion.';
    } finally {
      busy = false;
    }
  }

  async function disconnect() {
    if (!token) return;
    busy = true;
    try {
      await request('/v1/pairing', { method: 'DELETE' });
      localStorage.removeItem(storageKey);
      token = '';
      devices = [];
      message = 'This browser has been unpaired.';
    } catch (error) {
      message = error instanceof Error ? error.message : 'Could not unpair this browser.';
    } finally {
      busy = false;
    }
  }

  function controlLabel(key: string) {
    return key.replace(/([A-Z])/g, ' $1').replace(/^./, (letter) => letter.toUpperCase());
  }

  async function setControl(device: CompanionDevice, key: string, value: string | number) {
    const capability = device.capabilities[key];
    if (!capability) return;
    const prior = capability.value;
    capability.value = value;
    devices = [...devices];
    try {
      const result = await request(`/v1/devices/${encodeURIComponent(device.id)}/controls`, {
        method: 'POST',
        body: JSON.stringify({ controls: { [key]: value } }),
      });
      devices = devices.map((entry) => entry.id === result.device.id ? result.device : entry);
      message = `${device.label}: ${key} updated.`;
    } catch (error) {
      capability.value = prior;
      devices = [...devices];
      message = error instanceof Error ? error.message : 'Camera control could not be applied.';
    }
  }
</script>

<details class="companion">
  <summary>LOCAL CAMERA COMPANION <span>{available ? (token ? 'PAIRED' : 'FOUND') : 'NOT RUNNING'}</span></summary>
  <div class="companion-actions">
    <p>{message}</p>
    <div class="buttons">
      <button type="button" onclick={refresh} disabled={busy}>Refresh</button>
      {#if token}<button type="button" class="secondary" onclick={disconnect} disabled={busy}>Unpair this browser</button>{/if}
    </div>
  </div>
  {#if available && !token}
    <form onsubmit={(event) => { event.preventDefault(); void pair(); }}>
      <label for="companion-pairing-code">One-time pairing code</label>
      <div class="pair-row">
        <input id="companion-pairing-code" bind:value={pairingCode} autocomplete="one-time-code" placeholder="Printed by the companion" maxlength="14"/>
        <button type="submit" disabled={busy || !pairingCode.trim()}>Pair</button>
      </div>
      <small>The code appears in the companion terminal and expires after five minutes.</small>
    </form>
  {/if}
  {#if token && devices.length}
    <div class="device-list">
      {#each devices as device (device.id)}
        <section class="device">
          <header><strong>{device.label}</strong><span>{device.model} · {device.connected ? 'Connected' : 'Disconnected'}</span></header>
          {#each Object.entries(device.capabilities) as [key, capability] (key)}
            <label class="control">
              <span>{controlLabel(key)}<output>{capability.value}</output></span>
              {#if 'choices' in capability}
                <select value={capability.value} disabled={!device.connected} onchange={(event) => setControl(device, key, event.currentTarget.value)}>
                  {#each capability.choices as choice (choice)}<option value={choice}>{choice}</option>{/each}
                </select>
              {:else}
                <input type="range" min={capability.min} max={capability.max} step={capability.step || 0.01} value={capability.value} disabled={!device.connected} onchange={(event) => setControl(device, key, Number(event.currentTarget.value))}/>
              {/if}
            </label>
          {/each}
          <small>Adapter: {adapters.find((adapter) => adapter.id === device.adapterId)?.name || device.adapterId}</small>
        </section>
      {/each}
    </div>
  {/if}
  <small class="security-note">This browser connects only to the companion on this computer. Unpair to revoke its local access token.</small>
</details>

<style>
  .companion{display:grid;gap:9px;padding:10px;border:1px solid var(--border);border-radius:7px;background:var(--bg-elevated)}
  .companion>summary{display:flex;justify-content:space-between;gap:12px;cursor:pointer;font:700 9px var(--font-editor);letter-spacing:.08em;color:var(--text-primary)}
  .companion>summary span{font:9px var(--font-editor);color:var(--text-muted)}
  .companion-actions{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap}
  .companion p,.companion small{margin:0;font-size:9px;color:var(--text-muted);line-height:1.5}
  .buttons,.pair-row{display:flex;gap:6px;align-items:center}
  .companion button{padding:6px 8px;border:1px solid var(--accent);border-radius:4px;background:var(--accent);color:white;font-size:9px}
  .companion button.secondary{border-color:var(--border);background:var(--bg-surface);color:var(--text-secondary)}
  .companion button:disabled{opacity:.5}
  .companion form{display:grid;gap:6px}
  .companion form>label,.control{font-size:9px;color:var(--text-secondary)}
  .pair-row input{min-width:0;flex:1;padding:6px;border:1px solid var(--border);border-radius:4px;background:var(--bg-surface);color:var(--text-primary);font:10px var(--font-editor)}
  .device-list{display:grid;gap:8px}
  .device{display:grid;gap:8px;padding:9px;border:1px solid var(--border);border-radius:6px;background:var(--bg-surface)}
  .device header,.control>span{display:flex;justify-content:space-between;gap:8px}
  .device header strong{font-size:10px;color:var(--text-primary)}
  .device header span,.control output{font-size:9px;color:var(--text-muted)}
  .control{display:grid;gap:5px}
  .control>input{width:100%;accent-color:var(--accent)}
  .control select{padding:5px;background:var(--bg-elevated);border:1px solid var(--border);border-radius:4px;color:var(--text-primary)}
  .security-note{border-top:1px solid var(--border);padding-top:7px}
</style>
