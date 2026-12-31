const Admin = require("../models/admin");
const { matchesSession } = require("../utils/sessionVersion");

/* Un administrador eliminado, con otro rol u otra contraseña pierde el acceso */
exports.isAdminActive = async (id, role, pv) => {
  if (!id || !role) return false;
  const admin = await Admin.findByPk(id, {
    attributes: ["id", "role", "password"],
  });
  return (
    Boolean(admin) &&
    admin.role === role &&
    matchesSession(pv, admin.password)
  );
};
