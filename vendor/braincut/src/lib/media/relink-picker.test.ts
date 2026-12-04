import { describe, expect, it } from 'vitest';
import { isPickerCancellation } from './relink-picker';

describe('isPickerCancellation', () => {
  it('recognizes a user cancelling the native picker', () => {
    expect(isPickerCancellation(new DOMException('cancelled', 'AbortError'))).toBe(true);
  });

  it('allows the standard file-input fallback for picker failures', () => {
    expect(isPickerCancellation(new DOMException('blocked', 'SecurityError'))).toBe(false);
    expect(isPickerCancellation(new Error('picker unavailable'))).toBe(false);
  });
});
