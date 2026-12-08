import { FFmpeg } from '@ffmpeg/ffmpeg';
import { toBlobURL } from '@ffmpeg/util';

let instance: FFmpeg | null = null;

export const loadMediaFfmpeg = async (onLog?: (message: string) => void): Promise<FFmpeg> => {
  if (instance?.loaded) return instance;
  const ffmpeg = new FFmpeg();
  ffmpeg.on('log', ({ message }) => onLog?.(message));
  const coreURL = await toBlobURL(
    new URL(`${import.meta.env.BASE_URL}vendor/ffmpeg/ffmpeg-core.js`, window.location.origin).href,
    'text/javascript',
  );
  const wasmURL = await toBlobURL(
    new URL(`${import.meta.env.BASE_URL}vendor/ffmpeg/ffmpeg-core.wasm`, window.location.origin)
      .href,
    'application/wasm',
  );
  await ffmpeg.load({ coreURL, wasmURL });
  instance = ffmpeg;
  return ffmpeg;
};

export const resetMediaFfmpeg = async (): Promise<void> => {
  if (instance?.loaded) instance.terminate();
  instance = null;
};
