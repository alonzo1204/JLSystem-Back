const crypto = require("node:crypto");
const jwt = require("jsonwebtoken");
const { getJwtSecret } = require("../config/jwt");
const clientStatus = require("../services/clientStatus.service");
const adminStatus = require("../services/adminStatus.service");

/* --- helpers --- */
const getToken = (req) => (req.headers.authorization || "").split(" ")[1];
const decode = (token) =>
  jwt.verify(token, getJwtSecret(), { algorithms: ["HS256"] }); // { id, role, pv }

/* La cuenta debe seguir existiendo, activa y con la misma contraseña */
const isSessionValid = ({ id, role, pv }) =>
  role === "client"
    ? clientStatus.isClientActive(id, pv)
    : adminStatus.isAdminActive(id, role, pv);

/* Decodifica y adjunta req.user = { id, role, ... } */
const verifyToken = async (req, res, next) => {
  const token = getToken(req);
  if (!token) return res.status(401).json({ message: "Token requerido" });

  let payload;
  try {
    payload = decode(token);
  } catch (e) {
    return res.status(401).json({ message: "Token inválido" });
  }

  try {
    if (!(await isSessionValid(payload))) {
      return res
        .status(401)
        .json({ message: "Tu sesión ya no es válida. Inicia sesión de nuevo." });
    }
  } catch (e) {
    return next(e);
  }

  req.user = payload;
  return next();
};

/* Rutas públicas: adjunta req.user si la sesión es válida; nunca rechaza */
const optionalAuth = async (req, res, next) => {
  const token = getToken(req);

  if (token) {
    try {
      const payload = decode(token);
      if (await isSessionValid(payload)) req.user = payload;
    } catch (e) {
      // Sesión ausente o inválida: se atiende como petición anónima
    }
  }

  return next();
};

/* Solo ADMIN */
const verifyAdmin = (req, res, next) => {
  return verifyToken(req, res, (error) => {
    if (error) return next(error);
    if (req.user?.role === "admin") return next();
    return res.status(403).json({ message: "Solo administradores" });
  });
};

/* Solo CLIENT */
const verifyClient = (req, res, next) => {
  return verifyToken(req, res, (error) => {
    if (error) return next(error);
    if (req.user?.role === "client") return next();
    return res.status(403).json({ message: "Acceso denegado (cliente)" });
  });
};

/* Admin O Client (cualquiera de los dos) */
const verifyClientOrAdmin = (req, res, next) => {
  return verifyToken(req, res, (error) => {
    if (error) return next(error);
    const role = req.user?.role;
    if (role === "admin" || role === "client") return next();
    return res.status(403).json({ message: "No autorizado" });
  });
};

/* Admin, o el cliente dueño de :id */
const verifySelfOrAdmin = (req, res, next) => {
  return verifyClientOrAdmin(req, res, (error) => {
    if (error) return next(error);
    if (req.user.role === "admin" || String(req.user.id) === req.params.id) {
      return next();
    }
    return res.status(403).json({ message: "No autorizado" });
  });
};

/* ==========================================================
   API KEY (PAYCAP WEBHOOK)
========================================================== */

const digest = (value) => crypto.createHash("sha256").update(value).digest();

const verifyApiKey = (req, res, next) => {
  const apiKey = req.header("x-api-key");
  if (!apiKey) {
    return res
      .status(401)
      .json({ success: false, message: "API Key requerida." });
  }

  // Comparación en tiempo constante. Sin clave configurada se rechaza todo
  const expected = process.env.PAYCAP_API_KEY;
  if (!expected || !crypto.timingSafeEqual(digest(apiKey), digest(expected))) {
    return res.status(403).json({ success: false, message: "API Key inválida." });
  }

  return next();
};

module.exports = { optionalAuth, verifyToken, verifyAdmin, verifyClient, verifyClientOrAdmin, verifySelfOrAdmin, verifyApiKey };
