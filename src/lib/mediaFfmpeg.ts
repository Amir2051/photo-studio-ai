import { FFmpeg } from '@ffmpeg/ffmpeg';
import { toBlobURL } from '@ffmpeg/util';
import coreAsset from '@ffmpeg/core?url';
import wasmAsset from '@ffmpeg/core/wasm?url';

let instance: FFmpeg | null = null;

export const loadMediaFfmpeg = async (onLog?: (message: string) => void): Promise<FFmpeg> => {
  if (instance?.loaded) return instance;
  const ffmpeg = new FFmpeg();
  ffmpeg.on('log', ({ message }) => onLog?.(message));
  const coreURL = await toBlobURL(coreAsset, 'text/javascript');
  const wasmURL = await toBlobURL(wasmAsset, 'application/wasm');
  await ffmpeg.load({ coreURL, wasmURL });
  instance = ffmpeg;
  return ffmpeg;
};

export const resetMediaFfmpeg = async (): Promise<void> => {
  if (instance?.loaded) instance.terminate();
  instance = null;
};
