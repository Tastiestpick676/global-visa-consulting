// app/api/notifications/email/route.ts
import { NextResponse } from "next/server";
import crypto from "crypto";

const OTP_TTL_MS = 5 * 60 * 1000; // 5 minutos estrictos
const MAX_OTP_ATTEMPTS = 5;
const TWO_FACTOR_SESSION_TTL_MS = 8 * 60 * 60 * 1000; // 8 horas Zero-Trust

const IS_PROD = process.env.NODE_ENV === "production";

// Rate limit rápido en memoria (complementado por persistencia de nonces en Firestore)
const rateLimitMap = new Map<string, { count: number; resetAt: number }>();

// Caché del token OAuth2 del Service Account (evita firmar RS256 en cada petición)
let cachedServiceAccountToken: {
  token: string;
  projectId: string;
  expiresAt: number;
} | null = null;

function getOtpSecret(): string {
  const explicitSecret = process.env.OTP_HMAC_SECRET?.trim();
  if (explicitSecret && explicitSecret.length >= 32) {
    return explicitSecret;
  }
  if (IS_PROD) {
    throw new Error("MISSING_OTP_HMAC_SECRET");
  }
  return (
    explicitSecret ||
    process.env.RESEND_API_KEY?.trim() ||
    "dev-only-local-otp-secret-do-not-use-in-prod-2026"
  );
}

function getCipherKey(): Buffer {
  return crypto.createHash("sha256").update(getOtpSecret()).digest();
}

function getClientIp(req: Request): string {
  const forwarded = req.headers.get("x-forwarded-for");
  if (forwarded) {
    return forwarded.split(",")[0].trim().slice(0, 64);
  }
  return req.headers.get("x-real-ip")?.trim().slice(0, 64) || "unknown";
}

function checkRateLimit(
  key: string,
  maxRequests = 10,
  windowMs = 60_000
): boolean {
  const now = Date.now();
  const entry = rateLimitMap.get(key);
  if (!entry || now > entry.resetAt) {
    rateLimitMap.set(key, { count: 1, resetAt: now + windowMs });
    return true;
  }
  if (entry.count >= maxRequests) {
    return false;
  }
  entry.count += 1;
  return true;
}

// ============================================================================
// CLIENTE REST DE SERVICE ACCOUNT (IDENTITY TOOLKIT + FIRESTORE SERVER-SIDE)
// ============================================================================

async function getServiceAccountAuth(): Promise<{
  accessToken: string;
  projectId: string;
} | null> {
  const now = Date.now();
  if (
    cachedServiceAccountToken &&
    now < cachedServiceAccountToken.expiresAt - 60_000
  ) {
    return {
      accessToken: cachedServiceAccountToken.token,
      projectId: cachedServiceAccountToken.projectId,
    };
  }

  const rawKey = process.env.FIREBASE_SERVICE_ACCOUNT_KEY;
  if (!rawKey) return null;

  try {
    const cleanedRaw = rawKey.trim().replace(/^['"]|['"]$/g, "");
    const serviceAccount = JSON.parse(cleanedRaw);

    const clientEmail: string | undefined = serviceAccount.client_email;
    const projectId: string | undefined = serviceAccount.project_id;
    let privateKey: string | undefined = serviceAccount.private_key;

    if (!clientEmail || !privateKey || !projectId) return null;
    privateKey = privateKey.replace(/\\n/g, "\n");

    const nowSec = Math.floor(now / 1000);
    const header = Buffer.from(
      JSON.stringify({ alg: "RS256", typ: "JWT" })
    ).toString("base64url");
    const claimSet = Buffer.from(
      JSON.stringify({
        iss: clientEmail,
        sub: clientEmail,
        scope:
          "https://www.googleapis.com/auth/identitytoolkit https://www.googleapis.com/auth/datastore",
        aud: "https://oauth2.googleapis.com/token",
        iat: nowSec,
        exp: nowSec + 3600,
      })
    ).toString("base64url");

    const unsignedJwt = `${header}.${claimSet}`;
    const signer = crypto.createSign("RSA-SHA256");
    signer.update(unsignedJwt);
    const signature = signer.sign(privateKey, "base64url");
    const assertion = `${unsignedJwt}.${signature}`;

    const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
        assertion,
      }),
    });

    if (!tokenRes.ok) return null;
    const tokenData = await tokenRes.json();
    const accessToken = tokenData?.access_token;
    if (!accessToken) return null;

    cachedServiceAccountToken = {
      token: accessToken,
      projectId,
      expiresAt: now + 50 * 60 * 1000,
    };

    return { accessToken, projectId };
  } catch {
    return null;
  }
}

