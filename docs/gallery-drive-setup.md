# Arty Gallery: Google Drive publication folder

The website reads only the designated folder using a dedicated service account
with the Drive read-only OAuth scope. Do not enable domain-wide delegation,
grant broad Drive membership, or make the folder public. A photo uploaded to
this folder is explicitly approved for publication. Obtain permission before
uploading identifiable customers or children's photos.

## Google setup

1. Create a folder in Google Drive called Arty Gallery - Public Photos.
2. Create a dedicated Google Cloud project/service account and enable the Google
   Drive API. Do not assign project-wide roles or domain-wide delegation.
3. If your organization permits service-account keys, create a JSON key for
   this dedicated service account. Keep the file private and rotate/revoke it
   if it is exposed. Do not commit it to GitHub or send it in chat.
4. Share only the gallery folder with the service account's client_email as
   Viewer. If Workspace sharing policy prevents this, ask your administrator
   for an approved method; do not weaken organization-wide security.
5. On the Arty Render web service, set ARTY_GALLERY_FOLDER_ID to the ID from
   the Drive folder URL. Add the JSON as a Render Secret File named
   arty-gallery-drive.json and set ARTY_GALLERY_SERVICE_ACCOUNT_FILE to
   /etc/secrets/arty-gallery-drive.json. Alternatively use the secret
   environment variable ARTY_GALLERY_SERVICE_ACCOUNT_JSON for the JSON text.
6. Deploy the gallery changes, then open Admin > Website > Gallery and check
   the status. Click Sync now or allow the five-minute polling interval.
7. Add a few approved test photos and verify that they appear at /gallery and
   /en/gallery. Remove a test photo and verify that it is no longer served
   after the next successful sync (and up to one minute of browser caching).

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
