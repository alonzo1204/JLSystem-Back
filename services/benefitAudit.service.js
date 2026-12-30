// Auditoría administrativa de beneficios.
const SubscriptionBenefitAudit = require("../models/subscriptionBenefitAudit");
const { isBenefitAdminSchemaReady } = require("./benefitSchema.service");

const ACTIONS = Object.freeze({
  EVENT_SELECTED: "EVENT_SELECTED",
  EVENT_CHANGED: "EVENT_CHANGED",
  EVENT_CLEARED: "EVENT_CLEARED",
  REPROCESS: "REPROCESS",
  TASK_RETRY: "TASK_RETRY",
  REVIEW_RESOLVED: "REVIEW_RESOLVED",
  REVIEW_DISMISSED: "REVIEW_DISMISSED",
  REVIEW_REOPENED: "REVIEW_REOPENED",
  NOTIFICATION_RETRY: "NOTIFICATION_RETRY",
  DUPLICATION_LIMIT_CONFIRMED: "DUPLICATION_LIMIT_CONFIRMED",
});

/** Con `transaction`, la operación y su registro se guardan o fallan juntos. */
async function recordAudit(entry, transaction) {
  if (!(await isBenefitAdminSchemaReady(transaction))) {
    console.warn(`[AUDITORÍA] ${entry.action} sin registrar: faltan tablas`);
    return null;
  }
  return SubscriptionBenefitAudit.create(entry, { transaction });
}

module.exports = { ACTIONS, recordAudit };
