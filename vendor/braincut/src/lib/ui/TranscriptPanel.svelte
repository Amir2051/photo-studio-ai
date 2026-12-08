<script lang="ts">
  import { get, set } from 'idb-keyval';
  import { editSequence } from '#lib/project/store.ts';
  import { createTranscriptCaptionTracks } from '#lib/media/transcript-timeline.ts';
  import { activeSequence, project } from '#lib/project/store.ts';
  import { addToast, playhead } from '#lib/stores/app.ts';
  import { parseTranscript, serializeTranscript, type TranscriptDocument } from '#lib/media/transcript.ts';
  import {
    cancelLocalTranscription,
    checkLocalTranscription,
    getLocalTranscriptionJob,
    getLocalTranscriptionVtt,
    startLocalTranscription,
  } from '#lib/media/transcription-client.ts';

  let document = $state<TranscriptDocument | null>(null);
  let busy = $state(false);
  let transcribing = $state(false);
  let transcriptionStatus = $state<'idle' | 'working' | 'success' | 'error' | 'cancelled'>('idle');
  let transcriptionMessage = $state('');
  let transcriptionModel = $state<'tiny' | 'base' | 'small'>('base');
  let activeTranscriptionJobId: string | null = null;
  let transcriptionUploadController: AbortController | null = null;
  let filter = $state('');
  let fileInput: HTMLInputElement;
  let mediaFileInput: HTMLInputElement;
  let loadedKey = '';
  let saveTimer: ReturnType<typeof setTimeout> | undefined;

  const storageKey = $derived(
    $project && $activeSequence ? `every-frame-transcript:${$project.id}:${$activeSequence.id}` : ''
  );
  const visibleCues = $derived(document?.cues.filter((cue) =>
    !filter.trim() || cue.text.toLowerCase().includes(filter.trim().toLowerCase())
  ) ?? []);

  $effect(() => {
    const key = storageKey;
    if (!key || key === loadedKey) return;
    loadedKey = key;
    document = null;
    void get<TranscriptDocument>(key).then((saved) => {
      if (loadedKey === key) document = saved ?? null;
    }).catch(() => addToast('Could not load the saved transcript for this sequence.', 'warning'));
  });

  function queueSave() {
    if (!storageKey || !document) return;
    if (saveTimer) clearTimeout(saveTimer);
    const key = storageKey;
    const snapshot = JSON.parse(JSON.stringify(document)) as TranscriptDocument;
    saveTimer = setTimeout(() => {
      void set(key, snapshot).then(() => {}).catch(() =>
        addToast('Transcript changes could not be saved in this browser.', 'error')
      );
    }, 250);
  }

  async function importFile(file?: File) {
    if (!file) return;
    busy = true;
    try {
      const parsed = parseTranscript(await file.text(), file.name);
      document = parsed;
      queueSave();
      addToast(`Imported ${parsed.cues.length} caption cues.`, 'success');
    } catch (error) {
      addToast(error instanceof Error ? error.message : 'Could not import this subtitle file.', 'error', 6000);
    } finally {
      busy = false;
      if (fileInput) fileInput.value = '';
    }
  }

  async function transcribeMedia(file?: File) {
    if (!file || transcribing) return;
    transcribing = true;
    transcriptionStatus = 'working';
    transcriptionMessage = 'Connecting to the private local transcription engine…';
    transcriptionUploadController = new AbortController();
    try {
      await checkLocalTranscription();
      transcriptionMessage = 'Sending media to this computer’s local transcription service…';
      const job = await startLocalTranscription(file, {
        model: transcriptionModel,
        signal: transcriptionUploadController.signal,
      });
      activeTranscriptionJobId = job.id;
      transcriptionMessage = job.message;

      while (true) {
        const current = await getLocalTranscriptionJob(job.id);
        transcriptionMessage = current.message;
        if (current.status === 'completed') {
          const vtt = await getLocalTranscriptionVtt(job.id);
          const parsed = parseTranscript(vtt, `${file.name}.speakers.vtt`);
          document = parsed;
          queueSave();
          transcriptionStatus = 'success';
          transcriptionMessage = `Ready: ${parsed.cues.length} caption cues and ${parsed.speakers?.length ?? 0} speakers.`;
          addToast(`Transcription complete: ${parsed.cues.length} cues, ${parsed.speakers?.length ?? 0} speakers.`, 'success', 6000);
          break;
        }
        if (current.status === 'failed') throw new Error(current.error || 'Local transcription failed.');
        if (current.status === 'cancelled') {
          transcriptionStatus = 'cancelled';
          transcriptionMessage = 'Transcription cancelled.';
          break;
        }
        await new Promise<void>((resolve) => window.setTimeout(resolve, 1200));
      }
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') {
        transcriptionStatus = 'cancelled';
        transcriptionMessage = 'Media upload cancelled.';
      } else {
        transcriptionStatus = 'error';
        transcriptionMessage = error instanceof Error ? error.message : 'Local transcription failed.';
        addToast(transcriptionMessage, 'error', 7000);
      }
    } finally {
      transcribing = false;
      activeTranscriptionJobId = null;
      transcriptionUploadController = null;
      if (mediaFileInput) mediaFileInput.value = '';
    }
  }

  async function cancelTranscription() {
    if (transcriptionUploadController && !activeTranscriptionJobId) {
      transcriptionUploadController.abort();
      return;
    }
    if (!activeTranscriptionJobId) return;
    transcriptionMessage = 'Requesting cancellation…';
    try {
      await cancelLocalTranscription(activeTranscriptionJobId);
    } catch (error) {
      transcriptionMessage = error instanceof Error ? error.message : 'Could not cancel the transcription.';
    }
  }

  function updateCue(id: string, text: string) {
    if (!document) return;
    document = { ...document, cues: document.cues.map((cue) => cue.id === id ? { ...cue, text } : cue) };
    queueSave();
  }

  function updateCueSpeaker(id: string, speakerId: string) {
    if (!document) return;
    document = { ...document, cues: document.cues.map((cue) => {
      if (cue.id !== id) return cue;
      const next = { ...cue };
      if (speakerId) next.speakerId = speakerId;
      else delete next.speakerId;
      return next;
    }) };
    queueSave();
  }

  function updateSpeakerLabel(id: string, label: string) {
    if (!document || !label.trim()) return;
    document = { ...document, speakers: (document.speakers ?? []).map((speaker) =>
      speaker.id === id ? { ...speaker, label: label.trim() } : speaker
    ) };
    queueSave();
  }

  function seekTo(time: number) {
    playhead.set(Math.max(0, time + (document?.timelineOffsetSeconds ?? 0)));
  }

  function updateOffset(value: string) {
    if (!document) return;
    const offset = Number(value);
    if (!Number.isFinite(offset)) return;
    document = { ...document, timelineOffsetSeconds: offset };
    queueSave();
  }

  function addCaptionsToTimeline() {
    if (!document) return;
    let addedCount = 0;
    let trackCount = 0;
    let skippedCount = 0;
    editSequence('Add transcript captions', (sequence) => {
      const result = createTranscriptCaptionTracks(sequence, document!);
      addedCount = result.addedCount;
      trackCount = result.tracks.length;
      skippedCount = result.skippedCount;
      const firstAudioTrack = sequence.tracks.findIndex((track) => track.kind === 'audio');
      const insertAt = firstAudioTrack < 0 ? sequence.tracks.length : firstAudioTrack;
      sequence.tracks.splice(insertAt, 0, ...result.tracks);
    });
    if (addedCount) {
      addToast(`Added ${addedCount} editable captions across ${trackCount} timeline track${trackCount === 1 ? '' : 's'}.${skippedCount ? ` Skipped ${skippedCount} invalid or out-of-range cues.` : ''} Undo is available.`, 'success', 6000);
    } else {
      addToast('No captions could be placed on the timeline. Check their timecodes and offset.', 'warning', 6000);
    }
  }

  function exportVtt() {
    if (!document) return;
    const blob = new Blob([serializeTranscript(document)], { type: 'text/vtt;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const anchor = window.document.createElement('a');
    anchor.href = url;
    anchor.download = `${document.sourceName.replace(/\.(srt|vtt)$/i, '') || 'captions'}.vtt`;
    anchor.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function timeLabel(seconds: number): string {
    const whole = Math.floor(seconds);
    const ms = Math.round((seconds - whole) * 1000);
    const minutes = Math.floor(whole / 60);
    const secs = whole % 60;
    return `${String(minutes).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${String(ms).padStart(3, '0')}`;
  }
</script>

<section class="transcript-panel">
  <header class="transcript-toolbar">
    <div class="toolbar-title">
      <span class="eyebrow">CAPTIONS & TRANSCRIPT</span>
      <strong>{document ? `${document.cues.length} cues` : 'No transcript loaded'}</strong>
    </div>
    <div class="toolbar-actions">
      <button class="tool-button" type="button" onclick={() => fileInput.click()} disabled={busy || transcribing}>
        {busy ? 'Importing…' : 'Import SRT / VTT'}
      </button>
      <label class="model-control">Local model
        <select bind:value={transcriptionModel} disabled={transcribing} aria-label="Local transcription model">
          <option value="tiny">Tiny · fastest</option>
          <option value="base">Base · balanced</option>
          <option value="small">Small · higher accuracy</option>
        </select>
      </label>
      <button class="tool-button primary" type="button" onclick={() => mediaFileInput.click()} disabled={busy || transcribing}>
        {transcribing ? 'Transcribing…' : 'Transcribe audio / video'}
      </button>
      {#if document}
        <button class="tool-button" type="button" onclick={addCaptionsToTimeline}>Add to timeline</button>
        <button class="tool-button primary" type="button" onclick={exportVtt}>Export VTT</button>
      {/if}
      <input
        bind:this={fileInput}
        class="file-input"
        type="file"
        accept=".srt,.vtt,text/vtt,application/x-subrip"
        onchange={(event) => void importFile((event.currentTarget as HTMLInputElement).files?.[0])}
      />
      <input
        bind:this={mediaFileInput}
        class="file-input"
        type="file"
        accept="audio/*,video/*,.mp3,.wav,.m4a,.aac,.flac,.ogg,.opus,.wma,.mp4,.mov,.mkv,.webm,.avi,.m4v,.mpeg,.mpg"
        onchange={(event) => void transcribeMedia((event.currentTarget as HTMLInputElement).files?.[0])}
      />
    </div>
  </header>

  {#if transcriptionMessage}
    <div class="transcription-status" class:working={transcriptionStatus === 'working'} class:success={transcriptionStatus === 'success'} class:error={transcriptionStatus === 'error'} role="status" aria-live="polite">
      <div class="transcription-status-copy">
        <span class="transcription-status-label">{transcriptionStatus === 'working' ? 'LOCAL TRANSCRIPTION' : transcriptionStatus === 'success' ? 'TRANSCRIPTION READY' : transcriptionStatus === 'cancelled' ? 'CANCELLED' : transcriptionStatus === 'error' ? 'TRANSCRIPTION ERROR' : 'TRANSCRIPTION'}</span>
        <span>{transcriptionMessage}</span>
      </div>
      {#if transcribing}
        <button class="tool-button cancel-button" type="button" onclick={() => void cancelTranscription()}>Cancel</button>
      {:else}
        <button class="dismiss-status" type="button" onclick={() => { transcriptionMessage = ''; transcriptionStatus = 'idle'; }} aria-label="Dismiss transcription status">×</button>
      {/if}
      {#if transcriptionStatus === 'working'}
        <div class="transcription-progress" aria-hidden="true"><span></span></div>
      {/if}
    </div>
  {/if}

  {#if document}
    <div class="transcript-meta">
      <span>{document.sourceName} · {document.format.toUpperCase()} · {document.cues.length} cues{document.speakers?.length ? ` · ${document.speakers.length} speakers` : ''}</span>
      <label class="offset-control">Timeline offset (s) <input type="number" step="0.1" value={document.timelineOffsetSeconds ?? 0} aria-label="Timeline offset in seconds" oninput={(event) => updateOffset(event.currentTarget.value)} /></label>
      <input class="search-input" bind:value={filter} placeholder="Filter transcript…" aria-label="Filter transcript" />
    </div>
    {#if document.speakers?.length}
      <div class="speaker-strip" aria-label="Transcript speakers">
        <span class="speaker-heading">SPEAKERS</span>
        {#each document.speakers as speaker (speaker.id)}
          <label class="speaker-chip">
            <span>{speaker.id.replace(/^speaker-/, '').replace(/-/g, ' ')}</span>
            <input value={speaker.label} aria-label={`Rename ${speaker.label}`} onchange={(event) => updateSpeakerLabel(speaker.id, event.currentTarget.value)} />
          </label>
        {/each}
      </div>
    {/if}
    <div class="cue-list">
      {#each visibleCues as cue (cue.id)}
        <article class="cue-row">
          <button class="cue-time" type="button" onclick={() => seekTo(cue.start)} title="Move timeline playhead to this caption">
            <span>{timeLabel(cue.start)}</span>
            <small>→ {timeLabel(cue.end)}</small>
          </button>
          <div class="cue-edit">
            {#if document.speakers?.length}
              <select class="speaker-select" value={cue.speakerId ?? ''} aria-label={`Speaker for caption at ${timeLabel(cue.start)}`} onchange={(event) => updateCueSpeaker(cue.id, event.currentTarget.value)}>
                <option value="">Unassigned speaker</option>
                {#each document.speakers as speaker (speaker.id)}
                  <option value={speaker.id}>{speaker.label}</option>
                {/each}
              </select>
            {/if}
            <textarea
            class="cue-text"
            rows="2"
            value={cue.text}
            aria-label={`Caption at ${timeLabel(cue.start)}`}
            oninput={(event) => updateCue(cue.id, event.currentTarget.value)}
            ></textarea>
          </div>
        </article>
      {/each}
      {#if visibleCues.length === 0}
        <p class="empty-filter">No captions match this filter.</p>
      {/if}
    </div>
    <footer class="transcript-footer">
      <span>Click a timecode to seek. Adjust the offset to align source captions with the sequence.</span>
      <span>Saved locally in this browser</span>
    </footer>
  {:else}
    <div class="transcript-empty">
      <div class="empty-mark">CC</div>
      <strong>Bring your words onto the timeline</strong>
      <p>Import an SRT or WebVTT caption file. Speaker-tagged WebVTT cues retain their speaker labels. Adjust timing, rename speakers, correct dialogue, and export a speaker-aware VTT or add editable title clips to the timeline.</p>
      <button class="tool-button primary" type="button" onclick={() => fileInput.click()} disabled={busy}>Choose subtitle file</button>
      <small>Transcript data is stored locally per project and sequence. Your original media and project file are not modified.</small>
    </div>
  {/if}
</section>

<style>
  .transcript-panel { display:flex; flex-direction:column; min-height:0; height:100%; color:var(--text-primary); background:var(--bg-elevated); }
  .transcript-toolbar { display:flex; align-items:center; justify-content:space-between; gap:12px; padding:12px 14px; border-bottom:1px solid var(--border); }
  .toolbar-title { display:flex; flex-direction:column; gap:3px; min-width:0; }
  .toolbar-title strong { font-size:12px; font-weight:600; }
  .eyebrow { color:var(--text-muted); font-size:9px; letter-spacing:.12em; font-weight:700; }
  .toolbar-actions { display:flex; gap:7px; flex-wrap:wrap; justify-content:flex-end; }
  .tool-button { border:1px solid var(--border); border-radius:5px; padding:7px 10px; background:var(--bg-surface); color:var(--text-primary); font:inherit; font-size:11px; cursor:pointer; }
  .tool-button:hover { border-color:var(--accent); }
  .tool-button:disabled { opacity:.55; cursor:wait; }
  .tool-button.primary { background:var(--accent); color:white; border-color:var(--accent); }
  .file-input { display:none; }
  .model-control { display:flex; align-items:center; gap:5px; color:var(--text-muted); font-size:10px; white-space:nowrap; }
  .model-control select { max-width:145px; padding:6px 7px; border:1px solid var(--border); border-radius:4px; background:var(--bg-surface); color:var(--text-primary); font:inherit; font-size:10px; }
  .model-control select:disabled { opacity:.55; }
  .transcription-status { position:relative; display:flex; align-items:center; justify-content:space-between; gap:12px; padding:9px 14px 11px; border-bottom:1px solid var(--border); background:var(--bg-surface); color:var(--text-secondary); font-size:10px; }
  .transcription-status-copy { display:flex; flex-direction:column; gap:4px; min-width:0; overflow-wrap:anywhere; }
  .transcription-status-label { color:var(--accent); font-size:9px; font-weight:750; letter-spacing:.1em; }
  .transcription-status.success .transcription-status-label { color:var(--status-success, #58b98b); }
  .transcription-status.error .transcription-status-label { color:var(--status-danger, #e47b7b); }
  .cancel-button { flex-shrink:0; }
  .dismiss-status { flex-shrink:0; border:0; background:transparent; color:var(--text-muted); font-size:20px; cursor:pointer; }
  .transcription-progress { position:absolute; bottom:0; left:0; right:0; height:2px; overflow:hidden; background:var(--border); }
  .transcription-progress span { display:block; width:35%; height:100%; background:var(--accent); animation:transcription-sweep 1.6s ease-in-out infinite; }
  @keyframes transcription-sweep { from { transform:translateX(-110%); } to { transform:translateX(310%); } }
  .transcript-meta { display:flex; justify-content:space-between; align-items:center; gap:12px; padding:9px 14px; color:var(--text-muted); font-size:10px; border-bottom:1px solid var(--border); }
  .offset-control { display:flex; align-items:center; gap:5px; white-space:nowrap; color:var(--text-muted); font-size:10px; }
  .offset-control input { width:68px; padding:5px 6px; border:1px solid var(--border); border-radius:4px; background:var(--bg-surface); color:var(--text-primary); font:inherit; font-size:10px; }
  .search-input { width:min(220px,45%); padding:6px 8px; border:1px solid var(--border); border-radius:4px; background:var(--bg-surface); color:var(--text-primary); font:inherit; font-size:11px; }
  .cue-list { flex:1; min-height:0; overflow:auto; }
  .cue-row { display:grid; grid-template-columns:100px minmax(0,1fr); gap:10px; padding:9px 14px; border-bottom:1px solid var(--border); }
  .cue-row:hover { background:var(--bg-surface); }
  .cue-time { display:flex; flex-direction:column; align-items:flex-start; gap:4px; align-self:start; padding:4px 0; border:0; background:none; color:var(--accent); cursor:pointer; font:inherit; font-variant-numeric:tabular-nums; text-align:left; }
  .cue-time span { font-size:11px; font-weight:650; }
  .cue-time small { color:var(--text-muted); font-size:9px; }
  .cue-edit { min-width:0; display:flex; flex-direction:column; gap:5px; }
  .speaker-strip { display:flex; align-items:center; gap:8px; flex-wrap:wrap; padding:8px 14px; border-bottom:1px solid var(--border); background:var(--bg-surface); }
  .speaker-heading { color:var(--text-muted); font-size:9px; letter-spacing:.1em; font-weight:700; }
  .speaker-chip { display:flex; align-items:center; gap:5px; padding:3px 6px; border:1px solid var(--border); border-radius:5px; color:var(--text-muted); font-size:9px; }
  .speaker-chip input { width:82px; min-width:50px; border:0; outline:0; background:transparent; color:var(--text-primary); font:inherit; font-size:10px; }
  .speaker-select { align-self:flex-start; max-width:180px; padding:4px 6px; border:1px solid var(--border); border-radius:4px; background:var(--bg-surface); color:var(--text-muted); font:inherit; font-size:10px; }
  .cue-text { width:100%; min-height:42px; resize:vertical; padding:7px 8px; border:1px solid transparent; border-radius:4px; background:transparent; color:var(--text-primary); font:inherit; font-size:12px; line-height:1.5; }
  .cue-text:focus { outline:none; border-color:var(--accent); background:var(--bg-surface); }
  .empty-filter { padding:24px; color:var(--text-muted); text-align:center; font-size:12px; }
  .transcript-footer { display:flex; justify-content:space-between; gap:12px; padding:8px 14px; border-top:1px solid var(--border); color:var(--text-muted); font-size:9px; }
  .transcript-empty { flex:1; display:flex; flex-direction:column; align-items:center; justify-content:center; max-width:480px; gap:12px; margin:auto; padding:32px; text-align:center; }
  .empty-mark { display:grid; place-items:center; width:48px; height:40px; border:1px solid var(--border); border-radius:8px; color:var(--accent); font-weight:800; letter-spacing:.1em; }
  .transcript-empty strong { font-size:14px; }
  .transcript-empty p { margin:0; color:var(--text-muted); font-size:11px; line-height:1.7; }
  .transcript-empty small { max-width:360px; color:var(--text-muted); font-size:9px; line-height:1.6; }
  @media(max-width:600px) { .transcript-toolbar,.transcript-meta,.transcript-footer { flex-wrap:wrap; } .cue-row { grid-template-columns:80px minmax(0,1fr); } }
</style>
