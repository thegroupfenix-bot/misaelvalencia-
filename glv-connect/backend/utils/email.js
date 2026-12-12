const nodemailer = require("nodemailer");

function createTransport() {
  return nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port: parseInt(process.env.SMTP_PORT || "587", 10),
    secure: false,
    auth: {
      user: process.env.SMTP_USER,
      pass: process.env.SMTP_PASS,
    },
  });
}

// ─── GOS-147 · EL CORREO QUE NO SALE TIENE QUE DEJAR RASTRO ─────────────────
//
// LO QUE MEDÍ ANTES DE TOCAR NADA, Y NO ES UN DEFECTO
//
// De los seis envíos de este archivo, TRES lanzan error cuando no hay SMTP y
// TRES devuelven en silencio. Parecía una inconsistencia; no lo es:
//
//   LANZAN los tres donde el correo ES el mecanismo —el código de
//   verificación, el restablecimiento de contraseña y el aviso de asignación
//   de un lead—: sin ese correo la persona no puede registrarse, no puede
//   recuperar su cuenta, o el agente nunca sabe que le asignaron algo. Y
//   `routes/registration.js` lo trata bien: invalida el código y responde 503
//   con «intente nuevamente», que es lo correcto.
//
//   DEVUELVEN los tres que son una COPIA de cortesía —«se generó un
//   documento», «bienvenido», «recibimos su solicitud»—: la operación del
//   negocio ya ocurrió, y tumbarla porque no salió un correo informativo sería
//   peor. Sus llamadores usan `.catch(() => {})` a propósito.
//
// Así que el reparto está bien y NO lo cambio. Lo que sí falta es lo otro.
//
// EL HUECO DE VERDAD: NADIE PUEDE VER QUE NO SALIERON
//
// Los tres silenciosos solo dejan un `console.warn`, y la consola de un
// servidor desplegado nadie la mira. El dueño no tendría forma de saber que sus
// clientes no están recibiendo confirmaciones: cada envío omitido es invisible.
//
// Es el mismo hueco que GOS-146 cerró en el respaldo, con el mismo remedio: la
// bitácora, que es durable, está acotada por empresa y se puede exportar.
//
// NO CAMBIA NINGUNA CONDUCTA DEL NEGOCIO. Un envío omitido sigue siendo
// omitido y la operación sigue adelante; lo único nuevo es que queda escrito.
function anotarNoEnviado(tipo, detalle = {}) {
  try {
    // Se requiere ACÁ DENTRO: `routes/_helpers` requiere la base, y este
    // archivo lo cargan módulos que corren durante el arranque. Es la trampa
    // de orden que este repositorio documenta cuatro veces y que ya me rompió
    // un arranque hoy.
    const { bitacora } = require("../routes/_helpers");
    bitacora(null, { action: "CORREO_NO_ENVIADO", entity: "email",
      details: { tipo, motivo: "SMTP_NO_CONFIGURADO", ...detalle } });
  } catch { /* la bitácora nunca detiene una operación */ }
}

const fmt = (n) =>
  n != null
    ? new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 }).format(n)
    : "—";

