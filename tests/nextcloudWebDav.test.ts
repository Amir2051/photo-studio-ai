import { beforeEach, describe, expect, it, vi } from 'vitest';
import { JSDOM } from 'jsdom';
import { NextcloudWebDavClient } from '../src/lib/nextcloudWebDav';

const fetchMock = vi.fn();

function davResponse(href: string, displayName: string, collection = false): string {
  return `<?xml version="1.0"?><d:multistatus xmlns:d="DAV:"><d:response><d:href>${href}</d:href><d:propstat><d:prop><d:displayname>${displayName}</d:displayname><d:resourcetype>${collection ? '<d:collection/>' : ''}</d:resourcetype><d:getcontentlength>42</d:getcontentlength><d:getlastmodified>Mon, 07 Dec 2026 12:00:00 GMT</d:getlastmodified><d:getcontenttype>application/octet-stream</d:getcontenttype></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response></d:multistatus>`;
}

describe('Nextcloud WebDAV client', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', fetchMock);
    vi.stubGlobal('DOMParser', new JSDOM('').window.DOMParser);
    fetchMock.mockReset();
  });

  it('uses the fixed Nextcloud DAV endpoint and an app-password Basic header', async () => {
    fetchMock.mockResolvedValue(new Response('', { status: 207 }));
    const client = new NextcloudWebDavClient('studio user', 'app-secret');
    await client.testConnection();

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://nextcloud.safenestt.com/remote.php/dav/files/studio%20user/');
    expect(new Headers(init.headers).get('Authorization')).toMatch(/^Basic /);
    expect(init.credentials).toBe('omit');
    expect(init.cache).toBe('no-store');
  });

  it('lists only children of the requested user folder', async () => {
    fetchMock.mockResolvedValue(
      new Response(
        davResponse(
          '/remote.php/dav/files/Ronzoro/Minu%20Studio/Clip%20A.mov',
          'Clip A.mov',
          false,
        ),
        { status: 207 },
      ),
    );
    const client = new NextcloudWebDavClient('Ronzoro', 'app-secret');
    const entries = await client.list();
    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      'https://nextcloud.safenestt.com/remote.php/dav/files/Ronzoro/Minu%20Studio/',
    );
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      name: 'Clip A.mov',
      path: 'Minu Studio/Clip A.mov',
      isDirectory: false,
      size: 42,
    });
  });

  it('rejects traversal paths before making a request', async () => {
    const client = new NextcloudWebDavClient('Ronzoro', 'app-secret');
    await expect(client.download('../other-user/private.mov')).rejects.toThrow(
      'folder path is not allowed',
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('uploads without overwriting an existing remote file', async () => {
    fetchMock.mockResolvedValue(new Response('', { status: 201 }));
    const client = new NextcloudWebDavClient('Ronzoro', 'app-secret');
    await client.upload(
      'Minu Studio/clip.mov',
      new File(['media'], 'clip.mov', { type: 'video/quicktime' }),
    );

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(
      'https://nextcloud.safenestt.com/remote.php/dav/files/Ronzoro/Minu%20Studio/clip.mov',
    );
    expect(init.method).toBe('PUT');
    expect(new Headers(init.headers).get('If-None-Match')).toBe('*');
  });

  it('provides a useful message when the browser blocks the CORS request', async () => {
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'));
    const client = new NextcloudWebDavClient('Ronzoro', 'app-secret');
    await expect(client.testConnection()).rejects.toThrow('WebDAV CORS preflight');
  });

  it('does not expose credential details in an authentication failure', async () => {
    fetchMock.mockResolvedValue(new Response('', { status: 401 }));
    const client = new NextcloudWebDavClient('Ronzoro', 'secret-value');
    await expect(client.testConnection()).rejects.toThrow('Nextcloud rejected this app password');
  });
});
