import React, { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Player } from '@remotion/player';
import { interpolate, useCurrentFrame } from 'remotion';
import './MotionTemplates.css';

type TemplateId = 'launch' | 'editorial' | 'social';
type Aspect = 'landscape' | 'portrait' | 'square';

type MotionProps = {
  title: string;
  subtitle: string;
  brand: string;
  accent: string;
  template: TemplateId;
};

const TEMPLATES: Array<{ id: TemplateId; name: string; description: string }> = [
  { id: 'launch', name: 'Product launch', description: 'Bold title reveal for a new product or service' },
  { id: 'editorial', name: 'Editorial', description: 'Minimal, premium typography with a calm reveal' },
  { id: 'social', name: 'Social highlight', description: 'Punchy vertical-first social announcement' },
];

const FORMATS: Record<Aspect, { label: string; width: number; height: number }> = {
  landscape: { label: '16:9 Landscape', width: 1920, height: 1080 },
  portrait: { label: '9:16 Portrait', width: 1080, height: 1920 },
  square: { label: '1:1 Square', width: 1080, height: 1080 },
};

function MotionComposition({ title, subtitle, brand, accent, template }: MotionProps): React.JSX.Element {
  const frame = useCurrentFrame();
  const titleOpacity = interpolate(frame, [8, 32], [0, 1], { extrapolateRight: 'clamp' });
  const titleY = interpolate(frame, [8, 38], [46, 0], { extrapolateRight: 'clamp' });
  const subtitleOpacity = interpolate(frame, [34, 58], [0, 1], { extrapolateRight: 'clamp' });
  const accentScale = interpolate(frame, [0, 48], [0.15, 1], { extrapolateRight: 'clamp' });
  const isEditorial = template === 'editorial';
  const isSocial = template === 'social';

  return (
    <div className={`motion-frame motion-frame--${template}`} style={{ '--motion-accent': accent } as React.CSSProperties}>
      <div className="motion-grain" />
      <div className="motion-orbit" style={{ transform: `scale(${accentScale})` }} />
      <div className="motion-content">
        <span className="motion-brand">{brand || 'YOUR BRAND'}</span>
        <span className="motion-kicker">{isSocial ? 'A MOMENT WORTH SHARING' : isEditorial ? 'THE NEXT CHAPTER' : 'INTRODUCING'}</span>
        <h2 style={{ opacity: titleOpacity, transform: `translateY(${titleY}px)` }}>{title || 'Make your mark.'}</h2>
        <p style={{ opacity: subtitleOpacity }}>{subtitle || 'A fresh perspective starts here.'}</p>
        <span className="motion-cta" style={{ opacity: subtitleOpacity }}>DISCOVER MORE <i /></span>
      </div>
      <span className="motion-frame-index">MINU MOTION / 001</span>
    </div>
  );
}

export default function MotionTemplates(): React.JSX.Element {
  const [template, setTemplate] = useState<TemplateId>('launch');
  const [aspect, setAspect] = useState<Aspect>('landscape');
  const [title, setTitle] = useState('Make your mark.');
  const [subtitle, setSubtitle] = useState('A fresh perspective starts here.');
  const [brand, setBrand] = useState('MINU STUDIO');
  const [accent, setAccent] = useState('#70d8ca');
  const format = FORMATS[aspect];
  const inputProps = useMemo(() => ({ title, subtitle, brand, accent, template }), [title, subtitle, brand, accent, template]);

  return (
    <main className="motion-studio">
      <header className="motion-header">
        <Link to="/" className="motion-back">← Back to Minu Studio</Link>
        <div className="motion-brand-lockup"><span>MS</span><strong>MINU STUDIO <i>/</i> MOTION TEMPLATES</strong></div>
        <span className="motion-local-tag"><i /> LOCAL PREVIEW</span>
      </header>

      <section className="motion-heading">
        <div>
          <p className="motion-eyebrow">REMOTION TEMPLATE ENGINE</p>
          <h1>Motion, <em>made editable.</em></h1>
          <p className="motion-lede">Build a motion direction, tune the copy and preview it instantly. Your work stays in this browser session.</p>
        </div>
        <span className="motion-version">PREVIEW ENGINE · v4</span>
      </section>

      <div className="motion-workspace">
        <section className="motion-preview-panel">
          <div className="motion-panel-top">
            <span>LIVE COMPOSITION</span>
            <span>{format.width} × {format.height} · 30 FPS</span>
          </div>
          <div className={`motion-player-wrap motion-player-wrap--${aspect}`}>
            <Player
              component={MotionComposition}
              inputProps={inputProps}
              durationInFrames={180}
              compositionWidth={format.width}
              compositionHeight={format.height}
              fps={30}
              controls
              loop
              initiallyMuted
              style={{ width: '100%', height: '100%' }}
            />
          </div>
          <div className="motion-preview-foot">
            <span>LIVE PREVIEW</span>
            <span>180 FRAMES · 6 SECONDS</span>
          </div>
        </section>

        <aside className="motion-controls">
          <section className="motion-control-card">
            <p className="motion-eyebrow">01 / STARTING POINT</p>
            <h2>Choose a direction</h2>
            <div className="motion-template-list">
              {TEMPLATES.map((item) => (
                <button key={item.id} type="button" className={`motion-template-option ${template === item.id ? 'selected' : ''}`} onClick={() => setTemplate(item.id)} aria-pressed={template === item.id}>
                  <span className={`motion-template-swatch motion-template-swatch--${item.id}`} />
                  <span><strong>{item.name}</strong><small>{item.description}</small></span>
                  <i>{template === item.id ? '✓' : '＋'}</i>
                </button>
              ))}
            </div>
          </section>

          <section className="motion-control-card">
            <p className="motion-eyebrow">02 / YOUR MESSAGE</p>
            <h2>Shape the story</h2>
            <label className="motion-field">Headline<input maxLength={64} value={title} onChange={(event) => setTitle(event.target.value)} /></label>
            <label className="motion-field">Supporting line<input maxLength={110} value={subtitle} onChange={(event) => setSubtitle(event.target.value)} /></label>
            <label className="motion-field">Brand label<input maxLength={32} value={brand} onChange={(event) => setBrand(event.target.value)} /></label>
            <label className="motion-field motion-color-field">Accent color<input type="color" value={accent} onChange={(event) => setAccent(event.target.value)} /><span>{accent.toUpperCase()}</span></label>
          </section>

          <section className="motion-control-card">
            <p className="motion-eyebrow">03 / DELIVERY FORMAT</p>
            <h2>Choose your canvas</h2>
            <div className="motion-format-options">
              {(Object.keys(FORMATS) as Aspect[]).map((key) => (
                <button key={key} type="button" className={aspect === key ? 'selected' : ''} onClick={() => setAspect(key)} aria-pressed={aspect === key}>{FORMATS[key].label}</button>
              ))}
            </div>
            <p className="motion-note">This first release is a browser-based composition preview. Video rendering/export will be connected after the render service and licensing path are validated.</p>
          </section>
        </aside>
      </div>
    </main>
  );
}