async function sendDocumentEmail(doc, agent) {
  if (!process.env.SMTP_USER || !process.env.SMTP_PASS) {
    // Acá no había ni un `console.warn`: era el más silencioso de los seis.
    console.warn("[email] SMTP not configured — document email not sent:", doc?.id);
    anotarNoEnviado("DOCUMENTO_GENERADO", { documento: doc?.id ?? null,
                                            tipo_documento: doc?.type ?? null });
    return;
  }

  const transporter = createTransport();

  const subject = `[GLV-Connect] Nuevo ${doc.type} generado — ${doc.id}`;

  const html = `
    <div style="font-family:Arial,sans-serif;max-width:600px;margin:0 auto">
      <div style="background:#1B2A4A;padding:20px;border-radius:8px 8px 0 0">
        <h2 style="color:#fff;margin:0;font-size:18px">GLV-Connect — Nuevo documento generado</h2>
      </div>
      <div style="background:#f9fafb;padding:24px;border:1px solid #e5e7eb;border-top:none;border-radius:0 0 8px 8px">
        <table style="width:100%;border-collapse:collapse;font-size:14px">
          <tr><td style="padding:8px 0;color:#6b7280;width:180px">Número de documento</td><td style="padding:8px 0;font-weight:600;color:#1B2A4A">${doc.id}</td></tr>
          <tr><td style="padding:8px 0;color:#6b7280">Tipo</td><td style="padding:8px 0">${doc.type}</td></tr>
          <tr><td style="padding:8px 0;color:#6b7280">Cliente</td><td style="padding:8px 0">${doc.client}</td></tr>
          <tr><td style="padding:8px 0;color:#6b7280">Producto</td><td style="padding:8px 0">${doc.product}</td></tr>
          <tr><td style="padding:8px 0;color:#6b7280">Destino</td><td style="padding:8px 0">${doc.destination}</td></tr>
          <tr><td style="padding:8px 0;color:#6b7280">Exportador</td><td style="padding:8px 0">${doc.exporter}</td></tr>
          ${doc.gaccNote ? `<tr><td style="padding:8px 0;color:#6b7280">GACC China</td><td style="padding:8px 0;color:#d97706;font-weight:600">${doc.gaccNote}</td></tr>` : ""}
          <tr><td style="padding:8px 0;color:#6b7280">Valor referencial</td><td style="padding:8px 0;font-weight:600;color:#059669">${fmt(doc.totalValue)}</td></tr>
          <tr><td style="padding:8px 0;color:#6b7280">Agente</td><td style="padding:8px 0">${agent.name} (${agent.username})</td></tr>
          <tr><td style="padding:8px 0;color:#6b7280">Fecha</td><td style="padding:8px 0">${doc.date}</td></tr>
        </table>
        <p style="font-size:12px;color:#9ca3af;margin-top:20px">
          Este mensaje fue generado automáticamente por GLV-Connect. No responder a este correo.
        </p>
      </div>
    </div>
  `;

  await transporter.sendMail({
    from: process.env.MAIL_FROM || '"GLV-Connect" <notificaciones@glvservicesexp.com>',
    to: process.env.MAIL_TO || "contabilidad@glvservicesexp.com",
    subject,
    html,
  });
}

async function sendPasswordResetEmail(user, resetUrl) {
  if (!process.env.SMTP_USER || !process.env.SMTP_PASS) {
    console.warn("[email] SMTP not configured — password reset/invitation email not sent");
    throw new Error("SMTP_NOT_CONFIGURED");
  }

  const transporter = createTransport();
  const html = `
    <div style="font-family:Arial,sans-serif;max-width:600px;margin:0 auto">
      <div style="background:#1B2A4A;padding:20px;border-radius:8px 8px 0 0">
        <h2 style="color:#fff;margin:0;font-size:18px">GLV-Connect — Recuperación de contraseña</h2>
      </div>
      <div style="background:#f9fafb;padding:24px;border:1px solid #e5e7eb;border-top:none;border-radius:0 0 8px 8px">
        <p style="font-size:14px;color:#374151">Hola <strong>${user.name || user.username}</strong>,</p>
        <p style="font-size:14px;color:#374151">Recibimos una solicitud para restablecer tu contraseña. El enlace es válido por <strong>1 hora</strong>.</p>
        <div style="text-align:center;margin:24px 0">
          <a href="${resetUrl}" style="background:#1B2A4A;color:#fff;padding:12px 28px;border-radius:6px;text-decoration:none;font-size:14px;font-weight:600">
            Restablecer contraseña
          </a>
        </div>
        <p style="font-size:12px;color:#9ca3af">Si no solicitaste esto, ignora este mensaje. Tu contraseña no cambiará.</p>
      </div>
    </div>
  `;
  await transporter.sendMail({
    from: process.env.MAIL_FROM || '"GLV-Connect" <notificaciones@glvservicesexp.com>',
    to: user.email,
    subject: "[GLV-Connect] Restablecimiento de contraseña",
    html,
  });
}

