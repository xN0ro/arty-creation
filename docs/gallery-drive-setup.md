# Arty Gallery: Google Drive publication folder

The app uses Google OAuth with a dedicated Google Workspace user account and
the read-only Drive scope. No service-account key or domain-wide delegation
is needed. Keep the Google security policy enabled. The scope permits reading
all files accessible to the authorized user; designate a separate account with
access only to approved gallery photos. The code requests only the configured
folder and immediate albums.

## Google and Render setup

1. Enable the Google Drive API in the Arty Cloud project.
2. Configure the Google Auth Platform audience as Internal if eligible for your
   Workspace organization. Add the Drive read-only scope and OpenID/email.
   External testing can result in short-lived refresh tokens; do not rely on
   a testing authorization for unattended production sync.
3. Create a Web application OAuth client named Arty Gallery Sync.
   Register the exact redirect URI
   https://creationarty.com/api/admin/gallery/oauth/callback.
4. Create or designate a separate Workspace user (not a service account) and
   share only the private publication folder with that user as Viewer.
5. In the Arty Render web service's Environment settings add:
   - ARTY_GALLERY_FOLDER_ID: ID of the private publication folder.
   - ARTY_GALLERY_CLIENT_ID: Google OAuth client ID.
   - ARTY_GALLERY_CLIENT_SECRET: Google OAuth client secret (keep private).
   - ARTY_GALLERY_GOOGLE_EMAIL: email of the dedicated Workspace user.
6. Deploy the gallery branch once approved. Sign in as the website owner at
   https://creationarty.com and open Admin > Website > Gallery. Click Connect
   Google Drive, select the designated Google user and grant read access.
7. Verify initial sync and removal with approved test images. Use Sync now or
   let the automatic five-minute interval run.

The refresh token is AES-256-GCM encrypted with a key derived from the OAuth
client secret, bound to the client ID, account and folder, on the persistent
data disk. The callback uses single-use state, a Secure HttpOnly browser
cookie, PKCE, and rechecks the initiating owner session and approved Google
email before storing any token. Disconnect hides the gallery and removes its
local authorization; revoke Google access in the account's security settings
to revoke the Google grant itself. Rotating the client secret requires
reconnection. Never put tokens or credentials in GitHub or chat.

## Albums and limits

Place photos directly in the root folder or create immediate subfolders as
albums, such as Art Brunch, Corporate Events, or Créations | Creations.
For a bilingual album title use French | English. Album names are public;
file names, Drive IDs, original files and embedded EXIF/GPS are not served.
Shortcuts, videos and deeper folders are ignored.

JPEG, PNG, WebP, AVIF and supported HEIC/HEIF inputs up to 30 MiB are eligible;
HEIC/HEIF decoding depends on the deployed Sharp/libvips build. Convert to
JPEG if unsupported. Maximum 600 photos and 60 immediate album folders.
The sync processes up to 30 new photos at a time, with optimized WebP
thumbnails and full-view images. An initial large upload may need several
sync cycles. The cache lives on the existing persistent Render data disk.

When the complete folder scan succeeds, removed or replaced photos are
unpublished before new thumbnails are processed. Temporary Google API
failures retain the last good snapshot for at most 30 minutes; authentication
or access-denied errors hide the gallery. The public list is not cached,
images revalidate after 60 seconds. Previously downloaded public copies
cannot be recalled. The gallery does not modify or delete anything in Drive.

No credentials means an empty gallery, not an error on the rest of the site.

Images are limited to 64 megapixels. Manual Sync now retries failed imports immediately. Owner-only status shows detected, published, pending and skipped photos and per-file diagnostics. Open gallery pages refresh every 30 seconds when visible and on returning to the tab.
