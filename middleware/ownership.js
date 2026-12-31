const {
  getPurchaseAccess,
  canSeePurchase,
} = require("../services/purchaseAccess.service");

const FULL_ACCESS = { all: true };

/**
 * Acceso de la petición a las compras: total para el administrador; para el
 * cliente, el de su cuenta. El DNI se lee de la base, no del token.
 */
const accessOf = (req) => {
  if (req.user?.role === "admin") return FULL_ACCESS;
  if (req.user?.role !== "client") return null;
  return getPurchaseAccess(req.user.id);
};

const deny = (res) => res.status(403).json({ message: "No autorizado" });

/* Para rutas con :dni. Deja en req.access qué compras se pueden mostrar */
const verifyDniOwner = async (req, res, next) => {
  try {
    const access = await accessOf(req);
    // Comparación exacta: "123 " y "123" son cuentas distintas
    if (!access || (access !== FULL_ACCESS && access.dni !== req.params.dni)) {
      return deny(res);
    }
    req.access = access;
    return next();
  } catch (error) {
    return next(error);
  }
};

/* Para "mis datos": el DNI sale de la cuenta; se ignora el que envíe la URL */
const loadOwnAccess = async (req, res, next) => {
  try {
    req.access = await getPurchaseAccess(req.user.id);
    return req.access ? next() : deny(res);
  } catch (error) {
    return next(error);
  }
};

/** Un cliente solo ve los pases de compras que puede ver. */
async function canAccessPasses(req, passes) {
  const access = await accessOf(req);
  if (!access) return false;
  if (access === FULL_ACCESS) return true;
  return passes.every(
    (pass) =>
      String(pass.userDni) === access.dni &&
      canSeePurchase(access, pass.purchaseId)
  );
}

module.exports = { verifyDniOwner, loadOwnAccess, canAccessPasses };
