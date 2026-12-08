export type TranscriptFormat = 'srt' | 'vtt';

export interface TranscriptCue {
  id: string;
  start: number;
  end: number;
  text: string;
  speakerId?: string;
}

export interface TranscriptSpeaker {
  id: string;
  label: string;
}

export interface TranscriptDocument {
  format: TranscriptFormat;
  cues: TranscriptCue[];
  speakers?: TranscriptSpeaker[];
  sourceName: string;
  importedAt: number;
  timelineOffsetSeconds?: number;
}

const TIMESTAMP = /^(?:(\d{1,2}):)?(\d{2}):(\d{2})[,.](\d{3})$/;

export function parseSubtitleTime(value: string): number {
  const match = TIMESTAMP.exec(value.trim());
  if (!match) throw new Error(`Invalid subtitle timestamp: ${value}`);
  const hours = Number(match[1] ?? 0);
  const minutes = Number(match[2]);
  const seconds = Number(match[3]);
  const milliseconds = Number(match[4]);
  if (minutes > 59 || seconds > 59) throw new Error(`Out-of-range subtitle timestamp: ${value}`);
  return hours * 3600 + minutes * 60 + seconds + milliseconds / 1000;
}

function cleanCueText(value: string): string {
  return value
    .replace(/<\/?(?:i|b|u|s|font|c|v|lang)(?:\s[^>]*)?>/gi, '')
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/g, "'")
    .trim();
}

function speakerIdForLabel(label: string): string {
  const normalized = label.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  return `speaker-${normalized || 'unknown'}`;
}

function extractVoiceSpeaker(value: string): { text: string; speakerLabel?: string } {
  const match = /^\s*<v(?:\s+([^>]+))?>([\s\S]*?)<\/v>\s*$/i.exec(value);
  if (!match) return { text: value };
  const speakerLabel = match[1]?.trim();
  return { text: match[2], ...(speakerLabel ? { speakerLabel } : {}) };
}

export function parseTranscript(input: string, sourceName = 'transcript.srt'): TranscriptDocument {
  const source = input.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const isVtt = /^WEBVTT(?:\s|$)/i.test(source.trimStart());
  const format: TranscriptFormat = isVtt ? 'vtt' : 'srt';
  const blocks = source.split(/\n\s*\n/);
  const cues: TranscriptCue[] = [];
  const speakers = new Map<string, { id: string; label: string }>();

  for (const block of blocks) {
    const lines = block.split('\n').map((line) => line.trimEnd());
    const timingIndex = lines.findIndex((line) => line.includes('-->'));
    if (timingIndex < 0) continue;
    const timing = lines[timingIndex].split('-->');
    if (timing.length !== 2) throw new Error('A subtitle cue has an invalid timing line.');
    const startToken = timing[0].trim().split(/\s+/)[0];
    const endToken = timing[1].trim().split(/\s+/)[0];
    const start = parseSubtitleTime(startToken);
    const end = parseSubtitleTime(endToken);
    if (end <= start) throw new Error(`Subtitle cue ${cues.length + 1} ends before it starts.`);
    const rawText = lines.slice(timingIndex + 1).join('\n');
    const voice = extractVoiceSpeaker(rawText);
    const text = cleanCueText(voice.text);
    if (!text) continue;
    const speakerId = voice.speakerLabel ? speakerIdForLabel(voice.speakerLabel) : undefined;
    if (speakerId && voice.speakerLabel && !speakers.has(speakerId)) {
      speakers.set(speakerId, { id: speakerId, label: voice.speakerLabel });
    }
    cues.push({ id: `cue-${cues.length + 1}`, start, end, text, ...(speakerId ? { speakerId } : {}) });
  }

  cues.sort((a, b) => a.start - b.start || a.end - b.end);
  if (!cues.length) throw new Error('No subtitle cues found. Import an SRT or WebVTT file.');
  return { format, cues, ...(speakers.size ? { speakers: [...speakers.values()] } : {}), sourceName, importedAt: Date.now(), timelineOffsetSeconds: 0 };
}

function formatVttTime(seconds: number): string {
  const ms = Math.max(0, Math.round(seconds * 1000));
  const hours = Math.floor(ms / 3_600_000);
  const minutes = Math.floor((ms % 3_600_000) / 60_000);
  const wholeSeconds = Math.floor((ms % 60_000) / 1000);
  const millis = ms % 1000;
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(wholeSeconds).padStart(2, '0')}.${String(millis).padStart(3, '0')}`;
}

export function serializeTranscript(document: TranscriptDocument): string {
  return `WEBVTT\n\n${document.cues.map((cue) =>
    `${formatVttTime(cue.start)} --> ${formatVttTime(cue.end)}\n${cue.speakerId ? `<v ${document.speakers?.find((speaker) => speaker.id === cue.speakerId)?.label ?? cue.speakerId}>${cue.text}</v>` : cue.text}\n`
  ).join('\n')}`;
}
