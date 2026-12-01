import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { readExplain } from './explain.ts';
import { readText } from './fs.ts';
import { listRuns, runFile } from './runs.ts';

export const DEFAULT_VIEW_PORT = 4319;

/** The explain file as text, checked. Read again on every request, so a new run shows after a reload. */
const explainText = (file: string): string => {
  const text = readText(file);
  if (text === undefined) throw new Error(`${file}: no such file`);
  readExplain(text);
  return text;
};

const viewerPage = (): Buffer => readFileSync(new URL('../viewer/index.html', import.meta.url));

/** One explain file, or the runs saved under `<root>/tmp/byakugan`. */
export type ViewSource = { file: string } | { root: string };

/**
 * Serves the viewer and the explain files on this machine only. The page runs no code from a
 * file: it writes every string as text, and the policy below lets it load nothing from elsewhere.
 * A saved run's file is served only when the run and the file name are in `listRuns`, so a request
 * cannot name a path.
 */
export const viewServer = (source: string | ViewSource): Server => {
  const from: ViewSource = typeof source === 'string' ? { file: source } : source;
  if ('file' in from) explainText(from.file);
  viewerPage();
  return createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://localhost');
    const path = url.pathname;
    const send = (status: number, type: string, body: string | Buffer) => {
      response.writeHead(status, {
        'content-type': type,
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
        'content-security-policy': "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'",
      });
      response.end(body);
    };
    if (request.method !== 'GET' && request.method !== 'HEAD') return send(405, 'text/plain; charset=utf-8', 'GET only\n');
    if (path === '/' || path === '/index.html') return send(200, 'text/html; charset=utf-8', viewerPage());
    if (path === '/runs.json') {
      if (!('root' in from)) return send(404, 'text/plain; charset=utf-8', 'not found\n');
      return send(200, 'application/json; charset=utf-8', JSON.stringify(listRuns(from.root, { verdicts: true })));
    }
    if (path === '/explain.json') {
      const file = 'file' in from ? from.file : runFile(from.root, url.searchParams.get('run') ?? '', url.searchParams.get('file') ?? '');
      if (file === undefined) return send(404, 'text/plain; charset=utf-8', 'no such run or file\n');
      try {
        return send(200, 'application/json; charset=utf-8', explainText(file));
      } catch (error) {
        return send(500, 'text/plain; charset=utf-8', `${(error as Error).message}\n`);
      }
    }
    send(404, 'text/plain; charset=utf-8', 'not found\n');
  });
};

/** Starts the server on 127.0.0.1 and calls `ready` with its address. Port 0 picks a free one. */
export const startView = (source: string | ViewSource, port: number, ready: (url: string) => void, failed: (error: Error) => void): Server => {
  const server = viewServer(source);
  server.once('error', failed);
  server.listen(port, '127.0.0.1', () => ready(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`));
  return server;
};

/** Opens `url` in the default browser. Failing to is fine: the address is printed. */
export const openBrowser = (url: string) => {
  const [command, args] = process.platform === 'darwin' ? ['open', [url]] : process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]] : ['xdg-open', [url]];
  try {
    spawn(command, args, { stdio: 'ignore', detached: true }).on('error', () => {}).unref();
  } catch {
    // No browser to open.
  }
};
