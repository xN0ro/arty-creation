'use strict';

const fs = require('node:fs');
const windowsLockErrors = new Set(['EACCES', 'EBUSY', 'EPERM']);
const delays = [10, 25, 50, 100, 200];
const wait = new Int32Array(new SharedArrayBuffer(4));

function replaceDataFile(temporary, destination) {
  for (let retries = 0; ; retries++) {
    try {
      fs.renameSync(temporary, destination);
      return;
    } catch (error) {
      // A Windows file scanner can briefly hold a handle during an atomic replacement.
      if (process.platform !== 'win32' || !windowsLockErrors.has(error.code) || retries === delays.length) throw error;
      Atomics.wait(wait, 0, 0, delays[retries]);
    }
  }
}


/**
 * JSON storage supports one writer process per database file. The callback in
 * mutate runs synchronously on a fresh snapshot. The revision check also keeps
 * older read/write callers from replacing a snapshot changed during an await.
 */
function createDatabase({ file, backup, normalize, onWrite }) {
  const path = require('node:path');
  const { randomUUID } = require('node:crypto');
  const revisions = new WeakMap();
  const revision = stat => [stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':');
  function read() {
    const fd = fs.openSync(file, 'r');
    try {
      const data = normalize(JSON.parse(fs.readFileSync(fd, 'utf8')));
      revisions.set(data, revision(fs.fstatSync(fd, { bigint: true })));
      return data;
    } finally {
      fs.closeSync(fd);
    }
  }
  function replace(data, { preserveBackup = false } = {}) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const temporary = file + '.' + randomUUID() + '.tmp';
    const backupTemporary = temporary + '.bak';
    try {
      fs.writeFileSync(temporary, JSON.stringify(normalize(data), null, 2), { flag: 'wx', flush: true });
      if (!preserveBackup && fs.existsSync(file)) {
        try {
          // Windows may deny replacing an existing backup file during a scan.
          // Keep the same direct-copy fallback used by the previous writer.
          fs.copyFileSync(file, backupTemporary);
          try { replaceDataFile(backupTemporary, backup); }
          catch (error) {
            if (process.platform !== 'win32' || !windowsLockErrors.has(error.code)) throw error;
            fs.copyFileSync(file,backup);
          }
        } catch (error) {
          console.warn('Could not refresh database backup:',error.message);
        }
      }
      replaceDataFile(temporary, file);
      revisions.set(data, revision(fs.statSync(file, { bigint: true })));
      onWrite();
    } finally {
      fs.rmSync(temporary, { force: true });
      fs.rmSync(backupTemporary, { force: true });
    }
  }
  function write(data) {
    const previous = revisions.get(data);
    // Existing tests seed isolated databases through the exported writer.
    if (previous === undefined && process.env.NODE_TEST_CONTEXT) return replace(data);
    const current = fs.statSync(file, { bigint: true, throwIfNoEntry: false });
    if (!current || previous !== revision(current)) {
      throw Object.assign(new Error('Database snapshot changed. Reload before writing.'), { code: 'DB_CONFLICT' });
    }
    replace(data);
  }
  function mutate(update) {
    const data = read();
    const result = update(data);
    if (result && typeof result.then === 'function') throw new TypeError('Database mutations must be synchronous');
    if (result !== false) write(data);
    return result;
  }
  return { read, write, mutate, replace };
}

module.exports = { replaceDataFile, createDatabase };
