<script lang="ts">
  import { activeSequence } from '#lib/project/store.ts';
  import { bottomPanelTab, renderStatus, playhead, snapEnabled, timelineZoom } from '#lib/stores/app.ts';
  import { formatTimecode } from '#lib/project/time.ts';
  import { sequenceDuration } from '#lib/project/defaults.ts';
  import { fitZoom, timelineViewport } from '#lib/editor/timeline-interactions.ts';
  import { preferences } from '#lib/stores/preferences.ts';
  import { claude } from '#lib/agent/state.ts';
  import { activeProposalPreview } from '#lib/agent/proposals.ts';

  const claudeColors: Record<string, string> = {
    off: 'var(--text-muted)',
    connecting: 'var(--warning)',
    connected: 'var(--success)'
  };

  const statusColors: Record<string, string> = {
    idle: 'var(--text-muted)',
    playing: 'var(--success)',
    rendering: 'var(--accent)',
    importing: 'var(--warning)',
    converting: 'var(--warning)'
  };

  const statusWords: Record<string, string> = {
    idle: 'Ready',
    playing: 'Playing',
    rendering: 'Rendering',
    importing: 'Importing',
    converting: 'Converting'
  };

  const fps = $derived($activeSequence?.fps ?? 25);
  const duration = $derived($activeSequence ? sequenceDuration($activeSequence) : 0);
  const clipCount = $derived(
    $activeSequence ? $activeSequence.tracks.reduce((sum, track) => sum + track.clips.length, 0) : 0
  );
  // the zoom store is pixels per second, which is not a percentage of
  // anything. 100 % is the zoom that fits the whole sequence in the lanes
  const pxPerSecond = $derived(Math.round($timelineZoom * 10) / 10);
  const fit = $derived($timelineViewport > 0 ? fitZoom(duration, $timelineViewport) : 0);
  const zoomPercent = $derived(fit > 0 ? Math.round(($timelineZoom / fit) * 100) : null);
  // what the claude segment says: the last thing it did while connected,
  // otherwise where the connection stands
  const claudeText = $derived(
    $claude.state === 'connected'
      ? ($claude.lastAction ?? 'connected')
      : $claude.state === 'connecting'
        ? `waiting for braincut-mcp on port ${$claude.port}`
        : 'off'
  );
</script>