async function firestoreRestGet(
  docPath: string
): Promise<Record<string, any> | null> {
  const sa = await getServiceAccountAuth();
  if (!sa) return null;

  try {
    const res = await fetch(
      `https://firestore.googleapis.com/v1/projects/${sa.projectId}/databases/(default)/documents/${docPath}`,
      {
        headers: { Authorization: `Bearer ${sa.accessToken}` },
        cache: "no-store",
      }
    );
    if (!res.ok) return null;
    const data = await res.json();
    return data?.fields || null;
  } catch {
    return null;
  }
}

async function firestoreRestPatch(
  docPath: string,
  fields: Record<string, any>,
  maskFieldPaths: string[]
): Promise<boolean> {
  const sa = await getServiceAccountAuth();
  if (!sa) return false;

  try {
    const params = new URLSearchParams();
    maskFieldPaths.forEach((f) => params.append("updateMask.fieldPaths", f));

    const res = await fetch(
      `https://firestore.googleapis.com/v1/projects/${sa.projectId}/databases/(default)/documents/${docPath}?${params.toString()}`,
      {
        method: "PATCH",
        headers: {
          Authorization: `Bearer ${sa.accessToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ fields }),
      }
    );
    return res.ok;
  } catch {
    return false;
  }
}

async function stampServerTwoFactor(
  uid: string,
  twoFactorProof: string
): Promise<boolean> {
  const now = Date.now();
  const nowIso = new Date(now).toISOString();
  const expiresIso = new Date(now + TWO_FACTOR_SESSION_TTL_MS).toISOString();

  return firestoreRestPatch(
    `users/${uid}`,
    {
      twoFactorVerified: { booleanValue: true },
      twoFactorProof: { stringValue: twoFactorProof },
      twoFactorVerifiedAt: { stringValue: nowIso },
      twoFactorExpiresAt: { timestampValue: expiresIso },
      updatedAt: { stringValue: nowIso },
    },
    [
      "twoFactorVerified",
      "twoFactorProof",
      "twoFactorVerifiedAt",
      "twoFactorExpiresAt",
      "updatedAt",
    ]
  );
}

async function revokeServerTwoFactor(uid: string): Promise<boolean> {
  const nowIso = new Date().toISOString();
  return firestoreRestPatch(
    `users/${uid}`,
    {
      twoFactorVerified: { booleanValue: false },
      twoFactorProof: { stringValue: "" },
      updatedAt: { stringValue: nowIso },
    },
    ["twoFactorVerified", "twoFactorProof", "updatedAt"]
  );
}

async function getUserSecurityState(uid: string): Promise<{
  exists: boolean;
  role: string;
  twoFactorVerified: boolean;
  twoFactorValid: boolean;
}> {
  const fields = await firestoreRestGet(`users/${uid}`);
  if (!fields) {
    return {
      exists: false,
      role: "",
      twoFactorVerified: false,
      twoFactorValid: false,
    };
  }

  const role = String(fields.role?.stringValue || "");
  const twoFactorVerified = Boolean(fields.twoFactorVerified?.booleanValue);
  const twoFactorProof = String(fields.twoFactorProof?.stringValue || "");
  const expiresAtRaw = fields.twoFactorExpiresAt?.timestampValue;
  const expiresAtMs = expiresAtRaw ? Date.parse(expiresAtRaw) : 0;

  const twoFactorValid =
    twoFactorVerified &&
    twoFactorProof.length === 64 &&
    expiresAtMs > Date.now();

  return {
    exists: true,
    role,
    twoFactorVerified,
    twoFactorValid,
  };
}

async function getOtpNonceRecord(nonce: string): Promise<{
  used: boolean;
  attempts: number;
} | null> {
  const fields = await firestoreRestGet(`otp_nonces/${nonce}`);
  if (!fields) return null;
  return {
    used: Boolean(fields.used?.booleanValue),
    attempts: Number(fields.attempts?.integerValue || "0"),
  };
}

async function upsertOtpNonceRecord(params: {
  nonce: string;
  uid: string;
  used: boolean;
  attempts: number;
  expiresAtMs: number;
}): Promise<boolean> {
  return firestoreRestPatch(
    `otp_nonces/${params.nonce}`,
    {
      uid: { stringValue: params.uid },
      used: { booleanValue: params.used },
      attempts: { integerValue: String(params.attempts) },
      expiresAt: { timestampValue: new Date(params.expiresAtMs).toISOString() },
      updatedAt: { stringValue: new Date().toISOString() },
    },
    ["uid", "used", "attempts", "expiresAt", "updatedAt"]
  );
}

async function generateFirebasePasswordResetLinkRest(
  targetEmail: string
): Promise<string | null> {
  const sa = await getServiceAccountAuth();
  if (!sa) return null;

  try {
    const oobRes = await fetch(
      `https://identitytoolkit.googleapis.com/v1/projects/${sa.projectId}/accounts:sendOobCode`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${sa.accessToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          requestType: "PASSWORD_RESET",
          email: targetEmail,
          returnOobLink: true,
        }),
      }
    );

    if (!oobRes.ok) return null;
    const oobData = await oobRes.json();
    return oobData?.oobLink || null;
  } catch {
    return null;
  }
}

