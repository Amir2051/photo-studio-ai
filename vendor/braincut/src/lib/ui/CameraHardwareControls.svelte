<script lang="ts">
  type RangeValue = { min: number; max: number; step?: number };
  type NumericControl = { kind: 'range'; key: string; label: string; min: number; max: number; step: number; value: number };
  type ChoiceControl = { kind: 'choice'; key: string; label: string; choices: string[]; value: string };
  type CameraControl = NumericControl | ChoiceControl;

  let { track = null }: { track?: MediaStreamTrack | null } = $props();
  let controls = $state<CameraControl[]>([]);
  let status = $state('');

  const numericDefinitions = [
    ['zoom', 'Optical / digital zoom'],
    ['pan', 'Pan'],
    ['tilt', 'Tilt'],
    ['exposureCompensation', 'Exposure compensation'],
    ['exposureTime', 'Exposure time'],
    ['iso', 'ISO'],
    ['focusDistance', 'Focus distance'],
    ['whiteBalanceTemperature', 'White balance temperature'],
    ['brightness', 'Hardware brightness'],
    ['contrast', 'Hardware contrast'],
    ['saturation', 'Hardware saturation'],
    ['sharpness', 'Sharpness'],
  ] as const;
  const choiceDefinitions = [
    ['focusMode', 'Focus mode'],
    ['exposureMode', 'Exposure mode'],
    ['whiteBalanceMode', 'White balance'],
  ] as const;

  function asRecord(value: unknown): Record<string, unknown> {
    return value && typeof value === 'object' ? value as Record<string, unknown> : {};
  }

  function readControls(activeTrack: MediaStreamTrack | null): CameraControl[] {
    if (!activeTrack || activeTrack.readyState !== 'live' || !activeTrack.getCapabilities) return [];
    try {
      const capabilities = asRecord(activeTrack.getCapabilities());
      const settings = asRecord(activeTrack.getSettings());
      const result: CameraControl[] = [];
      for (const [key, label] of numericDefinitions) {
        const range = asRecord(capabilities[key]) as unknown as RangeValue;
        if (!Number.isFinite(range.min) || !Number.isFinite(range.max) || range.max <= range.min) continue;
        const current = Number(settings[key]);
        result.push({
          kind: 'range', key, label, min: range.min, max: range.max,
          step: range.step && range.step > 0 ? range.step : (range.max - range.min) / 100,
          value: Number.isFinite(current) ? Math.min(range.max, Math.max(range.min, current)) : range.min,
        });
      }
      for (const [key, label] of choiceDefinitions) {
        const choices = capabilities[key];
        if (!Array.isArray(choices) || !choices.length) continue;
        const current = String(settings[key] ?? choices[0]);
        result.push({ kind: 'choice', key, label, choices: choices.map(String), value: current });
      }
      return result;
    } catch {
      return [];
    }
  }

  $effect(() => {
    controls = readControls(track);
    status = '';
  });

  async function applyControl(key: string, value: string | number) {
    if (!track || track.readyState !== 'live') return;
    try {
      await track.applyConstraints({ advanced: [{ [key]: value }] as MediaTrackConstraintSet[] });
      const actual = asRecord(track.getSettings())[key];
      controls = controls.map((control) => control.key === key
        ? { ...control, value: typeof actual === 'number' || typeof actual === 'string' ? actual : value } as CameraControl
        : control);
      status = 'Camera setting applied.';
    } catch {
      status = 'This camera or browser could not apply that hardware setting.';
    }
  }
</script>

<details class="hardware-controls">
  <summary>CAMERA HARDWARE CONTROLS <span>{controls.length ? controls.length + ' available' : 'UVC camera'}</span></summary>
  {#if controls.length}
    <div class="hardware-grid">
      {#each controls as control (control.key)}
        {#if control.kind === 'range'}
          <label>
            <span>{control.label}<output>{Number(control.value).toFixed(2)}</output></span>
            <input type="range" min={control.min} max={control.max} step={control.step} value={control.value} onchange={(event) => applyControl(control.key, Number(event.currentTarget.value))}/>
          </label>
        {:else}
          <label>
            <span>{control.label}</span>
            <select value={control.value} onchange={(event) => applyControl(control.key, event.currentTarget.value)}>
              {#each control.choices as choice (choice)}<option value={choice}>{choice}</option>{/each}
            </select>
          </label>
        {/if}
      {/each}
    </div>
    <small>{status || 'Only controls exposed by this camera and browser appear here. These change the camera hardware.'}</small>
  {:else}
    <p class="hardware-empty">The camera feed is connected. This browser does not expose adjustable hardware controls for this device. OBSBOT PTZ and mirrorless camera tether controls need a model-specific local driver.</p>
  {/if}
</details>

<style>
  .hardware-controls{display:grid;gap:9px;padding:10px;border:1px solid var(--border);border-radius:7px;background:var(--bg-elevated)}
  .hardware-controls>summary{display:flex;justify-content:space-between;gap:12px;cursor:pointer;font:700 9px var(--font-editor);letter-spacing:.08em;color:var(--text-primary)}
  .hardware-controls>summary span{font:9px var(--font-editor);color:var(--text-muted)}
  .hardware-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:9px}
  .hardware-grid label{display:grid;gap:5px;font-size:9px;color:var(--text-secondary)}
  .hardware-grid label>span{display:flex;justify-content:space-between;gap:8px}
  .hardware-grid output{font:9px var(--font-editor);color:var(--accent)}
  .hardware-grid input[type=range]{width:100%;accent-color:var(--accent)}
  .hardware-grid select{min-width:0;padding:6px;background:var(--bg-surface);border:1px solid var(--border);border-radius:4px;color:var(--text-primary);font-size:10px}
  .hardware-controls small,.hardware-empty{margin:0;font-size:9px;color:var(--text-muted);line-height:1.5}
</style>
