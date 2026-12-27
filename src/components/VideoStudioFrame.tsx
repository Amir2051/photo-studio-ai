import React, { useLayoutEffect, useRef } from 'react';
import { getSupabaseStudioAuth } from '../lib/supabase';
import DeviceManager from './DeviceManager';

type VideoStudioFrameProps = {
  onBack: () => void;
};

/** Hosts the dedicated local-first video editor as an isolated same-origin application. */
export default function VideoStudioFrame({ onBack }: VideoStudioFrameProps): React.JSX.Element {
  const frameRef = useRef<HTMLIFrameElement>(null);

  useLayoutEffect(() => {
    const handleAuthRequest = async (event: MessageEvent) => {
      const frame = frameRef.current;
      if (!frame?.contentWindow || event.origin !== window.location.origin || event.source !== frame.contentWindow) return;
      if (event.data?.type !== 'studio-auth-token-request' || typeof event.data.requestId !== 'string') return;
      try {
        const auth = await getSupabaseStudioAuth();
        frame.contentWindow.postMessage({
          type: 'studio-auth-token-response',
          requestId: event.data.requestId,
          token: auth?.token ?? null,
          user: auth ? { id: auth.user.id, email: auth.user.email ?? '' } : null,
        }, event.origin);
      } catch {
        frame.contentWindow.postMessage({
          type: 'studio-auth-token-response',
          requestId: event.data.requestId,
          token: null,
          user: null,
        }, event.origin);
      }
    };
    window.addEventListener('message', handleAuthRequest);
    return () => window.removeEventListener('message', handleAuthRequest);
  }, []);

  return (
    <main className="video-studio-frame-shell">
      <header className="video-studio-frame-bar">
        <button className="button button-quiet" type="button" onClick={onBack}>
← Photo workspace
        </button>
        <span className="video-studio-frame-brand">MINU STUDIO <i>/</i> VIDEO STUDIO</span>
        <DeviceManager />
        <span className="video-studio-frame-local"><i /> LOCAL MEDIA</span>
      </header>
      <iframe
        ref={frameRef}
        className="video-studio-frame"
        src={import.meta.env.VITE_MINU_UNIFIED_STUDIO === '1' ? '/video-studio/unified/' : '/video-studio/'}
        title="Minu Studio professional video editor"
        allow="clipboard-read; clipboard-write; fullscreen"
        allowFullScreen
        referrerPolicy="same-origin"
      />
    </main>
  );
}
