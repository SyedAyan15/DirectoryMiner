import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { config, paths } from '../config.js';

/**
 * Raw HTML/JSON is written to disk keyed by URL. Selectors on both sites change
 * without notice; keeping the payload means a parser fix can be re-run against
 * everything already fetched instead of re-crawling and burning goodwill.
 */
const key = (url: string) => crypto.createHash('sha1').update(url).digest('hex');

function fileFor(source: string, url: string, ext: string) {
  const dir = path.join(paths.cache, source);
  fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, `${key(url)}.${ext}`);
}

export function saveRaw(source: string, url: string, body: string, ext = 'html') {
  if (!config.cacheRawHtml) return;
  const file = fileFor(source, url, ext);
  fs.writeFileSync(file, body, 'utf8');
  fs.writeFileSync(file + '.url', url, 'utf8');
}

export function loadRaw(source: string, url: string, ext = 'html'): string | null {
  const file = fileFor(source, url, ext);
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
}

/** Every cached document for a source, as [url, body] pairs. */
export function listCached(source: string, ext = 'html'): Array<{ url: string; body: string }> {
  const dir = path.join(paths.cache, source);
  if (!fs.existsSync(dir)) return [];
  const out: Array<{ url: string; body: string }> = [];
  for (const name of fs.readdirSync(dir)) {
    if (!name.endsWith('.' + ext)) continue;
    const full = path.join(dir, name);
    const urlFile = full + '.url';
    out.push({
      url: fs.existsSync(urlFile) ? fs.readFileSync(urlFile, 'utf8') : name,
      body: fs.readFileSync(full, 'utf8'),
    });
  }
  return out;
}
