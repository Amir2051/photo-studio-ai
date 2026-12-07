<script lang="ts">
  import { onDestroy, onMount } from 'svelte';
  import { get } from 'svelte/store';
  import type { BrowserWhisper as BrowserWhisperType } from 'browser-whisper';
  import Icon from './Icon.svelte';
  import { parseCaptions, type CaptionCue } from '#lib/captions/parse.ts';
  import { getBlobForMedia } from '#lib/media/sources.ts';
  import { suggestHighlights, type HighlightSuggestion } from '#lib/autoclip/highlights.ts';
  import { addTrack, placeClips, renameTrack } from '#lib/project/ops.ts';
  import { createClipFromMedia, sequenceDuration } from '#lib/project/defaults.ts';
  import { activeSequence, editSequence, project } from '#lib/project/store.ts';
  import type { MediaItem } from '#lib/project/types.ts';
  import { addToast, selection } from '#lib/stores/app.ts';

  type ReviewedHighlight = HighlightSuggestion & { approved: boolean };
  let transcriptText = $state('');
  let transcriptName = $state('');
  let transcriptCues = $state<CaptionCue[]>([]);
  let suggestions = $state<ReviewedHighlight[]>([]);
  let selectedMediaId = $state('');
  let minSeconds = $state(15);
  let maxSeconds = $state(35);
  let message = $state('Import an SRT or WebVTT transcript to find promising moments locally.');
  let analyzing = $state(false);
  let transcribing = $state(false);
  let preparingModel = $state(false);
  let modelPrepared = $state(false);
  let isolationAvailable = $state(false);
  let transcriptionProgress = $state(0);
  let transcriptionStage = $state('');
  let activeTranscriber: BrowserWhisperType | null = null;
  let activeStream: { cancel: () => void } | null = null;
  let adding = $state(false);

  onMount(() => {
    isolationAvailable = window.crossOriginIsolated;
  });

  onDestroy(() => {
    activeStream?.cancel();
    activeTranscriber?.dispose();
    activeStream = null;
    activeTranscriber = null;
  });

  const videoMedia = $derived(
    $project?.media.filter((item) => item.kind === 'video' && item.hasVideo && item.status === 'ready') ?? []
  );
  const selectedMedia = $derived(videoMedia.find((item) => item.id === selectedMediaId) ?? null);
  const approvedCount = $derived(suggestions.filter((item) => item.approved).length);

  $effect(() => {
    if (!selectedMediaId && videoMedia.length) selectedMediaId = videoMedia[0].id;
    if (selectedMediaId && !videoMedia.some((item) => item.id === selectedMediaId)) {
      selectedMediaId = videoMedia[0]?.id ?? '';
    }
  });

  async function loadTranscript(file?: File) {
    if (!file) return;
    const extension = file.name.toLowerCase().split('.').pop();
    if (extension !== 'srt' && extension !== 'vtt') {
      message = 'Choose a .srt or .vtt caption file.';
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      message = 'Transcript is larger than 5 MB. Choose a smaller caption file.';
      return;
    }
    transcriptText = await file.text();
    transcriptName = file.name;
    analyzeTranscript();
  }

  function srtTime(seconds: number): string {
    const ms = Math.max(0, Math.round(seconds * 1000));
    const hours = Math.floor(ms / 3_600_000);
    const minutes = Math.floor((ms % 3_600_000) / 60_000);
    const wholeSeconds = Math.floor((ms % 60_000) / 1000);
    const millis = ms % 1000;
    return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(wholeSeconds).padStart(2, '0')},${String(millis).padStart(3, '0')}`;
  }

  async function prepareWhisperModel() {
    if (!window.crossOriginIsolated) {
      message = 'Local Whisper needs cross-origin isolation. Use the isolated AutoClip test preview; production headers have not been changed.';
      return;
    }
    preparingModel = true;
    transcriptionProgress = 0;
    transcriptionStage = 'Preparing local model';
    message = 'Preparing Whisper Tiny from the dedicated SafeNestT model host. The first download is stored in this browser for later offline use.';
    let engine: BrowserWhisperType | null = null;
    try {
      const { BrowserWhisper } = await import('browser-whisper');
      engine = new BrowserWhisper({ model: 'whisper-tiny', quantization: 'q4' });
      activeTranscriber = engine;
      await engine.downloadModel({
        model: 'whisper-tiny',
        quantization: 'q4',
        onProgress: ({ stage, progress }) => {
          transcriptionStage = stage === 'loading' ? 'Loading model files' : stage === 'done' ? 'Verifying model cache' : 'Preparing model';
          transcriptionProgress = Math.max(0, Math.min(1, progress));
        }
      });
      modelPrepared = true;
      message = 'Whisper Tiny is ready and cached in this browser. You can now transcribe video locally.';
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      modelPrepared = false;
      message = `Could not prepare the local Whisper model: ${detail}`;
    } finally {
      engine?.dispose();
      activeTranscriber = null;
      preparingModel = false;
      transcriptionStage = '';
    }
  }

  function cancelTranscription() {
    activeStream?.cancel();
    message = 'Local transcription cancelled. No timeline edits were made.';
    transcribing = false;
  }

  async function transcribeSelectedVideo() {
    if (!modelPrepared) {
      message = 'Prepare the local Whisper model before transcribing. The model is cached in this browser.';
      return;
    }
    if (!selectedMedia) {
      message = 'Select a ready source video first.';
      return;
    }
    if (!window.crossOriginIsolated) {
      message = 'Local Whisper needs cross-origin isolation. Use the isolated AutoClip test preview; the production site has not been changed.';
      return;
    }
    const source = selectedMedia;
    transcribing = true;
    transcriptionProgress = 0;
    transcriptionStage = 'Preparing local model';
    message = 'Preparing local transcription. The model is already cached in this browser.';
    let engine: BrowserWhisperType | null = null;
    let stream: ReturnType<BrowserWhisperType['transcribe']> | null = null;
    try {
      const blob = await getBlobForMedia(source);
      if (!blob) throw new Error('The source file is not available in this browser. Relink the video and try again.');
      const file = blob instanceof File
        ? blob
        : new File([blob], source.fileName || source.name || 'source-video', { type: source.mimeType || 'video/mp4' });
      const { BrowserWhisper } = await import('browser-whisper');
      engine = new BrowserWhisper({ model: 'whisper-tiny', quantization: 'q4' });
      activeTranscriber = engine;
      stream = engine.transcribe(file, {
        onProgress: ({ stage, progress }) => {
          transcriptionStage = stage === 'loading' ? 'Loading local model' : stage === 'decoding' ? 'Reading audio' : stage === 'transcribing' ? 'Transcribing speech' : 'Finishing';
          transcriptionProgress = Math.max(0, Math.min(1, progress));
        }
      });
      activeStream = stream;
      const segments = await stream.collect();
      const cues: CaptionCue[] = segments
        .filter((segment) => Number.isFinite(segment.start) && Number.isFinite(segment.end) && segment.end > segment.start && segment.text.trim())
        .map((segment, index) => ({ index: index + 1, start: segment.start, end: segment.end, text: segment.text.trim() }));
      if (!cues.length) throw new Error('No speech segments were detected in this video.');
      transcriptCues = cues;
      transcriptText = cues.map((cue) => `${cue.index}\n${srtTime(cue.start)} --> ${srtTime(cue.end)}\n${cue.text}`).join('\n\n');
      transcriptName = `${source.name} · local Whisper transcript`;
      analyzeTranscript();
      message = `Transcribed ${cues.length} speech segments locally with Whisper Tiny. Review the generated highlight ranges before adding anything to the timeline.`;
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      message = `Local transcription failed: ${detail}`;
    } finally {
      activeStream = null;
      activeTranscriber?.dispose();
      activeTranscriber = null;
      transcribing = false;
      transcriptionStage = '';
    }
  }

  function analyzeTranscript() {
    if (!transcriptText.trim()) {
      message = 'Import a caption file or paste SRT/WebVTT content first.';
      suggestions = [];
      return;
    }
    if (!selectedMedia) {
      message = 'Import a source video and select it before generating highlight suggestions.';
      return;
    }
    analyzing = true;
    try {
      const parsed = parseCaptions(transcriptText);
      transcriptCues = parsed.cues;
      if (!parsed.cues.length) {
        suggestions = [];
        message = 'No valid caption cues found. Check that the file is SRT or WebVTT.';
        return;
      }
      const ranked = suggestHighlights(parsed.cues, selectedMedia.duration, {
        limit: 8,
        minDuration: minSeconds,
        maxDuration: maxSeconds
      });
      suggestions = ranked.map((item) => ({ ...item, approved: true }));
      message = ranked.length
        ? `Reviewed ${parsed.cues.length} caption cues locally. ${ranked.length} draft highlights found; review the ranges before adding them.`
        : 'No strong highlight moments were found. Try a transcript with more complete captions or adjust the clip length.';
      if (parsed.dropped) message += ` ${parsed.dropped} malformed/empty caption blocks were skipped.`;
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      message = `Could not analyze transcript: ${detail}`;
      suggestions = [];
    } finally {
      analyzing = false;
    }
  }

  function updateRange(id: string, key: 'start' | 'end', value: number) {
    suggestions = suggestions.map((item) => {
      if (item.id !== id) return item;
      const next = { ...item, [key]: Number.isFinite(value) ? Math.max(0, Math.min(selectedMedia?.duration ?? value, value)) : item[key] };
      if (next.end <= next.start) {
        if (key === 'start') next.end = Math.min(selectedMedia?.duration ?? next.start + 0.1, next.start + 0.1);
        else next.start = Math.max(0, next.end - 0.1);
      }
      return next;
    });
  }

  function formatSeconds(value: number): string {
    const total = Math.max(0, Math.floor(value));
    return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
  }

  function addApprovedHighlights() {
    const currentProject = get(project);
    const currentSequence = get(activeSequence);
    const source = currentProject?.media.find((item) => item.id === selectedMediaId);
    if (!currentProject || !currentSequence || !source || source.kind !== 'video') {
      addToast('Open a project, import a source video, and select it first.', 'warning');
      return;
    }
    const approved = suggestions.filter((item) => item.approved).sort((a, b) => a.start - b.start);
    if (!approved.length) {
      addToast('Approve at least one highlight before adding clips.', 'warning');
      return;
    }
    adding = true;
    const placedIds: string[] = [];
    try {
      editSequence('Add reviewed AutoClip highlights', (sequence, draft) => {
        const media = draft.media.find((item) => item.id === source.id);
        if (!media) return;
        const trackId = addTrack(sequence, 'video');
        renameTrack(sequence, trackId, 'AUTOCLIP HIGHLIGHTS');
        let cursor = sequenceDuration(sequence);
        const placements: Array<{ trackId: string; clip: NonNullable<ReturnType<typeof createClipFromMedia>['video']> }> = [];
        for (const item of approved) {
          const start = Math.max(0, Math.min(media.duration, item.start));
          const end = Math.max(start, Math.min(media.duration, item.end));
          if (end - start < 0.1) continue;
          const created = createClipFromMedia(media, cursor, {
            in: start,
            duration: end - start,
            kind: 'video',
            fps: sequence.fps
          });
          if (!created.video) continue;
          placements.push({ trackId, clip: created.video });
          placedIds.push(created.video.id);
          cursor += created.video.duration;
        }
        const placed = placeClips(sequence, placements, 'overwrite');
        for (const id of [...placedIds]) if (!placed.includes(id)) placedIds.splice(placedIds.indexOf(id), 1);
      });
      if (!placedIds.length) {
        addToast('No highlight clips could be placed. Check the selected source ranges.', 'error', 5000);
      } else {
        selection.set(placedIds);
        addToast(`Added ${placedIds.length} reviewed highlights to a new AutoClip track. Original tracks were preserved.`, 'success', 6000);
        message = `Added ${placedIds.length} approved highlight clips to the timeline. Save the project to keep your edits.`;
      }
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      addToast(`Could not add highlight clips: ${detail}`, 'error', 6000);
    } finally {
      adding = false;
    }
  }
</script>

<section class="autoclip">
  <div class="autoclip-heading">
    <div>
      <span class="eyebrow">LOCAL-FIRST CLIP ASSISTANT</span>
      <h2>AutoClip Highlights</h2>
      <p>Find strong moments in a transcript, review the cuts, then add only the clips you approve.</p>
    </div>
    <span class="local-pill"><i></i> ON-DEVICE ANALYSIS</span>
  </div>

  <div class="autoclip-body">
    <section class="setup-card">
      <div class="section-title"><span>01</span><div><strong>Choose source footage</strong><small>Transcript timestamps are matched against this video's duration.</small></div></div>
      {#if videoMedia.length}
        <select aria-label="Source video" bind:value={selectedMediaId}>
          {#each videoMedia as media (media.id)}
            <option value={media.id}>{media.name} · {formatSeconds(media.duration)}</option>
          {/each}
        </select>
      {:else}
        <div class="empty-source"><Icon name="film" size={16} /> Import a video into the Media bin to begin.</div>
      {/if}
    </section>

    <section class="setup-card">
      <div class="section-title"><span>02</span><div><strong>Load transcript</strong><small>Import captions exported from a local transcription tool. Files are read in this browser and are not uploaded.</small></div></div>
      <label class="file-picker">
        <Icon name="captions" size={15} />
        <span>{transcriptName || 'Choose SRT or WebVTT file'}</span>
        <input type="file" accept=".srt,.vtt,text/vtt,application/x-subrip" onchange={(event) => void loadTranscript(event.currentTarget.files?.[0])} />
      </label>
      <div class="transcribe-controls">
        <button class="prepare-model" disabled={preparingModel || transcribing || modelPrepared || !isolationAvailable} onclick={() => void prepareWhisperModel()}>
          <Icon name="download" size={14} /> {preparingModel ? 'Preparing model…' : modelPrepared ? 'Whisper model ready' : 'Prepare local Whisper model'}
        </button>
        <button class="transcribe" disabled={transcribing || preparingModel || !selectedMedia || !isolationAvailable || !modelPrepared} onclick={() => void transcribeSelectedVideo()}>
          <Icon name="audio" size={14} /> {transcribing ? 'Transcribing locally…' : 'Transcribe selected video locally'}
        </button>
        {#if transcribing || preparingModel}
          {#if transcribing}
            <button class="cancel-transcription" onclick={cancelTranscription}>Cancel</button>
          {/if}
          <div class="transcription-progress" aria-live="polite">
            <span>{transcriptionStage}</span><span>{Math.round(transcriptionProgress * 100)}%</span>
            <progress max="1" value={transcriptionProgress}></progress>
          </div>
        {:else if isolationAvailable}
          <small class="model-note">{modelPrepared ? 'Whisper Tiny · q4 · cached in this browser and reusable offline' : 'Whisper Tiny · q4 · fetches from the dedicated SafeNestT model host, then stores locally'}</small>
        {:else}
          <small class="model-note">Local transcription is unavailable here: the page needs COOP/COEP isolation headers. Production headers have not been changed.</small>
        {/if}
      </div>
      <textarea
        aria-label="Transcript text"
        placeholder="Or paste SRT/WebVTT transcript text here…"
        bind:value={transcriptText}
        rows="5"></textarea>
      <div class="analysis-controls">
        <label>Min clip <input type="number" min="5" max="120" step="1" bind:value={minSeconds} /> sec</label>
        <label>Max clip <input type="number" min="10" max="180" step="1" bind:value={maxSeconds} /> sec</label>
        <button class="primary" disabled={analyzing || !selectedMedia || !transcriptText.trim()} onclick={analyzeTranscript}>
          <Icon name="fx" size={14} /> {analyzing ? 'Analyzing…' : 'Find highlights'}
        </button>
      </div>
    </section>

    <div class="privacy-note"><Icon name="check" size={14} /><span>Video audio is processed in this browser. Whisper model files are fetched from the dedicated SafeNestT model host and cached in this browser; your video and transcript are not uploaded.</span></div>

    <section class="results">
      <div class="results-heading"><div><span class="eyebrow">03 / HUMAN REVIEW</span><strong>Suggested moments</strong></div><span>{approvedCount} / {suggestions.length} approved</span></div>
      {#if suggestions.length}
        {#each suggestions as item (item.id)}
          <article class="suggestion" class:rejected={!item.approved}>
            <div class="suggestion-top">
              <label class="approve"><input type="checkbox" checked={item.approved} onchange={(event) => suggestions = suggestions.map((entry) => entry.id === item.id ? { ...entry, approved: event.currentTarget.checked } : entry)} /><span>Include</span></label>
              <span class="score">MATCH {item.score.toFixed(1)}</span>
            </div>
            <strong class="suggestion-title">{item.title}</strong>
            <p class="excerpt">{item.excerpt}</p>
            <div class="reasons">{#each item.reasons as reason}<span>{reason}</span>{/each}</div>
            <div class="range-fields">
              <label>IN <input type="number" min="0" max={selectedMedia?.duration ?? 0} step="0.1" value={item.start} onchange={(event) => updateRange(item.id, 'start', Number(event.currentTarget.value))} /></label>
              <label>OUT <input type="number" min="0" max={selectedMedia?.duration ?? 0} step="0.1" value={item.end} onchange={(event) => updateRange(item.id, 'end', Number(event.currentTarget.value))} /></label>
              <span>{formatSeconds(item.end - item.start)} duration</span>
            </div>
          </article>
        {/each}
        <button class="add-approved" disabled={!approvedCount || adding} onclick={addApprovedHighlights}>
          <Icon name="check" size={15} /> {adding ? 'Adding clips…' : `Add ${approvedCount} approved clips to timeline`}
        </button>
      {:else}
        <div class="empty-results"><Icon name="razor" size={21} /><strong>No suggestions yet</strong><span>Load a caption transcript and run Find highlights. You can edit every suggested in/out point before approval.</span></div>
      {/if}
    </section>
    <p class="status" aria-live="polite">{message}</p>
  </div>
</section>

<style>
  .autoclip{height:100%;min-height:0;display:flex;flex-direction:column;background:var(--bg-elevated);color:var(--text-primary)}
  .autoclip-heading{display:flex;justify-content:space-between;align-items:flex-start;gap:12px;padding:14px 16px;border-bottom:1px solid var(--border);background:var(--bg-surface)}
  .eyebrow{display:block;color:var(--text-muted);font:700 8px var(--font-editor);letter-spacing:.13em}
  h2{margin:4px 0;font-size:15px;font-weight:700}
  .autoclip-heading p{margin:0;color:var(--text-secondary);font-size:10px;line-height:1.45}
  .local-pill{display:flex;align-items:center;gap:6px;white-space:nowrap;color:var(--success);font:700 8px var(--font-editor);letter-spacing:.08em}
  .local-pill i{width:6px;height:6px;border-radius:50%;background:var(--success)}
  .autoclip-body{min-height:0;overflow:auto;padding:12px;display:flex;flex-direction:column;gap:10px}
  .setup-card{padding:11px;border:1px solid var(--border);border-radius:6px;background:var(--bg-surface)}
  .section-title{display:flex;align-items:flex-start;gap:9px;margin-bottom:10px}
  .section-title>span{display:grid;place-items:center;width:20px;height:20px;border-radius:5px;background:var(--accent-dim);color:var(--accent);font:700 9px var(--font-editor)}
  .section-title>div{display:grid;gap:3px}
  .section-title strong{font-size:11px}
  .section-title small{color:var(--text-muted);font-size:9px;line-height:1.4}
  select,textarea{width:100%;border:1px solid var(--border);border-radius:4px;background:var(--bg-deep);color:var(--text-primary);font:10px var(--font-editor);padding:8px}
  textarea{resize:vertical;min-height:80px;margin-top:8px;line-height:1.5}
  .file-picker{position:relative;display:flex;align-items:center;gap:8px;min-height:34px;padding:0 9px;border:1px dashed var(--border-strong,var(--border));border-radius:4px;color:var(--text-secondary);font-size:10px;cursor:pointer}
  .file-picker:hover{border-color:var(--accent);color:var(--text-primary)}
  .file-picker input{position:absolute;inset:0;width:100%;height:100%;opacity:0;cursor:pointer}
  .transcribe-controls{display:flex;align-items:center;flex-wrap:wrap;gap:7px;margin-top:8px}
  .prepare-model{background:var(--bg-deep);color:var(--text-primary);border:1px solid var(--border-strong,var(--border));min-height:32px}
  .prepare-model:disabled{opacity:.55;cursor:default}
  .transcribe{background:var(--accent-dim);color:var(--text-primary);border:1px solid var(--border-strong,var(--border));min-height:32px}
  .transcribe:disabled{opacity:.45;cursor:not-allowed}
  .cancel-transcription{background:var(--bg-deep);border:1px solid var(--border);color:var(--text-secondary)}
  .model-note{color:var(--text-muted);font-size:8px}
  .transcription-progress{display:grid;grid-template-columns:1fr auto;gap:4px;flex:1 1 100%;color:var(--text-muted);font:9px var(--font-editor)}
  .transcription-progress progress{grid-column:1/-1;width:100%;height:5px;accent-color:var(--accent)}
  .analysis-controls{display:flex;align-items:end;flex-wrap:wrap;gap:8px;margin-top:9px}
  .analysis-controls label,.range-fields label{display:grid;gap:4px;color:var(--text-muted);font:700 8px var(--font-editor);letter-spacing:.06em}
  .analysis-controls input,.range-fields input{width:62px;min-height:30px;padding:5px 7px;border:1px solid var(--border);border-radius:4px;background:var(--bg-deep);color:var(--text-primary);font:10px var(--font-editor)}
  button{display:inline-flex;align-items:center;justify-content:center;gap:6px;border-radius:4px;font-size:10px;font-weight:700;padding:8px 10px}
  button:disabled{opacity:.4;cursor:not-allowed}
  .primary,.add-approved{background:var(--accent);color:#101522}
  .primary{margin-left:auto;min-height:30px}
  .privacy-note{display:flex;align-items:flex-start;gap:7px;padding:8px 10px;border:1px solid color-mix(in srgb,var(--success) 35%,var(--border));border-radius:5px;color:var(--text-secondary);font-size:9px;line-height:1.45}
  .privacy-note :global(svg){flex:0 0 auto;color:var(--success)}
  .results{display:flex;flex-direction:column;gap:8px}
  .results-heading{display:flex;justify-content:space-between;align-items:end;gap:8px}
  .results-heading>div{display:grid;gap:3px}
  .results-heading strong{font-size:11px}
  .results-heading>span{color:var(--text-muted);font:9px var(--font-editor)}
  .suggestion{padding:10px;border:1px solid var(--border);border-radius:6px;background:var(--bg-surface)}
  .suggestion.rejected{opacity:.55}
  .suggestion-top{display:flex;justify-content:space-between;align-items:center;margin-bottom:7px}
  .approve{display:flex;align-items:center;gap:6px;color:var(--text-secondary);font-size:9px}
  .approve input{accent-color:var(--accent)}
  .score{color:var(--accent);font:700 8px var(--font-editor);letter-spacing:.08em}
  .suggestion-title{display:block;font-size:10px;line-height:1.4}
  .excerpt{margin:5px 0;color:var(--text-secondary);font-size:9px;line-height:1.5}
  .reasons{display:flex;flex-wrap:wrap;gap:4px}
  .reasons span{padding:3px 5px;border:1px solid var(--border);border-radius:3px;color:var(--text-muted);font-size:8px}
  .range-fields{display:flex;align-items:end;gap:8px;margin-top:9px}
  .range-fields>span{padding-bottom:7px;color:var(--text-muted);font:9px var(--font-editor)}
  .add-approved{align-self:stretch;min-height:36px;margin-top:2px}
  .empty-source,.empty-results{display:flex;align-items:center;justify-content:center;gap:8px;padding:16px;color:var(--text-muted);font-size:10px}
  .empty-results{flex-direction:column;text-align:center;padding:24px}
  .empty-results strong{color:var(--text-primary);font-size:11px}
  .empty-results span{max-width:260px;font-size:9px;line-height:1.5}
  .status{margin:0;color:var(--text-muted);font-size:9px;line-height:1.5}
  @media(max-width:600px){.autoclip-heading{flex-direction:column}.local-pill{align-self:flex-start}.primary{margin-left:0}}
</style>
