import { readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { dataDir } from './config.js';

/**
 * Reports from the TV's launcher install attempts. A TV cannot copy text off its screen, so the app posts what
 * happened here; `GET /api/install-log` shows it as plain text from any browser on the network.
 */
export interface InstallLogReport { at: string; kind: 'check' | 'install' | 'csp'; ok: boolean; userAgent: string; lines: string[] }
const MAX_REPORTS = 20, MAX_LINES = 150, MAX_LINE = 400;
const logPath = () => path.join(dataDir, 'install-log.json');
let reports: InstallLogReport[] | undefined;
let writes = Promise.resolve();

async function load() {
  if (reports) return reports;
  try { const saved = JSON.parse(await readFile(logPath(), 'utf8')); reports = Array.isArray(saved) ? saved : []; } catch { reports = []; }
  return reports;
}

/** Validates an untrusted body; undefined when it is not a report. */
export function parseReport(body: unknown, userAgent: string): InstallLogReport | undefined {
  const value = body as Partial<InstallLogReport> | undefined;
  if (!value || (value.kind !== 'check' && value.kind !== 'install') || !Array.isArray(value.lines)) return undefined;
  const lines = value.lines.slice(0, MAX_LINES).map(line => String(line).slice(0, MAX_LINE));
  return { at: new Date().toISOString(), kind: value.kind, ok: value.ok === true, userAgent: userAgent.slice(0, MAX_LINE), lines };
}

/** A Content-Security-Policy violation report (`report-uri` format) as an install-log entry. */
export function cspViolation(body: unknown, userAgent: string): InstallLogReport | undefined {
  const report = (body as { 'csp-report'?: Record<string, unknown> } | undefined)?.['csp-report'];
  if (!report || typeof report !== 'object') return undefined;
  const field = (name: string) => String(report[name] ?? '').slice(0, MAX_LINE);
  return { at: new Date().toISOString(), kind: 'csp', ok: false, userAgent: userAgent.slice(0, MAX_LINE), lines: [
    `blocked by Content-Security-Policy: ${field('blocked-uri') || '(inline)'}`,
    `directive: ${field('effective-directive') || field('violated-directive')}`,
    `page: ${field('document-uri')}`,
    ...(report['source-file'] ? [`source: ${field('source-file')}:${field('line-number')}`] : [])
  ] };
}

export async function addReport(report: InstallLogReport) {
  const list = await load();
  list.unshift(report); list.splice(MAX_REPORTS);
  console.log(`[install-log] ${report.kind} ${report.ok ? 'ok' : 'failed'} from ${report.userAgent}\n${report.lines.map(line => `  ${line}`).join('\n')}`);
  const snapshot = JSON.stringify(list);
  writes = writes.catch(() => undefined).then(async () => {
    const temporary = `${logPath()}.tmp`;
    await writeFile(temporary, snapshot, 'utf8'); await rename(temporary, logPath());
  });
  await writes;
}

export async function reportText() {
  const list = await load();
  if (!list.length) return 'No install reports yet. Open the app in the TV browser, or use Settings → General → TV app.\n';
  return list.map(report => `=== ${report.at} · ${report.kind} · ${report.ok ? 'ok' : 'failed'}\n${report.lines.join('\n')}\n`).join('\n');
}
