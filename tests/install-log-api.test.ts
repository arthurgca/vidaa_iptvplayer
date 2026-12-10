import { spawn, type ChildProcess } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';

let child: ChildProcess, directory: string, base: string;
const listen = async (server: Server) => { await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve)); return (server.address() as { port: number }).port; };
const post = (body: unknown) => fetch(`${base}/api/install-log`, { method: 'POST', headers: { 'content-type': 'application/json', 'user-agent': 'Mozilla/5.0 VIDAA test TV' }, body: JSON.stringify(body) });
beforeAll(async () => {
  directory = await mkdtemp(path.join(tmpdir(), 'vidaa-install-log-'));
  const reservation = createServer(); const port = await listen(reservation); await new Promise(resolve => reservation.close(resolve));
  base = `http://127.0.0.1:${port}`;
  child = spawn(process.execPath, ['--import', 'tsx', 'server/index.ts'], { env: { ...process.env, DATA_DIR: directory, PORT: String(port), NODE_ENV: 'test' }, windowsHide: true, stdio: 'ignore' });
  for (let i = 0; i < 80; i++) {
    try { if ((await fetch(`${base}/health`)).ok) return; } catch { /* starting */ }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error('server did not start');
}, 15_000);
afterAll(async () => { child?.kill(); await rm(directory, { recursive: true, force: true }); });

it('keeps TV install reports and shows them as plain text, newest first', async () => {
  expect(await (await fetch(`${base}/api/install-log`)).text()).toContain('No install reports yet');
  expect((await post({ kind: 'check', ok: true, lines: ['result: not installed'] })).status).toBe(204);
  expect((await post({ kind: 'install', ok: false, lines: ['  write: throws Error: denied', 'x'.repeat(2000)] })).status).toBe(204);
  const response = await fetch(`${base}/api/install-log`);
  expect(response.headers.get('content-type')).toMatch(/^text\/plain/);
  const text = await response.text();
  expect(text.indexOf('· install · failed')).toBeLessThan(text.indexOf('· check · ok'));
  expect(text).toContain('  write: throws Error: denied');
  expect(text).not.toContain('x'.repeat(401));
  const saved = JSON.parse(await readFile(path.join(directory, 'install-log.json'), 'utf8'));
  expect(saved[0]).toMatchObject({ kind: 'install', ok: false, userAgent: 'Mozilla/5.0 VIDAA test TV' });
});

it('records Content-Security-Policy violations reported by the TV', async () => {
  const response = await fetch(`${base}/api/csp-report`, { method: 'POST', headers: { 'content-type': 'application/csp-report' },
    body: JSON.stringify({ 'csp-report': { 'document-uri': 'http://192.168.1.10:8080/', 'blocked-uri': 'http://localhost:9010', 'effective-directive': 'connect-src' } }) });
  expect(response.status).toBe(204);
  const text = await (await fetch(`${base}/api/install-log`)).text();
  expect(text).toContain('· csp · failed');
  expect(text).toContain('blocked by Content-Security-Policy: http://localhost:9010');
  expect(text).toContain('directive: connect-src');
});

it('rejects bodies that are not reports', async () => {
  expect((await post({ kind: 'other', lines: [] })).status).toBe(400);
  expect((await post({ kind: 'check', lines: 'nope' })).status).toBe(400);
});