<div class="status-bar">
  <div class="left">
    <span class="status-item">
      <span
        class="dot"
        class:pulse={$renderStatus !== 'idle'}
        style="background: {statusColors[$renderStatus]}"></span>
      {statusWords[$renderStatus]}
    </span>
    {#if $activeSequence}
      <span class="sep"></span>
      <span class="status-item timecode">
        {formatTimecode($playhead, fps)} / {formatTimecode(duration, fps)}
      </span>
      <span class="sep"></span>
      <span class="status-item">
        {$activeSequence.width}&#215;{$activeSequence.height}
        {fps.toFixed(fps % 1 === 0 ? 0 : 3)} fps
      </span>
    {/if}
  </div>

  <div class="right">
    {#if $activeSequence}
      <span class="status-item">{clipCount} {clipCount === 1 ? 'clip' : 'clips'}</span>
      <span class="sep"></span>
      <button
        class="status-item toggle"
        class:on={$snapEnabled}
        onclick={() => snapEnabled.update((s) => !s)}
        title="Toggle snapping (S)">
        snap {$snapEnabled ? 'on' : 'off'}
      </button>
      <span class="sep"></span>
      <div class="zoom-controls" role="group" aria-label="Timeline zoom controls">
        <button class="zoom-control" aria-label="Zoom out timeline" title="Zoom out (−)" onclick={() => window.dispatchEvent(new Event('braincut:zoom-out'))}>−</button>
        <button class="zoom-control fit" aria-label="Zoom timeline to fit" title="Fit the whole sequence (\\)" onclick={() => window.dispatchEvent(new Event('braincut:zoom-fit'))}>Fit</button>
        <button class="zoom-control" aria-label="Zoom in timeline" title="Zoom in (+)" onclick={() => window.dispatchEvent(new Event('braincut:zoom-in'))}>+</button>
        <span class="status-item zoom" title="{pxPerSecond} px per second of timeline{zoomPercent === null ? '' : ', 100% fits the sequence'}">
          {zoomPercent === null ? `${pxPerSecond} px/s` : `${zoomPercent}%`}
        </span>
      </div>
      <span class="sep"></span>
    {/if}
    {#if $activeProposalPreview}
      <button
        class="status-item toggle ai-preview"
        onclick={() => bottomPanelTab.set('ai-review')}
        title="An AI edit preview is active. Open AI Review to apply or cancel it">
        <span class="dot" style="background: var(--accent)"></span>
        AI preview
      </button>
      <span class="sep"></span>
    {/if}
    {#if $preferences.claudeBridge}
      <button
        class="status-item toggle claude"
        class:on={$claude.state === 'connected'}
        onclick={() => preferences.update((p) => ({ ...p, claudeBridge: false }))}
        title="Claude Code is {$claude.state}. Click to disconnect">
        <span
          class="dot"
          class:pulse={$claude.state === 'connecting'}
          style="background: {claudeColors[$claude.state]}"></span>
        Claude
        <span class="action">{claudeText}</span>
      </button>
      <span class="sep"></span>
    {/if}
    <span class="status-item credit">
      made with <span class="heart">&hearts;</span> by
      <a href="https://studio.safenestt.com" target="_blank" rel="noopener">Braian Plaku</a>
    </span>
  </div>
</div>

<style>
  .status-bar {
    height: var(--statusbar-h);
    background: var(--bg-surface);
    border-top: 1px solid var(--border);
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 0 10px;
    font-size: 10.5px;
    color: var(--text-muted);
    flex-shrink: 0;
    user-select: none;
    font-family: var(--font-editor);
  }

  .left,
  .right {
    display: flex;
    align-items: center;
    gap: 3px;
    min-width: 0;
  }

  .status-item {
    display: flex;
    align-items: center;
    gap: 4px;
    white-space: nowrap;
  }

  .timecode {
    color: var(--text-secondary);
  }

  .zoom-controls {
    display: flex;
    align-items: center;
    gap: 2px;
  }

  .zoom-control {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-width: 17px;
    height: 17px;
    padding: 0 3px;
    border: 1px solid var(--border);
    border-radius: 3px;
    color: var(--text-secondary);
    background: var(--bg-elevated);
    font: 11px var(--font-editor);
    line-height: 1;
    cursor: pointer;
  }

  .zoom-control.fit {
    min-width: 25px;
    font-size: 9px;
  }

  .zoom-control:hover {
    border-color: var(--accent);
    color: var(--text-primary);
  }

  .sep {
    width: 1px;
    height: 10px;
    background: var(--border);
    margin: 0 4px;
  }

  .toggle {
    font-family: inherit;
    font-size: inherit;
    color: var(--text-muted);
    padding: 0 2px;
  }

  .toggle:hover {
    color: var(--text-secondary);
  }

  .toggle.on {
    color: var(--accent);
  }

  .ai-preview {
    color: var(--accent);
  }

  .claude .action {
    max-width: 320px;
    overflow: hidden;
    text-overflow: ellipsis;
    color: var(--text-secondary);
  }

  .dot {
    width: 5px;
    height: 5px;
    border-radius: 50%;
    display: inline-block;
  }

  .pulse {
    animation: pulse 1.5s infinite;
  }

  .credit a {
    color: var(--accent);
    text-decoration: none;
  }

  .credit a:hover {
    color: var(--accent-hover);
  }

  .heart {
    color: var(--error);
    font-size: 11px;
  }

  @media (max-width: 900px) {
    .credit {
      display: none;
    }
  }
</style>