async function sendVerificationCode(to, code, empresa, lang) {
  if (!process.env.SMTP_USER || !process.env.SMTP_PASS) {
    console.warn("[email] SMTP not configured — verification code not sent");
    throw new Error("SMTP_NOT_CONFIGURED");
  }
  const transporter = createTransport();
  const isEs = !lang || lang === "es";
  const subject = isEs
    ? `Tu código de verificación GLV: ${code}`
    : `Your GLV verification code: ${code}`;

  const html = `
    <div style="font-family:Arial,sans-serif;max-width:560px;margin:0 auto">
      <div style="background:#1B2A4A;padding:24px 28px;border-radius:8px 8px 0 0">
        <h2 style="color:#C9A84C;margin:0;font-size:20px;letter-spacing:0.04em">GLV Services SAS</h2>
        <p style="color:#94a3b8;margin:4px 0 0;font-size:13px">${isEs ? "Verificación de correo electrónico" : "Email verification"}</p>
      </div>
      <div style="background:#f9fafb;padding:28px;border:1px solid #e5e7eb;border-top:none;border-radius:0 0 8px 8px">
        <p style="color:#374151;font-size:15px;margin-top:0">
          ${isEs
            ? `Hola, recibimos su solicitud de registro para <strong>${empresa}</strong>.`
            : `We received your registration request for <strong>${empresa}</strong>.`}
        </p>
        <p style="color:#374151;font-size:14px">
          ${isEs ? "Su código de verificación es:" : "Your verification code is:"}
        </p>
        <div style="text-align:center;margin:20px 0">
          <span style="font-size:38px;font-weight:700;letter-spacing:0.25em;color:#1B2A4A;background:#fffbe6;padding:12px 24px;border-radius:8px;border:2px solid #C9A84C;display:inline-block">${code}</span>
        </div>
        <p style="color:#6b7280;font-size:13px">
          ${isEs
            ? "Este código expira en <strong>15 minutos</strong>. No lo comparta con nadie."
            : "This code expires in <strong>15 minutes</strong>. Do not share it with anyone."}
        </p>
        <hr style="border:none;border-top:1px solid #e5e7eb;margin:20px 0">
        <p style="color:#9ca3af;font-size:11px;margin:0">
          ${isEs
            ? "Si no solicitó este registro, ignore este correo. Generado automáticamente por GLV-Connect."
            : "If you did not request this registration, ignore this email. Auto-generated by GLV-Connect."}
        </p>
      </div>
    </div>`;

  await transporter.sendMail({
    from: process.env.MAIL_FROM || '"GLV Services" <notificaciones@glvservicesexp.com>',
    to,
    subject,
    html,
  });
}

async function sendRegistrationConfirmation(to, glvCode, empresa, lang) {
  if (!process.env.SMTP_USER || !process.env.SMTP_PASS) {
    console.warn("[email] SMTP not configured — confirmation not sent for:", glvCode);
    anotarNoEnviado("CONFIRMACION_DE_REGISTRO", { glv_code: glvCode ?? null });
    return;
  }
  const transporter = createTransport();
  const isEs = !lang || lang === "es";
  const subject = isEs
    ? `¡Bienvenido a GLV Services! Su código: ${glvCode}`
    : `Welcome to GLV Services! Your code: ${glvCode}`;

  const html = `
    <div style="font-family:Arial,sans-serif;max-width:560px;margin:0 auto">
      <div style="background:#1B2A4A;padding:24px 28px;border-radius:8px 8px 0 0">
        <h2 style="color:#C9A84C;margin:0;font-size:20px;letter-spacing:0.04em">GLV Services SAS</h2>
        <p style="color:#94a3b8;margin:4px 0 0;font-size:13px">${isEs ? "Confirmación de registro KYC" : "KYC Registration confirmation"}</p>
      </div>
      <div style="background:#f9fafb;padding:28px;border:1px solid #e5e7eb;border-top:none;border-radius:0 0 8px 8px">
        <p style="color:#374151;font-size:15px;margin-top:0">
          ${isEs
            ? `Estimado/a representante de <strong>${empresa}</strong>,`
            : `Dear representative of <strong>${empresa}</strong>,`}
        </p>
        <p style="color:#374151;font-size:14px">
          ${isEs
            ? "Su pre-registro KYC ha sido recibido exitosamente. Este es su código único GLV:"
            : "Your KYC pre-registration has been successfully received. This is your unique GLV code:"}
        </p>
        <div style="text-align:center;margin:20px 0">
          <span style="font-size:22px;font-weight:700;letter-spacing:0.15em;color:#1B2A4A;background:#fffbe6;padding:12px 24px;border-radius:8px;border:2px solid #C9A84C;display:inline-block">${glvCode}</span>
        </div>
        <p style="color:#374151;font-size:14px">
          ${isEs
            ? "Guarde este código. Es su identificador único en GLV Services. Nuestro equipo de Compliance revisará su expediente en <strong>3–7 días hábiles</strong> y le notificará sobre la activación de su cuenta."
            : "Save this code. It is your unique GLV Services identifier. Our Compliance team will review your file within <strong>3–7 business days</strong> and notify you about account activation."}
        </p>
        <hr style="border:none;border-top:1px solid #e5e7eb;margin:20px 0">
        <p style="color:#9ca3af;font-size:11px;margin:0">
          GLV Services SAS · Where Trust Moves Markets · <a href="https://www.glvservicesexp.com" style="color:#9ca3af">glvservicesexp.com</a>
        </p>
      </div>
    </div>`;

  await transporter.sendMail({
    from: process.env.MAIL_FROM || '"GLV Services" <notificaciones@glvservicesexp.com>',
    to,
    subject,
    html,
  });
}

