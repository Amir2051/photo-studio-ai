// Minu ↔ YouTube AI Studio bridge — adapter.
//
// Maps braincut's REAL editing state (src/lib/project/types.ts `Project`) to and from
// the portable minu-edit-project-v1 document. Export resolves each media reference to an
// OPAQUE authorized asset_id (never a path/URL) via a caller-supplied map; the server
// resolves asset_id → file inside the owner's manifest. Unsupported features are reported
// as issues, never silently dropped or faked (honest capability gating).

import type { Project, Sequence, Track, Clip, MediaItem, Id } from '../project/types';
import {
  type MinuEditProjectV1, type SharedTrack, type SharedClip, type SharedAsset,
  type Owner, type TransitionKind, validateSharedProject, canonicalize,
} from './shared-project';

export interface AssetBinding {
  /** opaque authorized id the server manifest maps back to a real file */
  assetId: string;
}
export type AssetResolver = (media: MediaItem) => AssetBinding | null;

export interface ExportOptions {
  owner: Owner;
  /** maps a braincut media id/item to its opaque authorized asset_id */
  resolveAsset: AssetResolver;
  projectId?: string;
  videoBitrateKbps?: number;
}

export interface ExportIssue {
  clipId?: string;
  code: string;
  message: string;
}

export interface ExportResult {
  ok: boolean;
  /** present only when ok (no hard-unsupported features and client validation passes) */
  doc?: MinuEditProjectV1;
  issues: ExportIssue[];
}

function gcd(a: number, b: number): number { return b === 0 ? a : gcd(b, a % b); }
function aspectRatio(w: number, h: number): string {
  const g = gcd(w, h) || 1;
  return `${Math.round(w / g)}:${Math.round(h / g)}`;
}
function sanitizeProjectId(raw: string): string {
  const cleaned = (raw || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64);
  if (cleaned.length >= 8) return cleaned;
  return (`minu-${cleaned}`.padEnd(8, '0')).slice(0, 64);
}
const r3 = (n: number) => Math.round(n * 1000) / 1000;

/** Find a clip's fixed-effect opacity (0..1). braincut stores opacity inside the fixed transform effect. */
function clipOpacity(clip: Clip): number | undefined {
  for (const fx of clip.effects || []) {
    if (fx.fixed && typeof fx.params?.opacity === 'number') return fx.params.opacity as number;
    if (typeof fx.params?.opacity === 'number') return fx.params.opacity as number;
  }
  return undefined;
}
/** db gain for an audio clip: clip volume effect (db) folded with the track gain. */
function clipGainDb(clip: Clip, track: Track): number | undefined {
  let db = track.volume ?? 0;
  for (const fx of clip.effects || []) {
    if (typeof fx.params?.gainDb === 'number') db += fx.params.gainDb as number;
    else if (typeof fx.params?.volumeDb === 'number') db += fx.params.volumeDb as number;
  }
  if (db === 0 && (track.volume ?? 0) === 0) return undefined;
  return Math.max(-60, Math.min(12, r3(db)));
}

function mapTransitionKind(type: string): TransitionKind | null {
  const t = (type || '').toLowerCase();
  if (t.includes('crossfade') || t.includes('dissolve') || t.includes('cross')) return 'crossfade';
  if (t.includes('fade') || t.includes('dip')) return 'fade';
  return null; // unsupported transition → honest rejection
}

/**
 * Export the ACTIVE sequence of a braincut Project to a minu-edit-project-v1 document.
 * The shared format is single-timeline; the active sequence is what renders.
 */
