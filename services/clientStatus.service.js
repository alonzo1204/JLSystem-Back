const Client = require("../models/client");

/* Una cuenta desactivada o eliminada pierde el acceso aunque su token siga vigente */
exports.isClientActive = async (id) => {
  const client = await Client.findByPk(id, { attributes: ["id", "isActive"] });
  return Boolean(client) && client.isActive !== false;
};
