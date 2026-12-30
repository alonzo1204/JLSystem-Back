// Única fuente del secreto JWT. No existe valor por defecto.

// Valores de ejemplo o triviales que nunca deben firmar tokens
const INSECURE_SECRETS = new Set([
  "dev_secret_change_me",
  "secret",
  "secreto",
  "changeme",
  "change_me",
  "jwt_secret",
  "your_jwt_secret",
  "your-secret-key",
  "password",
  "123456",
  "supersecret",
]);

const RECOMMENDED_LENGTH = 32;

/**
 * Devuelve el secreto tal como está configurado (sin recortarlo, para no
 * invalidar tokens ya emitidos). Lanza un error si falta o es inseguro.
 * El mensaje nunca incluye el valor.
 */
function getJwtSecret() {
  const secret = process.env.JWT_SECRET;
  const normalized = String(secret || "").trim().toLowerCase();

  if (!normalized) {
    throw new Error("Configuración inválida: JWT_SECRET no está definido.");
  }

  if (INSECURE_SECRETS.has(normalized)) {
    throw new Error(
      "Configuración inválida: JWT_SECRET usa un valor conocido como inseguro."
    );
  }

  return secret;
}

// Se llama al arrancar: detiene la aplicación si la configuración no sirve.
function assertJwtConfig() {
  if (getJwtSecret().length < RECOMMENDED_LENGTH) {
    console.warn(
      `[JWT] JWT_SECRET tiene menos de ${RECOMMENDED_LENGTH} caracteres.`
    );
  }
}

module.exports = { getJwtSecret, assertJwtConfig };
