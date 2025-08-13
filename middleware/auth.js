const jwt = require("jsonwebtoken");
const SECRET = process.env.JWT_SECRET || "dev_secret_change_me";

/* --- helpers --- */
const getToken = (req) => (req.headers.authorization || "").split(" ")[1];

/* Decodifica y adjunta req.user = { id, role, ... } */
const verifyToken = (req, res, next) => {
  const token = getToken(req);
  if (!token) return res.status(401).json({ message: "Token requerido" });

  try {
    const payload = jwt.verify(token, SECRET); // { id, role, ... }
    req.user = payload;
    return next();
  } catch (e) {
    return res.status(401).json({ message: "Token inválido" });
  }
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


module.exports = { verifyToken, verifyAdmin, verifyClient, verifyClientOrAdmin };
