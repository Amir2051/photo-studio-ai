import { describe, it, expect } from 'vitest';
import type { Project, MediaItem } from '../project/types';
import { exportProject, importProject, type AssetResolver, type MediaInfoResolver } from './adapter';
import { validateSharedProject, canonicalize } from './shared-project';

const OWNER = { tenant_id: 'tenant-demo', owner_id: 'owner-example-demo' };

function media(id: string, kind: MediaItem['kind'], duration: number, name: string): MediaItem {
  return {
    id, name, kind, binId: null, duration, width: kind === 'audio' ? 0 : 1080, height: kind === 'audio' ? 0 : 1920,
    fps: kind === 'audio' ? null : 30, hasVideo: kind !== 'audio', hasAudio: kind !== 'image', channels: kind === 'audio' ? 2 : 0,
    sampleRate: kind === 'audio' ? 48000 : 0, videoCodec: null, audioCodec: null, container: null,
    mimeType: kind === 'audio' ? 'audio/mp4' : 'video/mp4', fileSize: 1000, rotation: 0, alpha: false,
    status: 'ready', proxy: null, converted: null, thumbnail: null, label: 'none', addedAt: 0,
  };
}

// opaque authorized ids the server manifest resolves (clip-a, clip-b, music-x)
const ASSET_MAP: Record<string, string> = { 'm-a': 'clip-a', 'm-b': 'clip-b', 'm-music': 'music-x' };
const resolveAsset: AssetResolver = (m) => (ASSET_MAP[m.id] ? { assetId: ASSET_MAP[m.id] } : null);

function fixtureProject(): Project {
  return {
    id: 'minu-demo-0001', name: 'Fictional demo', version: 1, createdAt: 1_700_000_000_000, modifiedAt: 1_700_000_100_000,
    media: [media('m-a', 'video', 8, 'A.mp4'), media('m-b', 'video', 8, 'B.mp4'), media('m-music', 'audio', 20, 'bed.m4a')],
    bins: [], activeSequenceId: 'seq1',
    sequences: [{
      id: 'seq1', name: 'Seq', width: 1080, height: 1920, fps: 30, sampleRate: 48000,
      markers: [], inPoint: null, outPoint: null,
      tracks: [
        { id: 'v1', kind: 'video', name: 'V1', muted: false, solo: false, locked: false, hidden: false, volume: 0, height: 64,
          transitions: [{ id: 'tr1', type: 'crossfade', leftClipId: 'c1', rightClipId: 'c2', start: 5.5, duration: 1, params: {} }],
          clips: [
            { id: 'c1', kind: 'video', name: 'A', mediaId: 'm-a', start: 0, duration: 6, in: 2, speed: 1, reverse: false, linkId: null, enabled: true, label: 'none', effects: [] },
            { id: 'c2', kind: 'video', name: 'B', mediaId: 'm-b', start: 6, duration: 6, in: 0, speed: 1, reverse: false, linkId: null, enabled: true, label: 'none', effects: [] },
          ] },
        { id: 'ov1', kind: 'video', name: 'Text', muted: false, solo: false, locked: false, hidden: false, volume: 0, height: 64, transitions: [],
          clips: [
            { id: 't1', kind: 'title', name: 'Hi', mediaId: null, start: 1, duration: 4, in: 0, speed: 1, reverse: false, linkId: null, enabled: true, label: 'none', effects: [],
              title: { text: 'Chapter One', fontFamily: 'DejaVu Sans', fontSize: 64, fontWeight: 700, italic: false, color: '#ffffff', align: 'center', lineHeight: 1.2, letterSpacing: 0, stroke: null, shadow: null, background: null, box: { x: 0.1, y: 0.8, width: 0.8 } } },
          ] },
        { id: 'a1', kind: 'audio', name: 'A1', muted: false, solo: false, locked: false, hidden: false, volume: -6, height: 64, transitions: [],
          clips: [
            { id: 'm1', kind: 'audio', name: 'bed', mediaId: 'm-music', start: 0, duration: 12, in: 0, speed: 1, reverse: false, linkId: null, enabled: true, label: 'none', effects: [] },
          ] },
      ],
    }],
  };
}