export function exportProject(project: Project, opts: ExportOptions): ExportResult {
  const issues: ExportIssue[] = [];
  const seq: Sequence | undefined =
    project.sequences.find((s) => s.id === project.activeSequenceId) ?? project.sequences[0];
  if (!seq) return { ok: false, issues: [{ code: 'no_sequence', message: 'Project has no sequence to export.' }] };

  const mediaById = new Map<Id, MediaItem>();
  for (const m of project.media) mediaById.set(m.id, m);

  const usedAssets = new Map<string, SharedAsset>();
  const tracks: SharedTrack[] = [];

  // z-index grows with track order (V1 bottom = 0). Keep video/overlay tracks for z stacking.
  let videoZ = 0;
  seq.tracks.forEach((track, trackIndex) => {
    const sharedClips: SharedClip[] = [];
    const isAudio = track.kind === 'audio';
    const trackZ = isAudio ? 0 : videoZ++;

    // index transitions by the clip they touch
    const transIn = new Map<Id, { kind: TransitionKind | null; duration: number; type: string }>();
    const transOut = new Map<Id, { kind: TransitionKind | null; duration: number; type: string }>();
    for (const tr of track.transitions || []) {
      if (tr.rightClipId) transIn.set(tr.rightClipId, { kind: mapTransitionKind(tr.type), duration: tr.duration, type: tr.type });
      if (tr.leftClipId) transOut.set(tr.leftClipId, { kind: mapTransitionKind(tr.type), duration: tr.duration, type: tr.type });
    }

    for (const clip of track.clips) {
      if (clip.enabled === false) continue;

      // honest capability gating
      if (clip.speed !== undefined && Math.abs(clip.speed - 1) > 1e-6) {
        issues.push({ clipId: clip.id, code: 'unsupported_speed', message: `Clip "${clip.name}" uses speed ${clip.speed}×; the renderer has no speed change.` });
      }
      if (clip.reverse) issues.push({ clipId: clip.id, code: 'unsupported_reverse', message: `Clip "${clip.name}" is reversed; not supported by the renderer.` });

      const start_s = r3(clip.start);
      const end_s = r3(clip.start + clip.duration);

      const base: Partial<SharedClip> = { clip_id: clip.id, start_s, end_s };
      const tIn = transIn.get(clip.id);
      const tOut = transOut.get(clip.id);
      if (tIn) {
        if (tIn.kind) base.transition_in = { kind: tIn.kind, duration_s: r3(tIn.duration) };
        else issues.push({ clipId: clip.id, code: 'unsupported_transition', message: `Transition "${tIn.type}" is not supported (only fade/crossfade).` });
      }
      if (tOut) {
        if (tOut.kind) base.transition_out = { kind: tOut.kind, duration_s: r3(tOut.duration) };
        else issues.push({ clipId: clip.id, code: 'unsupported_transition', message: `Transition "${tOut.type}" is not supported (only fade/crossfade).` });
      }

      if (clip.kind === 'title') {
        const td = clip.title;
        if (td && (td.fontFamily !== 'DejaVu Sans' || td.italic || td.letterSpacing !== 0 || td.stroke || td.shadow || td.background)) {
          issues.push({ clipId: clip.id, code: 'unsupported_title_style', message: 'Server titles support DejaVu Sans regular/bold, line height, color, box and alignment. Italic, other fonts, stroke, shadow, background and letter spacing require local editor export.' });
          continue;
        }
        sharedClips.push({
          ...base, type: 'text', z_index: trackZ,
          text: {
            content: td?.text ?? '',
            font_size: td?.fontSize ? Math.round(td.fontSize) : undefined,
            color: td?.color && /^#[0-9A-Fa-f]{6}$/.test(td.color) ? td.color : undefined,
            align: td?.align,
            font_family: td ? 'DejaVu Sans' : undefined,
            font_weight: td?.fontWeight,
            line_height: td?.lineHeight,
            box_width: td?.box ? r3(td.box.width) : undefined,
            x: td?.box ? r3(td.box.x) : undefined,
            y: td?.box ? r3(td.box.y) : undefined,
          },
        } as SharedClip);
        continue;
      }

      if (clip.kind === 'color' || clip.kind === 'adjustment') {
        issues.push({ clipId: clip.id, code: 'unsupported_clip_kind', message: `Clip kind "${clip.kind}" is not supported by the shared renderer.` });
        continue;
      }

      // media clip (video | audio | image)
      const media = clip.mediaId ? mediaById.get(clip.mediaId) : undefined;
      if (!media) { issues.push({ clipId: clip.id, code: 'missing_media', message: `Clip "${clip.name}" has no resolvable media.` }); continue; }
      const binding = opts.resolveAsset(media);
      if (!binding) { issues.push({ clipId: clip.id, code: 'unauthorized_asset', message: `Media "${media.name}" is not an authorized asset for this owner.` }); continue; }

      if (!usedAssets.has(binding.assetId)) {
        const kind: SharedAsset['kind'] = media.kind === 'image' ? 'image' : media.kind === 'audio' ? 'audio' : 'video';
        usedAssets.set(binding.assetId, {
          asset_id: binding.assetId, kind,
          label: media.name?.slice(0, 200),
          duration_s: media.duration ? r3(media.duration) : undefined,
          width: media.width || undefined, height: media.height || undefined,
          mime: media.mimeType || undefined,
        });
      }

      const trim_in_s = r3(clip.in);
      const trim_out_s = r3(clip.in + clip.duration); // speed==1 enforced above
      const mediaClip: SharedClip = {
        ...base, type: 'media', asset_id: binding.assetId, z_index: trackZ,
      } as SharedClip;
      if (media.kind !== 'image') { mediaClip.trim_in_s = trim_in_s; mediaClip.trim_out_s = trim_out_s; }
      const op = clipOpacity(clip);
      if (op !== undefined && op < 1) mediaClip.opacity = r3(op);
      if (isAudio || media.kind === 'audio') { const g = clipGainDb(clip, track); if (g !== undefined) mediaClip.gain_db = g; }
      sharedClips.push(mediaClip);
    }

    if (sharedClips.length) {
      tracks.push({
        track_id: track.id,
        kind: isAudio ? 'audio' : (track.clips.every((c) => c.kind === 'title') ? 'overlay' : 'video'),
        clips: sharedClips,
      });
    }
  });

  if (!tracks.length) issues.push({ code: 'empty_timeline', message: 'No renderable clips on the timeline.' });

  const duration = tracks.reduce((m, t) => t.clips.reduce((mm, c) => Math.max(mm, c.end_s), m), 0);
  const hardCodes = new Set(['unsupported_speed', 'unsupported_reverse', 'unsupported_transition', 'unsupported_clip_kind', 'unauthorized_asset', 'missing_media', 'empty_timeline', 'no_sequence']);
  const hasHard = issues.some((i) => hardCodes.has(i.code) || i.code === 'unsupported_title_style');
  if (hasHard || !tracks.length) return { ok: false, issues };

  const doc: MinuEditProjectV1 = {
    schema_version: 'minu-edit-project-v1',
    project_id: sanitizeProjectId(opts.projectId ?? project.id),
    title: project.name?.slice(0, 200),
    created_at: project.createdAt ? new Date(project.createdAt).toISOString() : undefined,
    updated_at: project.modifiedAt ? new Date(project.modifiedAt).toISOString() : undefined,
    owner: { tenant_id: opts.owner.tenant_id, owner_id: opts.owner.owner_id },
    canvas: { width: seq.width, height: seq.height, fps: seq.fps, aspect_ratio: aspectRatio(seq.width, seq.height) },
    assets: [...usedAssets.values()],
    timeline: { duration_s: r3(duration), tracks },
    export: { container: 'mp4', video_codec: 'h264', audio_codec: 'aac', width: seq.width, height: seq.height, fps: seq.fps, video_bitrate_kbps: opts.videoBitrateKbps },
  };

  const canon = canonicalize(doc);
  const check = validateSharedProject(canon);
  if (!check.ok) { for (const e of check.errors) issues.push({ code: 'schema', message: e }); return { ok: false, issues }; }
  return { ok: true, doc: canon, issues };
}

