import { describe, expect, it } from 'vitest';
import { storageWriteErrorMessage } from './errors';

describe('storageWriteErrorMessage', () => {
  it('explains quota failures and gives the requested recovery action', () => {
    const error = new DOMException('quota exceeded', 'QuotaExceededError');
    expect(storageWriteErrorMessage(error, 'save the project', 'Export a backup and free storage.'))
      .toBe('Browser storage is full: save the project. Export a backup and free storage.');
  });

  it('uses a clear generic message for other storage failures', () => {
    expect(storageWriteErrorMessage(new Error('database closed'), 'save imported media', 'Keep the original file.'))
      .toBe('Browser storage could not complete the write: save imported media. Keep the original file.');
  });
});
