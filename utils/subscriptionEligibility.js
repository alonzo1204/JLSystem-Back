// Qué compra puede recibir un NUEVO bonus de duplicación.
//
// Siempre se exige evidencia del momento de la compra (snapshot generado por
// el servidor). Después, según el estado actual de la suscripción:
//   CURRENT    -> sigue vigente
//   HISTORICAL -> venció de forma natural después de la compra (RN16)
const { isEligible } = require("./subscriptionStates");

const BENEFIT_STATUSES = Object.freeze(["active", "canceled_grace"]);
const BUSINESS_TIME_ZONE = "America/Lima";

// Margen entre los campos de fecha que se escriben al registrar la compra
const PURCHASE_TIME_TOLERANCE_MS = 5 * 60 * 1000;

// Marca que escribe la desactivación administrativa (DELETE /subscriptions/:id)
const DEACTIVATION_MARK = "[Eliminación lógica]";

// Motivos que un administrador debe revisar a mano
const REVIEW_REASONS = new Set([
  "HISTORICAL_EVIDENCE_MISSING",
  "SNAPSHOT_INCONSISTENT",
  "SNAPSHOT_NOT_PAID",
  "SNAPSHOT_STATUS_NOT_ELIGIBLE",
  "SUBSCRIPTION_NOT_PAID",
  "SUBSCRIPTION_ENDED_EARLY",
  "SUBSCRIPTION_OWNER_MISMATCH",
  "DUPLICATION_COUNTER_MISMATCH",
  "PURCHASE_EVENT_CHANGED",
  "LEGACY_NUMBERS_ALREADY_GENERATED",
  "UNRECORDED_BONUS_USAGE",
  "EXISTING_BONUS_MISMATCH",
  "SUBSCRIPTION_MISMATCH",
  "DUPLICATE_EVENT_USAGE",
  "REVERTED_USAGE_WITH_BONUS",
  "LOGGED_BONUS_MISSING",
  "AMBIGUOUS_SUBSCRIPTION",
  "RETROACTIVE_SUBSCRIPTION_EXPIRED",
]);

// Usos (eventos) que concede cada intervalo de plan
const LIMIT_BY_INTERVAL = Object.freeze({
  month: 1,
  quarter: 3,
  semester: 6,
  year: 12,
});

function getDuplicationLimitByPlan(plan) {
  const interval = String(plan?.interval || "").trim().toLowerCase();
  return LIMIT_BY_INTERVAL[interval] || 0;
}

function toTime(value) {
  return value ? new Date(value).getTime() : NaN;
}

// Comprueba que el snapshot acredite una suscripción pagada y vigente al comprar
function checkPurchaseEvidence(purchase, subscription) {
  const snapshot = purchase?.subscriptionSnapshot;
  const missing = { reason: "HISTORICAL_EVIDENCE_MISSING" };
  const inconsistent = { reason: "SNAPSHOT_INCONSISTENT" };

  if (!snapshot) return missing;

  if (snapshot.paymentValidated === false) {
    return { reason: "SNAPSHOT_NOT_PAID" };
  }
  if (snapshot.paymentValidated !== true || !snapshot.status) return missing;

  if (!BENEFIT_STATUSES.includes(snapshot.status)) {
    return { reason: "SNAPSHOT_STATUS_NOT_ELIGIBLE" };
  }

  if (!snapshot.id || !snapshot.clientId) return missing;

  if (
    Number(snapshot.id) !== Number(subscription.id) ||
    Number(snapshot.id) !== Number(purchase.subscriptionIdAtPurchase) ||
    Number(snapshot.clientId) !== Number(subscription.clientId)
  ) {
    return inconsistent;
  }

  const purchasedAt = toTime(snapshot.snapshotAt);
  const startAt = toTime(snapshot.startAt);
  const endAt = toTime(snapshot.endAt);

  if ([purchasedAt, startAt, endAt].some(Number.isNaN)) return missing;

  if (!(startAt <= purchasedAt && purchasedAt < endAt)) return inconsistent;

  // Sin ambas marcas de la compra la evidencia está incompleta
  for (const value of [purchase.subscriptionCheckedAt, purchase.createdAt]) {
    const time = toTime(value);

    if (Number.isNaN(time)) return missing;

    if (Math.abs(time - purchasedAt) > PURCHASE_TIME_TOLERANCE_MS) {
      return inconsistent;
    }
  }

  return { reason: null, purchasedAt, snapshotEndAt: endAt };
}

/**
 * @returns {{ reason: string|null, context: "CURRENT"|"HISTORICAL"|null }}
 * reason null significa que la suscripción puede conceder el beneficio.
 * El titular (DNI), el saldo y el bonus previo se comprueban aparte.
 */
