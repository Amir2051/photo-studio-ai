/// <reference types="vitest/config" />
import { sveltekit } from '@sveltejs/kit/vite';
import adapter from '@sveltejs/adapter-static';
import { vitePreprocess } from '@sveltejs/vite-plugin-svelte';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [
    tailwindcss(),
    sveltekit({
      preprocess: vitePreprocess(),
      adapter: adapter({
        pages: 'build',
        assets: 'build',
        fallback: 'index.html',
        precompress: false,
        strict: true,
      }),
      paths: { base: '/video-studio' },
      serviceWorker: { register: false },
      version: { pollInterval: 60_000 },
    }),
  ],
  worker: {
    format: 'es'
  },
  optimizeDeps: {
    // ffmpeg.wasm loads its worker from its own package, prebundling breaks that
    exclude: ['@ffmpeg/ffmpeg', '@ffmpeg/util']
  },
  server: {
    // Development-only same-origin bridge: the browser stores the RZ Agent
    // HttpOnly cookie on localhost, while the trusted Studio Origin is sent
    // upstream for the RZ Agent's CSRF/CORS origin checks. Production builds
    // do not include or use this Vite dev-server proxy.
    proxy: {
      '/v1': {
        target: process.env.RZ_AGENT_PROXY_TARGET || 'https://rz-ai-agent-pr-59.onrender.com',
        changeOrigin: true,
        secure: true,
        headers: { Origin: 'https://studio.safenestt.com' },
      },
    },
    watch: {
      // The Kali session has exhausted inotify watchers across other workspaces.
      // Polling keeps HMR reliable without requiring a system-wide sysctl change.
      usePolling: true,
      interval: 1500,
      // Generated output and media dropped next to the checkout must not trigger reloads.
      ignored: ['**/.svelte-kit/**', '**/*.mp4', '**/*.mov', '**/*.mkv', '**/*.webm', '**/*.wav', '**/*.mp3', '**/*.braincut']
    }
  },
  test: {
    include: ['src/**/*.test.ts'],
    environment: 'node'
  }
});
