const LOCAL_TRANSCRIPTION_API = 'http://127.0.0.1:18790';

export type LocalTranscriptionStatus = 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';

export interface LocalTranscriptionJob {
  id: string;
  status: LocalTranscriptionStatus;
  message: string;
  createdAt: number;
  updatedAt: number;
  filename: string;
  model: string;
  error?: string;
}

export interface LocalTranscriptionOptions {
  model?: 'tiny' | 'base' | 'small' | 'medium' | 'large-v3';
  language?: string;
  minSpeakers?: number;
  maxSpeakers?: number;
  signal?: AbortSignal;
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`${LOCAL_TRANSCRIPTION_API}${path}`, {
      ...init,
      mode: 'cors',
      credentials: 'omit',
    });
  } catch {
    throw new Error('The local transcription service is not running. Start it in Kali with: every-frame-first-transcription-server');
  }
  if (!response.ok) {
    let message = `Local transcription service returned ${response.status}.`;
    try {
      const payload = await response.json() as { error?: string };
      if (payload.error) message = payload.error;
    } catch { /* Keep the HTTP fallback. */ }
    throw new Error(message);
  }
  return response.json() as Promise<T>;
}

export async function checkLocalTranscription(): Promise<void> {
  const health = await request<{ ok: boolean; service: string }>('/health');
  if (!health.ok || health.service !== 'every-frame-first-local-transcription') {
    throw new Error('The local transcription service returned an unexpected response.');
  }
}

export async function startLocalTranscription(
  file: File,
  options: LocalTranscriptionOptions = {},
): Promise<LocalTranscriptionJob> {
  const headers = new Headers({
    'Content-Type': 'application/octet-stream',
    'X-Whisper-Model': options.model ?? 'base',
  });
  if (options.language) headers.set('X-Whisper-Language', options.language);
  if (options.minSpeakers) headers.set('X-Min-Speakers', String(options.minSpeakers));
  if (options.maxSpeakers) headers.set('X-Max-Speakers', String(options.maxSpeakers));
  return request<LocalTranscriptionJob>(`/jobs?filename=${encodeURIComponent(file.name)}`, {
    method: 'POST',
    headers,
    body: file,
    signal: options.signal,
  });
}

export async function getLocalTranscriptionJob(jobId: string): Promise<LocalTranscriptionJob> {
  return request<LocalTranscriptionJob>(`/jobs/${encodeURIComponent(jobId)}`);
}

export async function getLocalTranscriptionVtt(jobId: string): Promise<string> {
  let response: Response;
  try {
    response = await fetch(`${LOCAL_TRANSCRIPTION_API}/jobs/${encodeURIComponent(jobId)}/vtt`, {
      mode: 'cors', credentials: 'omit',
    });
  } catch {
    throw new Error('Could not retrieve the transcript from the local transcription service.');
  }
  if (!response.ok) throw new Error(`Could not retrieve the transcript (HTTP ${response.status}).`);
  return response.text();
}

export async function cancelLocalTranscription(jobId: string): Promise<void> {
  await request<LocalTranscriptionJob>(`/jobs/${encodeURIComponent(jobId)}`, { method: 'DELETE' });
}
