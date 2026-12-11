import { createStore, type UseStore } from 'idb-keyval';
import { getStudioAuth } from '../ui/studioAuth';

// Each editor document has an immutable owner. The authenticated parent is
// remounted on account changes; pending writes remain in the original scope.
let owner: Promise<string> | undefined;
export function storageScope(): Promise<string> {
  return owner ??= (async () => {
    if (typeof window === 'undefined') return 'test';
    if (window.parent === window) return `guest-${crypto.randomUUID()}`;
    const auth = await getStudioAuth();
    return `user-${encodeURIComponent(auth.user.id)}`;
  })();
}
export async function scopedDbName(name: string): Promise<string> {
  return `${name}:${await storageScope()}`;
}
export function scopedStore(name: string, table: string): UseStore {
  let store: Promise<UseStore> | undefined;
  return (mode, callback) => (store ??= scopedDbName(name).then(n => createStore(n, table))).then(s => s(mode, callback));
}
