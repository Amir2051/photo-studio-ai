<script lang="ts">
  import '../app.css';
  import '../../../../src/lib/minu-appearance.css';
  import Toast from '#lib/ui/Toast.svelte';
  import { onMount } from 'svelte';
  import { browser } from '$app/env';
  import { resolve } from '$app/paths';
  import { beforeNavigate } from '$app/navigation';
  import { updated } from '$app/state';
  import { preferences } from '#lib/stores/preferences.ts';
  import type { Snippet } from 'svelte';

  let { children }: { children: Snippet } = $props();

  // after a deploy the chunks this tab knows about are gone from the server.
  // a full page load on the next navigation picks up the new build instead
  // of failing on a missing file
  beforeNavigate(({ willUnload, to, shallow, type }) => {
    if (shallow && type === 'goto') return;

    if (updated.current && !willUnload && to?.url) {
      location.href = to.url.href;
    }
  });

  onMount(() => {
    if (!browser) return;
    const unsubscribeTheme = preferences.subscribe((prefs) => {
      document.documentElement.dataset.minuTheme = prefs.theme;
    });

    if ('serviceWorker' in navigator) {
      const appRoot = new URL(resolve('/'), location.origin);
      navigator.serviceWorker.register(new URL('service-worker.js', appRoot), { scope: resolve('/') }).catch(() => {});

      // keep the service worker's ffmpeg mirror config in sync
      const unsubscribeConfig = preferences.subscribe((prefs) => {
        navigator.serviceWorker.ready
          .then((reg) => reg.active?.postMessage({ type: 'ffmpeg-config', mirror: prefs.ffmpegMirror }))
          .catch(() => {});
      });
      return () => { unsubscribeTheme(); unsubscribeConfig(); };
    }
    return () => unsubscribeTheme();
  });
</script>

{@render children()}
<Toast />
