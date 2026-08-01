// utils/subscriptionStates.js
const { addInterval } = require("../utils/subscriptionDate");

// utils/subscriptionStates.js

function parseSubscriptionDates(sub) {
  const start = new Date(sub.startAt);
  const end = new Date(sub.endAt);

  if (Number.isNaN(start.getTime())) {
    throw new Error("La suscripción tiene un startAt inválido");
  }

  if (Number.isNaN(end.getTime())) {
    throw new Error("La suscripción tiene un endAt inválido");
  }

  return { start, end };
}

/**
 * Retorna el estado efectivo según el estado almacenado
 * y la ventana temporal de la suscripción.
 *
 * Esta función no modifica ni guarda la suscripción.
 */
function eligibilityState(sub, anchor = new Date()) {
  const currentDate = new Date(anchor);

  if (Number.isNaN(currentDate.getTime())) {
    throw new Error("La fecha anchor es inválida");
  }

  const { start, end } = parseSubscriptionDates(sub);

  const hasStarted = start <= currentDate;
  const hasExpired = end <= currentDate;
  const withinPeriod = hasStarted && !hasExpired;

  switch (sub.status) {
    case "active":
      if (!hasStarted) return "NOT_STARTED";
      return withinPeriod ? "ACTIVE" : "EXPIRED";

    case "past_due":
      if (!hasStarted) return "NOT_STARTED";
      return withinPeriod ? "PAST_DUE" : "EXPIRED";

    case "canceled_grace":
      if (!hasStarted) return "NOT_STARTED";
      return withinPeriod
        ? "CANCELED_GRACE"
        : "CANCELED_EXPIRED";

    case "canceled_expired":
      return "CANCELED_EXPIRED";

    case "pending_validation":
      return hasExpired
        ? "CANCELED_EXPIRED"
        : "PENDING";

    default:
      return "UNKNOWN";
  }
}

/**
 * Elegibles para beneficios y auto-enroll:
 * - active dentro de la vigencia
 * - canceled_grace dentro de la vigencia
 */
function isEligible(sub, anchor = new Date()) {
  const state = eligibilityState(sub, anchor);

  return (
    state === "ACTIVE" ||
    state === "CANCELED_GRACE"
  );
}

/**
 * Normaliza el estado según endAt.
 *
 * Importante:
 * esta función modifica el objeto en memoria,
 * pero NO lo guarda en la base de datos.
 *
 * Después de llamarla debe ejecutarse:
 * await sub.save();
 */
function normalizeByTime(sub, now = new Date()) {
  const currentDate = new Date(now);

  if (Number.isNaN(currentDate.getTime())) {
    throw new Error("La fecha actual es inválida");
  }

  const { end } = parseSubscriptionDates(sub);

  if (end > currentDate) {
    return sub;
  }

  if (
    [
      "active",
      "past_due",
      "pending_validation",
      "canceled_grace",
    ].includes(sub.status)
  ) {
    sub.status = "canceled_expired";
    sub.autoRenew = false;
    sub.canceledAt = sub.canceledAt || currentDate;
  }

  return sub;
}

/**
 * Activa después de validar el pago.
 *
 * Esta función no debe activar una suscripción vencida.
 * El servicio debe ejecutar normalizeByTime antes.
 */
function activateFromValidation(sub) {
  sub.paymentValidated = true;
  sub.status = "active";
  sub.canceledAt = null;

  return sub;
}

/**
 * Cancela según el tiempo restante.
 *
 * Si todavía queda vigencia:
 * canceled_grace
 *
 * Si ya terminó:
 * canceled_expired
 */
function cancelNow(sub, now = new Date()) {
  const currentDate = new Date(now);

  if (Number.isNaN(currentDate.getTime())) {
    throw new Error("La fecha de cancelación es inválida");
  }

  const { end } = parseSubscriptionDates(sub);

  sub.autoRenew = false;
  sub.canceledAt = currentDate;
  sub.status =
    currentDate < end
      ? "canceled_grace"
      : "canceled_expired";

  return sub;
}

module.exports = {
  eligibilityState,
  isEligible,
  normalizeByTime,
  activateFromValidation,
  cancelNow,
};

module.exports = { eligibilityState, isEligible, normalizeByTime, activateFromValidation, cancelNow };
