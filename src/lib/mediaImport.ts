export type ImportedMediaKind = 'video' | 'audio';

const VIDEO_EXTENSIONS = new Set([
  'mp4', 'm4v', 'mov', 'webm', 'mkv', 'avi', 'mts', 'm2ts', 'mxf', '3gp',
]);
const AUDIO_EXTENSIONS = new Set([
  'mp3', 'wav', 'm4a', 'aac', 'flac', 'ogg', 'opus', 'aiff', 'aif',
]);

/** Classify a picked or dropped file even when the browser reports an empty MIME type. */
export function classifyMediaFile(
  file: Pick<File, 'name' | 'type'>,
): ImportedMediaKind | null {
  if (file.type.startsWith('video/')) return 'video';
  if (file.type.startsWith('audio/')) return 'audio';

  const extension = file.name.split('.').pop()?.toLowerCase() ?? '';
  if (VIDEO_EXTENSIONS.has(extension)) return 'video';
  if (AUDIO_EXTENSIONS.has(extension)) return 'audio';
  return null;
}

export const VIDEO_FILE_ACCEPT =
  'video/*,.mp4,.m4v,.mov,.webm,.mkv,.avi,.mts,.m2ts,.mxf,.3gp';
export const AUDIO_FILE_ACCEPT =
  'audio/*,.mp3,.wav,.m4a,.aac,.flac,.ogg,.opus,.aiff,.aif';
