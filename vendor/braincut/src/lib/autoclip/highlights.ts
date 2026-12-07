import type { CaptionCue } from '#lib/captions/parse.ts';

export interface HighlightSuggestion {
  id: string;
  start: number;
  end: number;
  score: number;
  title: string;
  excerpt: string;
  reasons: string[];
}

const HOOKS = [
  ['important', 2.2], ['secret', 2.4], ['mistake', 2.1], ['truth', 1.8],
  ['never', 1.6], ['always', 1.2], ['because', 1.1], ['why', 1.1],
  ['how', 1.1], ['best', 1.2], ['worst', 1.4], ['first', 1.1],
  ['finally', 1.6], ['imagine', 1.8], ['remember', 1.2], ['learned', 1.5],
  ['discovered', 1.8], ['proved', 1.8], ['result', 1.4], ['results', 1.4],
  ['money', 1.5], ['business', 1.1], ['free', 1.3], ['save', 1.1],
  ['warning', 2.0], ['problem', 1.2], ['solution', 1.5], ['instead', 1.1],
  ['however', 1.0], ['actually', 1.1], ['today', 0.8], ['now', 0.7],
] as const;
const FILLERS = new Set(['um', 'uh', 'like', 'basically', 'literally', 'you', 'know', 'okay', 'so']);

function cueSignal(text: string): { score: number; reasons: string[] } {
  const lower = text.toLowerCase();
  const words = lower.match(/[a-z0-9']+/g) ?? [];
  const reasons: string[] = [];
  let score = Math.min(words.length / 8, 2.5);
  const hookHits = HOOKS.filter(([word]) => new RegExp(`\\b${word}\\b`, 'i').test(lower));
  if (hookHits.length) {
    score += hookHits.reduce((sum, [, weight]) => sum + weight, 0);
    reasons.push('Strong language or topic hook');
  }
  if (/\d|\b(first|second|third|three|five|ten|hundred|thousand)\b/i.test(lower)) {
    score += 1.4;
    reasons.push('Specific number or concrete detail');
  }
  if (/[?!]/.test(text)) {
    score += 0.8;
    reasons.push(text.includes('?') ? 'Question-led moment' : 'Emphatic delivery');
  }
  if (/\b(i|we|my|our)\b/i.test(lower)) {
    score += 0.6;
    reasons.push('Personal perspective');
  }
  if (/\b(but|however|although|instead|except|yet)\b/i.test(lower)) {
    score += 0.8;
    reasons.push('Contrast or turning point');
  }
  const fillerCount = words.filter((word) => FILLERS.has(word)).length;
  score -= Math.min(1.5, fillerCount * 0.22);
  if (words.length >= 7 && words.length <= 28) score += 0.5;
  return { score: Math.max(0, score), reasons };
}

function overlap(a: HighlightSuggestion, b: HighlightSuggestion): number {
  const shared = Math.max(0, Math.min(a.end, b.end) - Math.max(a.start, b.start));
  const shortest = Math.min(a.end - a.start, b.end - b.start);
  return shortest > 0 ? shared / shortest : 0;
}

function sentenceTitle(text: string): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  return clean.length > 68 ? `${clean.slice(0, 65).trimEnd()}…` : clean || 'Highlight moment';
}

/** Rank transcript-centered windows locally; suggestions remain drafts for human review. */
export function suggestHighlights(
  cues: CaptionCue[],
  mediaDuration: number,
  options: { limit?: number; minDuration?: number; maxDuration?: number } = {},
): HighlightSuggestion[] {
  if (!Number.isFinite(mediaDuration) || mediaDuration <= 0) return [];
  const limit = Math.max(1, Math.min(12, options.limit ?? 6));
  const minDuration = Math.max(5, options.minDuration ?? 12);
  const maxDuration = Math.max(minDuration, options.maxDuration ?? 35);
  const valid = cues
    .filter((cue) => Number.isFinite(cue.start) && Number.isFinite(cue.end) && cue.end > cue.start && cue.start < mediaDuration && cue.text.trim())
    .map((cue) => ({ ...cue, start: Math.max(0, cue.start), end: Math.min(mediaDuration, cue.end) }))
    .filter((cue) => cue.end > cue.start)
    .sort((a, b) => a.start - b.start);
  if (!valid.length) return [];

  const candidates: HighlightSuggestion[] = [];
  for (const cue of valid) {
    const signal = cueSignal(cue.text);
    if (signal.score < 1.7) continue;
    let start = Math.max(0, cue.start - 4);
    let end = Math.min(mediaDuration, Math.max(cue.end + 8, start + minDuration));
    if (end - start > maxDuration) end = start + maxDuration;
    if (end - start < minDuration) start = Math.max(0, end - minDuration);
    const nearby = valid.filter((item) => item.end > start && item.start < end);
    const combinedText = nearby.map((item) => item.text).join(' ').replace(/\s+/g, ' ').trim();
    const wordCount = combinedText.match(/[a-z0-9']+/gi)?.length ?? 0;
    const density = nearby.length / Math.max(1, end - start);
    const score = Math.round((signal.score + Math.min(2, wordCount / 35) + Math.min(1, density * 4)) * 100) / 100;
    const reasons = [...signal.reasons];
    if (nearby.length >= 3) reasons.push('Several connected caption beats');
    if (density > 0.18) reasons.push('Strong dialogue density');
    candidates.push({
      id: `highlight-${cue.index}-${Math.round(start * 1000)}`,
      start: Math.round(start * 100) / 100,
      end: Math.round(end * 100) / 100,
      score,
      title: sentenceTitle(cue.text),
      excerpt: combinedText.slice(0, 260),
      reasons: [...new Set(reasons)].slice(0, 3),
    });
  }
  candidates.sort((a, b) => b.score - a.score || a.start - b.start);
  const selected: HighlightSuggestion[] = [];
  for (const candidate of candidates) {
    if (selected.some((item) => overlap(item, candidate) > 0.01)) continue;
    selected.push(candidate);
    if (selected.length >= limit) break;
  }
  return selected.sort((a, b) => a.start - b.start);
}
