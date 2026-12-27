import { describe, it, expect } from 'vitest';
import { createDefaultDirectorRegistry, RZLocalDirector, buildProjectFromShots, type DirectorContext } from './director';
import { validateSharedProject } from './shared-project';

const CTX: DirectorContext = {
  owner: { tenant_id: 'tenant-demo', owner_id: 'owner-example-demo' },
  canvas: { width: 1080, height: 1920, fps: 30, aspect_ratio: '9:16' },
  authorizedAssets: [
    { asset_id: 'clip-a', kind: 'video', duration_s: 6 },
    { asset_id: 'clip-b', kind: 'video', duration_s: 6 },
    { asset_id: 'music-x', kind: 'audio', duration_s: 20 },
  ],
};

describe('director model selector', () => {
  it('RZ local director proposes a validated project needing approval', async () => {
    const reg = createDefaultDirectorRegistry();
    const proposal = await reg.propose('rz-local', 'cold open then reveal', CTX);
    expect(proposal.requiresApproval).toBe(true);
    expect(proposal.provider).toBe('rz-local');
    const v = validateSharedProject(proposal.project);
    expect(v.errors).toEqual([]);
    expect(proposal.project.timeline.tracks[0].clips.length).toBeGreaterThan(0);
  });

  it('OpenAI and Claude providers are present but disabled (no paid calls)', async () => {
    const reg = createDefaultDirectorRegistry();
    expect(reg.get('openai')!.available()).toBe(false);
    expect(reg.get('claude')!.available()).toBe(false);
    await expect(reg.propose('openai', 'x', CTX)).rejects.toThrow(/disabled|no paid|unavailable/i);
  });

  it('refuses an unauthorized asset in a proposed shot list', () => {
    expect(() => buildProjectFromShots('rz-local', 'x', [{ asset_id: 'not-authorized', seconds: 3 }], CTX)).toThrow(/unauthorized/i);
  });

  it('lists the registered providers', () => {
    const ids = createDefaultDirectorRegistry().list().map((p) => p.id).sort();
    expect(ids).toEqual(['claude', 'openai', 'rz-local']);
  });
});
