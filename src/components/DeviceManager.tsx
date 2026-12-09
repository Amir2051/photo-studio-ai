import React, { useCallback, useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { getSupabaseAccessToken } from '../lib/supabase';

type Device = {
  id: string;
  name: string;
  deviceType: string;
  capabilities: string[];
  status: 'pending' | 'approved' | 'revoked';
  createdAt: number;
  updatedAt: number;
  lastSeenAt: number | null;
};

async function api(path: string, init: RequestInit = {}) {
  const token = await getSupabaseAccessToken();
  if (!token) throw new Error('Your Minu Studio sign-in session has expired. Sign in again.');
  const response = await fetch(`/api/devices${path}`, {
    ...init,
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
      ...init.headers,
    },
    cache: 'no-store',
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error || `Device request failed (${response.status}).`);
  return result;
}

const dateLabel = (value: number | null) =>
  value ? new Date(value).toLocaleString() : 'Not connected yet';

export default function DeviceManager(): React.JSX.Element {
  const [open, setOpen] = useState(false);
  const [devices, setDevices] = useState<Device[]>([]);
  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState('');
  const [error, setError] = useState('');
  const [pairing, setPairing] = useState<{ url: string; qr: string; expiresAt: number } | null>(
    null,
  );

  const refresh = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const result = await api('');
      setDevices(result.devices || []);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not load registered devices.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    void refresh();
    const timer = window.setInterval(() => void refresh(), 10_000);
    return () => window.clearInterval(timer);
  }, [open, refresh]);

  const addDevice = async () => {
    setBusyId('new');
    setError('');
    setPairing(null);
    try {
      const result = await api('/pairing-challenges', {
        method: 'POST',
        body: JSON.stringify({ label: 'Minu Studio device' }),
      });
      const url = new URL(result.pairingPath, window.location.origin).toString();
      const qr = await QRCode.toDataURL(url, { errorCorrectionLevel: 'M', margin: 2, width: 260 });
      setPairing({ url, qr, expiresAt: result.expiresAt });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not create a pairing invitation.');
    } finally {
      setBusyId('');
    }
  };

  const update = async (device: Device, patch: Record<string, string>) => {
    setBusyId(device.id);
    setError('');
    try {
      await api(`/${device.id}`, { method: 'PATCH', body: JSON.stringify(patch) });
      await refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not update device.');
    } finally {
      setBusyId('');
    }
  };

  const remove = async (device: Device) => {
    if (!window.confirm(`Revoke ${device.name}? It will no longer be able to reconnect.`)) return;
    setBusyId(device.id);
    setError('');
    try {
      await api(`/${device.id}`, { method: 'DELETE' });
      await refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not revoke device.');
    } finally {
      setBusyId('');
    }
  };

  return (
    <>
      <button
        className="button button-quiet"
        type="button"
        onClick={() => setOpen(true)}
        aria-haspopup="dialog"
      >
        Devices
      </button>
      {open && (
        <div
          role="presentation"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setOpen(false);
          }}
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 10000,
            display: 'grid',
            placeItems: 'center',
            padding: 18,
            background: 'rgba(5, 8, 14, .72)',
          }}
        >
          <section
            role="dialog"
            aria-modal="true"
            aria-labelledby="device-manager-title"
            style={{
              width: 'min(760px, 100%)',
              maxHeight: 'min(86vh, 820px)',
              overflow: 'auto',
              padding: 22,
              border: '1px solid #343b4b',
              borderRadius: 16,
              background: '#151a24',
              color: '#f2f5fb',
              boxShadow: '0 24px 80px rgba(0,0,0,.45)',
            }}
          >
            <header
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 12,
              }}
            >
              <div>
                <h2 id="device-manager-title" style={{ margin: 0, fontSize: 20 }}>
                  Device Manager
                </h2>
                <p style={{ margin: '5px 0 0', color: '#aab4c5', fontSize: 13 }}>
                  Pair and manage phones, tablets, cameras and other production devices.
                </p>
              </div>
              <button className="button button-quiet" type="button" onClick={() => setOpen(false)}>
                Close
              </button>
            </header>
            <div style={{ display: 'flex', gap: 8, margin: '18px 0' }}>
              <button
                className="button button-primary"
                type="button"
                disabled={!!busyId}
                onClick={() => void addDevice()}
              >
                {busyId === 'new' ? 'Creating…' : '＋ Add device'}
              </button>
              <button
                className="button button-quiet"
                type="button"
                disabled={loading || !!busyId}
                onClick={() => void refresh()}
              >
                Refresh
              </button>
            </div>
            {error && (
              <p
                role="alert"
                style={{ padding: 10, borderRadius: 8, background: '#512a32', color: '#ffdce1' }}
              >
                {error}
              </p>
            )}
            {pairing && (
              <div
                style={{
                  display: 'flex',
                  flexWrap: 'wrap',
                  alignItems: 'center',
                  gap: 18,
                  padding: 14,
                  border: '1px solid #3c4659',
                  borderRadius: 12,
                  marginBottom: 16,
                }}
              >
                <img
                  src={pairing.qr}
                  alt="QR code to pair a new device"
                  width={180}
                  height={180}
                  style={{ background: '#fff', borderRadius: 8, padding: 8 }}
                />
                <div style={{ flex: '1 1 240px' }}>
                  <strong>Scan with the device you want to add</strong>
                  <p style={{ color: '#aab4c5', fontSize: 13 }}>
                    The invitation expires at {new Date(pairing.expiresAt).toLocaleTimeString()}.
                    The new device will appear as pending until you approve it here.
                  </p>
                  <button
                    className="button button-quiet"
                    type="button"
                    onClick={() => {
                      void navigator.clipboard?.writeText(pairing.url);
                    }}
                  >
                    Copy pairing link
                  </button>
                </div>
              </div>
            )}
            {loading ? (
              <p style={{ color: '#aab4c5' }}>Loading devices…</p>
            ) : devices.length === 0 ? (
              <p style={{ color: '#aab4c5' }}>
                No registered devices yet. Add a device to generate a one-time pairing QR code.
              </p>
            ) : (
              <div style={{ display: 'grid', gap: 10 }}>
                {devices.map((device) => (
                  <article
                    key={device.id}
                    style={{
                      padding: 13,
                      border: '1px solid #343b4b',
                      borderRadius: 10,
                      background: '#1b2230',
                    }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        flexWrap: 'wrap',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 8,
                      }}
                    >
                      <div>
                        <strong>{device.name}</strong>
                        <span
                          style={{
                            marginLeft: 9,
                            color:
                              device.status === 'approved'
                                ? '#83d7ad'
                                : device.status === 'pending'
                                  ? '#f2c77b'
                                  : '#ef9ca5',
                            fontSize: 11,
                            textTransform: 'uppercase',
                          }}
                        >
                          {device.status}
                        </span>
                        <p style={{ margin: '4px 0', color: '#aab4c5', fontSize: 12 }}>
                          {device.deviceType} ·{' '}
                          {device.capabilities.join(', ') || 'No capabilities listed'}
                        </p>
                        <p style={{ margin: 0, color: '#8995a8', fontSize: 11 }}>
                          {device.lastSeenAt && Date.now() - device.lastSeenAt < 60_000
                            ? 'Online · heartbeat verified'
                            : `Last seen: ${dateLabel(device.lastSeenAt)}`}
                        </p>
                      </div>
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                        {device.status === 'pending' && (
                          <button
                            className="button button-primary"
                            type="button"
                            disabled={!!busyId}
                            onClick={() => void update(device, { status: 'approved' })}
                          >
                            Approve
                          </button>
                        )}
                        {device.status === 'approved' && (
                          <button
                            className="button button-quiet"
                            type="button"
                            disabled={!!busyId}
                            onClick={() => void update(device, { status: 'pending' })}
                          >
                            Pause
                          </button>
                        )}
                        {device.status !== 'revoked' && (
                          <button
                            className="button button-quiet"
                            type="button"
                            disabled={!!busyId}
                            onClick={() => {
                              const name = window.prompt('Device name', device.name);
                              if (name?.trim()) void update(device, { name: name.trim() });
                            }}
                          >
                            Rename
                          </button>
                        )}
                        {device.status !== 'revoked' && (
                          <button
                            className="button button-quiet"
                            type="button"
                            disabled={!!busyId}
                            onClick={() => void remove(device)}
                          >
                            Revoke
                          </button>
                        )}
                      </div>
                    </div>
                  </article>
                ))}
              </div>
            )}
          </section>
        </div>
      )}
    </>
  );
}
