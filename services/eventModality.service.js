// Eventos exclusivamente QR: sin números de sorteo ni bonus.
const Event = require("../models/event");
const EventModality = require("../models/eventModality");
const RaffleNumber = require("../models/RaffleNumber");
const { isBenefitSchemaReady } = require("./benefitSchema.service");

async function isQrOnly(eventId, transaction) {
  if (!(await isBenefitSchemaReady(transaction))) return false;

  const modality = await EventModality.findByPk(eventId, { transaction });
  return modality?.qrOnly === true;
}

/** @returns motivo por el que no se puede cambiar, o null si se guardó */
async function setQrOnly({ eventId, qrOnly, adminId, transaction }) {
  if (!(await isBenefitSchemaReady(transaction))) return "SCHEMA_NOT_READY";

  // Serializa con las asignaciones, que también bloquean el evento
  await Event.findByPk(eventId, {
    transaction,
    lock: transaction.LOCK.UPDATE,
  });

  if (qrOnly) {
    const assigned = await RaffleNumber.count({
      where: { eventId, status: "ASSIGNED" },
      transaction,
    });
    // LEGACY guarda sus números sin marcarlos como ASSIGNED
    const event = await Event.findByPk(eventId, { transaction });

    if (assigned > 0 || event.ticketsGenerated) {
      return "EVENT_HAS_RAFFLE_NUMBERS";
    }
  }

  await EventModality.upsert(
    { eventId, qrOnly, changedByAdminId: adminId ?? null },
    { transaction }
  );
  return null;
}

module.exports = { isQrOnly, setQrOnly };
