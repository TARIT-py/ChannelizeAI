import { createHash, randomUUID } from 'node:crypto';
import { readdirSync, readFileSync, watch } from 'node:fs';
import { join, relative, sep } from 'node:path';

function publicFingerprint(directory) {
  const paths = readdirSync(directory, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => relative(directory, join(entry.parentPath, entry.name)))
    .filter((path) => !path.split(sep).some((part) => part.startsWith('.')))
    .sort();

  const hash = createHash('sha256');
  for (const path of paths) {
    hash.update(JSON.stringify([path, createHash('sha256').update(readFileSync(join(directory, path))).digest('hex')]));
  }
  return hash.digest('hex');
}

export function addLiveReload(app, directory) {
  const clients = new Set();
  const startup = randomUUID();
  let revision = 0;
  let fingerprint = publicFingerprint(directory);
  let debounce;

  const currentVersion = () => `${startup}:${revision}`;
  const watcher = watch(directory, { recursive: true, persistent: false }, () => {
    clearTimeout(debounce);
    debounce = setTimeout(() => {
      let next;
      try {
        next = publicFingerprint(directory);
      } catch (error) {
        // An editor can replace a file between the directory scan and file read.
        if (error.code !== 'ENOENT') console.warn('Live reload could not scan public files:', error.code);
        return;
      }
      if (next === fingerprint) return;
      fingerprint = next;
      revision++;
      for (const client of clients) client.write(`data: ${currentVersion()}\n\n`);
    }, 120);
    debounce.unref();
  });
  watcher.on('error', (error) => {
    console.warn('Live reload file watcher stopped:', error.code);
  });

  app.get('/__dev/reload', (_request, response) => {
    response.set({
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-store',
    });
    clients.add(response);
    response.once('close', () => clients.delete(response));
    response.write(`retry: 1000\ndata: ${currentVersion()}\n\n`);
  });

  app.get(['/', '/index.html'], (_request, response) => {
    const html = readFileSync(join(directory, 'index.html'), 'utf8');
    const client = `<script>(() => {
      const slot = '__draftForgeLiveReload';
      if (window[slot]) return;
      const version = ${JSON.stringify(currentVersion())};
      const events = new EventSource('/__dev/reload');
      window[slot] = events;
      events.onmessage = ({ data }) => {
        if (data === version) return;
        events.close();
        window.location.reload();
      };
    })();</script>`;

    response.type('html').set('Cache-Control', 'no-store').send(html.replace('</head>', `${client}\n</head>`));
  });

  return () => {
    watcher.close();
    clearTimeout(debounce);
    for (const client of clients) client.end();
  };
}
