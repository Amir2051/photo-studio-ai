type CleanupStep = () => Promise<unknown>;

export async function cleanupFailedExport(
  cancelOutput: CleanupStep,
  abortWritable: CleanupStep,
  removeScratch: CleanupStep,
): Promise<void> {
  // Release the muxer's lock on the writable before deleting its OPFS entry.
  await cancelOutput().catch(() => {});
  await abortWritable().catch(() => {});
  await removeScratch().catch(() => {});
}
