// Dos suscripciones efectivas a la vez hacen ambiguo cuál concede el beneficio
// (AMBIGUOUS_SUBSCRIPTION). Las operaciones nuevas no deben crear ese cruce.
//
// Una renovación que empieza justo cuando termina la anterior no se cruza.
const { Op } = require("sequelize");

const Subscription = require("../models/subscription");

/** ¿Concede beneficios durante su periodo? Una cancelada en gracia pagada, sí. */
function grantsBenefits(subscription) {
  return (
    subscription.status === "active" ||
    (subscription.status === "canceled_grace" &&
      subscription.paymentValidated === true)
  );
}

/**
 * Otra suscripción del cliente que concede beneficios en ese periodo, o null.
 * Debe llamarse con el cliente ya bloqueado en la misma transacción.
 */
async function findOverlap({ subscription, startAt, endAt, transaction }) {
  if (!subscription.clientId) return null;

  return Subscription.findOne({
    where: {
      clientId: subscription.clientId,
      id: { [Op.ne]: subscription.id },
      [Op.or]: [
        { status: "active" },
        { status: "canceled_grace", paymentValidated: true },
      ],
      startAt: { [Op.lt]: endAt },
      endAt: { [Op.gt]: startAt },
    },
    order: [
      ["startAt", "DESC"],
      ["id", "DESC"],
    ],
    transaction,
    lock: transaction.LOCK.UPDATE,
  });
}

module.exports = { findOverlap, grantsBenefits };
