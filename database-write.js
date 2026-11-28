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

module.exports = { replaceDataFile };
