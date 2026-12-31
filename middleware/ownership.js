const Client = require("../models/client");

/**
 * Indica si la petición puede ver datos de ese DNI: el administrador siempre,
 * el cliente solo si es el suyo. El DNI se lee de la base, no del token.
 */
async function canAccessDni(req, dni) {
  if (req.user?.role === "admin") return true;
  if (req.user?.role !== "client" || !dni) return false;

  // Comparación exacta: "123 " y "123" son cuentas distintas
  return (await getOwnDni(req)) === String(dni);
}

/** DNI de la cuenta que hace la petición, o null. */
async function getOwnDni(req) {
  const client = await Client.findByPk(req.user.id, { attributes: ["dni"] });
  return client?.dni ? String(client.dni) : null;
}

/* Para rutas con :dni */
const verifyDniOwner = async (req, res, next) => {
  try {
    if (await canAccessDni(req, req.params.dni)) return next();
    return res.status(403).json({ message: "No autorizado" });
  } catch (error) {
    return next(error);
  }
};

/* Para "mis datos": el DNI sale de la cuenta; se ignora el que envíe la URL */
const loadOwnDni = async (req, res, next) => {
  try {
    req.ownDni = await getOwnDni(req);
    if (req.ownDni) return next();
    return res.status(403).json({ message: "No autorizado" });
  } catch (error) {
    return next(error);
  }
};

module.exports = { canAccessDni, verifyDniOwner, loadOwnDni };
