// Cloudflare R2 storage adapter
// Supports two auth modes (auto-detected from env vars):
//   1. "token"  — Cloudflare Account API Token (preferred)
//                 Requires: CLOUDFLARE_ACCOUNT_ID + R2_API_TOKEN
//   2. "s3"     — Classic S3-compatible credentials (fallback)
//                 Requires: R2_ACCESS_KEY_ID + R2_SECRET_ACCESS_KEY + R2_ENDPOINT (or CLOUDFLARE_ACCOUNT_ID)

const CLOUDFLARE_ACCOUNT_ID = process.env.CLOUDFLARE_ACCOUNT_ID || null;
const R2_BUCKET_NAME        = process.env.R2_BUCKET_NAME        || "glv-connect-media";
const R2_API_TOKEN          = process.env.R2_API_TOKEN          || null; // Cloudflare API Token (preferred)
const R2_ENDPOINT           = process.env.R2_ENDPOINT           || null; // S3-compatible endpoint URL
const R2_ACCESS_KEY_ID      = process.env.R2_ACCESS_KEY_ID      || null; // S3 fallback
const R2_SECRET_ACCESS_KEY  = process.env.R2_SECRET_ACCESS_KEY  || null; // S3 fallback
const R2_PUBLIC_DOMAIN      = process.env.R2_PUBLIC_DOMAIN      || null; // Custom CDN / public bucket domain

// ─── Auth mode detection ──────────────────────────────────────────────────────

function authMode() {
  if (R2_API_TOKEN && CLOUDFLARE_ACCOUNT_ID) return "token";
  if (R2_ACCESS_KEY_ID && R2_SECRET_ACCESS_KEY) return "s3";
  return null;
}

function isConfigured() {
  return authMode() !== null;
}

// ─── URL helpers ──────────────────────────────────────────────────────────────

function buildPublicUrl(key) {
  if (R2_PUBLIC_DOMAIN) return `https://${R2_PUBLIC_DOMAIN}/${key}`;
  if (R2_ENDPOINT) {
    const base = R2_ENDPOINT.replace(/\/$/, "");
    // If endpoint already contains the bucket, don't add it again
    return base.includes(R2_BUCKET_NAME)
      ? `${base}/${key}`
      : `${base}/${R2_BUCKET_NAME}/${key}`;
  }
  return `https://${R2_BUCKET_NAME}.${CLOUDFLARE_ACCOUNT_ID}.r2.cloudflarestorage.com/${key}`;
}

// GOS-46 · Los hostnames que ESTE sistema puede producir, derivados de la misma
// configuración con la que `buildPublicUrl` los arma.
//
// EL DEFECTO QUE ESTO CIERRA
//
// `GET /media/proxy` tenía su propia lista, escrita a mano, y aceptaba
// CUALQUIER host que terminara en `.r2.dev` o `.r2.cloudflarestorage.com`:
//
//   const isR2Host = target.hostname.endsWith(".r2.dev") || ...
//
// Esos sufijos no son de GLV: son de Cloudflare, y cualquiera abre un bucket
// ahí en cinco minutos. Así que el proxy traía el archivo de un atacante y lo
// servía desde el origen de la aplicación, con el Content-Type que el atacante
// quisiera. No hacía falta subir nada a GLV.
//
// Se deriva de `buildPublicUrl` a propósito, en vez de poner otra lista: este
// sistema ya se quemó hoy con siete copias de una condición y el arreglo
// llegando a una. Si mañana cambia cómo se arman las URLs, el permiso del
// proxy cambia con ellas y no se queda atrás.
function hostsPublicos() {
  const hosts = new Set();
  // Se le pide una URL de ejemplo al mismo constructor y se le saca el host.
  try { hosts.add(new URL(buildPublicUrl("x")).hostname); } catch {}
  // Y las variantes que la configuración declara por separado.
  if (R2_PUBLIC_DOMAIN) {
    try { hosts.add(new URL(`https://${R2_PUBLIC_DOMAIN}`).hostname); } catch {}
  }
  if (process.env.R2_PUBLIC_URL) {
    try { hosts.add(new URL(process.env.R2_PUBLIC_URL).hostname); } catch {}
  }
  return hosts;
}

