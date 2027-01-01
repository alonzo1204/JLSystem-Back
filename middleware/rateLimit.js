// Límites por IP. En memoria: suficiente con una sola instancia.
const { isIP } = require("node:net");
const { rateLimit } = require("express-rate-limit");

const MINUTE = 60 * 1000;

// Railway pone un proxy intermedio delante: req.ip sería la suya, compartida por
// muchos visitantes. X-Real-IP la escribe su borde y pisa la que mande el cliente.
const clientKey = (req) => {
  const realIp = String(req.headers["x-real-ip"] || "").trim();
  return isIP(realIp) ? realIp : req.ip;
};

const limiter = (windowMs, limit, extra = {}) =>
  rateLimit({
    windowMs,
    limit,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: clientKey,
    message: { message: "Demasiados intentos. Espera unos minutos." },
    ...extra,
  });

module.exports = {
  // Solo cuentan los intentos fallidos
  loginLimiter: limiter(15 * MINUTE, 10, { skipSuccessfulRequests: true }),
  // Envían correos o crean cuentas
  accountLimiter: limiter(60 * MINUTE, 15),
  // Registro público de compras. Holgado: varias personas comparten IP móvil
  purchaseLimiter: limiter(10 * MINUTE, 60, {
    skip: (req) => req.user?.role === "admin",
  }),
  // Anuncios de motos enviados o corregidos por clientes
  submissionLimiter: limiter(60 * MINUTE, 30),
  // Tope general por IP para toda la API
  globalLimiter: limiter(MINUTE, 600),
};
