import { afterEach, describe, expect, it, vi } from 'vitest';
import { checkLocalTranscription, startLocalTranscription } from './transcription-client';

afterEach(() => vi.unstubAllGlobals());

describe('local transcription client', () => {
  it('checks the loopback transcription service', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      ok: true,
      service: 'every-frame-first-local-transcription',
    }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    vi.stubGlobal('fetch', fetchMock);
    await expect(checkLocalTranscription()).resolves.toBeUndefined();
    expect(fetchMock).toHaveBeenCalledWith('http://127.0.0.1:18790/health', expect.objectContaining({
      mode: 'cors',
      credentials: 'omit',
    }));
  });

  it('uploads the selected media file to the local service with the chosen model', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      id: 'a'.repeat(32), status: 'queued', message: 'Queued', createdAt: 1, updatedAt: 1,
      filename: 'interview.mp4', model: 'base',
    }), { status: 202, headers: { 'Content-Type': 'application/json' } }));
    vi.stubGlobal('fetch', fetchMock);
    const file = new File(['local media bytes'], 'interview.mp4', { type: 'video/mp4' });
    const result = await startLocalTranscription(file, { model: 'base' });
    expect(result.status).toBe('queued');
    expect(fetchMock).toHaveBeenCalledWith(
      'http://127.0.0.1:18790/jobs?filename=interview.mp4',
      expect.objectContaining({
        method: 'POST',
        body: file,
        headers: expect.any(Headers),
        credentials: 'omit',
      }),
    );
    const request = fetchMock.mock.calls[0][1] as RequestInit;
    expect(new Headers(request.headers).get('X-Whisper-Model')).toBe('base');
  });

  it('explains when the local service is unavailable', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')));
    await expect(checkLocalTranscription()).rejects.toThrow('every-frame-first-transcription-server');
  });
});
