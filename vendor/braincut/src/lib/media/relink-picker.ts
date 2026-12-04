export function isPickerCancellation(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'AbortError';
}
