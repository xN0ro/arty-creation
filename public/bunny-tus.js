(() => {
  'use strict';

  const ENDPOINT = 'https://video.bunnycdn.com/tusupload';
  const CHUNK = 8 * 1024 * 1024;
  const RETRIES = [800, 2000, 4500, 9000, 16000];
  const accept = '.mp4,.m4v,.mov,.mkv,.webm,.avi,.flv,.wmv,.ts,.amv,.mpeg,.mpg,.mpe,.m2ts,.mts,.4mv,.vod';
  const extensions = new Set(accept.split(','));

  function supports(file) {
    const extension = file?.name.match(/\.[^.]+$/)?.[0].toLowerCase();
    return extensions.has(extension) && file.size > 0;
  }

  async function fingerprint(file, { signal, progress }) {
    // Hash fixed-size segments before hashing their ordered digests. Memory use stays bounded for large files.
    const digests = new Uint8Array(Math.ceil(file.size / CHUNK) * 32);
    for (let offset = 0; offset < file.size; offset += CHUNK) {
      signal.throwIfAborted();
      const end = Math.min(offset + CHUNK, file.size);
      const hash = await crypto.subtle.digest('SHA-256', await file.slice(offset, end).arrayBuffer());
      digests.set(new Uint8Array(hash), offset / CHUNK * 32);
      progress(end / file.size);
    }
    signal.throwIfAborted();
    const result = await crypto.subtle.digest('SHA-256', digests);
    return [...new Uint8Array(result)].map(byte => byte.toString(16).padStart(2, '0')).join('');
  }

  function locationOf(value) {
    if (!value) return '';
    try {
      const url = new URL(value, ENDPOINT);
      return url.origin === 'https://video.bunnycdn.com' && !url.username && !url.password && !url.hash &&
        (url.pathname.startsWith('/tusupload/') || (url.pathname === '/tusupload' && url.search)) ? url.href : '';
    } catch {
      return '';
    }
  }

  function request(method, url, headers, body, signal, progress) {
    return new Promise((resolve, reject) => {
      signal.throwIfAborted();
      const xhr = new XMLHttpRequest();
      xhr.open(method, url);
      xhr.timeout = 180000;
      Object.entries(headers).forEach(([name, value]) => xhr.setRequestHeader(name, value));
      const cancel = () => xhr.abort();
      const fail = status => {
        const error = new Error('TUS request failed');
        error.status = status;
        reject(error);
      };
      xhr.onload = () => {
        if (xhr.status >= 200 && xhr.status < 300) resolve(xhr);
        else fail(xhr.status);
      };
      xhr.onerror = xhr.ontimeout = () => fail(0);
      xhr.onabort = () => reject(signal.reason || new DOMException('Aborted', 'AbortError'));
      xhr.onloadend = () => signal.removeEventListener('abort', cancel);
      if (progress) xhr.upload.onprogress = event => progress(event.loaded);
      signal.addEventListener('abort', cancel, { once: true });
      xhr.send(body);
    });
  }

  const wait = (ms, signal) => new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const cancel = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => { signal.removeEventListener('abort', cancel); resolve(); }, ms);
    signal.addEventListener('abort', cancel, { once: true });
  });

  function numberHeader(response, name) {
    const header = response.getResponseHeader(name);
    if (!/^\d+$/.test(header || '')) throw new Error('TUS response is missing an offset or length');
    return Number(header);
  }

  function metadata(value) {
    return btoa(String.fromCharCode(...new TextEncoder().encode(value)));
  }

  async function transfer(file, auth, { signal, progress, retrying, remember }) {
    if (auth.endpoint !== ENDPOINT) throw new Error('Unexpected Bunny upload endpoint');
    const headers = {
      'Tus-Resumable': '1.0.0',
      AuthorizationSignature: auth.signature, AuthorizationExpire: String(auth.expiresAt),
      VideoId: auth.id, LibraryId: auth.libraryId
    };
    let location = locationOf(auth.location);
    let offset = 0;
    let attempts = 0;
    let reconcile = !!location;
    let replacedExpiredLocation = false;

    while (offset < file.size) {
      try {
        if (!location) {
          const remote = await request('POST', ENDPOINT, {
            ...headers, 'Upload-Length': String(file.size),
            'Upload-Metadata': 'filetype ' + metadata(file.type || 'application/octet-stream') + ',title ' + metadata(file.name)
          }, null, signal);
          location = locationOf(remote.getResponseHeader('Location'));
          if (!location) throw new Error('Unexpected Bunny upload location');
          await remember(location);
        }
        if (reconcile) {
          const remote = await request('HEAD', location, headers, null, signal);
          offset = numberHeader(remote, 'Upload-Offset');
          if (numberHeader(remote, 'Upload-Length') !== file.size || offset > file.size) throw new Error('TUS upload does not match this file');
          progress(offset / file.size);
          reconcile = false;
        }
        if (offset === file.size) break;
        const end = Math.min(offset + CHUNK, file.size);
        const response = await request('PATCH', location, {
          ...headers, 'Upload-Offset': String(offset), 'Content-Type': 'application/offset+octet-stream'
        }, file.slice(offset, end), signal, loaded => progress(Math.min(offset + loaded, end) / file.size));
        const confirmed = numberHeader(response, 'Upload-Offset');
        if (confirmed <= offset || confirmed > end) throw new Error('Unexpected TUS offset');
        offset = confirmed;
        attempts = 0;
        progress(offset / file.size);
      } catch (error) {
        signal.throwIfAborted();
        if (reconcile && location && [404, 410].includes(error.status) && !replacedExpiredLocation) {
          replacedExpiredLocation = true;
          location = '';
          offset = 0;
          reconcile = false;
          continue;
        }
        const transient = [0, 408, 409, 423, 429].includes(error.status) || error.status >= 500;
        if (!transient || attempts === RETRIES.length) throw error;
        retrying();
        await wait(RETRIES[attempts++], signal);
        reconcile = !!location;
      }
    }
    return location;
  }

  window.ArtyBunnyTus = { accept, supports, fingerprint, transfer };
})();
