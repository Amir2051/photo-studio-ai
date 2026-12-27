// Cinema Studio shot-board presets — camera / framing / color / lighting / aspect.
// Pure data + helpers; the shot board uses these to tag shots and set the canvas.
// They annotate intent and set canvas dimensions; they never invent unsupported render effects.

export interface Preset { id: string; label: string; hint?: string; }

export const CAMERA: Preset[] = [
  { id: 'static', label: 'Static', hint: 'locked-off frame' },
  { id: 'pan', label: 'Pan', hint: 'horizontal sweep' },
  { id: 'tilt', label: 'Tilt', hint: 'vertical sweep' },
  { id: 'push-in', label: 'Push in', hint: 'slow dolly toward subject' },
  { id: 'pull-out', label: 'Pull out', hint: 'reveal' },
  { id: 'handheld', label: 'Handheld', hint: 'organic motion' },
];

export const FRAMING: Preset[] = [
  { id: 'ecu', label: 'Extreme close-up' },
  { id: 'cu', label: 'Close-up' },
  { id: 'mcu', label: 'Medium close-up' },
  { id: 'ms', label: 'Medium' },
  { id: 'ws', label: 'Wide' },
  { id: 'ews', label: 'Extreme wide' },
];

export const COLOR: Preset[] = [
  { id: 'neutral', label: 'Neutral' },
  { id: 'warm', label: 'Warm' },
  { id: 'cool', label: 'Cool' },
  { id: 'teal-orange', label: 'Teal & orange' },
  { id: 'noir', label: 'High-contrast B&W' },
  { id: 'pastel', label: 'Soft pastel' },
];

export const LIGHTING: Preset[] = [
  { id: 'soft-key', label: 'Soft key' },
  { id: 'hard-key', label: 'Hard key' },
  { id: 'rembrandt', label: 'Rembrandt' },
  { id: 'backlit', label: 'Backlit / rim' },
  { id: 'low-key', label: 'Low-key' },
  { id: 'high-key', label: 'High-key' },
];

export interface AspectPreset extends Preset { ratio: string; }
export const ASPECTS: AspectPreset[] = [
  { id: 'wide', label: 'Landscape 16:9', ratio: '16:9' },
  { id: 'vertical', label: 'Vertical 9:16', ratio: '9:16' },
  { id: 'square', label: 'Square 1:1', ratio: '1:1' },
  { id: 'portrait', label: 'Portrait 4:5', ratio: '4:5' },
  { id: 'cinemascope', label: 'Cinemascope 21:9', ratio: '21:9' },
];

export interface ShotCard {
  id: string;
  asset_id?: string;
  seconds: number;
  caption?: string;
  camera?: string;
  framing?: string;
  color?: string;
  lighting?: string;
  transition?: 'none' | 'fade' | 'crossfade';
}

/** Resolve an aspect preset to even canvas dimensions at a target long edge (default 1920). */
export function aspectToCanvas(ratioId: string, longEdge = 1920): { width: number; height: number; aspect_ratio: string } {
  const preset = ASPECTS.find((a) => a.id === ratioId || a.ratio === ratioId);
  const ratio = preset?.ratio ?? '16:9';
  const [a, b] = ratio.split(':').map(Number);
  const landscape = a >= b;
  const even = (n: number) => Math.max(16, Math.round(n / 2) * 2);
  const width = landscape ? longEdge : even((longEdge * a) / b);
  const height = landscape ? even((longEdge * b) / a) : longEdge;
  return { width: even(width), height: even(height), aspect_ratio: ratio };
}

/** Human-readable, deterministic summary of a shot's cinematic intent (for the board + notes). */
export function describeShot(s: ShotCard): string {
  const parts: string[] = [];
  const find = (list: Preset[], id?: string) => list.find((p) => p.id === id)?.label;
  const fr = find(FRAMING, s.framing); if (fr) parts.push(fr);
  const cam = find(CAMERA, s.camera); if (cam) parts.push(cam.toLowerCase());
  const col = find(COLOR, s.color); if (col) parts.push(`${col.toLowerCase()} grade`);
  const lit = find(LIGHTING, s.lighting); if (lit) parts.push(lit.toLowerCase());
  return parts.join(', ') || 'shot';
}
