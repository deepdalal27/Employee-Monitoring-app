import { ZodError } from 'zod';
import { isDateStr } from './time.js';

export class HttpError extends Error {
  constructor(status, message, details) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

/** Wrap an async/sync handler so thrown errors reach the error middleware. */
export const h = (fn) => (req, res, next) => {
  try {
    const r = fn(req, res, next);
    if (r && typeof r.catch === 'function') r.catch(next);
  } catch (e) {
    next(e);
  }
};

export function errorHandler(log) {
  // eslint-disable-next-line no-unused-vars
  return (err, req, res, _next) => {
    if (err instanceof ZodError) {
      const first = err.issues[0];
      return res.status(400).json({
        error: first ? `${first.path.join('.') || 'input'}: ${first.message}` : 'Invalid input',
        details: err.issues,
      });
    }
    if (err?.type === 'entity.too.large') return res.status(413).json({ error: 'Upload too large' });
    if (err?.code === 'LIMIT_FILE_SIZE') return res.status(413).json({ error: 'File too large' });
    if (err?.code === 'SQLITE_CONSTRAINT_UNIQUE') {
      return res.status(409).json({ error: 'That already exists' });
    }
    const status = err.status || 500;
    if (status >= 500) log.error({ err: err.stack || String(err), path: req.path }, 'request failed');
    res.status(status).json({ error: status >= 500 ? 'Something went wrong on the server' : err.message, details: err.details });
  };
}

export function dateParam(value, name, fallback) {
  const v = value ?? fallback;
  if (!isDateStr(v)) throw new HttpError(400, `${name} must be a date (YYYY-MM-DD)`);
  return v;
}

export function intParam(value, name, { min, max, optional } = {}) {
  if ((value === undefined || value === '' || value === null) && optional) return undefined;
  const n = Number(value);
  if (!Number.isInteger(n) || (min !== undefined && n < min) || (max !== undefined && n > max)) {
    throw new HttpError(400, `${name} must be a whole number`);
  }
  return n;
}

export function toCsv(rows, columns) {
  const esc = (v) => {
    if (v === null || v === undefined) return '';
    let s = String(v);
    // Neutralise spreadsheet formula injection.
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
    return /[",\n\r]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
  };
  const head = columns.map((c) => esc(c.label)).join(',');
  const body = rows.map((r) => columns.map((c) => esc(typeof c.value === 'function' ? c.value(r) : r[c.key])).join(','));
  return '﻿' + [head, ...body].join('\r\n') + '\r\n';
}

export function sendCsv(res, filename, rows, columns) {
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${filename.replace(/[^\w.-]/g, '_')}"`);
  res.send(toCsv(rows, columns));
}

export function fmtHours(seconds) {
  return (Math.round((seconds / 3600) * 100) / 100).toFixed(2);
}