async function verifyFirebaseIdToken(idToken: string): Promise<{
  uid: string;
  email: string;
  signInProvider: string;
} | null> {
  const apiKey = process.env.NEXT_PUBLIC_FIREBASE_API_KEY;
  if (!apiKey || !idToken) return null;

  try {
    const res = await fetch(
      `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${apiKey}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ idToken }),
      }
    );
    if (!res.ok) return null;
    const data = await res.json();
    const account = data?.users?.[0];
    if (!account?.localId || !account?.email || account.disabled === true) {
      return null;
    }

    // Extraer el proveedor real usado en este token ya validado por Google
    let signInProvider = "password";
    try {
      const parts = idToken.split(".");
      if (parts.length === 3) {
        const payload = JSON.parse(
          Buffer.from(parts[1], "base64url").toString("utf8")
        );
        if (payload?.firebase?.sign_in_provider) {
          signInProvider = String(payload.firebase.sign_in_provider);
        }
      }
    } catch {}

    return {
      uid: String(account.localId),
      email: String(account.email).toLowerCase(),
      signInProvider,
    };
  } catch {
    return null;
  }
}

function escapeHtml(unsafe: string): string {
  return unsafe
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

function getTrustedBaseAppUrl(): string {
  const configured = process.env.NEXT_PUBLIC_APP_URL?.trim().replace(/\/$/, "");
  if (configured) {
    try {
      const parsed = new URL(configured);
      if (
        parsed.protocol === "https:" ||
        (!IS_PROD && parsed.protocol === "http:")
      ) {
        return parsed.origin;
      }
    } catch {}
  }
  return IS_PROD ? "https://globalvisaconsult.com" : "http://localhost:3000";
}

function sanitizeCtaUrl(rawUrl?: string): string | undefined {
  if (!rawUrl) return undefined;
  try {
    const baseUrl = getTrustedBaseAppUrl();
    const parsed = new URL(rawUrl, baseUrl);
    const allowedHosts = [
      "globalvisaconsult.com",
      "www.globalvisaconsult.com",
      "calendar.google.com",
      "meet.google.com",
      ...(!IS_PROD ? ["localhost", "127.0.0.1"] : []),
    ];

    const isAllowedHost =
      allowedHosts.includes(parsed.hostname) ||
      parsed.hostname.endsWith(".globalvisaconsult.com");

    const isAllowedProtocol =
      parsed.protocol === "https:" ||
      (!IS_PROD &&
        parsed.protocol === "http:" &&
        (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1"));

    if (isAllowedHost && isAllowedProtocol) {
      return parsed.toString();
    }
    return undefined;
  } catch {
    return undefined;
  }
}

function createSignedOtpToken(uid: string, email: string, otpCode: string) {
  const expiresAt = Date.now() + OTP_TTL_MS;
  const nonce = crypto.randomBytes(12).toString("hex");
  const payload = `${uid}|${email.toLowerCase()}|${otpCode}|${expiresAt}|${nonce}`;
  const signature = crypto
    .createHmac("sha256", getOtpSecret())
    .update(payload)
    .digest("hex");

  const plaintext = JSON.stringify({
    u: uid,
    e: email.toLowerCase(),
    x: expiresAt,
    n: nonce,
    s: signature,
  });

  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", getCipherKey(), iv);
  const encrypted = Buffer.concat([
    cipher.update(plaintext, "utf8"),
    cipher.final(),
  ]);
  const authTag = cipher.getAuthTag();

  const packed = Buffer.concat([iv, authTag, encrypted]).toString("base64url");

  return { token: packed, nonce, expiresAt };
}

function decryptOtpToken(token: string): {
  uid: string;
  email: string;
  expiresAt: number;
  nonce: string;
  signature: string;
} | null {
  try {
    const rawBuf = Buffer.from(token, "base64url");
    if (rawBuf.length <= 28) return null;

    const iv = rawBuf.subarray(0, 12);
    const authTag = rawBuf.subarray(12, 28);
    const ciphertext = rawBuf.subarray(28);

    const decipher = crypto.createDecipheriv("aes-256-gcm", getCipherKey(), iv);
    decipher.setAuthTag(authTag);
    const decrypted = Buffer.concat([
      decipher.update(ciphertext),
      decipher.final(),
    ]).toString("utf8");

    const parsed = JSON.parse(decrypted);
    return {
      uid: String(parsed.u || ""),
      email: String(parsed.e || ""),
      expiresAt: Number(parsed.x || 0),
      nonce: String(parsed.n || ""),
      signature: String(parsed.s || ""),
    };
  } catch {
    return null;
  }
}

// ============================================================================
// PLANTILLAS HTML
// ============================================================================

function buildOtpEmailHtml(params: {
  recipientName: string;
  otpCode: string;
}): string {
  const safeName = escapeHtml(params.recipientName || "Titular");
  const safeOtp = escapeHtml(params.otpCode);

  return `
    <!DOCTYPE html>
    <html lang="es">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1.0" />
        <title>Código de Verificación de Acceso — Global Visa Consulting</title>
      </head>
      <body style="margin:0;padding:0;background-color:#F3F4F6;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;">
        <div style="max-width:560px;margin:32px auto;background:#FFFFFF;border-radius:20px;overflow:hidden;border:1px solid #E5E7EB;">
          <div style="background:#111315;padding:24px 32px;color:#FFFFFF;">
            <span style="display:inline-block;background:#E11D48;color:#FFFFFF;font-size:10px;font-weight:800;letter-spacing:0.15em;padding:4px 12px;border-radius:999px;text-transform:uppercase;">
              GLOBAL VISA CONSULTING
            </span>
            <h1 style="margin:12px 0 0;font-size:20px;font-weight:800;color:#FFFFFF;">
              Código de Verificación de Acceso
            </h1>
          </div>
          <div style="padding:32px;color:#111315;line-height:1.6;font-size:14px;">
            <p style="margin-top:0;">Hola <strong>${safeName}</strong>,</p>
            <p>Ingresa el siguiente código de 6 dígitos para confirmar tu identidad y acceder a tu portal:</p>
            <div style="margin:24px 0;padding:20px;background:#F3F4F6;border:2px dashed #E11D48;border-radius:16px;text-align:center;">
              <span style="display:block;font-size:11px;font-weight:700;text-transform:uppercase;color:#6B7280;letter-spacing:0.1em;">
                Código de Verificación (Expira en 5 min)
              </span>
              <span style="display:block;font-family:monospace;font-size:32px;font-weight:800;letter-spacing:0.25em;color:#111315;margin-top:8px;">
                ${safeOtp}
              </span>
            </div>
          </div>
          <div style="background:#F9FAFB;padding:18px 32px;border-top:1px solid #E5E7EB;font-size:11px;color:#6B7280;">
            Notificación automática protegida bajo arquitectura Zero-Trust PII • Global Visa Consulting.
          </div>
        </div>
      </body>
    </html>
  `;
}

function buildPasswordResetEmailHtml(params: {
  email: string;
  resetUrl: string;
}): string {
  const safeEmail = escapeHtml(params.email);
  const safeUrl = escapeHtml(params.resetUrl);

  return `
    <!DOCTYPE html>
    <html lang="es">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1.0" />
        <title>Configura o Restablece tu Contraseña — Global Visa Consulting</title>
      </head>
      <body style="margin:0;padding:0;background-color:#F3F4F6;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;">
        <div style="max-width:560px;margin:32px auto;background:#FFFFFF;border-radius:20px;overflow:hidden;border:1px solid #E5E7EB;">
          <div style="background:#111315;padding:24px 32px;color:#FFFFFF;">
            <span style="display:inline-block;background:#E11D48;color:#FFFFFF;font-size:10px;font-weight:800;letter-spacing:0.15em;padding:4px 12px;border-radius:999px;text-transform:uppercase;">
              GLOBAL VISA CONSULTING
            </span>
            <h1 style="margin:12px 0 0;font-size:20px;font-weight:800;color:#FFFFFF;">
              Configuración Segura de Contraseña
            </h1>
          </div>
          <div style="padding:32px;color:#111315;line-height:1.6;font-size:14px;">
            <p style="margin-top:0;">Hola,</p>
            <p>Recibimos una solicitud para activar o restablecer la contraseña privada asociada al expediente de <strong>${safeEmail}</strong>:</p>
            <div style="margin:24px 0;padding:24px 20px;background:#F3F4F6;border:2px dashed #E11D48;border-radius:16px;text-align:center;">
              <span style="display:block;font-size:11px;font-weight:700;text-transform:uppercase;color:#6B7280;letter-spacing:0.1em;margin-bottom:16px;">
                Enlace de Configuración (Un solo uso)
              </span>
              <a href="${safeUrl}" target="_blank" rel="noopener noreferrer" style="display:inline-block;background:#E11D48;color:#FFFFFF;text-decoration:none;font-weight:700;font-size:13px;padding:12px 24px;border-radius:999px;">
                Crear o Restablecer mi Contraseña &rarr;
              </a>
              <span style="display:block;font-size:11px;color:#6B7280;margin-top:14px;">
                Este botón se invalidará automáticamente tras guardar tu clave.
              </span>
            </div>
            <p style="margin-bottom:0;font-size:12px;color:#6B7280;">
              Si no solicitaste este enlace, puedes ignorar este correo con tranquilidad; tus credenciales actuales siguen protegidas.
            </p>
          </div>
          <div style="background:#F9FAFB;padding:18px 32px;border-top:1px solid #E5E7EB;font-size:11px;color:#6B7280;">
            Notificación automática protegida bajo arquitectura Zero-Trust PII • Global Visa Consulting.
          </div>
        </div>
      </body>
    </html>
  `;
}

function buildTransactionalEmailHtml(params: {
  recipientName: string;
  title: string;
  message: string;
  ctaLabel?: string;
  ctaUrl?: string;
  secondaryCtaLabel?: string;
  secondaryCtaUrl?: string;
}): string {
  const safeName = escapeHtml(params.recipientName || "Titular");
  const safeTitle = escapeHtml(params.title || "Actualización de Expediente");
  const safeMessage = escapeHtml(params.message || "").replace(/\n/g, "<br/>");

  return `
    <!DOCTYPE html>
    <html lang="es">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1.0" />
        <title>${safeTitle} — Global Visa Consulting</title>
      </head>
      <body style="margin:0;padding:0;background-color:#F3F4F6;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;">
        <div style="max-width:560px;margin:32px auto;background:#FFFFFF;border-radius:20px;overflow:hidden;border:1px solid #E5E7EB;">
          <div style="background:#111315;padding:24px 32px;color:#FFFFFF;">
            <span style="display:inline-block;background:#E11D48;color:#FFFFFF;font-size:10px;font-weight:800;letter-spacing:0.15em;padding:4px 12px;border-radius:999px;text-transform:uppercase;">
              GLOBAL VISA CONSULTING
            </span>
            <h1 style="margin:12px 0 0;font-size:20px;font-weight:800;color:#FFFFFF;">
              ${safeTitle}
            </h1>
          </div>
          <div style="padding:32px;color:#111315;line-height:1.6;font-size:14px;">
            <p style="margin-top:0;">Hola <strong>${safeName}</strong>,</p>
            <p>${safeMessage}</p>
            ${
              params.ctaUrl
                ? `<div style="margin-top:28px;">
                    <a href="${escapeHtml(params.ctaUrl)}" target="_blank" rel="noopener noreferrer" style="display:inline-block;background:#E11D48;color:#FFFFFF;text-decoration:none;font-weight:700;font-size:13px;padding:12px 24px;border-radius:999px;">
                      ${escapeHtml(params.ctaLabel || "Abrir mi Portal Privado →")}
                    </a>
                  </div>`
                : ""
            }
            ${
              params.secondaryCtaUrl
                ? `<div style="margin-top:12px;">
                    <a href="${escapeHtml(params.secondaryCtaUrl)}" target="_blank" rel="noopener noreferrer" style="display:inline-block;background:#F3F4F6;color:#111315;border:1px solid #D1D5DB;text-decoration:none;font-weight:700;font-size:12px;padding:10px 20px;border-radius:999px;">
                      📅 ${escapeHtml(params.secondaryCtaLabel || "Agregar a mi Google Calendar")}
                    </a>
                  </div>`
                : ""
            }
          </div>
          <div style="background:#F9FAFB;padding:18px 32px;border-top:1px solid #E5E7EB;font-size:11px;color:#6B7280;">
            Notificación automática protegida bajo arquitectura Zero-Trust PII • Global Visa Consulting.
          </div>
        </div>
      </body>
    </html>
  `;
}

async function sendViaResend(params: {
  to: string;
  subject: string;
  html: string;
}): Promise<{ delivered: boolean; mode: string }> {
  const apiKey = process.env.RESEND_API_KEY?.trim().replace(/^['"]|['"]$/g, "");
  const rawFrom = process.env.RESEND_FROM_EMAIL?.trim().replace(
    /^['"]|['"]$/g,
    ""
  );
  const fromEmail =
    rawFrom && !rawFrom.includes("onboarding@resend.dev")
      ? rawFrom
      : "Global Visa Consulting <notificaciones@globalvisaconsult.com>";

  if (!apiKey) {
    return { delivered: false, mode: "dev-no-api-key" };
  }

  const primaryRes = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      from: fromEmail,
      to: [params.to],
      subject: params.subject,
      html: params.html,
    }),
  });

  if (primaryRes.ok) {
    return { delivered: true, mode: "production" };
  }

  return { delivered: false, mode: "error" };
}

// ============================================================================
// CONTRATO DE ACCIONES PERMITIDAS (ZERO-TRUST)
// ============================================================================
const ALLOWED_OTP_REQUEST_ACTIONS = new Set([
  "send_otp",
  "request_2fa_otp",
  "generate_otp",
  "request_otp",
]);

const ALLOWED_OTP_VERIFY_ACTIONS = new Set(["verify_otp", "verify_2fa_otp"]);

export async function POST(req: Request) {
  try {
    const body = await req.json();

    const rawAction = String(body?.action || body?.mode || "send_notification")
      .trim()
      .toLowerCase();

    const action = rawAction === "send_email" ? "send_notification" : rawAction;
    const clientIp = getClientIp(req);

    // 0. RESTABLECIMIENTO / ACTIVACIÓN DE CONTRASEÑA
    if (action === "send_password_reset") {
      const targetEmail = String(body?.email || body?.to || "")
        .trim()
        .toLowerCase();

      if (!targetEmail || !targetEmail.includes("@")) {
        return NextResponse.json(
          { ok: false, error: "Correo inválido." },
          { status: 400 }
        );
      }

      if (
        !checkRateLimit(`pwd_reset_email:${targetEmail}`, 4, 60_000) ||
        !checkRateLimit(`pwd_reset_ip:${clientIp}`, 10, 60_000)
      ) {
        return NextResponse.json(
          { ok: false, error: "Demasiados intentos. Espera un minuto." },
          { status: 429 }
        );
      }

      if (!process.env.FIREBASE_SERVICE_ACCOUNT_KEY) {
        return NextResponse.json(
          {
            ok: false,
            fallbackToClientSdk: true,
            error: "Servicio de correo no configurado.",
          },
          { status: 501 }
        );
      }

      try {
        const firebaseResetLink =
          await generateFirebasePasswordResetLinkRest(targetEmail);

        if (!firebaseResetLink) {
          return NextResponse.json({ ok: true });
        }

        const parsedFirebaseUrl = new URL(firebaseResetLink);
        const oobCode = parsedFirebaseUrl.searchParams.get("oobCode") || "";

        // Nunca usar cabecera Origin del cliente para construir URLs de reset
        const baseAppUrl = getTrustedBaseAppUrl();
        const customResetUrl = `${baseAppUrl}/reset-password?mode=resetPassword&oobCode=${encodeURIComponent(
          oobCode
        )}`;

        const subject =
          "Configura o restablece tu contraseña — Global Visa Consulting";
        const html = buildPasswordResetEmailHtml({
          email: targetEmail,
          resetUrl: customResetUrl,
        });

        await sendViaResend({ to: targetEmail, subject, html });
        return NextResponse.json({ ok: true });
      } catch {
        return NextResponse.json({ ok: true });
      }
    }

    // =========================================================================
    // RUTAS AUTENTICADAS (EXIGEN FIREBASE ID TOKEN VÁLIDO Y CUENTA ACTIVA)
    // =========================================================================
    const authHeader = req.headers.get("authorization") || "";
    const idToken = authHeader.startsWith("Bearer ")
      ? authHeader.slice(7).trim()
      : "";

    const verifiedCaller = await verifyFirebaseIdToken(idToken);
    if (!verifiedCaller) {
      return NextResponse.json(
        { ok: false, error: "No autorizado. Token de sesión inválido." },
        { status: 401 }
      );
    }

    if (
      !checkRateLimit(`${verifiedCaller.uid}:${action}`, 12, 60_000) ||
      !checkRateLimit(`ip:${clientIp}:${action}`, 30, 60_000)
    ) {
      return NextResponse.json(
        {
          ok: false,
          error:
            "Demasiadas solicitudes seguidas. Espera un minuto antes de intentar nuevamente.",
        },
        { status: 429 }
      );
    }

    // 1. CONFIRMAR SESIÓN FEDERADA DE GOOGLE OAUTH (SELLADO 2FA SERVER-SIDE)
    if (action === "confirm_google_session") {
      if (verifiedCaller.signInProvider !== "google.com") {
        return NextResponse.json(
          {
            ok: false,
            error: "La sesión actual no proviene de Google OAuth.",
          },
          { status: 403 }
        );
      }

      const userState = await getUserSecurityState(verifiedCaller.uid);
      if (!userState.exists) {
        return NextResponse.json(
          { ok: false, error: "Perfil de usuario aún no provisionado." },
          { status: 403 }
        );
      }

      const nonce = crypto.randomBytes(12).toString("hex");
      const twoFactorProof = crypto
        .createHmac("sha256", getOtpSecret())
        .update(`google|${verifiedCaller.uid}|${nonce}|${Date.now()}`)
        .digest("hex");

      const stamped = await stampServerTwoFactor(
        verifiedCaller.uid,
        twoFactorProof
      );
      if (!stamped) {
        return NextResponse.json(
          {
            ok: false,
            error: "No se pudo sellar la sesión criptográfica en el servidor.",
          },
          { status: 500 }
        );
      }

      return NextResponse.json({
        ok: true,
        verified: true,
        twoFactorProof,
      });
    }

    // 2. REVOCAR SELLO 2FA EN SERVIDOR (AL INICIAR LOGIN CON CONTRASEÑA O CERRAR SESIÓN)
    if (action === "revoke_2fa_session") {
      await revokeServerTwoFactor(verifiedCaller.uid);
      return NextResponse.json({ ok: true });
    }

    // 3. VERIFICAR CÓDIGO 2FA OTP SERVER-SIDE + SELLADO EN FIRESTORE
    if (ALLOWED_OTP_VERIFY_ACTIONS.has(action)) {
      const otpGuess = String(
        body?.otpGuess || body?.code || body?.otp || ""
      ).replace(/\D/g, "");
      const otpChallengeToken = String(
        body?.otpChallengeToken || body?.challengeToken || body?.token || ""
      );

      if (!otpChallengeToken || otpGuess.length !== 6) {
        return NextResponse.json(
          {
            ok: false,
            verified: false,
            error: "Formato de código o token de desafío inválido.",
          },
          { status: 400 }
        );
      }

      const decoded = decryptOtpToken(otpChallengeToken);
      if (!decoded) {
        return NextResponse.json(
          {
            ok: false,
            verified: false,
            error: "Token de desafío inválido.",
          },
          { status: 400 }
        );
      }

      if (
        decoded.uid !== verifiedCaller.uid ||
        decoded.email !== verifiedCaller.email.toLowerCase()
      ) {
        return NextResponse.json(
          {
            ok: false,
            verified: false,
            error: "El desafío no corresponde a la sesión actual.",
          },
          { status: 403 }
        );
      }

      const now = Date.now();
      if (now > decoded.expiresAt) {
        return NextResponse.json(
          {
            ok: false,
            verified: false,
            error: "El código de verificación ha expirado (máx. 5 min).",
          },
          { status: 400 }
        );
      }

      // Control anti-replay y anti-fuerza bruta persistido en Firestore (serverless-safe)
      const nonceState = await getOtpNonceRecord(decoded.nonce);
      if (nonceState?.used) {
        return NextResponse.json(
          {
            ok: false,
            verified: false,
            error: "Este código ya fue utilizado. Solicita uno nuevo.",
          },
          { status: 400 }
        );
      }

      const currentAttempts = nonceState?.attempts || 0;
      if (currentAttempts >= MAX_OTP_ATTEMPTS) {
        return NextResponse.json(
          {
            ok: false,
            verified: false,
            error:
              "Código invalidado tras 5 intentos fallidos. Solicita un nuevo código.",
          },
          { status: 429 }
        );
      }

      const expectedPayload = `${verifiedCaller.uid}|${verifiedCaller.email.toLowerCase()}|${otpGuess}|${decoded.expiresAt}|${decoded.nonce}`;
      const expectedSig = crypto
        .createHmac("sha256", getOtpSecret())
        .update(expectedPayload)
        .digest("hex");

      const sigBufA = Buffer.from(decoded.signature, "hex");
      const sigBufB = Buffer.from(expectedSig, "hex");
      const isMatch =
        sigBufA.length === sigBufB.length &&
        crypto.timingSafeEqual(sigBufA, sigBufB);

      if (!isMatch) {
        const nextAttempts = currentAttempts + 1;
        await upsertOtpNonceRecord({
          nonce: decoded.nonce,
          uid: verifiedCaller.uid,
          used: nextAttempts >= MAX_OTP_ATTEMPTS,
          attempts: nextAttempts,
          expiresAtMs: decoded.expiresAt + 60_000,
        });

        const remaining = Math.max(0, MAX_OTP_ATTEMPTS - nextAttempts);
        return NextResponse.json(
          {
            ok: false,
            verified: false,
            error:
              remaining > 0
                ? `El código de 6 dígitos es incorrecto (${remaining} intento${
                    remaining === 1 ? "" : "s"
                  } restante${remaining === 1 ? "" : "s"}).`
                : "Código invalidado tras 5 intentos fallidos. Solicita un nuevo código.",
          },
          { status: remaining > 0 ? 400 : 429 }
        );
      }

      // Código válido: marcar nonce como consumido y sellar 2FA en Firestore desde el servidor
      await upsertOtpNonceRecord({
        nonce: decoded.nonce,
        uid: verifiedCaller.uid,
        used: true,
        attempts: currentAttempts + 1,
        expiresAtMs: decoded.expiresAt + 60_000,
      });

      const twoFactorProof = crypto
        .createHmac("sha256", getOtpSecret())
        .update(`verified|${verifiedCaller.uid}|${decoded.nonce}|${now}`)
        .digest("hex");

      const stamped = await stampServerTwoFactor(
        verifiedCaller.uid,
        twoFactorProof
      );
      if (!stamped) {
        return NextResponse.json(
          {
            ok: false,
            verified: false,
            error: "No se pudo confirmar la sesión 2FA en el servidor.",
          },
          { status: 500 }
        );
      }

      return NextResponse.json({
        ok: true,
        verified: true,
        twoFactorProof,
      });
    }

    // 4. GENERAR Y ENVIAR DESAFÍO 2FA OTP SERVER-SIDE
    if (ALLOWED_OTP_REQUEST_ACTIONS.has(action)) {
      const recipientName = String(
        body?.clientName ||
          body?.fullName ||
          body?.recipientName ||
          body?.name ||
          "Titular"
      ).slice(0, 80);

      // Revoca cualquier sello 2FA previo hasta completar el nuevo desafío
      await revokeServerTwoFactor(verifiedCaller.uid);

      const otpCode = String(crypto.randomInt(100000, 1000000));
      const { token: otpChallengeToken, nonce, expiresAt } =
        createSignedOtpToken(verifiedCaller.uid, verifiedCaller.email, otpCode);

      await upsertOtpNonceRecord({
        nonce,
        uid: verifiedCaller.uid,
        used: false,
        attempts: 0,
        expiresAtMs: expiresAt + 60_000,
      });

      const subject = `Código de acceso: ${otpCode} — Global Visa Consulting`;
      const html = buildOtpEmailHtml({ recipientName, otpCode });

      await sendViaResend({ to: verifiedCaller.email, subject, html });

      const responsePayload: Record<string, unknown> = {
        ok: true,
        otpChallengeToken,
      };

      if (!IS_PROD && !process.env.RESEND_API_KEY) {
        responsePayload.devOtpPreview = otpCode;
      }

      return NextResponse.json(responsePayload);
    }

    // 5. NOTIFICACIÓN TRANSACCIONAL (EXCLUSIVA PARA STAFF CON 2FA VERIFICADO)
    if (action === "send_notification") {
      const callerState = await getUserSecurityState(verifiedCaller.uid);
      const isAuthorizedStaff =
        callerState.exists &&
        (callerState.role === "admin" || callerState.role === "advisor") &&
        callerState.twoFactorValid;

      if (!isAuthorizedStaff) {
        return NextResponse.json(
          {
            ok: false,
            error:
              "Acceso denegado. Solo personal autorizado con 2FA activo puede despachar correos transaccionales.",
          },
          { status: 403 }
        );
      }

      const to = String(body?.to || "")
        .trim()
        .toLowerCase();
      const recipientName = String(
        body?.clientName ||
          body?.recipientName ||
          body?.fullName ||
          body?.name ||
          "Titular"
      ).slice(0, 100);
      const subject = String(
        body?.subject || "Notificación — Global Visa Consulting"
      ).slice(0, 140);
      const title = String(body?.title || "Actualización de Expediente")
        .trim()
        .slice(0, 140);
      const message = String(
        body?.message ||
          body?.body ||
          body?.text ||
          "Tienes una nueva actualización en tu expediente consular."
      )
        .trim()
        .slice(0, 2000);

      if (!to || !to.includes("@")) {
        return NextResponse.json(
          {
            ok: false,
            error: "Solicitud rechazada: destinatario (to) inválido.",
          },
          { status: 400 }
        );
      }

      const ctaLabel = body?.ctaLabel
        ? String(body.ctaLabel).slice(0, 60)
        : undefined;
      const ctaUrl = sanitizeCtaUrl(body?.ctaUrl);
      const secondaryCtaLabel = body?.secondaryCtaLabel
        ? String(body.secondaryCtaLabel).slice(0, 60)
        : undefined;
      const secondaryCtaUrl = sanitizeCtaUrl(body?.secondaryCtaUrl);

      const html = buildTransactionalEmailHtml({
        recipientName,
        title,
        message,
        ctaLabel,
        ctaUrl,
        secondaryCtaLabel,
        secondaryCtaUrl,
      });

      const sendResult = await sendViaResend({ to, subject, html });

      return NextResponse.json({
        ok: sendResult.delivered,
      });
    }

    return NextResponse.json(
      { ok: false, error: "Acción no reconocida por el servidor." },
      { status: 400 }
    );
  } catch {
    return NextResponse.json(
      { ok: false, error: "Error interno procesando la solicitud." },
      { status: 500 }
    );
  }
}