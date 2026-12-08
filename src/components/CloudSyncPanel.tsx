import React, { useEffect, useState } from 'react';
import { getSupabaseUser } from '../lib/supabase';
import { syncStyleRecipesToCloud } from '../lib/cloudSync';
import { NextcloudWebDavClient, PROJECT_FOLDER, type NextcloudEntry } from '../lib/nextcloudWebDav';

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '—';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const index = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  return `${(bytes / 1024 ** index).toFixed(index === 0 ? 0 : 1)} ${units[index]}`;
}

function saveBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export default function CloudSyncPanel({ onBack }: { onBack: () => void }): React.JSX.Element {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('Your photo and video files remain on this device.');
  const [email, setEmail] = useState('');
  const [davUsername, setDavUsername] = useState('Ronzoro');
  const [davPassword, setDavPassword] = useState('');
  const [davClient, setDavClient] = useState<NextcloudWebDavClient | null>(null);
  const [davEntries, setDavEntries] = useState<NextcloudEntry[]>([]);
  const [davPath, setDavPath] = useState(PROJECT_FOLDER);
  const [davBusy, setDavBusy] = useState(false);
  const [davMessage, setDavMessage] = useState(
    'Connect with a Nextcloud app password to browse your private Minu Studio folder.',
  );
  const [newFolderName, setNewFolderName] = useState('');

  useEffect(() => {
    let cancelled = false;
    getSupabaseUser().then((user) => {
      if (!cancelled) setEmail(user?.email ?? '');
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const sync = async () => {
    setBusy(true);
    setMessage('Syncing saved Style Recipes…');
    try {
      const result = await syncStyleRecipesToCloud();
      setMessage(
        `Sync complete · ${result.uploaded} uploaded · ${result.downloaded} downloaded · ${result.total} available on this device.`,
      );
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Cloud sync could not be completed.');
    } finally {
      setBusy(false);
    }
  };

  const refreshDavFolder = async (client: NextcloudWebDavClient, path = davPath) => {
    const entries = await client.list(path);
    setDavEntries(entries);
    setDavPath(path);
  };

  const connectNextcloud = async () => {
    setDavBusy(true);
    setDavMessage('Checking the secure WebDAV connection…');
    try {
      const client = new NextcloudWebDavClient(davUsername, davPassword);
      await client.testConnection();
      await client.ensureStudioFolder();
      await refreshDavFolder(client, PROJECT_FOLDER);
      setDavClient(client);
      setDavPassword('');
      setDavMessage('Connected. Your Nextcloud app password is held only in this page session.');
    } catch (error) {
      setDavClient(null);
      setDavEntries([]);
      setDavMessage(error instanceof Error ? error.message : 'Could not connect to Nextcloud.');
    } finally {
      setDavBusy(false);
    }
  };

  const disconnectNextcloud = () => {
    setDavClient(null);
    setDavPassword('');
    setDavEntries([]);
    setDavPath(PROJECT_FOLDER);
    setDavMessage('Disconnected. The app password has been cleared from this page.');
  };

  const openFolder = async (path: string) => {
    if (!davClient) return;
    setDavBusy(true);
    try {
      await refreshDavFolder(davClient, path);
      setDavMessage(`Showing ${path}.`);
    } catch (error) {
      setDavMessage(error instanceof Error ? error.message : 'Could not open that folder.');
    } finally {
      setDavBusy(false);
    }
  };

  const uploadFiles = async (files: File[]) => {
    if (!davClient || !files.length) return;
    setDavBusy(true);
    let uploaded = 0;
    try {
      for (const file of files) {
        const destination = `${davPath}/${file.name}`;
        await davClient.upload(destination, file);
        uploaded += 1;
      }
      await refreshDavFolder(davClient, davPath);
      setDavMessage(
        `${uploaded} file${uploaded === 1 ? '' : 's'} uploaded. Existing files were not overwritten.`,
      );
    } catch (error) {
      await refreshDavFolder(davClient, davPath).catch(() => undefined);
      setDavMessage(
        `${uploaded} uploaded. ${error instanceof Error ? error.message : 'Upload stopped.'}`,
      );
    } finally {
      setDavBusy(false);
    }
  };

  const createFolder = async () => {
    const folderName = newFolderName.trim();
    if (!davClient || !folderName) return;
    if (folderName === '.' || folderName === '..' || /[\\/]/.test(folderName)) {
      setDavMessage('Enter a single folder name without slashes.');
      return;
    }
    setDavBusy(true);
    try {
      await davClient.createFolder(`${davPath}/${folderName}`);
      setNewFolderName('');
      await refreshDavFolder(davClient, davPath);
      setDavMessage('Folder created.');
    } catch (error) {
      setDavMessage(error instanceof Error ? error.message : 'Could not create the folder.');
    } finally {
      setDavBusy(false);
    }
  };

  const downloadEntry = async (entry: NextcloudEntry) => {
    if (!davClient) return;
    setDavBusy(true);
    try {
      const blob = await davClient.download(entry.path);
      saveBlob(blob, entry.name);
      setDavMessage(`Downloaded ${entry.name}.`);
    } catch (error) {
      setDavMessage(error instanceof Error ? error.message : 'Download failed.');
    } finally {
      setDavBusy(false);
    }
  };

  const parentPath = davPath.split('/').slice(0, -1).join('/');
  const canGoUp = davPath !== PROJECT_FOLDER && parentPath.length >= PROJECT_FOLDER.length;

  return (
    <section className="cloud-sync-page">
      <div className="cloud-sync-toolbar">
        <button className="button button-quiet" onClick={onBack} type="button">
          ← Back to studio
        </button>
        <span className="cloud-sync-private">
          <i /> PRIVATE CLOUD WORKSPACE
        </span>
      </div>
      <div className="cloud-sync-card">
        <p className="eyebrow">CROSS-DEVICE WORKFLOW</p>
        <h1>Your creative files, in your cloud.</h1>
        <p className="cloud-sync-intro">
          Connect your private Nextcloud account to store and retrieve Minu Studio media and project
          files. Editing remains local-first; files move only when you choose to upload or download
          them.
        </p>

        <section className="nextcloud-storage" aria-labelledby="nextcloud-heading">
          <div className="nextcloud-heading-row">
            <div>
              <p className="eyebrow">PRIVATE WEBDAV STORAGE</p>
              <h2 id="nextcloud-heading">Nextcloud workspace</h2>
            </div>
            <span className={`nextcloud-status ${davClient ? 'is-connected' : ''}`}>
              <i />
              {davClient ? 'CONNECTED' : 'NOT CONNECTED'}
            </span>
          </div>
          {!davClient ? (
            <div className="nextcloud-connect-form">
              <label htmlFor="nextcloud-username">Nextcloud username</label>
              <input
                id="nextcloud-username"
                autoComplete="username"
                value={davUsername}
                onChange={(event) => setDavUsername(event.target.value)}
                placeholder="Nextcloud username"
              />
              <label htmlFor="nextcloud-app-password">Nextcloud app password</label>
              <input
                id="nextcloud-app-password"
                type="password"
                autoComplete="off"
                value={davPassword}
                onChange={(event) => setDavPassword(event.target.value)}
                placeholder="Create an app password in Nextcloud → Settings → Security"
              />
              <button
                className="button button-primary"
                type="button"
                onClick={() => void connectNextcloud()}
                disabled={davBusy || !davUsername.trim() || !davPassword}
              >
                {davBusy ? 'Connecting…' : 'Connect Nextcloud'}
              </button>
              <p className="nextcloud-hint">
                Use a dedicated app password, not your normal Nextcloud password. It is not saved in
                Minu Studio and is cleared when you disconnect or reload the page.
              </p>
            </div>
          ) : (
            <div className="nextcloud-browser">
              <div className="nextcloud-browser-toolbar">
                <div className="nextcloud-breadcrumb">
                  {davPath.split('/').map((part, index, parts) => (
                    <React.Fragment key={`${part}-${index}`}>
                      {index > 0 && <span>/</span>}
                      <button
                        type="button"
                        onClick={() => void openFolder(parts.slice(0, index + 1).join('/'))}
                      >
                        {part}
                      </button>
                    </React.Fragment>
                  ))}
                </div>
                <button
                  className="button button-quiet"
                  type="button"
                  onClick={disconnectNextcloud}
                  disabled={davBusy}
                >
                  Disconnect
                </button>
              </div>
              <div className="nextcloud-actions">
                <label className="button button-primary nextcloud-upload-button">
                  {davBusy ? 'Working…' : 'Upload files'}
                  <input
                    type="file"
                    multiple
                    disabled={davBusy}
                    onChange={(event) => {
                      const files = Array.from(event.currentTarget.files ?? []);
                      event.currentTarget.value = '';
                      void uploadFiles(files);
                    }}
                  />
                </label>
                <form
                  className="nextcloud-new-folder"
                  onSubmit={(event) => {
                    event.preventDefault();
                    void createFolder();
                  }}
                >
                  <input
                    aria-label="New folder name"
                    value={newFolderName}
                    onChange={(event) => setNewFolderName(event.target.value)}
                    placeholder="New folder name"
                    disabled={davBusy}
                  />
                  <button
                    className="button button-quiet"
                    type="submit"
                    disabled={davBusy || !newFolderName.trim()}
                  >
                    Create folder
                  </button>
                </form>
                <button
                  className="button button-quiet"
                  type="button"
                  onClick={() => void openFolder(davPath)}
                  disabled={davBusy}
                >
                  Refresh
                </button>
              </div>
              {canGoUp && (
                <button
                  className="nextcloud-up"
                  type="button"
                  onClick={() => void openFolder(parentPath)}
                  disabled={davBusy}
                >
                  ↑ Parent folder
                </button>
              )}
              <div className="nextcloud-file-list" aria-live="polite">
                {davEntries.length === 0 ? (
                  <p className="nextcloud-empty">
                    This folder is empty. Upload media or create a folder to get started.
                  </p>
                ) : (
                  davEntries.map((entry) => (
                    <div className="nextcloud-file-row" key={entry.path}>
                      <span className="nextcloud-file-icon" aria-hidden="true">
                        {entry.isDirectory ? '▰' : '▧'}
                      </span>
                      <div className="nextcloud-file-meta">
                        {entry.isDirectory ? (
                          <button type="button" onClick={() => void openFolder(entry.path)}>
                            {entry.name}
                          </button>
                        ) : (
                          <strong>{entry.name}</strong>
                        )}
                        <small>{entry.isDirectory ? 'Folder' : formatBytes(entry.size)}</small>
                      </div>
                      {!entry.isDirectory && (
                        <button
                          className="button button-quiet"
                          type="button"
                          onClick={() => void downloadEntry(entry)}
                          disabled={davBusy}
                        >
                          Download
                        </button>
                      )}
                    </div>
                  ))
                )}
              </div>
            </div>
          )}
          <p className="cloud-sync-message" role="status" aria-live="polite">
            {davMessage}
          </p>
        </section>

        <section className="nextcloud-recipes" aria-labelledby="recipe-sync-heading">
          <div>
            <p className="eyebrow">SUPABASE SYNC</p>
            <h2 id="recipe-sync-heading">Style Recipes</h2>
            <p>
              Sync reusable adjustment recipes across devices using your signed-in Minu Studio
              account.
            </p>
          </div>
          <div className="cloud-sync-account">
            <span>Studio account</span>
            <strong>{email || 'Sign in to your studio account first'}</strong>
          </div>
          <button
            className="button button-primary cloud-sync-action"
            onClick={() => void sync()}
            disabled={!email || busy}
            type="button"
          >
            {busy ? 'Syncing…' : 'Sync Style Recipes'}
          </button>
          <p className="cloud-sync-message" role="status" aria-live="polite">
            {message}
          </p>
        </section>
        <div className="cloud-sync-privacy">
          <div>
            <h2>Stored in Nextcloud</h2>
            <ul>
              <li>Original photos, video, audio, and exports you upload</li>
              <li>Project files and folders you choose to store</li>
              <li>Downloads remain under your control</li>
            </ul>
          </div>
          <div>
            <h2>Stays on this device</h2>
            <ul>
              <li>Active editing cache and temporary proxy files</li>
              <li>Unsaved local changes until you upload a project</li>
              <li>Your Nextcloud app password (memory only)</li>
            </ul>
          </div>
          <p>
            Uploads never replace an existing file. Deletion is intentionally not available in this
            first version.
          </p>
        </div>
      </div>
    </section>
  );
}
