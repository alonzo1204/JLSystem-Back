const crypto = require("node:crypto");
const bcrypt = require("bcrypt");
const { Op, fn, col, where: sqlWhere, UniqueConstraintError } = require("sequelize");
const sequelize = require("../db/connection");
const Client = require("../models/client");
const ClientIdentity = require("../models/clientIdentity");

// Nadie la conoce: para usar contraseña, el cliente la pide por correo
const unusablePassword = () =>
  bcrypt.hash(crypto.randomBytes(32).toString("hex"), 10);

const identityOf = ({ provider, providerUserId }) => ({ provider, providerUserId });

/* Los correos se guardaron como se escribieron: "Ana@x.com" es la misma cuenta */
async function findByEmail(email, transaction) {
  const clients = await Client.findAll({
    where: sqlWhere(fn("LOWER", fn("TRIM", col("email"))), email),
    order: [["id", "ASC"]],
    lock: transaction.LOCK.UPDATE,
    transaction,
  });
  const verified = clients.filter((client) => client.isVerified);
  if (verified.length > 1 || (!verified.length && clients.length > 1)) {
    return { ambiguous: true };
  }
  return { client: verified[0] || clients[0] || null };
}

/**
 * Cuenta que corresponde a una identidad ya validada. La primera vez la enlaza
 * con la cuenta que tenga ese correo, solo si el proveedor lo garantiza.
 * Devuelve { client }, { client: null } si no hay cuenta, o { ambiguous: true }.
 */
async function resolveClient(profile) {
  const linked = await ClientIdentity.findOne({ where: identityOf(profile) });
  if (linked) return { client: await Client.findByPk(linked.clientId) };
  if (!profile.emailVerified) return { client: null };

  const password = await unusablePassword();
  return sequelize.transaction(async (transaction) => {
    const found = await findByEmail(profile.email, transaction);
    const { client } = found;
    if (!client || client.isActive === false) return found;

    // Otra cuenta del mismo proveedor ya enlazada no se reemplaza
    const [identity] = await ClientIdentity.findOrCreate({
      where: { clientId: client.id, provider: profile.provider },
      defaults: { providerUserId: profile.providerUserId },
      transaction,
    });
    if (identity.providerUserId !== profile.providerUserId) {
      return { ambiguous: true };
    }

    // Sin verificar, la pudo crear cualquiera con este correo: su contraseña y
    // sus otros accesos dejan de servir
    if (!client.isVerified) {
      await ClientIdentity.destroy({
        where: { clientId: client.id, id: { [Op.ne]: identity.id } },
        transaction,
      });
      await client.update(
        { isVerified: true, password, tempPasswordExpires: null },
        { transaction }
      );
      return { client, claimed: true };
    }
    return { client };
  });
}

/** Crea la cuenta y su identidad. Devuelve null si el correo o el DNI existen. */
async function createClient(profile, data) {
  const password = await unusablePassword();
  try {
    return await sequelize.transaction(async (transaction) => {
      const { client: existing, ambiguous } = await findByEmail(
        profile.email,
        transaction
      );
      if (existing || ambiguous) return null;

      const client = await Client.create(
        {
          ...data,
          email: profile.email,
          password,
          isVerified: profile.emailVerified,
        },
        { transaction }
      );
      await ClientIdentity.create(
        { clientId: client.id, ...identityOf(profile) },
        { transaction }
      );
      return client;
    });
  } catch (error) {
    if (error instanceof UniqueConstraintError) return null;
    throw error;
  }
}

module.exports = { resolveClient, createClient };
