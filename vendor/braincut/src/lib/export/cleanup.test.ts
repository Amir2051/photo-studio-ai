import { describe, expect, it, vi } from 'vitest';
import { cleanupFailedExport } from './cleanup';

describe('cleanupFailedExport', () => {
  it('releases the muxer and writable before removing OPFS scratch', async () => {
    const order: string[] = [];
    await cleanupFailedExport(
      async () => { order.push('cancel-output'); },
      async () => { order.push('abort-writable'); },
      async () => { order.push('remove-scratch'); },
    );
    expect(order).toEqual(['cancel-output', 'abort-writable', 'remove-scratch']);
  });

  it('continues cleanup when an earlier cleanup step fails', async () => {
    const removeScratch = vi.fn(async () => {});
    await cleanupFailedExport(
      async () => { throw new Error('output cancel failed'); },
      async () => { throw new Error('writer abort failed'); },
      removeScratch,
    );
    expect(removeScratch).toHaveBeenCalledOnce();
  });
});
