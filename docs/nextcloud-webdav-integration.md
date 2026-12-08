# Minu Studio — Nextcloud WebDAV integration

Status: first-stage browser integration implemented in the isolated Phase 2 worktree. The production GitHub Pages site has not been deployed.

## User workflow

- Open Minu Studio → Cloud Workspace.
- Connect to `https://nextcloud.safenestt.com` with the Nextcloud username and a dedicated app password.
- Minu Studio creates or reuses the `Minu Studio` folder under that user's Nextcloud files.
- Browse folders, create folders, upload files, and download files.
- Uploads use `If-None-Match: *` so an existing file is not silently replaced.
- Style Recipe synchronization remains separate and continues to use Supabase Auth/RLS.

## Credential handling

- The browser uses the fixed Nextcloud WebDAV endpoint `https://nextcloud.safenestt.com/remote.php/dav/files/<username>/`.
- The user must create a dedicated app password in Nextcloud Settings → Security.
- The app password is accepted only into component memory, converted to a Basic Authorization header, and is not written to localStorage, sessionStorage, IndexedDB, cookies, or the project database.
- Disconnect clears the client reference. Reloading the page requires reconnecting.
- Use a dedicated app password that can be revoked independently; never enter the normal account password.
- The client sends no cookies and validates folder paths to prevent `..` traversal. Delete operations are intentionally absent.

## Nextcloud server-side CORS requirement

The browser app is served from `https://studio.safenestt.com`. Cross-origin WebDAV uses custom methods and the Authorization header, so browsers send an unauthenticated OPTIONS preflight. Nextcloud's DAV handler originally returned 401 to OPTIONS, preventing browser access.

The Nextcloud host now has a narrow Apache configuration:

- CORS uses an exact-origin allowlist (never `*`): the live origin `https://studio.safenestt.com` and the isolated test origin `https://minu-studio-preview-git-feat-phase2-t-eb5609-moussaadam200-5038.vercel.app`.
- The preview origin is temporary/test-only and should be removed from the allowlist after testing; all other origins receive no allow-origin header.
- Allowed methods: OPTIONS, PROPFIND, GET, HEAD, PUT, MKCOL.
- Allowed headers: Authorization, Depth, Content-Type, If-None-Match, OCS-APIRequest.
- Actual DAV operations remain authenticated by Nextcloud app password.
- The OPTIONS rewrite is limited to `/remote.php/dav/...` and the exact Minu Studio Origin.

Files on the Kali host:

- `/home/ronzoro/nextcloud/apache/nextcloud-minu-studio-cors.conf` — persistent Apache response headers, bind-mounted read-only by Docker Compose.
- `/home/ronzoro/nextcloud/apache/minu-dav-preflight.php` — minimal 204 preflight responder copied into the Nextcloud data volume.
- `/home/ronzoro/nextcloud/apache/nextcloud-htaccess.pre-minu-cors` — pre-change `.htaccess` backup.
- `/home/ronzoro/nextcloud/docker-compose.yml.pre-minu-cors-*` — pre-change Compose backup.

The `.htaccess` rewrite rule must be preserved if Nextcloud regenerates its `.htaccess`; verify the DAV preflight after upgrades.

## Verification performed

- Apache configuration syntax: OK.
- `https://nextcloud.safenestt.com/status.php`: HTTP 200 after app container recreation.
- Approved Origin OPTIONS preflight on the DAV path: HTTP 204 with the exact allow-origin and required method/header declarations.
- An invalid-credential PROPFIND receives HTTP 401 but includes the allowed Origin header, proving actual DAV responses are CORS-readable; valid credentials were not supplied during this server-side check.
- `https://example.com` receives no CORS allow-origin grant.
- Application tests and TypeScript checks cover the WebDAV client, path validation, auth failure, CORS network failure, and listing parsing.

## Limits of this first stage

- No automatic background upload or mirroring.
- No delete or overwrite controls.
- Downloads currently materialize as a browser Blob; very large-file streaming to the user's filesystem is a follow-up improvement.
- The video editor's active OPFS/IndexedDB media cache and project autosave remain local. The user can upload/download project and media files through the Cloud Workspace, but automatic project relinking and background cloud sync are not part of this stage.
- No Supabase schema, bucket, RLS policy, storage credentials, or existing media data was changed.
