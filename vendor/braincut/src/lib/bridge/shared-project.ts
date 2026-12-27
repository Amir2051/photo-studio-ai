// Minu ↔ YouTube AI Studio bridge — shared project format (client side).
//
// TypeScript mirror of schema/minu-edit-project-v1.schema.json (the SAME contract the
// server validates against). Provides types, a dependency-free structural+semantic
// validator for fast in-editor feedback, and canonicalize().
//
// SECURITY: this client validator is a UX convenience only. The authoritative gate is
// the server's validator/validate_project.py, reached through the Node bridge gateway.
// Asset references are OPAQUE authorized IDs resolved server-side; this document never
// carries filesystem paths, URLs, or credentials.

export const SCHEMA_VERSION = 'minu-edit-project-v1' as const;

export type AssetKind = 'video' | 'image' | 'audio';
export type TrackKind = 'video' | 'audio' | 'overlay';
export type ClipType = 'media' | 'text';
export type TransitionKind = 'none' | 'fade' | 'crossfade';
export type TextAlign = 'left' | 'center' | 'right';

export interface Owner { tenant_id: string; owner_id: string; }
export interface Canvas { width: number; height: number; fps: number; aspect_ratio: string; }
export interface SharedAsset {
  asset_id: string; kind: AssetKind; label?: string; duration_s?: number;
  width?: number; height?: number; mime?: string;
}
export interface Transform { x?: number; y?: number; scale?: number; rotation_deg?: number; }
export interface Transition { kind: TransitionKind; duration_s: number; }
export interface TextSpec {
  content: string; font_size?: number; color?: string; x?: number; y?: number; align?: TextAlign;
  font_family?: "DejaVu Sans"; font_weight?: 400 | 500 | 600 | 700; line_height?: number; box_width?: number;
}
export interface SharedClip {
  clip_id: string; type: ClipType; asset_id?: string; start_s: number; end_s: number;
  trim_in_s?: number; trim_out_s?: number; z_index?: number; opacity?: number; gain_db?: number;
  transform?: Transform; transition_in?: Transition; transition_out?: Transition; text?: TextSpec;
}
export interface SharedTrack { track_id: string; kind: TrackKind; clips: SharedClip[]; }
export interface ExportSpec {
  container: 'mp4'; video_codec: 'h264'; audio_codec: 'aac';
  width: number; height: number; fps: number; video_bitrate_kbps?: number;
}
export interface MinuEditProjectV1 {
  schema_version: typeof SCHEMA_VERSION;
  project_id: string; title?: string; created_at?: string; updated_at?: string;
  owner: Owner; canvas: Canvas; assets: SharedAsset[];
  timeline: { duration_s: number; tracks: SharedTrack[] }; export: ExportSpec;
}
export interface ValidationResult { ok: boolean; errors: string[]; }

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const PROJECT_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;
const ASPECT_RE = /^[0-9]{1,2}:[0-9]{1,2}$/;
const HEX_RE = /^#[0-9A-Fa-f]{6}$/;
const MAX_DUR = 14400;

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isInt = (v: unknown): v is number => isNum(v) && Number.isInteger(v);
const isStr = (v: unknown): v is string => typeof v === 'string';

function num(errors: string[], where: string, v: unknown, min: number, max: number, exclusiveMin = false): void {
  if (!isNum(v)) { errors.push(`${where} must be a number`); return; }
  if (exclusiveMin ? v <= min : v < min) errors.push(`${where} must be >= ${min}`);
  if (v > max) errors.push(`${where} must be <= ${max}`);
}

