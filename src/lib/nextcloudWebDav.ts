const NEXTCLOUD_ORIGIN = 'https://nextcloud.safenestt.com';
const DAV_ROOT = `${NEXTCLOUD_ORIGIN}/remote.php/dav/files/`;
const PROJECT_FOLDER = 'Minu Studio';

export type NextcloudEntry = {
  name: string;
  path: string;
  isDirectory: boolean;
  size: number;
  modifiedAt: string | null;
  contentType: string | null;
};

function encodeBasicAuth(username: string, appPassword: string): string {
  const bytes = new TextEncoder().encode(`${username}:${appPassword}`);
  let binary = '';
  bytes.forEach((byte) => {
    binary += String.fromCharCode(byte);
  });
  return `Basic ${btoa(binary)}`;
}

function normalizePath(path: string): string {
  const segments = path.split('/').filter(Boolean);
  if (segments.some((segment) => segment === '.' || segment === '..' || segment.includes('\\'))) {
    throw new Error('That folder path is not allowed.');
  }
  return segments.join('/');
}

function xmlText(parent: Element, namespace: string, localName: string): string | null {
  return parent.getElementsByTagNameNS(namespace, localName)[0]?.textContent ?? null;
}

export class NextcloudWebDavClient {
  private readonly authorization: string;
  private readonly username: string;

  constructor(username: string, appPassword: string) {
    const cleanUsername = username.trim();
    if (!cleanUsername || !appPassword)
      throw new Error('Enter your Nextcloud username and an app password.');
    if (/[\\/]/.test(cleanUsername)) throw new Error('The Nextcloud username is invalid.');
    this.username = cleanUsername;
    this.authorization = encodeBasicAuth(cleanUsername, appPassword);
  }

  private url(path = '', method?: string): string {
    const safePath = normalizePath(path);
    const encodedUser = encodeURIComponent(this.username);
    const encodedPath = safePath.split('/').filter(Boolean).map(encodeURIComponent).join('/');
    const base = `${DAV_ROOT}${encodedUser}/${encodedPath}`;
    return encodedPath && (method === 'PROPFIND' || method === 'MKCOL') ? `${base}/` : base;
  }

  private async request(path: string, init: RequestInit): Promise<Response> {
    const requestUrl = this.url(path, init.method);
    let response: Response;
    try {
      response = await fetch(requestUrl, {
        ...init,
        cache: 'no-store',
        credentials: 'omit',
        headers: {
          Authorization: this.authorization,
          ...(init.headers ?? {}),
        },
      });
    } catch {
      throw new Error(
        'Minu Studio could not reach Nextcloud. The WebDAV CORS preflight may not be enabled for https://studio.safenestt.com yet.',
      );
    }

    if (response.status === 401 || response.status === 403) {
      throw new Error(
        'Nextcloud rejected this app password. Check the username and create a new app password if needed.',
      );
    }
    if (!response.ok && response.status !== 207) {
      throw new Error(
        `Nextcloud returned ${response.status} ${response.statusText || 'for this request'}.`,
      );
    }
    return response;
  }

  async testConnection(): Promise<void> {
    await this.request('', {
      method: 'PROPFIND',
      headers: { Depth: '0', 'Content-Type': 'application/xml; charset=utf-8' },
      body: '<?xml version="1.0"?><d:propfind xmlns:d="DAV:"><d:prop><d:displayname/></d:prop></d:propfind>',
    });
  }

  async ensureStudioFolder(): Promise<void> {
    try {
      await this.createFolder(PROJECT_FOLDER);
    } catch (error) {
      // MKCOL returns 405 when the folder already exists. Confirm it is listable
      // rather than treating every error as an existing-folder response.
      if (!(error instanceof Error) || !error.message.includes('405')) throw error;
      await this.list(PROJECT_FOLDER);
    }
  }

  async list(path = PROJECT_FOLDER): Promise<NextcloudEntry[]> {
    const currentPath = normalizePath(path);
    const response = await this.request(currentPath, {
      method: 'PROPFIND',
      headers: { Depth: '1', 'Content-Type': 'application/xml; charset=utf-8' },
      body: '<?xml version="1.0"?><d:propfind xmlns:d="DAV:"><d:prop><d:displayname/><d:resourcetype/><d:getcontentlength/><d:getlastmodified/><d:getcontenttype/></d:prop></d:propfind>',
    });
    const xml = new DOMParser().parseFromString(await response.text(), 'application/xml');
    if (xml.getElementsByTagName('parsererror').length)
      throw new Error('Nextcloud returned an unreadable folder listing.');

    const prefix = `/remote.php/dav/files/${encodeURIComponent(this.username)}`;
    const entries: NextcloudEntry[] = [];
    for (const node of Array.from(xml.getElementsByTagNameNS('DAV:', 'response'))) {
      const href = xmlText(node, 'DAV:', 'href');
      if (!href) continue;
      const pathname = new URL(href, NEXTCLOUD_ORIGIN).pathname;
      if (!pathname.startsWith(prefix)) continue;
      const rawRelative = pathname.slice(prefix.length).replace(/^\/+|\/+$/g, '');
      const relativePath = rawRelative
        .split('/')
        .filter(Boolean)
        .map((part) => decodeURIComponent(part))
        .join('/');
      const safeCurrent = normalizePath(currentPath);
      if (relativePath === safeCurrent || !relativePath) continue;
      const prop = node.getElementsByTagNameNS('DAV:', 'prop')[0];
      if (!prop) continue;
      const name =
        xmlText(prop, 'DAV:', 'displayname') || relativePath.split('/').at(-1) || 'Unnamed item';
      const isDirectory = prop.getElementsByTagNameNS('DAV:', 'collection').length > 0;
      const size = Number(xmlText(prop, 'DAV:', 'getcontentlength') ?? 0);
      entries.push({
        name,
        path: relativePath,
        isDirectory,
        size: Number.isFinite(size) ? size : 0,
        modifiedAt: xmlText(prop, 'DAV:', 'getlastmodified'),
        contentType: xmlText(prop, 'DAV:', 'getcontenttype'),
      });
    }
    return entries.sort(
      (a, b) => Number(b.isDirectory) - Number(a.isDirectory) || a.name.localeCompare(b.name),
    );
  }

  async createFolder(path: string): Promise<void> {
    const response = await this.request(path, { method: 'MKCOL' });
    if (response.status !== 201 && response.status !== 405) {
      throw new Error(`Nextcloud could not create that folder (${response.status}).`);
    }
  }

  async upload(path: string, file: File): Promise<void> {
    const response = await this.request(path, {
      method: 'PUT',
      headers: { 'Content-Type': file.type || 'application/octet-stream', 'If-None-Match': '*' },
      body: file,
    });
    if (response.status !== 201 && response.status !== 204) {
      throw new Error(`Nextcloud could not upload ${file.name} (${response.status}).`);
    }
  }

  async download(path: string): Promise<Blob> {
    const response = await this.request(path, { method: 'GET' });
    return response.blob();
  }
}

export { PROJECT_FOLDER };
