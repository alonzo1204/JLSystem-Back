const crypto = require("node:crypto");
const { getJwtSecret } = require("../config/jwt");

/**
 * Huella de la contraseña guardada. Viaja en el token (pv): al cambiar la
 * contraseña deja de coincidir y se cierran las sesiones abiertas.
 */
const sessionVersion = (passwordHash) =>
  crypto
    .createHmac("sha256", getJwtSecret())
    .update(String(passwordHash))
    .digest("hex")
    .slice(0, 16);

// Los tokens emitidos antes de existir pv valen hasta que venzan
const matchesSession = (pv, passwordHash) =>
  pv === undefined || pv === sessionVersion(passwordHash);

module.exports = { sessionVersion, matchesSession };
