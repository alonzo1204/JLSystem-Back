// Límites por IP. En memoria: suficiente con una sola instancia.
const { rateLimit } = require("express-rate-limit");

const MINUTE = 60 * 1000;

const limiter = (windowMs, limit, extra = {}) =>
  rateLimit({
    windowMs,
    limit,
    standardHeaders: true,
    legacyHeaders: false,
    message: { message: "Demasiados intentos. Espera unos minutos." },
    ...extra,
  });

module.exports = {
  // Solo cuentan los intentos fallidos
  loginLimiter: limiter(15 * MINUTE, 10, { skipSuccessfulRequests: true }),
  // Envían correos o crean cuentas
  accountLimiter: limiter(60 * MINUTE, 15),
  // Consultas públicas por DNI: evita recorrer DNIs en masa
  lookupLimiter: limiter(MINUTE, 40),
};
