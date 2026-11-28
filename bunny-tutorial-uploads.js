'use strict';

const { randomBytes } = require('node:crypto');
const { TutorialError } = require('./tutorial-catalog');
const { uploadInput, tusLocation } = require('./bunny-stream');

function createUploadService(stream, { readDB, writeDB }) {
  const pending = new Set();

  function update(key, entry) {
    const db = readDB();
    const uploads = db.bunnyTutorialUploads ||= {};
    if (entry) uploads[key] = entry;
    else delete uploads[key];
    writeDB(db);
  }

  function owner(session) {
    const identity = session.userId ?? session.email;
    if (identity == null || identity === '') throw new TutorialError(403, 'Accès propriétaire requis');
    return String(identity);
  }

  function ownedEntry(id, session) {
    stream.requireConfig();
    const identity = owner(session);
    const row = Object.entries(readDB().bunnyTutorialUploads || {}).find(([, item]) =>
      item.id === id && item.libraryId === stream.libraryId && item.owner === identity);
    if (!row) throw new TutorialError(404, 'Cette session de téléversement est introuvable.');
    return row;
  }

  async function start(input, session) {
    stream.requireConfig();
    const { fingerprint, size, title } = uploadInput(input);
    const identity = owner(session);
    const key = stream.libraryId + ':' + fingerprint;
    if (pending.has(key)) throw new TutorialError(409, 'La préparation de ce fichier est déjà en cours. Réessayez dans un instant.');
    pending.add(key);
    try {
      let entry = readDB().bunnyTutorialUploads?.[key];
      let video;
      if (entry?.size && entry.size !== size) throw new TutorialError(409, 'Ce fichier ne correspond pas au téléversement initial.');
      if (!entry) {
        entry = { owner: identity, libraryId: stream.libraryId, size, title, marker: randomBytes(12).toString('hex') };
        update(key, entry);
        try {
          video = await stream.create(title + ' [Arty upload ' + entry.marker + ']');
        } catch (error) {
          // A rejected request did not create a record. Ambiguous failures keep the marker for recovery.
          if ([400, 401, 403, 404, 422, 429].includes(error.providerStatus)) update(key, null);
          throw error;
        }
      } else if (entry.id) {
        video = await stream.get(entry.id);
      } else {
        video = await stream.recover(entry.marker);
        if (!video) throw new TutorialError(503, 'Bunny Stream n’a pas confirmé la création. Réessayez avant de téléverser ce fichier de nouveau.');
      }

      if (!entry.id) {
        entry.id = video.id;
        update(key, entry);
        // Resume safety depends on the stored ID; a title update is cosmetic.
        await stream.rename(video.id, entry.title).catch(() => {});
      }
      if (entry.completedAt || [1, 2, 3, 4, 5, 7].includes(video.sourceStatus)) {
        return { video, upload: null };
      }
      if (entry.owner !== identity) throw new TutorialError(409, 'Ce fichier est déjà en cours de téléversement par un autre administrateur.');
      return { video, upload: { ...stream.sign(video.id), location: entry.location || '' } };
    } finally {
      pending.delete(key);
    }
  }

  function setLocation(id, value, session) {
    const [key, entry] = ownedEntry(id, session);
    const location = tusLocation(value);
    if (!location) throw new TutorialError(400, 'Adresse de reprise Bunny Stream invalide.');
    if (!entry.completedAt) update(key, { ...entry, location });
    return { success: true };
  }

  function complete(id, session) {
    const [key, entry] = ownedEntry(id, session);
    if (!entry.completedAt) update(key, { ...entry, location: '', completedAt: new Date().toISOString() });
    return { success: true };
  }

  return { start, setLocation, complete };
}

module.exports = { createUploadService };
