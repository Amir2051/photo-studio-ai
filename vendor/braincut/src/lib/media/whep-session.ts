/**
 * Resolve and validate a WHEP session Location before it can be used with a
 * bearer token. Session URLs must remain on the configured HTTPS origin.
 */
export function resolveWhepSessionUrl(endpoint: string, location: string): { url: string; origin: string } {
  const endpointUrl = new URL(endpoint);
  if (endpointUrl.protocol !== 'https:' || endpointUrl.username || endpointUrl.password) {
    throw new Error('WHEP playback endpoint must be a credential-free HTTPS URL.');
  }

  const sessionUrl = new URL(location, endpointUrl);
  if (
    sessionUrl.protocol !== 'https:' ||
    sessionUrl.origin !== endpointUrl.origin ||
    sessionUrl.username ||
    sessionUrl.password
  ) {
    throw new Error('WHEP session URL must use the same HTTPS origin as the playback endpoint.');
  }

  return { url: sessionUrl.toString(), origin: endpointUrl.origin };
}