// Cloudflare REST API endpoint for an R2 object
function cfObjectUrl(key) {
  // key may contain slashes — encode only path segments, not slashes
  const encodedKey = key.split("/").map(encodeURIComponent).join("/");
  return `https://api.cloudflare.com/client/v4/accounts/${CLOUDFLARE_ACCOUNT_ID}/r2/buckets/${R2_BUCKET_NAME}/objects/${encodedKey}`;
}

// ─── Lazy S3 client (only initialised when S3 mode is used) ──────────────────

let _s3Client = null;
function getS3Client() {
  if (_s3Client) return _s3Client;
  const { S3Client } = require("@aws-sdk/client-s3");
  const endpoint = R2_ENDPOINT || `https://${CLOUDFLARE_ACCOUNT_ID}.r2.cloudflarestorage.com`;
  _s3Client = new S3Client({
    region: "auto",
    endpoint,
    credentials: { accessKeyId: R2_ACCESS_KEY_ID, secretAccessKey: R2_SECRET_ACCESS_KEY },
  });
  return _s3Client;
}

// ─── Core operations ──────────────────────────────────────────────────────────

async function uploadObject(key, buffer, contentType) {
  const mode = authMode();
  if (!mode) throw new Error("R2 not configured — set R2_API_TOKEN + CLOUDFLARE_ACCOUNT_ID in Railway environment variables");

  if (mode === "token") {
    const res = await fetch(cfObjectUrl(key), {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${R2_API_TOKEN}`,
        "Content-Type": contentType,
      },
      body: buffer,
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new Error(`R2 upload failed [${res.status}]: ${text}`);
    }
    return buildPublicUrl(key);
  }

  // S3 fallback
  const { PutObjectCommand } = require("@aws-sdk/client-s3");
  await getS3Client().send(new PutObjectCommand({
    Bucket: R2_BUCKET_NAME,
    Key: key,
    Body: buffer,
    ContentType: contentType,
  }));
  return buildPublicUrl(key);
}

// ─── GOS-144 · TRAER UN OBJETO, PARA PODER ENSAYAR UNA RESTAURACIÓN ─────────
//
// Faltaba. Se podía SUBIR un respaldo, listarlo, borrarlo y pedir una URL
// firmada para que una persona lo bajara a mano, pero el sistema no podía
// traerlo. Sin eso no hay forma de comprobar que un respaldo RESTAURA, que es
// la única pregunta que importa de un respaldo.
async function getObject(key) {
  const mode = authMode();
  if (!mode) throw new Error("R2 no está configurado");
  const { GetObjectCommand } = require("@aws-sdk/client-s3");
  const r = await getS3Client().send(new GetObjectCommand({
    Bucket: R2_BUCKET_NAME, Key: key }));
  // El cuerpo llega como flujo. Se junta en memoria a propósito: un respaldo de
  // esta base comprimido son unos megas, y escribirlo a disco para volver a
  // leerlo no agrega nada.
  const trozos = [];
  for await (const t of r.Body) trozos.push(t);
  return Buffer.concat(trozos);
}

async function deleteObject(key) {
  const mode = authMode();
  if (!mode) return;

  if (mode === "token") {
    const res = await fetch(cfObjectUrl(key), {
      method: "DELETE",
      headers: { Authorization: `Bearer ${R2_API_TOKEN}` },
    });
    // 404 = already gone — not an error
    if (!res.ok && res.status !== 404) {
      console.warn(`R2 delete warning [${res.status}] for key: ${key}`);
    }
    return;
  }

  const { DeleteObjectCommand } = require("@aws-sdk/client-s3");
  await getS3Client().send(new DeleteObjectCommand({ Bucket: R2_BUCKET_NAME, Key: key }));
}

async function getSignedDownloadUrl(key, expiresIn = 3600) {
  const mode = authMode();

  if (mode === "s3") {
    // S3 presigned URL support
    const { GetObjectCommand } = require("@aws-sdk/client-s3");
    const { getSignedUrl } = require("@aws-sdk/s3-request-presigner");
    return getSignedUrl(getS3Client(), new GetObjectCommand({ Bucket: R2_BUCKET_NAME, Key: key }), { expiresIn });
  }

  // Token mode or unconfigured — return public URL
  // (requires the bucket to have public access or a custom domain configured in R2)
  return buildPublicUrl(key);
}

// ping() — live connectivity test, called by /media/r2-ping endpoint
async function ping() {
  const mode = authMode();
  if (!mode) return { ok: false, mode: null, error: "not configured" };

  if (mode === "token") {
    // List objects in the bucket with limit=1 to validate token + bucket access
    const url = `https://api.cloudflare.com/client/v4/accounts/${CLOUDFLARE_ACCOUNT_ID}/r2/buckets/${R2_BUCKET_NAME}/objects?limit=1`;
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${R2_API_TOKEN}` },
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      return { ok: false, mode, status: res.status, error: body?.errors?.[0]?.message || "R2 API error" };
    }
    return {
      ok: true,
      mode,
      bucket: R2_BUCKET_NAME,
      account: CLOUDFLARE_ACCOUNT_ID,
      status: res.status,
    };
  }

  // S3 mode — HeadBucket
  const { HeadBucketCommand } = require("@aws-sdk/client-s3");
  await getS3Client().send(new HeadBucketCommand({ Bucket: R2_BUCKET_NAME }));
  return { ok: true, mode, bucket: R2_BUCKET_NAME };
}

// Rewrite old S3 private URLs to the public domain (fixes existing DB records)
function rewriteToPublicUrl(url) {
  if (!url || !R2_PUBLIC_DOMAIN) return url;
  try {
    const u = new URL(url);
    if (!u.hostname.includes("r2.cloudflarestorage.com")) return url;
    let key = u.pathname.replace(/^\//, "");
    if (key.startsWith(R2_BUCKET_NAME + "/")) key = key.slice(R2_BUCKET_NAME.length + 1);
    return `https://${R2_PUBLIC_DOMAIN}/${key}`;
  } catch {
    return url;
  }
}

// listObjects() — full recursive listing of all objects under a prefix.
// Returns array of { key, size, uploaded } including ALL nested depths.
//
// Token mode: flat listing WITHOUT delimiter so the CF Management API returns
// every object at every depth in a single paginated stream.  Using delimiter="/"
// causes sub-prefix queries (e.g. prefix=branding/&delimiter=/) to return empty
// results for paths that have no objects at that exact depth — confirmed issue.
// Defensive fallback: if the API still returns delimitedPrefixes (some CF versions
// group results even without delimiter) we recurse into those as well.
//
// S3 mode uses ListObjectsV2 without a Delimiter — the S3 spec guarantees
// a flat recursive listing when no Delimiter is present.
async function listObjects(prefix = "", maxTotal = 20000) {
  const mode = authMode();
  if (!mode) throw new Error("R2 not configured");

  const all = [];

  if (mode === "token") {
    async function fetchFlat(pfx) {
      let cursor = null;
      do {
        // No delimiter — CF Management API returns all nested objects in a flat stream.
        // Using limit=100 (not 1000) — CF Management API may silently cap or alter
        // behaviour at large limit values; paginate instead.
        const params = new URLSearchParams({ limit: "100" });
        if (pfx) params.set("prefix", pfx);
        if (cursor) params.set("cursor", cursor);
        const url = `https://api.cloudflare.com/client/v4/accounts/${CLOUDFLARE_ACCOUNT_ID}/r2/buckets/${R2_BUCKET_NAME}/objects?${params}`;
        const res = await fetch(url, { headers: { Authorization: `Bearer ${R2_API_TOKEN}` } });
        if (!res.ok) {
          const body = await res.json().catch(() => ({}));
          throw new Error(`R2 list failed [${res.status}]: ${body?.errors?.[0]?.message || res.statusText}`);
        }
        const body = await res.json();
        // CF Management API returns body.result as a PLAIN ARRAY (not {objects:[...]}).
        // Pagination state lives in body.result_info, NOT inside result.
        // Confirmed by r2-traverse-test diagnostic:
        //   result_keys = ["0","1",...,"19"]  → result IS the array
        //   body.result_info = { cursor, is_truncated, per_page: 20 }
        const result = body.result || body;
        const objects = Array.isArray(result)
          ? result
          : (result?.objects || []);
        // Fallback: if API grouped by prefix (delimiter mode), recurse into those too
        const subPrefixes = result?.delimitedPrefixes || result?.commonPrefixes
          || body?.result_info?.delimited || [];

        console.log(`[r2-list] pfx="${pfx||"(root)"}" objects=${objects.length} prefixes=${subPrefixes.length} is_truncated=${body?.result_info?.is_truncated} cursor=${!!(body?.result_info?.cursor)} total=${all.length}`);

        for (const o of objects) {
          // CF Management API field is "key"; S3-compat may use "Key"
          const key = o.key ?? o.Key ?? o.name ?? o.object_name ?? null;
          if (!key) {
            console.warn(`[r2-list] object missing key — fields: ${JSON.stringify(Object.keys(o))}`);
            continue;
          }
          // Timestamp field is "last_modified" in CF Management API
          const uploaded = o.uploaded ?? o.last_modified ?? o.LastModified ?? null;
          all.push({ key, size: o.size ?? o.Size ?? 0, uploaded });
          if (all.length >= maxTotal) return;
        }

        for (const sub of subPrefixes) {
          if (all.length >= maxTotal) return;
          await fetchFlat(sub);
        }

        if (all.length >= maxTotal) return;

        // Pagination state is in body.result_info (result itself is a plain array).
        // Confirmed: body.result_info.is_truncated and body.result_info.cursor.
        const isTruncated = body?.result_info?.is_truncated
          ?? result?.is_truncated ?? result?.truncated ?? false;
        const nextCursor = body?.result_info?.cursor ?? result?.cursor ?? null;
        cursor = isTruncated ? nextCursor : null;
        if (isTruncated && !nextCursor) {
          console.warn("[r2-list] is_truncated=true but no cursor — stopping to avoid infinite loop");
          break;
        }
      } while (cursor && all.length < maxTotal);
    }

    await fetchFlat(prefix);
    return all;
  }

  // S3 mode — no Delimiter = flat recursive listing per S3 spec
  const { ListObjectsV2Command } = require("@aws-sdk/client-s3");
  let ContinuationToken;
  do {
    const cmd = new ListObjectsV2Command({
      Bucket: R2_BUCKET_NAME,
      Prefix: prefix || undefined,
      MaxKeys: 1000,
      ContinuationToken,
    });
    const resp = await getS3Client().send(cmd);
    (resp.Contents || []).forEach(o => all.push({ key: o.Key, size: o.Size, uploaded: o.LastModified?.toISOString() }));
    ContinuationToken = resp.IsTruncated ? resp.NextContinuationToken : undefined;
  } while (ContinuationToken && all.length < maxTotal);
  return all;
}

module.exports = { uploadObject, getObject, deleteObject, getSignedDownloadUrl, isConfigured, authMode, ping, rewriteToPublicUrl, listObjects, buildPublicUrl, hostsPublicos, R2_BUCKET_NAME };
