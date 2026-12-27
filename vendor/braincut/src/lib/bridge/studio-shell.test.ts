import { describe, it, expect } from 'vitest';
import { createStudioShell, SECTIONS } from './studio-shell';
import { createDefaultDirectorRegistry, type DirectorContext } from './director';
import type { BridgeClient, JobState, PublishReceipt } from './render-client';
import type { MinuEditProjectV1 } from './shared-project';

const CTX: DirectorContext = {
  owner: { tenant_id: 'tenant-demo', owner_id: 'owner-example-demo' },
  canvas: { width: 1080, height: 1920, fps: 30, aspect_ratio: '9:16' },
  authorizedAssets: [
    { asset_id: 'clip-a', kind: 'video', duration_s: 6 },
    { asset_id: 'clip-b', kind: 'video', duration_s: 6 },
  ],
};

function fakeClient(): BridgeClient & { calls: string[] } {
  const calls: string[] = [];
  let submitted: JobState;
  return {
    calls,
    async submitRender(p: MinuEditProjectV1): Promise<JobState> { calls.push('render'); expect(p.owner.owner_id).toBe('owner-example-demo'); submitted = { job_id: 'job-1', status: 'queued' }; return submitted; },
    async getJob(id: string): Promise<JobState> { return { job_id: id, status: 'succeeded', result: { media_name: 'out.mp4', duration_s: 10 } }; },
    async pollRender(id: string): Promise<JobState> { calls.push('poll'); return { job_id: id, status: 'succeeded', result: { media_name: 'out.mp4', duration_s: 10 } }; },
    mediaUrl(name: string): string { return `/api/bridge/media/${name}`; },
    async authorizedMediaUrl(_id:string,name:string):Promise<string>{return `/api/bridge/media/${name}`;},
    async publish(args: { visibility?: 'private' | 'unlisted' | 'public' }): Promise<PublishReceipt> { calls.push('publish'); return { published: false, test_mode: true, mock_receipt: { id: 'mock-1', visibility: args.visibility } }; },
  } as unknown as BridgeClient & { calls: string[] };
}

describe('unified studio shell controller', () => {
  it('exposes one nav with all filmmaking sections', () => {
    expect(SECTIONS.map((s) => s.id)).toEqual(['record', 'director', 'cinema', 'elements', 'timeline', 'library', 'publish']);
  });

  it('director proposes, user approves, it renders, then preview URL is set', async () => {
    const client = fakeClient();
    const shell = createStudioShell({ client, registry: createDefaultDirectorRegistry(), context: CTX, defaultProvider: 'rz-local' });

    await shell.propose('cold open then reveal');
    expect(shell.getState().status).toBe('proposed');
    expect(shell.getState().proposal?.requiresApproval).toBe(true);
    expect(client.calls).not.toContain('render'); // nothing renders before approval

    await shell.approveRender();
    const s = shell.getState();
    expect(s.status).toBe('rendered');
    expect(s.mediaName).toBe('out.mp4');
    expect(s.mediaUrl).toBe('/api/bridge/media/out.mp4');
    expect(client.calls).toEqual(['render', 'poll']);
  });

  it('publish is mocked (test mode), never a real post', async () => {
    const client = fakeClient();
    const shell = createStudioShell({ client, registry: createDefaultDirectorRegistry(), context: CTX });
    await shell.propose('x');
    await shell.approveRender();
    await shell.publish({ visibility: 'private' });
    const s = shell.getState();
    expect(s.status).toBe('published');
    expect(s.receipt?.published).toBe(false);
    expect(s.receipt?.test_mode).toBe(true);
  });

  it('refuses to render a Timeline export that still has unsupported-feature issues', async () => {
    const client = fakeClient();
    const shell = createStudioShell({ client, registry: createDefaultDirectorRegistry(), context: CTX });
    await shell.renderProject({} as never, [{ code: 'unsupported_speed', message: 'speed' }]);
    expect(shell.getState().status).toBe('error');
    expect(client.calls).not.toContain('render');
  });

  it('notifies subscribers of state changes', async () => {
    const client = fakeClient();
    const shell = createStudioShell({ client, registry: createDefaultDirectorRegistry(), context: CTX });
    const seen: string[] = [];
    shell.subscribe((s) => seen.push(s.status));
    await shell.propose('x');
    expect(seen).toContain('proposing');
    expect(seen).toContain('proposed');
  });
});
