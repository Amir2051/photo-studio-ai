import 'fake-indexeddb/auto';
import { expect, it, vi } from 'vitest';
import type { } from '../vendor/braincut/src/lib/storage/accountScope';
const get = (key: string, store: any) => store('readonly', (s: IDBObjectStore) => new Promise((resolve, reject) => { const r = s.get(key); r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); }));
const set = (key: string, value: string, store: any) => store('readwrite', (s: IDBObjectStore) => new Promise((resolve, reject) => { const r = s.put(value, key); r.onsuccess = () => resolve(undefined); r.onerror = () => reject(r.error); }));
const state = vi.hoisted(() => ({ id: 'video-A' }));
vi.mock('../vendor/braincut/src/lib/ui/studioAuth', () => ({ getStudioAuth: async () => ({ user: { id: state.id } }) }));
it('keeps old document writes in its original account and separates new documents', async () => {
  vi.stubGlobal('window', { parent: {} });
  try {
    const a = await import('../vendor/braincut/src/lib/storage/accountScope');
    const old = a.scopedStore('test-video', 'projects');
    await set('same', 'A', old);
    state.id = 'video-B';
    vi.resetModules();
    const b = await import('../vendor/braincut/src/lib/storage/accountScope');
    const fresh = b.scopedStore('test-video', 'projects');
    expect(await get('same', fresh)).toBeUndefined();
    await set('same', 'B', fresh);
    await set('same', 'A autosave', old);
    expect(await get('same', fresh)).toBe('B');
    expect(await get('same', old)).toBe('A autosave');
  } finally { vi.unstubAllGlobals(); }
});
