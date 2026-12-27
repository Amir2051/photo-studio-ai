// Minu ↔ YouTube AI Studio bridge — director model selector.
//
// An extensible interface for "AI Director" providers (RZ local, OpenAI, Claude, …). A
// provider PROPOSES a validated shot list / timeline and captions; the user must approve
// before anything renders. This module never publishes, never auto-renders, and makes no
// paid model calls — remote providers are disabled by default and fail honestly when off.

import {
  type MinuEditProjectV1, type SharedTrack, type SharedClip, type SharedAsset, type Owner,
  validateSharedProject, canonicalize,
} from './shared-project';

export interface ShotSpec {
  asset_id: string;        // must be an authorized asset
  seconds: number;         // on-screen duration
  caption?: string;        // optional overlay text
  transition?: 'none' | 'fade' | 'crossfade';
}

export interface DirectorContext {
  owner: Owner;
  authorizedAssets: SharedAsset[];   // only these may appear in a proposal
  canvas: { width: number; height: number; fps: number; aspect_ratio: string };
}

export interface DirectorProposal {
  provider: string;
  requiresApproval: true;            // always — the user approves before render
  shots: ShotSpec[];
  captions: string[];
  notes?: string;
  /** assembled + client-validated shared project the user can send to render after approval */
  project: MinuEditProjectV1;
}

export interface DirectorProvider {
  id: string;
  label: string;
  kind: 'local' | 'remote';
  /** false when the provider cannot run here (e.g. remote provider with no server proxy) */
  available(): boolean;
  /** why it is unavailable, for honest UI messaging */
  unavailableReason?: string;
  propose(brief: string, ctx: DirectorContext): Promise<DirectorProposal>;
}

const r3 = (n: number) => Math.round(n * 1000) / 1000;

/** Assemble a validated shared project from an ordered shot list. Pure, deterministic. */
export function buildProjectFromShots(providerId: string, brief: string, shots: ShotSpec[], ctx: DirectorContext): DirectorProposal {
  const authorized = new Set(ctx.authorizedAssets.map((a) => a.asset_id));
  for (const s of shots) {
    if (!authorized.has(s.asset_id)) throw new Error(`Director proposed an unauthorized asset: ${s.asset_id}`);
    if (!(s.seconds > 0)) throw new Error('Each shot needs a positive duration.');
  }

  const videoClips: SharedClip[] = [];
  const textClips: SharedClip[] = [];
  const captions: string[] = [];
  let cursor = 0; let n = 0;

  for (const s of shots) {
    const start = r3(cursor);
    const end = r3(cursor + s.seconds);
    const asset = ctx.authorizedAssets.find((a) => a.asset_id === s.asset_id)!;
    const clip: SharedClip = { clip_id: `shot-${++n}`, type: 'media', asset_id: s.asset_id, start_s: start, end_s: end, z_index: 0 };
    if (asset.kind !== 'image') { clip.trim_in_s = 0; clip.trim_out_s = r3(s.seconds); }
    if (s.transition && s.transition !== 'none') clip.transition_in = { kind: s.transition, duration_s: 0.5 };
    videoClips.push(clip);
    if (s.caption) {
      captions.push(s.caption);
      textClips.push({ clip_id: `cap-${n}`, type: 'text', start_s: start, end_s: end, z_index: 10, text: { content: s.caption, font_size: 48, color: '#ffffff', align: 'center', x: 0.1, y: 0.8 } });
    }
    cursor = end;
  }

  const tracks: SharedTrack[] = [{ track_id: 'v1', kind: 'video', clips: videoClips }];
  if (textClips.length) tracks.push({ track_id: 'ov1', kind: 'overlay', clips: textClips });

  const doc: MinuEditProjectV1 = {
    schema_version: 'minu-edit-project-v1',
    project_id: `director-${Date.now().toString(36)}`.slice(0, 64),
    title: brief.slice(0, 200) || 'Director cut',
    owner: ctx.owner,
    canvas: ctx.canvas,
    assets: ctx.authorizedAssets.filter((a) => shots.some((s) => s.asset_id === a.asset_id)),
    timeline: { duration_s: r3(cursor), tracks },
    export: { container: 'mp4', video_codec: 'h264', audio_codec: 'aac', width: ctx.canvas.width, height: ctx.canvas.height, fps: ctx.canvas.fps },
  };
  const canon = canonicalize(doc);
  const check = validateSharedProject(canon);
  if (!check.ok) throw new Error(`Director produced an invalid project: ${check.errors[0]}`);
  return { provider: providerId, requiresApproval: true, shots, captions, project: canon };
}