async function sendQuoteNotification(to, glvCode, empresa, formType, fields) {
  if (!process.env.SMTP_USER || !process.env.SMTP_PASS) {
    console.warn("[email] SMTP not configured — quote notification not sent for:", glvCode);
    anotarNoEnviado("AVISO_DE_COTIZACION", { glv_code: glvCode ?? null,
                                             formulario: formType ?? null });
    return;
  }
  const transporter = createTransport();
  const isProveedor = ["supplier", "service", "other"].includes(formType);
  const tipoLabel = isProveedor ? "Registro de Proveedor" : "Solicitud de Cotización";
  const subject = `GLV ${glvCode} — ${tipoLabel} recibido`;

  const rows = Object.entries(fields)
    .filter(([k]) => !["glv_website"].includes(k))
    .map(([k, v]) => `<tr><td style="padding:4px 8px;color:#6b7280;width:160px;font-size:13px">${k}</td><td style="padding:4px 8px;font-size:13px">${String(v).slice(0, 300)}</td></tr>`)
    .join("");

  const html = `
    <div style="font-family:Arial,sans-serif;max-width:600px;margin:0 auto">
      <div style="background:#1B2A4A;padding:24px 28px;border-radius:8px 8px 0 0">
        <h2 style="color:#C9A84C;margin:0;font-size:20px">GLV Services SAS</h2>
        <p style="color:#94a3b8;margin:4px 0 0;font-size:13px">${tipoLabel}</p>
      </div>
      <div style="background:#f9fafb;padding:24px;border:1px solid #e5e7eb;border-top:none;border-radius:0 0 8px 8px">
        <table style="width:100%;border-collapse:collapse">
          <tr><td style="padding:4px 8px;color:#6b7280;font-size:13px;width:160px">Número GLV</td><td style="padding:4px 8px;font-weight:700;color:#1B2A4A">${glvCode}</td></tr>
          <tr><td style="padding:4px 8px;color:#6b7280;font-size:13px">Tipo</td><td style="padding:4px 8px;font-size:13px">${formType}</td></tr>
          <tr><td style="padding:4px 8px;color:#6b7280;font-size:13px">Empresa</td><td style="padding:4px 8px;font-size:13px">${empresa}</td></tr>
          <tr><td style="padding:4px 8px;color:#6b7280;font-size:13px">Correo</td><td style="padding:4px 8px;font-size:13px">${to}</td></tr>
          ${rows}
        </table>
        <hr style="border:none;border-top:1px solid #e5e7eb;margin:16px 0">
        <p style="color:#9ca3af;font-size:11px;margin:0">GLV Services SAS · Generado automáticamente.</p>
      </div>
    </div>`;

  // Send to internal team
  await transporter.sendMail({
    from: process.env.MAIL_FROM || '"GLV Services" <notificaciones@glvservicesexp.com>',
    to: process.env.MAIL_TO || "contabilidad@glvservicesexp.com",
    subject,
    html,
  });

  // Confirmation to applicant
  await transporter.sendMail({
    from: process.env.MAIL_FROM || '"GLV Services" <notificaciones@glvservicesexp.com>',
    to,
    subject: `Confirmación de recepción — ${glvCode}`,
    html: `
      <div style="font-family:Arial,sans-serif;max-width:560px;margin:0 auto">
        <div style="background:#1B2A4A;padding:24px 28px;border-radius:8px 8px 0 0">
          <h2 style="color:#C9A84C;margin:0;font-size:20px">GLV Services SAS</h2>
          <p style="color:#94a3b8;margin:4px 0 0;font-size:13px">Confirmación de recepción</p>
        </div>
        <div style="background:#f9fafb;padding:28px;border:1px solid #e5e7eb;border-top:none;border-radius:0 0 8px 8px">
          <p style="color:#374151;font-size:15px;margin-top:0">Estimado/a representante de <strong>${empresa}</strong>,</p>
          <p style="color:#374151;font-size:14px">Hemos recibido su ${tipoLabel.toLowerCase()}. Su número de referencia es:</p>
          <div style="text-align:center;margin:20px 0">
            <span style="font-size:20px;font-weight:700;letter-spacing:0.12em;color:#1B2A4A;background:#fffbe6;padding:10px 20px;border-radius:8px;border:2px solid #C9A84C;display:inline-block">${glvCode}</span>
          </div>
          <p style="color:#374151;font-size:14px">Nuestro equipo revisará su solicitud y le responderá por los canales oficiales de GLV Services en un plazo de <strong>1–3 días hábiles</strong>.</p>
          <hr style="border:none;border-top:1px solid #e5e7eb;margin:20px 0">
          <p style="color:#9ca3af;font-size:11px;margin:0">GLV Services SAS · <a href="https://www.glvservicesexp.com" style="color:#9ca3af">glvservicesexp.com</a></p>
        </div>
      </div>`,
  });
}