/** Structural + semantic validation mirroring the server. Never throws. */
export function validateSharedProject(doc: unknown): ValidationResult {
  const errors: string[] = [];
  if (!isObj(doc)) return { ok: false, errors: ['project must be an object'] };

  const allowedTop = new Set(['schema_version', 'project_id', 'title', 'created_at', 'updated_at', 'owner', 'canvas', 'assets', 'timeline', 'export']);
  for (const k of Object.keys(doc)) if (!allowedTop.has(k)) errors.push(`unknown top-level field: ${k}`);

  if (doc.schema_version !== SCHEMA_VERSION) errors.push(`schema_version must be "${SCHEMA_VERSION}"`);
  if (!isStr(doc.project_id) || !PROJECT_ID_RE.test(doc.project_id)) errors.push('project_id must match ^[A-Za-z0-9_-]{8,64}$');
  if (doc.title !== undefined && (!isStr(doc.title) || doc.title.length > 200)) errors.push('title must be a string <= 200 chars');

  if (!isObj(doc.owner)) errors.push('owner is required');
  else {
    for (const k of Object.keys(doc.owner)) if (!['tenant_id', 'owner_id'].includes(k)) errors.push(`unknown owner field: ${k}`);
    if (!isStr(doc.owner.tenant_id) || !ID_RE.test(doc.owner.tenant_id)) errors.push('owner.tenant_id invalid');
    if (!isStr(doc.owner.owner_id) || !ID_RE.test(doc.owner.owner_id)) errors.push('owner.owner_id invalid');
  }

  if (!isObj(doc.canvas)) errors.push('canvas is required');
  else {
    for (const k of Object.keys(doc.canvas)) if (!['width', 'height', 'fps', 'aspect_ratio'].includes(k)) errors.push(`unknown canvas field: ${k}`);
    if (!isInt(doc.canvas.width) || doc.canvas.width < 16 || doc.canvas.width > 7680) errors.push('canvas.width out of range');
    if (!isInt(doc.canvas.height) || doc.canvas.height < 16 || doc.canvas.height > 4320) errors.push('canvas.height out of range');
    num(errors, 'canvas.fps', doc.canvas.fps, 1, 120);
    if (!isStr(doc.canvas.aspect_ratio) || !ASPECT_RE.test(doc.canvas.aspect_ratio)) errors.push('canvas.aspect_ratio must look like 16:9');
  }

  const assetIds = new Set<string>();
  const assetById = new Map<string, SharedAsset>();
  if (!Array.isArray(doc.assets)) errors.push('assets must be an array');
  else {
    if (doc.assets.length > 500) errors.push('assets exceeds 500');
    doc.assets.forEach((a, i) => {
      if (!isObj(a)) { errors.push(`assets[${i}] must be an object`); return; }
      for (const k of Object.keys(a)) if (!['asset_id', 'kind', 'label', 'duration_s', 'width', 'height', 'mime'].includes(k)) errors.push(`assets[${i}] unknown field: ${k}`);
      if (!isStr(a.asset_id) || !ID_RE.test(a.asset_id)) errors.push(`assets[${i}].asset_id invalid (opaque id only, no path/url)`);
      else {
        if (assetIds.has(a.asset_id)) errors.push(`duplicate asset_id: ${a.asset_id}`);
        assetIds.add(a.asset_id); assetById.set(a.asset_id, a as unknown as SharedAsset);
      }
      if (!['video', 'image', 'audio'].includes(a.kind as string)) errors.push(`assets[${i}].kind invalid`);
      if (a.duration_s !== undefined) num(errors, `assets[${i}].duration_s`, a.duration_s, 0, MAX_DUR);
    });
  }

  if (!isObj(doc.export)) errors.push('export is required');
  else {
    const e = doc.export;
    for (const k of Object.keys(e)) if (!['container', 'video_codec', 'audio_codec', 'width', 'height', 'fps', 'video_bitrate_kbps'].includes(k)) errors.push(`export unknown field: ${k}`);
    if (e.container !== 'mp4') errors.push('export.container must be mp4');
    if (e.video_codec !== 'h264') errors.push('export.video_codec must be h264');
    if (e.audio_codec !== 'aac') errors.push('export.audio_codec must be aac');
    if (!isInt(e.width) || e.width < 16 || e.width > 7680) errors.push('export.width out of range');
    if (!isInt(e.height) || e.height < 16 || e.height > 4320) errors.push('export.height out of range');
    num(errors, 'export.fps', e.fps, 1, 120);
    if (e.video_bitrate_kbps !== undefined && (!isInt(e.video_bitrate_kbps) || e.video_bitrate_kbps < 100 || e.video_bitrate_kbps > 100000)) errors.push('export.video_bitrate_kbps out of range');
  }

  if (!isObj(doc.timeline)) { errors.push('timeline is required'); return { ok: errors.length === 0, errors }; }
  for (const k of Object.keys(doc.timeline)) if (!['duration_s', 'tracks'].includes(k)) errors.push(`timeline unknown field: ${k}`);
  num(errors, 'timeline.duration_s', doc.timeline.duration_s, 0, MAX_DUR, true);
  const tracks = doc.timeline.tracks;
  if (!Array.isArray(tracks) || tracks.length < 1 || tracks.length > 64) {
    errors.push('timeline.tracks must have 1..64 entries');
    return { ok: errors.length === 0, errors };
  }

  const clipIds = new Set<string>();
  const trackIds = new Set<string>();
  let maxEnd = 0;

  tracks.forEach((t, ti) => {
    if (!isObj(t)) { errors.push(`tracks[${ti}] must be an object`); return; }
    for (const k of Object.keys(t)) if (!['track_id', 'kind', 'clips'].includes(k)) errors.push(`tracks[${ti}] unknown field: ${k}`);
    if (!isStr(t.track_id) || !ID_RE.test(t.track_id)) errors.push(`tracks[${ti}].track_id invalid`);
    else { if (trackIds.has(t.track_id)) errors.push(`duplicate track_id: ${t.track_id}`); trackIds.add(t.track_id); }
    if (!['video', 'audio', 'overlay'].includes(t.kind as string)) errors.push(`tracks[${ti}].kind invalid`);
    if (!Array.isArray(t.clips)) { errors.push(`tracks[${ti}].clips must be an array`); return; }
    if (t.clips.length > 2000) errors.push(`tracks[${ti}].clips exceeds 2000`);

    (t.clips as unknown[]).forEach((c, ci) => {
      const at = `tracks[${ti}].clips[${ci}]`;
      if (!isObj(c)) { errors.push(`${at} must be an object`); return; }
      for (const k of Object.keys(c)) if (!['clip_id', 'type', 'asset_id', 'start_s', 'end_s', 'trim_in_s', 'trim_out_s', 'z_index', 'opacity', 'gain_db', 'transform', 'transition_in', 'transition_out', 'text'].includes(k)) errors.push(`${at} unknown field: ${k}`);
      if (!isStr(c.clip_id) || !ID_RE.test(c.clip_id)) errors.push(`${at}.clip_id invalid`);
      else { if (clipIds.has(c.clip_id)) errors.push(`duplicate clip_id: ${c.clip_id}`); clipIds.add(c.clip_id); }

      const type = c.type;
      if (type !== 'media' && type !== 'text') errors.push(`${at}.type invalid`);
      num(errors, `${at}.start_s`, c.start_s, 0, MAX_DUR);
      num(errors, `${at}.end_s`, c.end_s, 0, MAX_DUR);
      if (isNum(c.start_s) && isNum(c.end_s)) {
        if (c.end_s <= c.start_s) errors.push(`${at}: end_s must be > start_s`);
        if (c.end_s > maxEnd) maxEnd = c.end_s;
      }

      if (type === 'media') {
        if (!isStr(c.asset_id) || !ID_RE.test(c.asset_id)) errors.push(`${at}.asset_id required for media clip`);
        else if (assetIds.size && !assetIds.has(c.asset_id)) errors.push(`${at}.asset_id references unknown asset: ${c.asset_id}`);
        if (c.trim_in_s !== undefined) num(errors, `${at}.trim_in_s`, c.trim_in_s, 0, MAX_DUR);
        if (c.trim_out_s !== undefined) num(errors, `${at}.trim_out_s`, c.trim_out_s, 0, MAX_DUR);
        if (isNum(c.trim_in_s) && isNum(c.trim_out_s)) {
          if (c.trim_out_s <= c.trim_in_s) errors.push(`${at}: trim_out_s must be > trim_in_s`);
          const asset = isStr(c.asset_id) ? assetById.get(c.asset_id) : undefined;
          if (asset && isNum(asset.duration_s) && c.trim_out_s > (asset.duration_s as number) + 1e-6) errors.push(`${at}: trim_out_s exceeds asset duration`);
          if (isNum(c.start_s) && isNum(c.end_s)) {
            const srcLen = c.trim_out_s - c.trim_in_s;
            const tlLen = c.end_s - c.start_s;
            if (Math.abs(srcLen - tlLen) > 0.05) errors.push(`${at}: implicit speed change not allowed`);
          }
        }
        if (c.text !== undefined) errors.push(`${at}: media clip must not carry text`);
      } else if (type === 'text') {
        if (!isObj(c.text) || !isStr((c.text as Record<string, unknown>).content)) errors.push(`${at}.text.content required for text clip`);
        else {
          const tx = c.text as Record<string, unknown>;
          for (const k of Object.keys(tx)) if (!['content', 'font_size', 'color', 'x', 'y', 'align', 'font_family', 'font_weight', 'line_height', 'box_width'].includes(k)) errors.push(`${at}.text unknown field: ${k}`);
          if (isStr(tx.content) && (tx.content as string).length > 2000) errors.push(`${at}.text.content too long`);
          if (tx.color !== undefined && (!isStr(tx.color) || !HEX_RE.test(tx.color as string))) errors.push(`${at}.text.color must be #rrggbb`);
          if (tx.align !== undefined && !['left', 'center', 'right'].includes(tx.align as string)) errors.push(`${at}.text.align invalid`);
          if (tx.font_size !== undefined && (!isInt(tx.font_size) || tx.font_size < 8 || tx.font_size > 400)) errors.push(`${at}.text.font_size invalid`);
          if (tx.font_family !== undefined && tx.font_family !== 'DejaVu Sans') errors.push(`${at}.text.font_family unsupported`);
          if (tx.font_weight !== undefined && ![400,500,600,700].includes(tx.font_weight as number)) errors.push(`${at}.text.font_weight invalid`);
          if (tx.line_height !== undefined) num(errors, `${at}.text.line_height`, tx.line_height, 0.8, 2);
          if (tx.x !== undefined) num(errors, `${at}.text.x`, tx.x, 0, 1);
          if (tx.y !== undefined) num(errors, `${at}.text.y`, tx.y, 0, 1);
          if (tx.box_width !== undefined) num(errors, `${at}.text.box_width`, tx.box_width, 0, 1, true);
          if (Number(tx.x ?? 0.1) + Number(tx.box_width ?? 0.8) > 1.000001) errors.push(`${at}.text normalized title box exceeds canvas width`);

        }
        if (c.asset_id !== undefined) errors.push(`${at}: text clip must not carry asset_id`);
      }

      if (c.opacity !== undefined) num(errors, `${at}.opacity`, c.opacity, 0, 1);
      if (c.gain_db !== undefined) num(errors, `${at}.gain_db`, c.gain_db, -60, 12);
      if (c.z_index !== undefined && (!isInt(c.z_index) || c.z_index < 0 || c.z_index > 1000)) errors.push(`${at}.z_index out of range`);
      for (const tk of ['transition_in', 'transition_out'] as const) {
        if (c[tk] !== undefined) {
          const tr = c[tk];
          if (!isObj(tr) || !['none', 'fade', 'crossfade'].includes((tr as Record<string, unknown>).kind as string)) errors.push(`${at}.${tk}.kind must be none|fade|crossfade`);
          else num(errors, `${at}.${tk}.duration_s`, (tr as Record<string, unknown>).duration_s, 0, 10);
        }
      }
    });
  });

  if (isNum(doc.timeline.duration_s) && maxEnd > doc.timeline.duration_s + 1e-6) errors.push(`timeline.duration_s is shorter than last clip end (${maxEnd})`);
  return { ok: errors.length === 0, errors };
}

