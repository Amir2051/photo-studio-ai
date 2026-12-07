// Local-only preview config for testing browser-whisper cross-origin isolation.
// Model files are served from static/models by default. Set AUTCLIP_MODEL_PROXY
// only when intentionally testing through a temporary model relay.
import { env } from 'node:process';
import baseConfig from './vite.config.ts';

const isolationPlugin = {
  name: 'autoclip-cross-origin-isolation-test-only',
  configureServer(server: { middlewares: { use: (handler: (req: unknown, res: { setHeader: (name: string, value: string) => void }, next: () => void) => void) => void } }) {
    server.middlewares.use((_req, res, next) => {
      res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
      res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
      next();
    });
  },
  configurePreviewServer(server: { middlewares: { use: (handler: (req: unknown, res: { setHeader: (name: string, value: string) => void }, next: () => void) => void) => void } }) {
    server.middlewares.use((_req, res, next) => {
      res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
      res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
      next();
    });
  }
};

const modelPath = '/models/onnx-community/whisper-tiny/resolve/main';
const modelProxyTarget = env.AUTCLIP_MODEL_PROXY;
const modelProxy = modelProxyTarget
  ? {
      [modelPath]: {
        target: modelProxyTarget,
        changeOrigin: true,
        rewrite: (path: string) => path.replace(modelPath, '')
      }
    }
  : {};

export default {
  ...baseConfig,
  server: {
    ...baseConfig.server,
    proxy: {
      ...(baseConfig.server?.proxy ?? {}),
      ...modelProxy
    }
  },
  plugins: [...(baseConfig.plugins ?? []), isolationPlugin]
};
