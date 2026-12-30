// Interruptor y evento actual de la retroactividad (RN12). Ambos son
// necesarios; ninguno afecta a los beneficios ordinarios.
const sequelize = require("../db/connection");
const Event = require("../models/event");
const RetroactiveBenefitSetting = require("../models/retroactiveBenefitSetting");
const { getEventBlockReason } = require("../utils/subscriptionEligibility");
const { ACTIONS, recordAudit } = require("./benefitAudit.service");
const { isBenefitSchemaReady } = require("./benefitSchema.service");
const { isQrOnly } = require("./eventModality.service");

function isRetroactiveEnabled() {
  return process.env.SUBSCRIPTION_RETROACTIVE_ENABLED === "true";
}

/**
 * Selección vigente, o null. Con `lock` impide que cambie hasta el final de
 * la transacción.
 */
async function getSelection({ transaction, lock = false } = {}) {
  if (!(await isBenefitSchemaReady(transaction))) return null;

  const row = await RetroactiveBenefitSetting.findByPk(1, {
    transaction,
    lock: lock ? transaction.LOCK.SHARE : undefined,
  });

  return row?.eventId ? row : null;
}

/** Motivo por el que el evento no admite retroactividad, o null. */
async function getSelectionBlockReason(event, transaction) {
  if (!event) return "EVENT_NOT_FOUND";
  if (await isQrOnly(event.id, transaction)) return "QR_ONLY_EVENT";
  return getEventBlockReason(event);
}

/** eventId null desactiva la selección. */
async function changeSelection({ eventId, adminId }) {
  return sequelize.transaction(async (transaction) => {
    if (!(await isBenefitSchemaReady(transaction))) {
      return { reason: "SCHEMA_NOT_READY" };
    }

    if (eventId !== null) {
      const event = await Event.findByPk(eventId, {
        transaction,
        lock: transaction.LOCK.UPDATE,
      });
      const reason = await getSelectionBlockReason(event, transaction);
      if (reason) return { reason };
    }

    const previous = await RetroactiveBenefitSetting.findByPk(1, {
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    const previousEventId = previous?.eventId ?? null;

    // Repetir la misma selección no reinicia changedAt
    await sequelize.query(
      `INSERT INTO "RetroactiveBenefitSettings"
         ("id", "eventId", "changedByAdminId", "changedAt")
       VALUES (1, :eventId, :adminId, :now)
       ON CONFLICT ("id") DO UPDATE
         SET "eventId" = EXCLUDED."eventId",
             "changedByAdminId" = EXCLUDED."changedByAdminId",
             "changedAt" = EXCLUDED."changedAt"
         WHERE "RetroactiveBenefitSettings"."eventId"
               IS DISTINCT FROM EXCLUDED."eventId"`,
      {
        replacements: { eventId, adminId: adminId ?? null, now: new Date() },
        transaction,
      }
    );

    if (previousEventId !== eventId) {
      let action = ACTIONS.EVENT_CHANGED;
      if (eventId === null) action = ACTIONS.EVENT_CLEARED;
      else if (previousEventId === null) action = ACTIONS.EVENT_SELECTED;

      await recordAudit(
        {
          action,
          adminId: adminId ?? null,
          eventId: eventId ?? previousEventId,
          targetType: "EVENT",
          targetId: eventId ?? previousEventId,
          details: { previousEventId, newEventId: eventId },
        },
        transaction
      );
    }

    return { reason: null };
  });
}

/** Estado completo para el administrador. */
async function describeSelection() {
  const schemaReady = await isBenefitSchemaReady();
  const row = schemaReady ? await RetroactiveBenefitSetting.findByPk(1) : null;
  const event = row?.eventId ? await Event.findByPk(row.eventId) : null;
  const blockReason = row?.eventId
    ? await getSelectionBlockReason(event)
    : "NO_EVENT_SELECTED";

  return {
    automationEnabled: isRetroactiveEnabled(),
    schemaReady,
    // true solo si hoy se concederían beneficios retroactivos
    operational: isRetroactiveEnabled() && schemaReady && !blockReason,
    blockReason,
    event: event
      ? { id: event.id, name: event.name, eventCode: event.eventCode }
      : null,
    changedByAdminId: row?.changedByAdminId ?? null,
    changedAt: row?.changedAt ?? null,
  };
}

module.exports = {
  isRetroactiveEnabled,
  getSelection,
  getSelectionBlockReason,
  changeSelection,
  describeSelection,
};