export interface ImportMediaInfo {
  id: Id; name: string; kind: MediaItem['kind'];
  duration: number; width: number; height: number; mimeType: string;
}
/** resolves an opaque asset_id back to local media metadata (for reopening a draft) */
export type MediaInfoResolver = (asset: SharedAsset) => ImportMediaInfo | null;

/**
 * Rebuild a braincut Project from a shared document (reopen a saved draft). Media handles
 * are provided by the resolver (opaque asset_id → local media); playback needs the real
 * files, which the owner's library/manifest supplies.
 */
export function importProject(doc: MinuEditProjectV1, resolveMedia: MediaInfoResolver): Project {
  const check = validateSharedProject(doc);
  if (!check.ok) throw new Error(`Cannot import invalid project: ${check.errors[0]}`);

  const media: MediaItem[] = [];
  const mediaByAsset = new Map<string, Id>();
  for (const a of doc.assets) {
    const info = resolveMedia(a);
    const id = info?.id ?? `asset-${a.asset_id}`;
    mediaByAsset.set(a.asset_id, id);
    media.push({
      id, name: info?.name ?? a.label ?? a.asset_id,
      kind: (info?.kind ?? a.kind) as MediaItem['kind'],
      binId: null, duration: info?.duration ?? a.duration_s ?? 0,
      width: info?.width ?? a.width ?? 0, height: info?.height ?? a.height ?? 0,
      fps: null, hasVideo: a.kind === 'video', hasAudio: a.kind !== 'image',
      channels: a.kind === 'audio' ? 2 : 0, sampleRate: a.kind === 'audio' ? 48000 : 0,
      videoCodec: null, audioCodec: null, container: null,
      mimeType: info?.mimeType ?? a.mime ?? 'application/octet-stream',
      fileSize: 0, rotation: 0, alpha: false,
      status: info ? 'ready' : 'missing', proxy: null, converted: null, thumbnail: null,
      label: 'none', addedAt: Date.now(),
    });
  }

  const tracks: Track[] = doc.timeline.tracks.map((t, i) => ({
    id: t.track_id, kind: t.kind === 'audio' ? 'audio' : 'video',
    name: t.kind === 'audio' ? `A${i + 1}` : `V${i + 1}`,
    clips: t.clips.map((c) => sharedClipToClip(c, mediaByAsset)),
    transitions: buildTransitions(t.clips),
    muted: false, solo: false, locked: false, hidden: false, volume: 0, height: 64,
  }));

  const seqId = `seq-${doc.project_id}`;
  const project: Project = {
    id: doc.project_id, name: doc.title ?? 'Imported project', version: 1,
    createdAt: doc.created_at ? Date.parse(doc.created_at) : Date.now(),
    modifiedAt: doc.updated_at ? Date.parse(doc.updated_at) : Date.now(),
    media, bins: [],
    sequences: [{
      id: seqId, name: 'Sequence', width: doc.canvas.width, height: doc.canvas.height,
      fps: doc.canvas.fps, sampleRate: 48000, tracks, markers: [], inPoint: null, outPoint: null,
    }],
    activeSequenceId: seqId,
  };
  return project;
}

