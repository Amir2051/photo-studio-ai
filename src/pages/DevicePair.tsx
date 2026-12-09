import React, { FormEvent, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';

type PairResult = { deviceId: string; deviceCredential: string; status: 'pending' };

export default function DevicePair(): React.JSX.Element {
  const [params] = useSearchParams();
  const pairingToken = useMemo(() => params.get('challenge') || '', [params]);
  const [name, setName] = useState('My phone');
  const [deviceType, setDeviceType] = useState('phone');
  const [result, setResult] = useState<PairResult | null>(null);
  const [approved, setApproved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const claim = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      if (!pairingToken)
        throw new Error(
          'This pairing link is missing its invitation token. Ask the producer to create a new QR code.',
        );
      const response = await fetch('/api/devices/claim', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          pairingToken,
          name: name.trim(),
          deviceType,
          capabilities: deviceType === 'phone' || deviceType === 'tablet'
            ? ['camera', 'microphone']
            : deviceType === 'laptop'
              ? ['camera', 'microphone', 'screen-share']
              : deviceType === 'camera'
                ? ['camera']
                : deviceType === 'microphone'
                  ? ['microphone']
                  : [],
        }),
        cache: 'no-store',
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || `Pairing failed (${response.status}).`);
      const paired: PairResult = data;
      localStorage.setItem(`minuStudio:device:${paired.deviceId}`, paired.deviceCredential);
      localStorage.setItem('minuStudio:activeDeviceId', paired.deviceId);
      setResult(paired);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not pair this device.');
    } finally {
      setBusy(false);
    }
  };

  const checkApproval = async () => {
    if (!result) return;
    setBusy(true);
    setError('');
    try {
      const response = await fetch('/api/devices/me', {
        headers: { authorization: `Bearer ${result.deviceCredential}` },
        cache: 'no-store',
      });
      if (response.ok) {
        setApproved(true);
        return;
      }
      const data = await response.json().catch(() => ({}));
      if (response.status === 403)
        throw new Error(
          'Still waiting for approval, or this device has been revoked. Approve it in the producer’s Device Manager, then check again.',
        );
      throw new Error(data.error || 'Could not verify device approval.');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not verify device approval.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <main
      style={{
        minHeight: '100vh',
        display: 'grid',
        placeItems: 'center',
        padding: 20,
        background: '#0d1119',
        color: '#eef2f8',
      }}
    >
      <section
        style={{
          width: 'min(460px, 100%)',
          padding: 26,
          border: '1px solid #30394a',
          borderRadius: 18,
          background: '#171e2a',
          boxShadow: '0 22px 70px rgba(0,0,0,.35)',
        }}
      >
        <p
          style={{
            margin: 0,
            color: '#9eacc0',
            fontSize: 11,
            fontWeight: 800,
            letterSpacing: '.16em',
          }}
        >
          MINU STUDIO
        </p>
        <h1 style={{ margin: '8px 0', fontSize: 26 }}>Add this device</h1>
        {!pairingToken && (
          <p role="alert" style={{ color: '#ffb7c0' }}>
            Invalid pairing link. Open a fresh invitation from Device Manager.
          </p>
        )}
        {!result && (
          <>
            <p style={{ color: '#aab4c5', lineHeight: 1.5 }}>
              Give this device a name. It will remain pending until the signed-in producer approves
              it.
            </p>
            <form onSubmit={(event) => void claim(event)} style={{ display: 'grid', gap: 12 }}>
              <label style={{ display: 'grid', gap: 6, fontSize: 13 }}>
                Device name
                <input
                  required
                  maxLength={60}
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  style={{
                    padding: 12,
                    borderRadius: 8,
                    border: '1px solid #414c60',
                    background: '#0f1520',
                    color: '#fff',
                  }}
                />
              </label>
              <label style={{ display: 'grid', gap: 6, fontSize: 13 }}>
                Device type
                <select
                  value={deviceType}
                  onChange={(event) => setDeviceType(event.target.value)}
                  style={{
                    padding: 12,
                    borderRadius: 8,
                    border: '1px solid #414c60',
                    background: '#0f1520',
                    color: '#fff',
                  }}
                >
                  <option value="phone">Phone</option>
                  <option value="tablet">Tablet</option>
                  <option value="laptop">Laptop</option>
                  <option value="camera">Camera</option>
                  <option value="microphone">Microphone</option>
                  <option value="other">Other</option>
                </select>
              </label>
              <button
                className="button button-primary"
                type="submit"
                disabled={busy || !pairingToken}
              >
                {busy ? 'Pairing…' : 'Request pairing'}
              </button>
            </form>
          </>
        )}
        {result && (
          <div style={{ marginTop: 18 }}>
            <p style={{ color: '#83d7ad', fontWeight: 700 }}>{approved ? 'Device approved' : 'Device registered as pending'}</p>
            <p style={{ color: '#aab4c5', lineHeight: 1.5 }}>
              {approved ? 'This device is ready to join the producer’s next live session.' : <>Return to the producer’s Minu Studio session and approve{' '}<strong style={{ color: '#fff' }}>{name}</strong> in Device Manager.</>}
            </p>
            {approved ? (
              <>
                <p style={{ color: '#83d7ad', fontWeight: 700 }}>
                  Approved. This device is now registered.
                </p>
                <p style={{ color: '#aab4c5', lineHeight: 1.5 }}>
                  Open the producer’s regular camera invitation on this device to join a live session. Minu Studio will recognize this registration automatically.
                </p>
              </>
            ) : (
              <button
                className="button button-primary"
                type="button"
                disabled={busy}
                onClick={() => void checkApproval()}
              >
                {busy ? 'Checking…' : 'Check approval'}
              </button>
            )}
          </div>
        )}
        {error && (
          <p
            role="alert"
            style={{
              marginTop: 14,
              padding: 10,
              borderRadius: 8,
              background: '#512a32',
              color: '#ffdce1',
              fontSize: 13,
            }}
          >
            {error}
          </p>
        )}
        <p style={{ margin: '22px 0 0', color: '#738197', fontSize: 11 }}>
          Pairing invitations are single-use and expire after five minutes.
        </p>
      </section>
    </main>
  );
}