/** Deterministic canonical form for byte-stable round trips. */
export function canonicalize(doc: MinuEditProjectV1): MinuEditProjectV1 {
  const assets = [...doc.assets].sort((a, b) => a.asset_id.localeCompare(b.asset_id)).map((a) => stripUndefined(a));
  const tracks = doc.timeline.tracks.map((t) => ({
    track_id: t.track_id,
    kind: t.kind,
    clips: [...t.clips].sort((a, b) => a.start_s - b.start_s || a.clip_id.localeCompare(b.clip_id)).map((c) => stripUndefined(c)),
  }));
  return stripUndefined({
    schema_version: SCHEMA_VERSION,
    project_id: doc.project_id,
    title: doc.title,
    created_at: doc.created_at,
    updated_at: doc.updated_at,
    owner: { tenant_id: doc.owner.tenant_id, owner_id: doc.owner.owner_id },
    canvas: stripUndefined(doc.canvas),
    assets,
    timeline: { duration_s: doc.timeline.duration_s, tracks },
    export: stripUndefined(doc.export),
  }) as MinuEditProjectV1;
}

function stripUndefined<T>(obj: T): T {
  if (Array.isArray(obj)) return obj.map((v) => stripUndefined(v)) as unknown as T;
  if (obj && typeof obj === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
      if (v === undefined) continue;
      out[k] = v && typeof v === 'object' ? stripUndefined(v) : v;
    }
    return out as T;
  }
  return obj;
}
