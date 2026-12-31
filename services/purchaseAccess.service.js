// Qué compras puede ver un cliente.
//
// Registrarse no demuestra que el DNI sea propio. Por eso, mientras el DNI no
// esté aprobado, la cuenta ve solo las compras hechas con su correo verificado
// y las que generó su propia suscripción.
const { Op, fn, col, where: sqlWhere, QueryTypes } = require("sequelize");
const sequelize = require("../db/connection");
const Client = require("../models/client");
const ClientDniVerification = require("../models/clientDniVerification");
const Subscription = require("../models/subscription");
const User = require("../models/user");
const { normalizeEmail } = require("./ticketRecipients.service");

const hasVerifiedDni = async ({ id, dni }) =>
  Boolean(
    await ClientDniVerification.findOne({ where: { clientId: id, dni } })
  );

/** { dni, all, email, purchaseIds } o null si la cuenta no tiene DNI. */
async function getPurchaseAccess(clientId) {
  const client = await Client.findByPk(clientId, {
    attributes: ["id", "dni", "email", "isVerified"],
  });
  if (!client?.dni) return null;

  const access = {
    dni: String(client.dni),
    all: await hasVerifiedDni(client),
    email: client.isVerified === true ? normalizeEmail(client.email) : null,
    purchaseIds: new Set(),
  };
  if (access.all) return access;

  const subscriptions = await Subscription.findAll({
    where: { clientId: client.id },
    attributes: ["id"],
  });
  const subscriptionIds = subscriptions.map(({ id }) => id);
  const purchases = await User.findAll({
    where: {
      dni: access.dni,
      [Op.or]: [
        { subIdSnapshot: subscriptionIds },
        { isSubscriptionBonus: true, subscriptionIdAtPurchase: subscriptionIds },
        ...(access.email
          ? [sqlWhere(fn("LOWER", fn("TRIM", col("email"))), access.email)]
          : []),
      ],
    },
    attributes: ["id"],
  });
  for (const { id } of purchases) access.purchaseIds.add(Number(id));
  return access;
}

const canSeePurchase = (access, purchaseId) =>
  access.all ||
  (purchaseId != null && access.purchaseIds.has(Number(purchaseId)));

/* Los números antiguos pueden no estar enlazados a su compra */
const canSeeTicket = (access, { userId, email }) =>
  canSeePurchase(access, userId) ||
  (access.email !== null && normalizeEmail(email) === access.email);

/** Para el perfil: si el DNI está aprobado y si hay compras que no se muestran. */
async function getDniStatus(clientId) {
  const access = await getPurchaseAccess(clientId);
  if (!access) return { dniVerified: false, hasHiddenPurchases: false };
  if (access.all) return { dniVerified: true, hasHiddenPurchases: false };

  const hidden = await User.count({
    where: {
      dni: access.dni,
      id: { [Op.notIn]: [...access.purchaseIds] },
    },
  });
  return { dniVerified: false, hasHiddenPurchases: hidden > 0 };
}

/** Cuentas sin aprobar cuyo DNI tiene compras que no pueden ver. */
const listPendingReviews = () =>
  sequelize.query(
    `SELECT c."id", c."firstName", c."lastName", c."dni", c."email", c."phone",
            c."createdAt",
            JSON_AGG(JSON_BUILD_OBJECT(
              'id', u."id", 'eventId', u."eventId",
              'firstName', u."firstName", 'lastName', u."lastName",
              'email', u."email", 'phone', u."phone",
              'createdAt', u."createdAt"
            ) ORDER BY u."id") AS "hiddenPurchases"
       FROM "Clients" c
       JOIN "Users" u ON u."dni" = c."dni"
      WHERE NOT EXISTS (
              SELECT 1 FROM "ClientDniVerifications" v
               WHERE v."clientId" = c."id" AND v."dni" = c."dni")
        AND c."isActive" IS NOT FALSE
        AND NOT (c."isVerified" IS TRUE
                 AND LOWER(TRIM(COALESCE(u."email", ''))) = LOWER(TRIM(c."email")))
        AND NOT EXISTS (
              SELECT 1 FROM "Subscriptions" s
               WHERE s."clientId" = c."id"
                 AND (s."id" = u."subIdSnapshot"
                      OR (u."isSubscriptionBonus"
                          AND s."id" = u."subscriptionIdAtPurchase")))
      GROUP BY c."id"
      ORDER BY c."createdAt" DESC`,
    { type: QueryTypes.SELECT }
  );

module.exports = {
  getPurchaseAccess,
  canSeePurchase,
  canSeeTicket,
  getDniStatus,
  listPendingReviews,
};
