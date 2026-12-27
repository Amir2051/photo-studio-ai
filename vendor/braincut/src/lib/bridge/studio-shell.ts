// Unified filmmaking shell — framework-agnostic controller.
//
// Owns the one-nav state machine (Record & Edit · AI Director · Cinema Studio · Elements ·
// Timeline · Library · Publish) and the end-to-end flow that ties the verified bridge together:
// director proposal → user approval → render → poll → preview/seek → mocked publish. Pure logic,
// unit-tested; the Svelte view (UnifiedStudio.svelte) binds to this.

import type { BridgeClient, JobState, PublishReceipt } from './render-client';
import type { DirectorRegistry, DirectorProposal, DirectorContext } from './director';
import type { MinuEditProjectV1 } from './shared-project';
import type { ExportIssue } from './adapter';

export type Section = 'record' | 'director' | 'cinema' | 'elements' | 'timeline' | 'library' | 'publish';
export const SECTIONS: { id: Section; label: string }[] = [
  { id: 'record', label: 'Record & Edit' },
  { id: 'director', label: 'AI Director' },
  { id: 'cinema', label: 'Cinema Studio' },
  { id: 'elements', label: 'Elements' },
  { id: 'timeline', label: 'Timeline' },
  { id: 'library', label: 'Library' },
  { id: 'publish', label: 'Publish' },
];

export type ShellStatus = 'idle' | 'proposing' | 'proposed' | 'rendering' | 'rendered' | 'publishing' | 'published' | 'error';

export interface ShellState {
  section: Section;
  status: ShellStatus;
  providerId: string;
  proposal?: DirectorProposal;
  issues?: ExportIssue[];
  job?: JobState;
  mediaName?: string;
  mediaUrl?: string;
  receipt?: PublishReceipt;
  error?: string;
}

export interface StudioShellOptions {
  client: BridgeClient;
  registry: DirectorRegistry;
  context: DirectorContext;
  defaultProvider?: string;
}

export function createStudioShell(opts: StudioShellOptions) {
  let state: ShellState = { section: 'director', status: 'idle', providerId: opts.defaultProvider ?? 'rz-local' };
  const subs = new Set<(s: ShellState) => void>();
  const emit = () => { for (const cb of subs) cb(state); };
  const set = (patch: Partial<ShellState>) => { state = { ...state, ...patch }; emit(); };

  async function runRender(project: MinuEditProjectV1): Promise<void> {
    set({ status: 'rendering', job: undefined, mediaName: undefined, mediaUrl: undefined, error: undefined });
    try {
      const submitted = await opts.client.submitRender(project);
      set({ job: submitted });
      const done = await opts.client.pollRender(submitted.job_id, { onProgress: (j) => set({ job: j }) });
      if (done.status === 'succeeded' && done.result?.media_name) {
        set({ status: 'rendered', job: done, mediaName: done.result.media_name, mediaUrl: await opts.client.authorizedMediaUrl(done.job_id,done.result.media_name), section: 'timeline' });
      } else {
        set({ status: 'error', job: done, error: done.error || `Render ${done.status}.` });
      }
    } catch (e) {
      set({ status: 'error', error: e instanceof Error ? e.message : String(e) });
    }
  }

  return {
    getState: (): ShellState => state,
    subscribe(cb: (s: ShellState) => void): () => void { subs.add(cb); cb(state); return () => subs.delete(cb); },
    setSection(section: Section) { set({ section }); },
    setProvider(providerId: string) { set({ providerId }); },

    /** AI Director: get a proposal (always requires explicit approval before any render). */
    async propose(brief: string): Promise<void> {
      set({ status: 'proposing', proposal: undefined, error: undefined });
      try {
        const proposal = await opts.registry.propose(state.providerId, brief, opts.context);
        set({ status: 'proposed', proposal });
      } catch (e) {
        set({ status: 'error', error: e instanceof Error ? e.message : String(e) });
      }
    },

    /** User approved the director's proposal → render it. Nothing renders without this call. */
    async approveRender(): Promise<void> {
      if (!state.proposal) { set({ status: 'error', error: 'No proposal to approve.' }); return; }
      await runRender(state.proposal.project);
    },

    discardProposal() { set({ status: 'idle', proposal: undefined }); },

    /** Timeline path: render a project exported from the real editor (adapter.exportProject). */
    async renderProject(doc: MinuEditProjectV1, issues?: ExportIssue[]) {
      if (issues && issues.length) { set({ status: 'error', issues, error: 'Fix unsupported features before rendering.' }); return; }
      await runRender(doc);
    },

    async refreshPreview(): Promise<void> {
      if (!state.job?.job_id || !state.mediaName) return;
      try { set({ mediaUrl: await opts.client.authorizedMediaUrl(state.job.job_id,state.mediaName) }); }
      catch(e) { set({ error: e instanceof Error ? e.message : String(e) }); }
    },
    async refreshUpload(): Promise<void> {
      if (!state.job?.job_id || !state.receipt || state.receipt.test_mode) return;
      try { const receipt = await opts.client.publishStatus(state.job.job_id); set({ receipt, status:receipt.upload_status==='succeeded'?'published':'rendered' }); }
      catch(e) { set({ error: e instanceof Error ? e.message : String(e) }); }
    },
    /** Publish — mocked in preview/test mode; never a real post there. */
    async publish(args: { title?: string; visibility?: 'private' | 'unlisted' | 'public'; contains_synthetic_media?: boolean; made_for_kids?: boolean } = {}): Promise<void> {
      if (!state.mediaName) { set({ status: 'error', error: 'Nothing rendered to publish yet.' }); return; }
      set({ status: 'publishing', receipt: undefined });
      try {
        const receipt = await opts.client.publish({ job_id: state.job?.job_id, media_name: state.mediaName, title: args.title, visibility: args.visibility ?? 'private', contains_synthetic_media:args.contains_synthetic_media, made_for_kids:args.made_for_kids });
        set({ status: receipt.test_mode || receipt.upload_status === 'succeeded' ? 'published' : 'rendered', receipt, section: 'publish' });
      } catch (e) {
        set({ status: 'error', error: e instanceof Error ? e.message : String(e) });
      }
    },
  };
}

export type StudioShell = ReturnType<typeof createStudioShell>;
