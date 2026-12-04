export function storageWriteErrorMessage(
  error: unknown,
  action: string,
  recovery: string,
): string {
  const name =
    error && typeof error === 'object' && 'name' in error
      ? String((error as { name?: unknown }).name ?? '')
      : '';
  const reason = name === 'QuotaExceededError'
    ? 'Browser storage is full'
    : 'Browser storage could not complete the write';
  return `${reason}: ${action}. ${recovery}`;
}
