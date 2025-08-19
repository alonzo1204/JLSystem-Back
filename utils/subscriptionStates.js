// utils/subscriptionStates.js
const { addInterval } = require("../utils/subscriptionDate");

function eligibilityState(sub, anchor = new Date()) {
  const start = new Date(sub.startAt);
  const end   = new Date(sub.endAt);
  const within = start <= anchor && anchor < end;

  switch (sub.status) {
    case "active":          return within ? "ACTIVE" : "EXPIRED";
    case "past_due":        return within ? "PAST_DUE" : "EXPIRED";
    case "canceled_grace":  return within ? "CANCELED_GRACE" : "CANCELED_EXPIRED";
    case "canceled_expired":return "CANCELED_EXPIRED";
    case "pending_validation": return "PENDING";
    default: return "UNKNOWN";
  }
}

// elegibles para auto-enroll: ACTIVE + CANCELED_GRACE
function isEligible(sub, anchor = new Date()) {
  const s = eligibilityState(sub, anchor);
  return s === "ACTIVE" || s === "CANCELED_GRACE";
}

// normalizar según tiempo (llamar en cron diario o en endpoints críticos)
function normalizeByTime(sub, now = new Date()) {
  // Si ya pasó endAt
  if (now >= new Date(sub.endAt)) {
    if (["active", "past_due", "pending_validation"].includes(sub.status)) {
      sub.status = "canceled_expired"; // periodo terminó
      sub.autoRenew = false;
      sub.canceledAt = sub.canceledAt || now;
    }
    if (sub.status === "canceled_grace") {
      sub.status = "canceled_expired";
    }
  }
  return sub;
}

// activar tras validar pago
function activateFromValidation(sub) {
  sub.paymentValidated = true;
  sub.status = "active";
  sub.canceledAt = null;
  // Si quieres recomputar periodo desde validación: usar new Date() como start
  // sub.startAt = new Date();
  // sub.endAt = addInterval(sub.startAt, sub.Plan.interval, sub.Plan.intervalCount);
  return sub;
}

// cancelar => estado depende del tiempo restante
function cancelNow(sub, now = new Date()) {
  sub.autoRenew = false;
  sub.canceledAt = now;
  sub.status = now < new Date(sub.endAt) ? "canceled_grace" : "canceled_expired";
  return sub;
}

module.exports = { eligibilityState, isEligible, normalizeByTime, activateFromValidation, cancelNow };