function sharedClipToClip(c: SharedClip, mediaByAsset: Map<string, Id>): Clip {
  const duration = c.end_s - c.start_s;
  if (c.type === 'text') {
    return {
      id: c.clip_id, kind: 'title', name: c.text?.content?.slice(0, 40) || 'Text',
      mediaId: null, start: c.start_s, duration, in: 0, speed: 1, reverse: false,
      linkId: null, enabled: true, label: 'none', effects: [],
      title: {
        text: c.text?.content ?? '', fontFamily: 'DejaVu Sans', fontSize: c.text?.font_size ?? 48,
        fontWeight: c.text?.font_weight ?? 600, italic: false, color: c.text?.color ?? '#ffffff', align: c.text?.align ?? 'center',
        lineHeight: c.text?.line_height ?? 1.2, letterSpacing: 0, stroke: null, shadow: null, background: null,
        box: { x: c.text?.x ?? 0.1, y: c.text?.y ?? 0.1, width: c.text?.box_width ?? 0.8 },
      },
    };
  }
  const mediaId = c.asset_id ? mediaByAsset.get(c.asset_id) ?? null : null;
  const effects = [] as Clip['effects'];
  if (c.opacity !== undefined) effects.push({ id: `fx-op-${c.clip_id}`, type: 'transform', enabled: true, fixed: true, params: { opacity: c.opacity }, keyframes: {} });
  // restore per-clip audio gain so export → import → export is a fixed point
  if (c.gain_db !== undefined) effects.push({ id: `fx-gain-${c.clip_id}`, type: 'volume', enabled: true, fixed: true, params: { gainDb: c.gain_db }, keyframes: {} });
  return {
    id: c.clip_id, kind: 'video', name: 'Clip', mediaId,
    start: c.start_s, duration, in: c.trim_in_s ?? 0, speed: 1, reverse: false,
    linkId: null, enabled: true, label: 'none', effects,
  };
}

function buildTransitions(clips: SharedClip[]) {
  const out: Track['transitions'] = [];
  for (const c of clips) {
    if (c.transition_in && c.transition_in.kind !== 'none') out.push({ id: `tr-in-${c.clip_id}`, type: c.transition_in.kind, leftClipId: null, rightClipId: c.clip_id, start: c.start_s, duration: c.transition_in.duration_s, params: {} });
    if (c.transition_out && c.transition_out.kind !== 'none') out.push({ id: `tr-out-${c.clip_id}`, type: c.transition_out.kind, leftClipId: c.clip_id, rightClipId: null, start: c.end_s - c.transition_out.duration_s, duration: c.transition_out.duration_s, params: {} });
  }
  return out;
}
