// Fixture compartido: carga el Code.gs REAL en vm con hoja, MailApp, UrlFetchApp y Lock simulados. Solo datos ficticios.
import vm from 'node:vm';
import crypto from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const codeRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const CODE = readFileSync(path.join(process.env.CODE_ROOT || codeRoot, 'services/glv-forms/Code.gs'), 'utf8');
const OWNER = 'serviciosglvsas@gmail.com';

class Sheet {
  constructor() { this.rows = [Array(15).fill('h')]; }
  getLastRow() { return this.rows.length; }
  appendRow(r) { this.rows.push([...r]); }
  setFrozenRows() {}
  getDataRange() { return { getValues: () => this.rows.map((r) => [...r]) }; }
  getRange(row, col, n = 1, w = 1) {
    const s = this;
    return {
      getValues() { return s.rows.slice(row - 1, row - 1 + n).map((r) => Array.from({ length: w }, (_, i) => r[col - 1 + i] ?? '')); },
      getValue() { return s.rows[row - 1]?.[col - 1] ?? ''; },
      setValue(v) { while (s.rows.length < row) s.rows.push([]); s.rows[row - 1][col - 1] = v; },
    };
  }
}
export function backend({ failMail, props: extra = {}, fetchImpl } = {}) {
  const sheets = Object.fromEntries(['Clientes', 'Proveedores', 'Cotizaciones', 'Registro de envíos', 'Errores técnicos'].map((n) => [n, new Sheet()]));
  const props = new Map(Object.entries({ GLV_SHEET_ID: 'x', GLV_SIGNING_SECRET: 'test-secret', GLV_MODE: 'LIVE', ...extra }));
  const mails = [];
  const fetches = [];
  let locked = false;
  const ctx = {
    console, Date, JSON, Object, String, Number, Math, Error, Intl, parseInt, RegExp, Array,
    Session: { getEffectiveUser: () => ({ getEmail: () => OWNER }), getActiveUser: () => ({ getEmail: () => OWNER }) },
    ContentService: { MimeType: { JSON: 'application/json' }, createTextOutput: (v) => ({ v, setMimeType() { return this; } }) },
    HtmlService: { createHtmlOutput: (t) => ({ v: t }) },
    PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => props.get(k) ?? null, setProperty: (k, v) => props.set(k, String(v)) }) },
    SpreadsheetApp: { openById: () => ({ getSheetByName: (n) => sheets[n] }), flush() {} },
    LockService: { getScriptLock: () => ({ tryLock() { if (locked) return false; locked = true; return true; }, releaseLock() { locked = false; } }) },
    Utilities: {
      getUuid: () => crypto.randomUUID(), DigestAlgorithm: { SHA_256: 'sha256' },
      computeDigest: (a, s) => crypto.createHash(a).update(s).digest(),
      computeHmacSha256Signature: (s, k) => crypto.createHmac('sha256', k).update(s).digest(),
      base64EncodeWebSafe: (b) => Buffer.from(b).toString('base64url'),
      formatDate: (d, tz, f) => (f === 'yyyy' ? String(new Date().getUTCFullYear()) : d.toISOString()),
    },
    UrlFetchApp: { fetch(url, o) { fetches.push({ url, options: o }); return fetchImpl ? fetchImpl(url, o, fetches.length) : { getResponseCode: () => 500, getContentText: () => '{}' }; } },
    MailApp: { getRemainingDailyQuota: () => 100, sendEmail: (m) => { if (failMail && failMail(m)) throw new Error('mail'); mails.push(m); } },
  };
  vm.createContext(ctx); vm.runInContext(CODE, ctx);
  return {
    sheets, mails, props, ctx, fetches,
    challenge: (o, ch) => JSON.parse(ctx.challengeJSON_({ origin: o, channel: ch }).v),
    post: (raw) => JSON.parse(ctx.doPost({ postData: { contents: raw } }).v),
    /** Construye una solicitud firmada válida (origen de producción) para kind/fields. */
    request(kind, fields, retryId = crypto.randomUUID(), extra = {}) {
      const schemaSource = ctx.GLV_SCHEMA[kind].source, o = 'https://glvservicesexp.com', channel = crypto.randomBytes(16).toString('hex'), issued = Date.now() - 5000;
      return { kind, source: schemaSource, origin: o, channel, issued, signature: ctx.sign_(o + '|' + channel + '|' + issued), website: '', retryId, email: fields[ctx.GLV_SCHEMA[kind].email], fields, ...extra };
    },
    submit(p) { return ctx.submitForm(p); },
  };
}
export const FIELDS = {
  supplier: (n) => ({ p_empresa: `Proveedor Ficticio ${n} SA`, p_pais: 'Colombia', p_nit: `000${n}`, p_productos: 'x', p_rep: 'Ana', p_email: `prov${n}@example.invalid`, p_tel: '1', p_check1: 'true', p_check2: 'true' }),
  service: (n) => ({ svcType: 'flete', sv_empresa: `Servicio Ficticio ${n} SA`, sv_pais: 'Colombia', sv_email: `svc${n}@example.invalid`, sv_rep: 'Ana', sv_desc: 'x' }),
  other: (n) => ({ otroType: 'otro', ot_empresa: `Otro Ficticio ${n} SA`, ot_rep: 'Ana', ot_email: `otro${n}@example.invalid`, ot_tel: '1', ot_descripcion: 'x', ot_check: 'true' }),
};

