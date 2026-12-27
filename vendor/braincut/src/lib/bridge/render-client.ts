// Minu ↔ YouTube AI Studio bridge — render client (browser side).
//
// The browser NEVER holds PLUGIN_API_KEY. It calls the same-origin Minu Node gateway
// (/api/bridge/*), which injects the owner from the verified session and forwards to the
// headless plugin with the server-side bearer. Media is streamed with HTTP range requests
// (the <video> element issues them; the server answers 206/416), which is what powers seek.

import type { MinuEditProjectV1, Owner, SharedAsset } from './shared-project';

export type JobStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'interrupted';

export interface JobState {
  job_id: string;
  status: JobStatus;
  stage?: string;
  progress?: number;
  result?: { media_name: string; duration_s?: number; width?: number; height?: number; owner?: Owner };
  error?: string;
}

export interface PublishReceipt {
  published: boolean;      // always false in preview/test mode
  test_mode: boolean;      // true in preview
  mock_receipt?: Record<string, unknown>;
  message?: string;
  private_upload?: boolean;
  upload_status?: 'queued' | 'running' | 'succeeded' | 'unknown' | 'failed';
  privacy_status?: 'private';
  studio_url?: string | null;
}

export interface StudioSession { owner: Owner; authorized_assets: SharedAsset[]; truncated: boolean; private_upload_enabled: boolean; director_available: boolean; test_mode: boolean; }

export interface BridgeClientOptions {
  baseUrl?: string;                       // default '/api/bridge'
  getAuthToken?: () => string | null | Promise<string | null>; // production JWT; null in preview (cookie)
  fetchImpl?: typeof fetch;
}

export class BridgeError extends Error {
  constructor(public status: number, message: string) { super(message); this.name = 'BridgeError'; }
}

export function createBridgeClient(opts: BridgeClientOptions = {}) {
  const baseUrl = (opts.baseUrl ?? '/api/bridge').replace(/\/$/, '');
  const doFetch = opts.fetchImpl ?? globalThis.fetch;

  async function authHeaders(): Promise<Record<string, string>> {
    const h: Record<string, string> = { 'content-type': 'application/json' };
    if (opts.getAuthToken) {
      const t = await opts.getAuthToken();
      if (t) h.authorization = `Bearer ${t}`;
    }
    return h;
  }

  async function post<T>(path: string, body: unknown): Promise<T> {
    const res = await doFetch(`${baseUrl}${path}`, {
      method: 'POST', credentials: 'include', headers: await authHeaders(), body: JSON.stringify(body),
    });
    const text = await res.text();
    let json: unknown = {};
    try { json = text ? JSON.parse(text) : {}; } catch { /* non-json error */ }
    if (!res.ok) {
      const msg = (json as { error?: string })?.error || `Request failed (${res.status})`;
      throw new BridgeError(res.status, msg);
    }
    return json as T;
  }

  return {
    async getSession(): Promise<StudioSession> {
      const res=await doFetch(`${baseUrl}/session`,{method:'GET',credentials:'include',headers:await authHeaders()});
      if(!res.ok)throw new BridgeError(res.status,'Verified owner session unavailable.');
      return await res.json() as StudioSession;
    },
    async proposeDirector(brief: string): Promise<import('./director').ShotSpec[]> {
      const out=await post<{shots:import('./director').ShotSpec[]}>('/director',{brief});
      if(!Array.isArray(out.shots))throw new BridgeError(422,'Invalid director proposal.');
      return out.shots;
    },
    async downloadAsset(asset: SharedAsset): Promise<File> {
      const res=await doFetch(`${baseUrl}/asset/${encodeURIComponent(asset.asset_id)}`,{method:'GET',credentials:'include',headers:await authHeaders()});
      if(!res.ok)throw new BridgeError(res.status,'Authorized asset unavailable.');
      const mime=(res.headers.get('content-type')||'').split(';')[0];
      if(!/^(video|audio|image)\//.test(mime)||mime==='image/svg+xml')throw new BridgeError(415,'Unsupported authorized asset type.');
      if(Number(res.headers.get('content-length')||0)>256*1024*1024)throw new BridgeError(413,'Asset exceeds browser import limit.');
      const blob=await res.blob();
      if(blob.size>256*1024*1024)throw new BridgeError(413,'Asset exceeds browser import limit.');
      const ext=({'video/mp4':'mp4','video/quicktime':'mov','video/webm':'webm','video/x-matroska':'mkv','audio/mp4':'m4a','audio/mpeg':'mp3','audio/wav':'wav','audio/x-wav':'wav','audio/ogg':'ogg','audio/aac':'aac','image/png':'png','image/jpeg':'jpg'} as Record<string,string>)[mime] || (asset.kind==='video'?'mp4':asset.kind==='audio'?'wav':'png');
      return new File([blob],`${asset.asset_id}.${ext}`,{type:mime});
    },
    /** Submit a validated project for server-side render. Owner is set by the gateway, not here. */
    async submitRender(project: MinuEditProjectV1): Promise<JobState> {
      // Never send an owner the client guessed; the gateway overwrites it from the session.
      const { owner: _ignore, ...rest } = project as MinuEditProjectV1 & { owner?: unknown };
      return post<JobState>('/render', { project: { ...rest, owner: project.owner } });
    },

    async getJob(jobId: string): Promise<JobState> {
      return post<JobState>('/job', { job_id: jobId });
    },

    /** Poll until terminal. Calls onProgress on each tick. Honest timeout, no fake success. */
    async pollRender(jobId: string, o: { onProgress?: (s: JobState) => void; intervalMs?: number; timeoutMs?: number } = {}): Promise<JobState> {
      const interval = o.intervalMs ?? 1500;
      const deadline = Date.now() + (o.timeoutMs ?? 180000);
      for (;;) {
        const s = await this.getJob(jobId);
        o.onProgress?.(s);
        if (s.status === 'succeeded' || s.status === 'failed' || s.status === 'interrupted') return s;
        if (Date.now() > deadline) throw new BridgeError(504, `Render did not finish before timeout (last status: ${s.status}).`);
        await new Promise((r) => setTimeout(r, interval));
      }
    },

    /** URL for the rendered media. The <video> element seeks via native range requests. */
    mediaUrl(mediaName: string): string {
      return `${baseUrl}/media/${encodeURIComponent(mediaName)}`;
    },

    async authorizedMediaUrl(jobId: string, mediaName: string): Promise<string> {
      if(!opts.getAuthToken)return this.mediaUrl(mediaName);
      const r=await post<{media_url:string}>('/media-ticket',{job_id:jobId});
      const prefix=`${baseUrl}/media/${encodeURIComponent(mediaName)}?ticket=`;
      if(typeof r.media_url!=='string'||!r.media_url.startsWith(prefix))throw new BridgeError(403,'Invalid private media ticket.');
      return r.media_url;
    },

    /** Publishing is always mocked in preview/test mode — returns a mock receipt, never a real post. */
    async publish(payload: { job_id?: string; media_name?: string; title?: string; visibility?: 'private' | 'unlisted' | 'public'; contains_synthetic_media?: boolean; made_for_kids?: boolean } = {}): Promise<PublishReceipt> {
      return post<PublishReceipt>('/publish', payload);
    },
    async publishStatus(jobId: string): Promise<PublishReceipt> { return post<PublishReceipt>('/publish-status',{job_id:jobId}); },
  };
}

export type BridgeClient = ReturnType<typeof createBridgeClient>;
