const Client = require("../models/client");

/**
 * Indica si la petición puede ver datos de ese DNI: el administrador siempre,
 * el cliente solo si es el suyo. El DNI se lee de la base, no del token.
 */
async function canAccessDni(req, dni) {
  if (req.user?.role === "admin") return true;
  if (req.user?.role !== "client" || !dni) return false;

  const client = await Client.findByPk(req.user.id, { attributes: ["dni"] });
  return Boolean(client) && String(client.dni).trim() === String(dni).trim();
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

module.exports = { canAccessDni, verifyDniOwner };
