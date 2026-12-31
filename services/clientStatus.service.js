const Client = require("../models/client");
const { matchesSession } = require("../utils/sessionVersion");

/* Una cuenta desactivada, eliminada o con otra contraseña pierde el acceso */
exports.isClientActive = async (id, pv) => {
  const client = await Client.findByPk(id, {
    attributes: ["id", "isActive", "password"],
  });
  return (
    Boolean(client) &&
    client.isActive !== false &&
    matchesSession(pv, client.password)
  );
};
