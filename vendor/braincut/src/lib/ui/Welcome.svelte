<script lang="ts">
  import Logo from './Logo.svelte';
  import Icon from './Icon.svelte';
  import { dialog } from '#lib/stores/app.ts';
  import type { RecentProject } from '#lib/project/persistence.ts';

  let {
    recents = [],
    onopen,
    onopenfile,
    onimport,
    oncamera,
    onphonecamera
  }: {
    recents?: RecentProject[];
    onopen: (id: string) => void;
    onopenfile: () => void;
    onimport: () => void;
    oncamera: () => void;
    onphonecamera: () => void;
  } = $props();

  function sequences(count: number): string {
    return `${count} ${count === 1 ? 'sequence' : 'sequences'}`;
  }

  function when(time: number): string {
    const days = Math.floor((Date.now() - time) / 86400000);
    if (days <= 0) return 'today';
    if (days === 1) return 'yesterday';
    if (days < 30) return `${days} days ago`;
    const months = Math.floor(days / 30);
    return months === 1 ? 'a month ago' : `${months} months ago`;
  }
</script>

<div class="welcome-state">
  <div class="welcome-content">
    <div class="welcome-icon"><Logo size={44} /></div>
    <h1 class="welcome-title">Minu Studio</h1>
    <p class="welcome-desc">
      Professional video editing, with real multitrack tools. Import footage, arrange clips, cut and trim precisely, mix audio, apply effects and export your finished video. Your media stays on this device.
    </p>

    <div class="welcome-actions">
      <button class="welcome-btn primary phone-camera-cta" onclick={onphonecamera}>
        Connect phone camera · show QR code
      </button>
      <button class="welcome-btn secondary" onclick={onimport}>
        <Icon name="importIcon" size={14} />
        Import footage
      </button>
      <button class="welcome-btn secondary" onclick={oncamera}>
        Connect built-in camera
      </button>
      <button class="welcome-btn secondary" onclick={() => dialog.set({ kind: 'new-project' })}>
        <Icon name="plus" size={14} />
        Create blank project
      </button>
      <button class="welcome-btn secondary" onclick={onopenfile}>
        <Icon name="folder" size={14} />
        Open project file
      </button>
    </div>

    {#if recents.length > 0}
      <div class="recents">
        <h2 class="recents-heading">Recent</h2>
        {#each recents as recent (recent.id)}
          <button class="recent" onclick={() => onopen(recent.id)}>
            <Icon name="film" size={14} />
            <span class="recent-name">{recent.name}</span>
            <span class="recent-when">{sequences(recent.sequenceCount)} &middot; {when(recent.modifiedAt)}</span>
          </button>
        {/each}
      </div>
    {/if}

    <p class="welcome-hint">Import footage to start editing immediately, or create a blank project first. Your media stays on this device.</p>
  </div>
</div>

<style>
  .welcome-state {
    flex: 1;
    display: flex;
    align-items: center;
    justify-content: center;
    overflow-y: auto;
    padding: 32px 20px;
    background: var(--bg-deep);
  }

  .welcome-content {
    text-align: center;
    max-width: 560px;
    width: 100%;
  }

  .welcome-icon {
    margin: 0 auto 16px;
    display: flex;
    align-items: center;
    justify-content: center;
    color: var(--accent);
  }

  .welcome-title {
    font-family: var(--font-brand);
    font-style: italic;
    font-size: 26px;
    font-weight: 400;
    color: var(--text-primary);
    margin-bottom: 6px;
  }

  .welcome-desc {
    color: var(--text-secondary);
    font-size: 13px;
    line-height: 1.6;
    margin-bottom: 24px;
  }

  .welcome-actions {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 8px;
    margin-bottom: 24px;
    flex-wrap: wrap;
  }

  .welcome-btn {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 8px 16px;
    font-size: 13px;
    font-weight: 500;
  }

  .welcome-btn.primary {
    background: var(--accent);
    color: #111;
  }

  .welcome-btn.primary:hover {
    background: var(--accent-hover);
  }

  .welcome-btn.phone-camera-cta {
    min-height: 42px;
    padding-inline: 20px;
    font-weight: 650;
    box-shadow: 0 0 0 1px color-mix(in srgb, var(--accent) 35%, transparent);
  }

  .welcome-btn.secondary {
    background: var(--bg-surface);
    color: var(--text-secondary);
    border: 1px solid var(--border);
  }

  .welcome-btn.secondary:hover {
    background: var(--bg-hover);
    color: var(--text-primary);
  }

  .recents {
    text-align: left;
    border: 1px solid var(--border);
    background: var(--bg-surface);
    margin-bottom: 20px;
  }

  .recents-heading {
    font-size: 10px;
    font-weight: 500;
    font-family: var(--font-editor);
    text-transform: uppercase;
    letter-spacing: 0.05em;
    color: var(--text-muted);
    padding: 6px 10px;
    border-bottom: 1px solid var(--border);
  }

  .recent {
    display: flex;
    align-items: center;
    gap: 8px;
    width: 100%;
    padding: 7px 10px;
    font-size: 12px;
    color: var(--text-secondary);
    text-align: left;
  }

  .recent:hover {
    background: var(--bg-hover);
    color: var(--text-primary);
  }

  .recent-name {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .recent-when {
    font-family: var(--font-editor);
    font-size: 10px;
    color: var(--text-muted);
    flex-shrink: 0;
  }

  .welcome-hint {
    font-size: 11px;
    font-family: var(--font-editor);
    color: var(--text-muted);
  }
</style>
