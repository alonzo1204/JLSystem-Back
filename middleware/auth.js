const jwt = require("jsonwebtoken");
const { getJwtSecret } = require("../config/jwt");
const clientStatus = require("../services/clientStatus.service");

/* --- helpers --- */
const getToken = (req) => (req.headers.authorization || "").split(" ")[1];

/* Decodifica y adjunta req.user = { id, role, ... } */
const verifyToken = async (req, res, next) => {
  const token = getToken(req);
  if (!token) return res.status(401).json({ message: "Token requerido" });

  try {
    const payload = jwt.verify(token, getJwtSecret()); // { id, role, ... }
    req.user = payload;
  } catch (e) {
    return res.status(401).json({ message: "Token inválido" });
  }

  try {
    if (
      req.user.role === "client" &&
      !(await clientStatus.isClientActive(req.user.id))
    ) {
      return res.status(401).json({ message: "Cuenta desactivada" });
    }
  } catch (e) {
    return next(e);
  }
  return next();
};

/* Rutas públicas: adjunta req.user si el token es válido; nunca rechaza */
const optionalAuth = (req, res, next) => {
  const token = getToken(req);

  if (token) {
    try {
      req.user = jwt.verify(token, getJwtSecret());
    } catch (e) {
      // Token ausente o inválido: se atiende como petición anónima
    }
  }

  return next();
};

/* Solo ADMIN */
const verifyAdmin = (req, res, next) => {
  return verifyToken(req, res, () => {
    if (req.user?.role === "admin") return next();
    return res.status(403).json({ message: "Solo administradores" });
  });
};

/* Solo CLIENT */
const verifyClient = (req, res, next) => {
  return verifyToken(req, res, () => {
    if (req.user?.role === "client") return next();
    return res.status(403).json({ message: "Acceso denegado (cliente)" });
  });
};

/* Admin O Client (cualquiera de los dos) */
const verifyClientOrAdmin = (req, res, next) => {
  return verifyToken(req, res, () => {
    const role = req.user?.role;
    if (role === "admin" || role === "client") return next();
    return res.status(403).json({ message: "No autorizado" });
  });
};

/* Admin, o el cliente dueño de :id */
const verifySelfOrAdmin = (req, res, next) => {
  return verifyClientOrAdmin(req, res, () => {
    if (req.user.role === "admin" || String(req.user.id) === req.params.id) {
      return next();
    }
    return res.status(403).json({ message: "No autorizado" });
  });
};

/* ==========================================================
   API KEY (PAYCAP WEBHOOK)
========================================================== */

const verifyApiKey = (req, res, next) => {

  const apiKey = req.header("x-api-key");

  if (!apiKey) {

    return res.status(401).json({

      success: false,

      message: "API Key requerida."

    });

  }

  if (apiKey !== process.env.PAYCAP_API_KEY) {

    return res.status(403).json({

      success: false,

      message: "API Key inválida."

    });

  }

  return next();

};


module.exports = { optionalAuth, verifyToken, verifyAdmin, verifyClient, verifyClientOrAdmin, verifySelfOrAdmin, verifyApiKey };
