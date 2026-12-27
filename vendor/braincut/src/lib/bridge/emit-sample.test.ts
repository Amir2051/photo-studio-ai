// Not a unit test per se: emits a real shared-project document produced by the Minu adapter
// from a realistic braincut editing state, so it can be validated against the SERVER validator
// (validate_project.py) — proving the Minu side and the headless backend agree on the contract.
import { describe, it, expect } from 'vitest';
import { writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Project, MediaItem } from '../project/types';
import { exportProject, type AssetResolver } from './adapter';

const OUT = join(tmpdir(), 'minu_emitted_project.json');
const OWNER = { tenant_id: 'tenant-demo', owner_id: 'owner-example-demo' };
const ASSET_MAP: Record<string, string> = { 'm-a': 'clip-a', 'm-b': 'clip-b', 'm-music': 'music-x' };
const resolveAsset: AssetResolver = (m) => (ASSET_MAP[m.id] ? { assetId: ASSET_MAP[m.id] } : null);

function media(id: string, kind: MediaItem['kind'], duration: number, name: string): MediaItem {
  return { id, name, kind, binId: null, duration, width: kind === 'audio' ? 0 : 1080, height: kind === 'audio' ? 0 : 1920, fps: kind === 'audio' ? null : 30, hasVideo: kind !== 'audio', hasAudio: kind !== 'image', channels: kind === 'audio' ? 2 : 0, sampleRate: kind === 'audio' ? 48000 : 0, videoCodec: null, audioCodec: null, container: null, mimeType: kind === 'audio' ? 'audio/mp4' : 'video/mp4', fileSize: 1000, rotation: 0, alpha: false, status: 'ready', proxy: null, converted: null, thumbnail: null, label: 'none', addedAt: 0 };
}

describe('emit shared project for server-side contract validation', () => {
  it('writes a schema-valid doc from the Minu adapter', () => {
    const project: Project = {
      id: 'minu-demo-0001', name: 'Fictional demo', version: 1, createdAt: 1_700_000_000_000, modifiedAt: 1_700_000_100_000,
      media: [media('m-a', 'video', 8, 'A.mp4'), media('m-b', 'video', 8, 'B.mp4'), media('m-music', 'audio', 20, 'bed.m4a')],
      bins: [], activeSequenceId: 'seq1',
      sequences: [{ id: 'seq1', name: 'Seq', width: 1080, height: 1920, fps: 30, sampleRate: 48000, markers: [], inPoint: null, outPoint: null,
        tracks: [
          { id: 'v1', kind: 'video', name: 'V1', muted: false, solo: false, locked: false, hidden: false, volume: 0, height: 64,
            transitions: [{ id: 'tr1', type: 'crossfade', leftClipId: 'c1', rightClipId: 'c2', start: 5.5, duration: 1, params: {} }],
            clips: [
              { id: 'c1', kind: 'video', name: 'A', mediaId: 'm-a', start: 0, duration: 6, in: 2, speed: 1, reverse: false, linkId: null, enabled: true, label: 'none', effects: [] },
              { id: 'c2', kind: 'video', name: 'B', mediaId: 'm-b', start: 6, duration: 6, in: 0, speed: 1, reverse: false, linkId: null, enabled: true, label: 'none', effects: [] },
            ] },
          { id: 'ov1', kind: 'video', name: 'Text', muted: false, solo: false, locked: false, hidden: false, volume: 0, height: 64, transitions: [],
            clips: [{ id: 't1', kind: 'title', name: 'Hi', mediaId: null, start: 1, duration: 4, in: 0, speed: 1, reverse: false, linkId: null, enabled: true, label: 'none', effects: [],
              title: { text: 'Chapter One', fontFamily: 'DejaVu Sans', fontSize: 64, fontWeight: 700, italic: false, color: '#ffffff', align: 'center', lineHeight: 1.2, letterSpacing: 0, stroke: null, shadow: null, background: null, box: { x: 0.1, y: 0.8, width: 0.8 } } }] },
          { id: 'a1', kind: 'audio', name: 'A1', muted: false, solo: false, locked: false, hidden: false, volume: -6, height: 64, transitions: [],
            clips: [{ id: 'm1', kind: 'audio', name: 'bed', mediaId: 'm-music', start: 0, duration: 12, in: 0, speed: 1, reverse: false, linkId: null, enabled: true, label: 'none', effects: [] }] },
        ] }],
    };
    const res = exportProject(project, { owner: OWNER, resolveAsset });
    expect(res.ok).toBe(true);
    writeFileSync(OUT, JSON.stringify(res.doc, null, 2));
    expect(res.doc!.project_id).toMatch(/^[A-Za-z0-9_-]{8,64}$/);
  });
});