const escHtml = (v) => String(v == null ? "" : v).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

async function sendQuoteAssignmentEmail(lead, agent) {
  if (!process.env.SMTP_USER || !process.env.SMTP_PASS) throw new Error("SMTP_NOT_CONFIGURED");
  if (!agent || !agent.email) throw new Error("AGENT_EMAIL_MISSING");
  let utm = "";
  try { utm = lead.utm ? Object.entries(JSON.parse(lead.utm)).map(([k, v]) => `${k}=${v}`).join(", ") : ""; } catch (_) { utm = ""; }
  const rows = [
    ["Número GLV", lead.glv_code], ["Tipo de solicitud", lead.kind], ["Empresa", lead.company], ["Contacto", lead.contact_name],
    ["Correo", lead.email], ["Teléfono", lead.phone], ["Producto", lead.product], ["Cantidad", lead.quantity],
    ["Destino", lead.destination], ["Origen", lead.source], ["UTM", utm], ["Recibido", lead.received_at],
  ];
  const text = `Se le asignó una solicitud de cotización en GLV-Connect.\n\n${rows.map(([k, v]) => `${k}: ${v || "—"}`).join("\n")}\n`;
  const html = `<div style="font-family:Arial,sans-serif;max-width:600px"><h2>Solicitud de cotización asignada</h2><table style="font-size:14px">${rows.map(([k, v]) => `<tr><td style="padding:4px 12px 4px 0;color:#6b7280">${escHtml(k)}</td><td>${escHtml(v || "—")}</td></tr>`).join("")}</table></div>`;
  await createTransport().sendMail({
    from: process.env.MAIL_FROM || '"GLV-Connect" <notificaciones@glvservicesexp.com>',
    to: agent.email,
    subject: `[GLV-Connect] Cotización asignada — ${lead.glv_code}`,
    text, html,
  });
}

module.exports = { sendDocumentEmail, sendPasswordResetEmail, sendVerificationCode, sendRegistrationConfirmation, sendQuoteNotification, sendQuoteAssignmentEmail };
