import { computePersonMask } from './segmentation';
import { detectFaceLandmarks } from './portraitRetouch';

export interface ImageHistogramStats {
  meanLuminance: number;
  fifthPercentile: number;
  ninetyFifthPercentile: number;
  shadowClipRatio: number;
  highlightClipRatio: number;
  meanSaturation: number;
}

export interface ColorSuggestion {
  id: string;
  title: string;
  reason: string;
  changes: Partial<Record<'exposure' | 'shadows' | 'highlights' | 'whites' | 'contrast' | 'vibrance' | 'saturation', number>>;
}

export interface SubjectCropSuggestion {
  crop: { x: number; y: number; width: number; height: number };
  method: 'person-segmentation' | 'face-landmarks';
  subjectCount: number;
}

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

/** Analyze sampled RGBA pixels. Input is read-only and remains local to the browser. */
export function analyzeRgbaHistogram(data: ArrayLike<number>): ImageHistogramStats {
  const histogram = new Uint32Array(256);
  let count = 0;
  let luminanceTotal = 0;
  let saturationTotal = 0;
  let shadows = 0;
  let highlights = 0;

  for (let i = 0; i + 3 < data.length; i += 4) {
    const r = Number(data[i]);
    const g = Number(data[i + 1]);
    const b = Number(data[i + 2]);
    const y = clamp(Math.round(r * 0.2126 + g * 0.7152 + b * 0.0722), 0, 255);
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    histogram[y] += 1;
    luminanceTotal += y;
    saturationTotal += max === 0 ? 0 : (max - min) / max;
    if (y <= 8) shadows += 1;
    if (y >= 247) highlights += 1;
    count += 1;
  }

  if (!count) throw new Error('The image does not contain readable pixels.');
  const percentile = (fraction: number) => {
    const target = Math.max(0, Math.ceil(count * fraction) - 1);
    let cumulative = 0;
    for (let value = 0; value < histogram.length; value += 1) {
      cumulative += histogram[value];
      if (cumulative > target) return value;
    }
    return 255;
  };

  return {
    meanLuminance: luminanceTotal / count,
    fifthPercentile: percentile(0.05),
    ninetyFifthPercentile: percentile(0.95),
    shadowClipRatio: shadows / count,
    highlightClipRatio: highlights / count,
    meanSaturation: saturationTotal / count,
  };
}

export function recommendColorAdjustments(stats: ImageHistogramStats): ColorSuggestion[] {
  const suggestions: ColorSuggestion[] = [];
  if (stats.meanLuminance < 92 && stats.shadowClipRatio < 0.18) {
    suggestions.push({
      id: 'lift-exposure',
      title: 'Lift a dark image',
      reason: 'Average luminance is low without extensive crushed shadows.',
      changes: { exposure: 28, shadows: 14 },
    });
  }
  if (stats.highlightClipRatio > 0.025) {
    suggestions.push({
      id: 'recover-highlights',
      title: 'Recover bright detail',
      reason: 'A noticeable share of pixels is close to highlight clipping.',
      changes: { highlights: -22, whites: -12 },
    });
  }
  if (stats.ninetyFifthPercentile - stats.fifthPercentile < 105) {
    suggestions.push({
      id: 'add-contrast',
      title: 'Add tonal separation',
      reason: 'The central 90% of luminance values occupy a relatively narrow range.',
      changes: { contrast: 12 },
    });
  }
  if (stats.meanSaturation < 0.16) {
    suggestions.push({
      id: 'add-vibrance',
      title: 'Restore restrained color',
      reason: 'Average color saturation is low; vibrance is gentler on already-saturated colors.',
      changes: { vibrance: 16 },
    });
  } else if (stats.meanSaturation > 0.68) {
    suggestions.push({
      id: 'reduce-saturation',
      title: 'Tame intense color',
      reason: 'Average saturation is high; a small reduction can protect color detail.',
      changes: { saturation: -8 },
    });
  }
  return suggestions;
}

/** Downsamples a local image before reading pixels to keep analysis bounded. */
export function analyzeImageHistogram(image: HTMLImageElement): ImageHistogramStats {
  if (!image.complete || !image.naturalWidth || !image.naturalHeight) {
    throw new Error('Wait for the photo to finish loading, then try again.');
  }
  const scale = Math.min(1, 320 / Math.max(image.naturalWidth, image.naturalHeight));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) throw new Error('Your browser could not analyze this image locally.');
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  return analyzeRgbaHistogram(context.getImageData(0, 0, canvas.width, canvas.height).data);
}

function cropFromBounds(minX: number, minY: number, maxX: number, maxY: number) {
  const subjectWidth = Math.max(0.02, maxX - minX);
  const subjectHeight = Math.max(0.02, maxY - minY);
  const padX = Math.max(0.035, subjectWidth * 0.2);
  const padY = Math.max(0.035, subjectHeight * 0.2);
  const left = clamp(minX - padX, 0, 0.9);
  const top = clamp(minY - padY, 0, 0.9);
  const right = clamp(maxX + padX, left + 0.1, 1);
  const bottom = clamp(maxY + padY, top + 0.1, 1);
  return { x: left, y: top, width: right - left, height: bottom - top };
}

/** Uses on-device person segmentation, falling back to face landmarks. */
export async function suggestSubjectCrop(
  image: HTMLImageElement,
): Promise<SubjectCropSuggestion | null> {
  if (!image.complete || !image.naturalWidth || !image.naturalHeight) {
    throw new Error('Wait for the photo to finish loading, then try again.');
  }

  try {
    const mask = await computePersonMask(image);
    if (mask) {
      const context = mask.getContext('2d', { willReadFrequently: true });
      if (context) {
        const pixels = context.getImageData(0, 0, mask.width, mask.height).data;
        let minX = mask.width;
        let minY = mask.height;
        let maxX = -1;
        let maxY = -1;
        let visible = 0;
        for (let y = 0; y < mask.height; y += 1) {
          for (let x = 0; x < mask.width; x += 1) {
            if (pixels[(y * mask.width + x) * 4 + 3] < 32) continue;
            minX = Math.min(minX, x);
            minY = Math.min(minY, y);
            maxX = Math.max(maxX, x);
            maxY = Math.max(maxY, y);
            visible += 1;
          }
        }
        if (visible > 0 && maxX >= minX && maxY >= minY) {
          return {
            crop: cropFromBounds(minX / mask.width, minY / mask.height, (maxX + 1) / mask.width, (maxY + 1) / mask.height),
            method: 'person-segmentation',
            subjectCount: 1,
          };
        }
      }
    }
  } catch {
    // Face landmarks remain a local fallback if the person model is unavailable.
  }

  try {
    const faces = await detectFaceLandmarks(image);
    const points = faces.flat();
    if (!points.length) return null;
    const xs = points.map((point) => point.x);
    const ys = points.map((point) => point.y);
    return {
      crop: cropFromBounds(Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)),
      method: 'face-landmarks',
      subjectCount: faces.length,
    };
  } catch {
    return null;
  }
}