/** RZ local director: deterministic, no network, no cost. Lays authorized assets end to end. */
export class RZLocalDirector implements DirectorProvider {
  id = 'rz-local';
  label = 'Offline shot template (no AI model)';
  kind = 'local' as const;
  available(): boolean { return true; }
  async propose(brief: string, ctx: DirectorContext): Promise<DirectorProposal> {
    const videos = ctx.authorizedAssets.filter((a) => a.kind !== 'audio');
    if (!videos.length) throw new Error('No authorized visual assets to work with.');
    const words = brief.split(/\s+/).filter(Boolean);
    const shots: ShotSpec[] = videos.slice(0, 6).map((a, i) => ({
      asset_id: a.asset_id,
      seconds: Math.min(6, Math.max(2, a.duration_s ?? 4)),
      caption: words.length ? words.slice(i * 2, i * 2 + 2).join(' ') || undefined : undefined,
      transition: i === 0 ? 'none' : 'crossfade',
    }));
    return buildProjectFromShots(this.id, brief, shots, ctx);
  }
}

/**
 * Remote provider shell (OpenAI / Claude). Disabled by default: no paid calls are made from
 * the browser or this module. A deployment may later wire a server-side, consent-gated proxy
 * and pass canProposeViaServer=true; until then it fails honestly instead of pretending.
 */
export class RemoteDirector implements DirectorProvider {
  kind = 'remote' as const;
  unavailableReason = 'Remote director is disabled in this build — no paid model calls are made. Wire a server-side proxy to enable.';
  constructor(
    public id: string,
    public label: string,
    private canProposeViaServer = false,
    private serverPropose?: (brief: string, ctx: DirectorContext) => Promise<ShotSpec[]>,
  ) {}
  available(): boolean { return this.canProposeViaServer && !!this.serverPropose; }
  async propose(brief: string, ctx: DirectorContext): Promise<DirectorProposal> {
    if (!this.available()) throw new Error(this.unavailableReason);
    const shots = await this.serverPropose!(brief, ctx);
    return buildProjectFromShots(this.id, brief, shots, ctx);
  }
}

export class DirectorRegistry {
  private providers = new Map<string, DirectorProvider>();
  register(p: DirectorProvider): this { this.providers.set(p.id, p); return this; }
  get(id: string): DirectorProvider | undefined { return this.providers.get(id); }
  list(): DirectorProvider[] { return [...this.providers.values()]; }
  async propose(id: string, brief: string, ctx: DirectorContext): Promise<DirectorProposal> {
    const p = this.providers.get(id);
    if (!p) throw new Error(`Unknown director provider: ${id}`);
    if (!p.available()) throw new Error(p.unavailableReason ?? `Provider ${id} is unavailable.`);
    return p.propose(brief, ctx);
  }
}

/** Default registry: RZ local enabled; OpenAI/Claude present but disabled (no paid calls). */
export function createDefaultDirectorRegistry(opts: { serverPropose?: (brief:string,ctx:DirectorContext)=>Promise<ShotSpec[]> } = {}): DirectorRegistry {
  const registry=new DirectorRegistry();
  if(opts.serverPropose){
    registry.register(new RemoteDirector('rz-local','RZ Director (local model)',true,opts.serverPropose));
    const template=new RZLocalDirector();template.id='offline-template';registry.register(template);
  }else registry.register(new RZLocalDirector());
  return registry
    .register(new RemoteDirector('openai', 'OpenAI Director (disabled)'))
    .register(new RemoteDirector('claude', 'Claude Director (disabled)'));
}