describe('bridge adapter — export', () => {
  it('exports a valid, schema-passing shared project from real braincut state', () => {
    const res = exportProject(fixtureProject(), { owner: OWNER, resolveAsset });
    expect(res.ok).toBe(true);
    expect(res.doc).toBeDefined();
    const v = validateSharedProject(res.doc!);
    expect(v.errors).toEqual([]);
    expect(v.ok).toBe(true);
  });

  it('maps timeline position, trim, crossfade, text overlay and audio gain', () => {
    const { doc } = exportProject(fixtureProject(), { owner: OWNER, resolveAsset });
    const vtrack = doc!.timeline.tracks.find((t) => t.track_id === 'v1')!;
    const c1 = vtrack.clips.find((c) => c.clip_id === 'c1')!;
    expect([c1.start_s, c1.end_s, c1.trim_in_s, c1.trim_out_s]).toEqual([0, 6, 2, 8]);
    const c2 = vtrack.clips.find((c) => c.clip_id === 'c2')!;
    expect(c2.transition_in).toEqual({ kind: 'crossfade', duration_s: 1 });
    const text = doc!.timeline.tracks.flatMap((t) => t.clips).find((c) => c.type === 'text')!;
    expect(text.text!.content).toBe('Chapter One');
    const audio = doc!.timeline.tracks.find((t) => t.track_id === 'a1')!.clips[0];
    expect(audio.gain_db).toBe(-6);
    expect(doc!.timeline.duration_s).toBe(12);
    expect(doc!.canvas.aspect_ratio).toBe('9:16');
  });

  it('uses opaque asset ids only — no paths or file names leak', () => {
    const { doc } = exportProject(fixtureProject(), { owner: OWNER, resolveAsset });
    for (const a of doc!.assets) expect(a.asset_id).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
    expect(doc!.assets.map((a) => a.asset_id).sort()).toEqual(['clip-a', 'clip-b', 'music-x']);
  });

  it('round trips to a canonical fixed point (export → import → export)', () => {
    const first = exportProject(fixtureProject(), { owner: OWNER, resolveAsset }).doc!;
    const resolveMedia: MediaInfoResolver = (a) => ({ id: `m-${a.asset_id}`, name: a.label ?? a.asset_id, kind: a.kind, duration: a.duration_s ?? 0, width: a.width ?? 0, height: a.height ?? 0, mimeType: a.mime ?? '' });
    const reopened = importProject(first, resolveMedia);
    // re-export with a resolver mapping the rebuilt media ids back to the same opaque ids
    const back = exportProject(reopened, { owner: OWNER, resolveAsset: (m) => ({ assetId: m.id.replace(/^m-/, '') }) }).doc!;
    expect(canonicalize(back)).toEqual(canonicalize(first));
  });
});

describe('bridge adapter — honest capability gating', () => {
  it('rejects a speed change instead of faking it', () => {
    const p = fixtureProject();
    p.sequences[0].tracks[0].clips[0].speed = 2;
    const res = exportProject(p, { owner: OWNER, resolveAsset });
    expect(res.ok).toBe(false);
    expect(res.issues.some((i) => i.code === 'unsupported_speed')).toBe(true);
  });

  it('rejects an unsupported transition', () => {
    const p = fixtureProject();
    p.sequences[0].tracks[0].transitions[0].type = 'star-wipe';
    const res = exportProject(p, { owner: OWNER, resolveAsset });
    expect(res.ok).toBe(false);
    expect(res.issues.some((i) => i.code === 'unsupported_transition')).toBe(true);
  });

  it('rejects an unauthorized asset (not in the owner manifest)', () => {
    const p = fixtureProject();
    p.media.push(media('m-x', 'video', 5, 'X.mp4'));
    p.sequences[0].tracks[0].clips[0].mediaId = 'm-x';
    const res = exportProject(p, { owner: OWNER, resolveAsset });
    expect(res.ok).toBe(false);
    expect(res.issues.some((i) => i.code === 'unauthorized_asset')).toBe(true);
  });
});


it('keeps asymmetrical accented title style and coordinates through a round trip', () => {
  const p=fixtureProject();
  const title=p.sequences[0].tracks[1].clips[0].title!;
  Object.assign(title,{text:'Café long title\nÉ',align:'right',fontWeight:700,lineHeight:1.35,box:{x:.125,y:.625,width:.6}});
  const doc=exportProject(p,{owner:OWNER,resolveAsset}).doc!;
  const clip=doc.timeline.tracks[1].clips[0];
  expect(clip.text).toMatchObject({content:'Café long title\nÉ',align:'right',font_weight:700,line_height:1.35,x:.125,y:.625,box_width:.6});
  const reopened=importProject(doc,a=>({id:a.asset_id,name:a.asset_id,kind:a.kind,duration:a.duration_s??0,width:a.width??0,height:a.height??0,mimeType:a.mime??''}));
  expect(reopened.sequences[0].tracks[1].clips[0].title).toMatchObject({align:'right',lineHeight:1.35,fontWeight:700,box:{x:.125,y:.625,width:.6}});
});
it('declines unsupported title effects and applies legacy defaults explicitly', () => {
  const p=fixtureProject();p.sequences[0].tracks[1].clips[0].title!.italic=true;
  expect(exportProject(p,{owner:OWNER,resolveAsset}).issues.some(i=>i.code==='unsupported_title_style')).toBe(true);
  const doc=exportProject(fixtureProject(),{owner:OWNER,resolveAsset}).doc!;
  const t=doc.timeline.tracks[1].clips[0].text!;
  delete t.font_family;delete t.font_weight;delete t.line_height;delete t.box_width;
  const imported=importProject(doc,()=>null).sequences[0].tracks[1].clips[0].title!;
  expect(imported.fontFamily).toBe('DejaVu Sans');
  expect(imported.box.width).toBe(.8);
});
