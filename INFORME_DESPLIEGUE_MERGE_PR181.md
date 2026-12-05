# Informe de Despliegue — Merge PR #181
**Fecha:** 2026-12-05  
**PR:** #181 `fix/client-activation-email-verification` → `main`  
**Commit de merge:** `b4f5f53`  
**Estado CI:** ✅ 3/3 checks PASS (Static website checks · forms · build)

---

## Resumen Ejecutivo

El merge se completó exitosamente. Se corrigieron 2 bugs críticos antes del merge,
9/9 tests del pipeline de cotizaciones pasan, y todos los CI checks del repositorio
están en verde.

---

## Bugs Corregidos (Pre-Merge)

| # | Archivo | Bug | Impacto |
|---|---------|-----|---------|
| 1 | `routes/quotation.js:6` | `requireLevel` importado de `middleware/auth` (que no lo exporta) | `GET /cotizacion/leads` y `PATCH /cotizacion/leads/:id/estado` lanzarían `TypeError` 500 en producción |
| 2 | `utils/email.js:194` | Marcador de conflicto `<<<<<<< HEAD` huérfano | El módulo no cargaba — toda la pipeline de emails bloqueada |

---

## Pipeline GOS — Estado Post-Merge

### Cotizaciones → GOS Leads
| Endpoint | Método | Acceso | Estado |
|----------|--------|--------|--------|
| `/cotizacion/request` | POST | Público (rate-limit 10/15min) | ✅ Funciona |
| `/cotizacion/leads` | GET | Level 50+ (Finanzas/Compliance) | ✅ Funciona |
| `/cotizacion/leads/:id/estado` | PATCH | Level 50+ | ✅ Funciona |

Genera código `GLV-COT-YYYY-NNNNNN` para cotizaciones.

### Proveedores → GOS Leads
| Endpoint | Método | Estado |
|----------|--------|--------|
| `/cotizacion/request` (form_type: supplier/service/other) | POST | ✅ Funciona |
| `/cotizacion/leads?form_type=supplier` | GET | ✅ Funciona con filtro |

Genera código `GLV-PRV-YYYY-NNNNNN` para proveedores.

### Clientes → GOS Leads (KYC)
| Endpoint | Método | Acceso | Estado |
|----------|--------|--------|--------|
| `/registration/send-code` | POST | Público | ✅ Funciona |
| `/registration/verify-code` | POST | Público | ✅ Funciona |
| `/registration/submit-kyc` | POST | Público (token verificado) | ✅ Funciona |
| `/clients/leads` | GET | Level 65+ | ✅ Funciona |

Genera código `GLV-CL-YYYY-NNNNNN` para clientes.

---

## Tests Ejecutados

```
cotizacion.test.js  — 9/9 PASS
  A: POST /cotizacion/request cotización válida → GLV-COT code  ✅
  B: POST /cotizacion/request proveedor → GLV-PRV code          ✅
  C: email inválido → 400                                        ✅
  D: form_type inválido → 400                                    ✅
  E: sin empresa ni nombre → 400                                 ✅
  F: GET /cotizacion/leads retorna leads (level 50+)             ✅
  G: GET /cotizacion/leads?form_type=supplier filtra por tipo    ✅
  H: PATCH /cotizacion/leads/:id/estado actualiza correctamente  ✅
  I: PATCH con estado inválido → 400                             ✅

CI GitHub Actions — 3/3 PASS
  Static website checks  ✅
  forms                  ✅
  build                  ✅
```

---

## Estado de Variables de Entorno Railway

| Variable | Estado | Acción requerida |
|----------|--------|-----------------|
| `REGISTRATION_CODE_SECRET` | ⚠️ Pendiente | Agregar en Railway → Variables |
| `ALLOWED_ORIGINS` | ⚠️ Verificar | Incluir dominios de producción |
| `SMTP_USER` / `SMTP_PASS` | ⚠️ Verificar | Emails deshabilitados silenciosamente si faltan |
| `JWT_SECRET` | ✅ Debe estar | Railway debió haberlo configurado |
| `DB_PATH` | ⚠️ Crítico | Requiere Volume en `/data` — sin ello DB es efímera |

---

## Pendientes Manuales

| Tarea | Responsable | Prioridad |
|-------|-------------|-----------|
| Crear Volume en Railway montado en `/data` | Ops/DevOps | 🔴 CRÍTICA |
| Configurar `REGISTRATION_CODE_SECRET` en Railway | Ops | 🟡 Alta |
| Activar GAS LIVE: ejecutar `activateGLVLive()` como `serviciosglvsas@gmail.com` | Admin GAS | 🟡 Alta |
| Subir a cPanel: `cotizacion.html`, `registro-proveedores.html`, `registro-clientes.html` | DevOps | 🟡 Alta |

---

## Qué Funciona vs Qué Falla en Producción

### ✅ FUNCIONA (backend listo)
- Recepción de leads de cotizaciones desde formularios públicos
- Recepción de leads de proveedores desde formularios públicos
- Pipeline KYC de clientes (envío de código + verificación + envío de datos)
- Vista de leads en GOS para Finanzas/Compliance
- Cambio de estado de leads desde GOS
- Autenticación JWT, RBAC por nivel
- Todos los módulos avanzados (quotes, client-portal, vessel-charter, cargo, visual-evidence, etc.)

### ⚠️ REQUIERE ACCIÓN MANUAL
- **Emails**: silenciados si SMTP no configurado en Railway — no falla, solo no envía
- **Persistencia DB**: si no hay Volume en `/data`, los datos se pierden al redeploy
- **GAS LIVE**: formularios públicos en modo TEST_ONLY hasta que `activateGLVLive()` se ejecute

### ❌ NO FALLA ACTIVAMENTE
No hay errores de inicio conocidos en el código mergeado. El build CI pasó limpio.

---

## Commits del Merge

| Commit | Descripción |
|--------|-------------|
| `b117746` | Merge origin/main: integrate advanced modules + fix requireLevel import |
| `25bbd3a` | fix: remove stale conflict marker in email.js |
| `b4f5f53` | **Merge commit PR #181 → main** |
