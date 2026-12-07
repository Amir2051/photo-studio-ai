<script lang="ts">
  import Dialog from '../Dialog.svelte';
  import Icon from '../Icon.svelte';

  let { onclose }: { onclose: () => void } = $props();
  let step = $state(0);

  const steps = [
    {
      title: 'Bring your footage in',
      detail: 'Import video, audio, and still images into the Media panel. Your source files stay on this device; the editor works with local media.',
      action: 'Import footage',
      icon: 'importIcon'
    },
    {
      title: 'Build your edit',
      detail: 'Drag media onto the multitrack timeline. Trim clips, arrange tracks, shape transitions, and use the preview monitor to review your sequence.',
      action: 'Explore the timeline',
      icon: 'film'
    },
    {
      title: 'Create a highlight cut',
      detail: 'Open AutoClip in the lower panel. Prepare the local Whisper model, transcribe a video or import captions, review suggested ranges, then add only the highlights you approve.',
      action: 'Open AutoClip',
      icon: 'palette'
    }
  ] as const;

  function dismiss() {
    try {
      localStorage.setItem('minu-studio-onboarding-v1-complete', 'true');
    } catch {}
    onclose();
  }
</script>

<Dialog title="Your first edit in Minu Studio" description="A quick tour of the core video workflow. You can reopen this guide any time from the top bar." width={520} onclose={dismiss}>
  <div class="guide">
    <div class="progress" aria-label={`Step ${step + 1} of ${steps.length}`}>
      {#each steps as item, index}
        <span class:active={index === step} class:complete={index < step}></span>
      {/each}
    </div>
    <div class="step">
      <div class="step-icon"><Icon name={steps[step].icon} size={22} /></div>
      <p class="eyebrow">STEP {step + 1} OF {steps.length}</p>
      <h3>{steps[step].title}</h3>
      <p class="detail">{steps[step].detail}</p>
    </div>
    <div class="quick-tips">
      <div><Icon name="lock" size={14} /><span>Local-first editing: your source footage is not uploaded by the editor</span></div>
      <div><Icon name="save" size={14} /><span>Save a project file when you want a portable backup</span></div>
    </div>
  </div>
  {#snippet footer()}
    <button class="secondary" onclick={dismiss}>Skip guide</button>
    <div class="spacer"></div>
    {#if step > 0}
      <button class="secondary" onclick={() => (step -= 1)}>Back</button>
    {/if}
    {#if step < steps.length - 1}
      <button class="primary" onclick={() => (step += 1)}>Next</button>
    {:else}
      <button class="primary" onclick={dismiss}>Start editing</button>
    {/if}
  {/snippet}
</Dialog>

<style>
  .guide { display: flex; flex-direction: column; gap: 18px; }
  .progress { display: grid; grid-template-columns: repeat(3, 1fr); gap: 6px; }
  .progress span { height: 4px; border-radius: 4px; background: var(--bg-hover); }
  .progress span.active, .progress span.complete { background: var(--accent); }
  .step { min-height: 190px; padding: 20px; border: 1px solid var(--border); background: var(--bg-elevated); }
  .step-icon { color: var(--accent); margin-bottom: 14px; }
  .eyebrow { color: var(--text-muted); font: 10px var(--font-editor); letter-spacing: .08em; margin-bottom: 7px; }
  h3 { color: var(--text-primary); font-size: 18px; font-weight: 600; margin-bottom: 8px; }
  .detail { color: var(--text-secondary); font-size: 12.5px; line-height: 1.65; }
  .quick-tips { display: flex; flex-direction: column; gap: 8px; }
  .quick-tips div { display: flex; align-items: flex-start; gap: 8px; color: var(--text-muted); font-size: 11px; line-height: 1.5; }
  .quick-tips :global(svg) { color: var(--accent); flex-shrink: 0; }
  .spacer { flex: 1; }
  :global(.dialog-footer) { gap: 8px; }
  button { padding: 7px 12px; font-size: 12px; font-weight: 500; border: 1px solid var(--border); }
  button.secondary { color: var(--text-secondary); background: var(--bg-elevated); }
  button.primary { color: #111; background: var(--accent); border-color: var(--accent); }
</style>
