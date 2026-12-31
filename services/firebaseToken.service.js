// Valida los tokens de Firebase Authentication con las claves públicas de
// Google. No necesita credenciales, solo saber de qué proyecto son.
const axios = require("axios");
const jwt = require("jsonwebtoken");

const CERTS_URL =
  "https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com";
const DEFAULT_TTL = 60 * 60 * 1000;
// Un token con clave inventada no puede forzar una descarga en cada intento
const MIN_REFRESH = 60 * 1000;
const PROVIDERS = {
  google: { id: "google.com", label: "Google" },
  facebook: { id: "facebook.com", label: "Facebook" },
};

class SocialLoginError extends Error {
  constructor(status, code, message) {
    super(message);
    Object.assign(this, { status, code });
  }
}

let certs = {};
let fetchedAt = 0;
let expiresAt = 0;

async function getCert(kid) {
  const now = Date.now();
  const known = Object.hasOwn(certs, kid);
  if (now >= expiresAt || (!known && now - fetchedAt >= MIN_REFRESH)) {
    const response = await axios.get(CERTS_URL, { timeout: 5000 });
    const maxAge = /max-age=(\d+)/.exec(response.headers["cache-control"] || "");
    certs = response.data;
    fetchedAt = now;
    expiresAt = now + (maxAge ? Number(maxAge[1]) * 1000 : DEFAULT_TTL);
  }
  return Object.hasOwn(certs, kid) ? certs[kid] : null;
}

const invalid = (label) =>
  new SocialLoginError(
    401,
    "SOCIAL_TOKEN_INVALID",
    `No pudimos confirmar tu cuenta de ${label}. Inténtalo de nuevo.`
  );

/**
 * { provider, providerUserId, email, emailVerified, name, picture } o
 * SocialLoginError. Facebook no garantiza el correo: puede faltar y nunca se da
 * por verificado.
 */
async function verifySocialToken(idToken, provider) {
  const { id: signInProvider, label } = PROVIDERS[provider];
  const projectId = process.env.FIREBASE_PROJECT_ID;
  if (!projectId) {
    throw new SocialLoginError(
      503,
      "SOCIAL_LOGIN_DISABLED",
      `El acceso con ${label} no está disponible.`
    );
  }

  const kid =
    typeof idToken === "string" &&
    jwt.decode(idToken, { complete: true })?.header?.kid;
  if (typeof kid !== "string") throw invalid(label);

  let cert;
  try {
    cert = await getCert(kid);
  } catch (error) {
    console.error("No se pudieron leer las claves de Google:", error.message);
    throw new SocialLoginError(
      503,
      "SOCIAL_LOGIN_UNAVAILABLE",
      `No pudimos confirmar tu cuenta de ${label}. Inténtalo en unos minutos.`
    );
  }
  if (!cert) throw invalid(label);

  let claims;
  try {
    claims = jwt.verify(idToken, cert, {
      algorithms: ["RS256"],
      audience: projectId,
      issuer: `https://securetoken.google.com/${projectId}`,
      clockTolerance: 30,
    });
  } catch (error) {
    throw invalid(label);
  }

  const providerUserId = claims.firebase?.identities?.[signInProvider]?.[0];
  if (
    !claims.sub ||
    !providerUserId ||
    claims.firebase.sign_in_provider !== signInProvider
  ) {
    throw invalid(label);
  }

  const emailVerified =
    provider === "google" &&
    Boolean(claims.email) &&
    claims.email_verified === true;
  if (provider === "google" && !emailVerified) {
    throw new SocialLoginError(
      403,
      "SOCIAL_EMAIL_UNVERIFIED",
      "Tu cuenta de Google no tiene un correo verificado."
    );
  }

  return {
    provider,
    providerUserId: String(providerUserId),
    email: claims.email ? String(claims.email).trim().toLowerCase() : null,
    emailVerified,
    name: String(claims.name || "").trim(),
    picture: claims.picture || null,
  };
}

module.exports = { verifySocialToken, SocialLoginError };