function evaluateBenefitEligibility({ purchase, subscription, now = new Date() }) {
  const block = (reason) => ({ reason, context: null });

  if (!subscription) return block("SUBSCRIPTION_NOT_FOUND");

  const evidence = checkPurchaseEvidence(purchase, subscription);
  if (evidence.reason) return block(evidence.reason);

  if (subscription.paymentValidated !== true) {
    return block("SUBSCRIPTION_NOT_PAID");
  }

  const startAt = toTime(subscription.startAt);
  const endAt = toTime(subscription.endAt);
  const current = new Date(now).getTime();

  if ([startAt, endAt, current].some(Number.isNaN)) {
    return block("SUBSCRIPTION_INVALID_DATES");
  }

  // Renovación futura: nada antes de startAt
  if (startAt > current) return block("SUBSCRIPTION_NOT_IN_PERIOD");

  // Las fechas actuales también deben cubrir la compra
  if (!(startAt <= evidence.purchasedAt && evidence.purchasedAt < endAt)) {
    return block("SNAPSHOT_INCONSISTENT");
  }

  if (String(subscription.notes || "").includes(DEACTIVATION_MARK)) {
    return block("SUBSCRIPTION_DEACTIVATED");
  }

  if (
    BENEFIT_STATUSES.includes(subscription.status) &&
    isEligible(subscription, now)
  ) {
    return { reason: null, context: "CURRENT" };
  }

  if (![...BENEFIT_STATUSES, "canceled_expired"].includes(subscription.status)) {
    return block("SUBSCRIPTION_STATUS_NOT_ELIGIBLE");
  }

  // Vencimiento natural: llegó a su fin, nadie la acortó ni la cortó antes
  const cutBeforeEnd =
    subscription.status === "canceled_expired" &&
    !(toTime(subscription.canceledAt) >= endAt);

  if (endAt > current || endAt < evidence.snapshotEndAt || cutBeforeEnd) {
    return block("SUBSCRIPTION_ENDED_EARLY");
  }

  return { reason: null, context: "HISTORICAL" };
}

/**
 * Elegibilidad retroactiva: la compra es anterior a la suscripción, así que
 * no hay evidencia que exigirle. Se exige que la suscripción esté pagada y
 * efectiva AHORA. El evento seleccionado y el titular se comprueban aparte.
 */
function evaluateRetroactiveEligibility({ subscription, now = new Date() }) {
  const block = (reason) => ({ reason, context: null });

  if (!subscription) return block("SUBSCRIPTION_NOT_FOUND");
  if (subscription.paymentValidated !== true) {
    return block("SUBSCRIPTION_NOT_PAID");
  }
  if (String(subscription.notes || "").includes(DEACTIVATION_MARK)) {
    return block("SUBSCRIPTION_DEACTIVATED");
  }
  if (!BENEFIT_STATUSES.includes(subscription.status)) {
    return block("SUBSCRIPTION_STATUS_NOT_ELIGIBLE");
  }

  const startAt = toTime(subscription.startAt);
  const endAt = toTime(subscription.endAt);

  if (Number.isNaN(startAt) || Number.isNaN(endAt)) {
    return block("SUBSCRIPTION_INVALID_DATES");
  }
  if (startAt > new Date(now).getTime()) {
    return block("SUBSCRIPTION_NOT_IN_PERIOD");
  }
  if (!isEligible(subscription, now)) return block("SUBSCRIPTION_EXPIRED");

  return { reason: null, context: "RETROACTIVE" };
}

// Fecha AAAA-MM-DD en la zona horaria del negocio
function businessDate(now = new Date()) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: BUSINESS_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

/** Motivo por el que el evento ya no admite bonus nuevos, o null. */
function getEventBlockReason(event, now = new Date()) {
  if (
    event.status === false ||
    ["FINALIZED", "DRAWN"].includes(event.raffleStatus)
  ) {
    return "EVENT_CLOSED";
  }

  // endDate es solo fecha: el evento admite bonus hasta ese día inclusive
  if (event.endDate && String(event.endDate).slice(0, 10) < businessDate(now)) {
    return "EVENT_ENDED";
  }

  if (event.raffleMode === "LEGACY" && event.ticketsGenerated === true) {
    return "LEGACY_NUMBERS_ALREADY_GENERATED";
  }

  return null;
}

function requiresReview(reason) {
  return REVIEW_REASONS.has(reason);
}

module.exports = {
  BENEFIT_STATUSES,
  evaluateBenefitEligibility,
  evaluateRetroactiveEligibility,
  getEventBlockReason,
  getDuplicationLimitByPlan,
  businessDate,
  requiresReview,
};
