import { createGzip, type Gzip } from 'node:zlib';
import type { RequestHandler, Response } from 'express';

const COMPRESSIBLE = /^(?:text\/|application\/(?:json|javascript|xml|manifest\+json)|image\/svg\+xml)/i;
const MIN_BYTES = 1024;

/**
 * Small gzip encoder over node:zlib for JSON, HTML, JS and CSS. The decision is taken at the
 * first body byte, once the route has set its headers. Media under /api/play is never touched:
 * video must keep its exact bytes, lengths and ranges.
 */
export const gzipResponses = (): RequestHandler => (req, res, next) => {
  if (req.method === 'HEAD' || req.path.startsWith('/api/play/') || !/\bgzip\b/i.test(req.get('accept-encoding') || '')) { next(); return; }
  res.vary('Accept-Encoding');
  const write = res.write.bind(res) as (...args: unknown[]) => boolean;
  const end = res.end.bind(res) as (...args: unknown[]) => Response;
  let encoder: Gzip | null | undefined;
  const begin = () => {
    if (encoder !== undefined) return encoder;
    const declared = res.getHeader('content-length');
    if (res.statusCode === 204 || res.statusCode === 206 || res.statusCode === 304 || res.headersSent || res.getHeader('content-encoding')
      || !COMPRESSIBLE.test(String(res.getHeader('content-type') || '')) || (declared !== undefined && Number(declared) < MIN_BYTES)) return encoder = null;
    res.removeHeader('content-length'); res.setHeader('content-encoding', 'gzip');
    encoder = createGzip();
    encoder.on('data', chunk => write(chunk));
    encoder.on('end', () => end());
    encoder.on('drain', () => res.emit('drain'));
    encoder.on('error', error => res.destroy(error));
    return encoder;
  };
  res.write = ((chunk: unknown, ...args: unknown[]) => {
    const target = begin();
    return target ? target.write(chunk as Buffer, ...(args as [])) : write(chunk, ...args);
  }) as Response['write'];
  res.end = ((chunk?: unknown, ...args: unknown[]) => {
    const target = begin();
    if (!target) return end(chunk, ...args);
    if (typeof chunk === 'function') target.end(chunk as () => void);
    else if (chunk != null) target.end(chunk as Buffer, ...(args as []));
    else target.end();
    return res;
  }) as Response['end'];
  next();
};
