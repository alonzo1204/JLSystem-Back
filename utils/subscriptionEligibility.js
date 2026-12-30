// Regla única: qué suscripción puede conceder NUEVOS beneficios de duplicación.
const { isEligible } = require("./subscriptionStates");

const BENEFIT_STATUSES = Object.freeze(["active", "canceled_grace"]);

/**
 * Motivo por el que la suscripción (estado actual) no puede conceder beneficios,
 * o null si puede.
 */
function getBenefitBlockReason(subscription, now = new Date()) {
  if (!subscription) return "SUBSCRIPTION_NOT_FOUND";

  if (subscription.paymentValidated !== true) return "SUBSCRIPTION_NOT_PAID";

  if (!BENEFIT_STATUSES.includes(subscription.status)) {
    return "SUBSCRIPTION_STATUS_NOT_ELIGIBLE";
  }

  try {
    return isEligible(subscription, now) ? null : "SUBSCRIPTION_NOT_IN_PERIOD";
  } catch (error) {
    return "SUBSCRIPTION_INVALID_DATES";
  }
}

/**
 * Motivo por el que el snapshot guardado en la compra no la habilita, o null.
 * Los snapshots sin estos datos no bloquean: decide el estado actual.
 */
function getSnapshotBlockReason(snapshot) {
  if (!snapshot) return null;

  if (snapshot.paymentValidated === false) return "SNAPSHOT_NOT_PAID";

  if (snapshot.status && !BENEFIT_STATUSES.includes(snapshot.status)) {
    return "SNAPSHOT_STATUS_NOT_ELIGIBLE";
  }

  return null;
}

module.exports = {
  BENEFIT_STATUSES,
  getBenefitBlockReason,
  getSnapshotBlockReason,
};
