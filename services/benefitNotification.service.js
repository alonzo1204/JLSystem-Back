// Aviso por correo de los bonus concedidos fuera de la validación de compra.
//
// El motor guarda el aviso en la misma transacción que el bonus: si se
// revierte, no hay aviso. El envío ocurre después del commit y su fallo nunca
// afecta al bonus.
//
// Gmail no ofrece idempotencia. Si el proceso cae durante un envío no se sabe
// si llegó a salir: queda UNCERTAIN y solo un administrador puede repetirlo.
const crypto = require("node:crypto");
const { QueryTypes } = require("sequelize");

const sequelize = require("../db/connection");
const Client = require("../models/client");
const Event = require("../models/event");
const RaffleNumber = require("../models/RaffleNumber");
const SubscriptionBenefitNotification = require("../models/subscriptionBenefitNotification");
const User = require("../models/user");
const emailHelper = require("../utils/emailHelper");
const { UNVERIFIED_RECIPIENT, saveReview } = require("./benefitReview.service");
const { isBenefitAdminSchemaReady } = require("./benefitSchema.service");
const { verifiedEmailOf } = require("./ticketRecipients.service");

// Margen para reunir en un correo las compras de una misma ejecución
const GROUPING_MS = 60 * 1000;
const LEASE_MS = 10 * 60 * 1000;
const POLL_MS = 30 * 1000;
const RETRY_BASE_MS = 60 * 1000;
const MAX_ATTEMPTS = 5;
const MAX_EMAILS_PER_CYCLE = 20;

/** Un aviso por bonus: el índice único impide repetirlo. */
async function enqueueBonusNotification({ bonus, clientId }, transaction) {
  if (!(await isBenefitAdminSchemaReady(transaction))) return;

  await SubscriptionBenefitNotification.bulkCreate(
    [
      {
        bonusUserId: bonus.id,
        purchaseId: bonus.subscriptionBonusOfUserId,
        eventId: bonus.eventId,
        clientId,
        runAt: new Date(Date.now() + GROUPING_MS),
      },
    ],
    { ignoreDuplicates: true, transaction }
  );
}

function expireLeases() {
  return sequelize.query(
    `UPDATE "SubscriptionBenefitNotifications"
     SET "status" = 'UNCERTAIN', "leaseToken" = NULL, "leaseUntil" = NULL,
         "lastError" = 'El proceso se interrumpió durante el envío',
         "updatedAt" = :now
     WHERE "status" = 'SENDING' AND "leaseUntil" < :now`,
    { replacements: { now: new Date() } }
  );
}

// Toma todos los avisos pendientes de un cliente y evento
async function claimGroup() {
  const now = new Date();
  const token = crypto.randomUUID();

  const rows = await sequelize.query(
    `WITH due AS (
       SELECT "eventId", "clientId" FROM "SubscriptionBenefitNotifications"
       WHERE "status" = 'PENDING' AND "runAt" <= :now
       ORDER BY "runAt", "id" LIMIT 1
       FOR UPDATE SKIP LOCKED
     ), grouped AS (
       SELECT n."id" FROM "SubscriptionBenefitNotifications" n
       JOIN due ON due."eventId" = n."eventId"
               AND due."clientId" = n."clientId"
       WHERE n."status" = 'PENDING'
       FOR UPDATE OF n SKIP LOCKED
     )
     UPDATE "SubscriptionBenefitNotifications" t
     SET "status" = 'SENDING', "leaseToken" = :token, "leaseUntil" = :until,
         "attempts" = t."attempts" + 1, "updatedAt" = :now
     FROM grouped WHERE t."id" = grouped."id"
     RETURNING t.*`,
    {
      replacements: { now, token, until: new Date(now.getTime() + LEASE_MS) },
      type: QueryTypes.SELECT,
    }
  );

  return { token, rows };
}

const release = (token, values, ids, transaction) =>
  SubscriptionBenefitNotification.update(
    { leaseToken: null, leaseUntil: null, ...values },
    { where: { leaseToken: token, ...(ids && { id: ids }) }, transaction }
  );

// Reintentar no serviría hasta que se verifique el correo: el aviso falla ya
// y cada compra queda en revisión
function rejectUnverified(token, bonuses) {
  return sequelize.transaction(async (transaction) => {
    await release(
      token,
      { status: "FAILED", lastError: UNVERIFIED_RECIPIENT },
      undefined,
      transaction
    );
    for (const bonus of bonuses) {
      await saveReview(
        {
          purchaseId: bonus.subscriptionBonusOfUserId,
          reason: UNVERIFIED_RECIPIENT,
          source: "NOTIFICATION",
          subscriptionId: Number(bonus.subscriptionIdAtPurchase),
          eventId: bonus.eventId,
        },
        transaction
      );
    }
  });
}

// El error del proveedor puede citar la dirección del destinatario
const cleanError = (error) =>
  String(error?.message || error)
    .replace(/[^\s<>"']+@[^\s<>"']+/g, "[correo]")
    .slice(0, 500);

/** @returns true si el correo salió; false si no había nada que enviar */
async function sendGroup({ token, rows }) {
  const bonuses = await User.findAll({
    where: {
      id: rows.map((row) => row.bonusUserId),
      isSubscriptionBonus: true,
      status: true,
    },
    order: [["id", "ASC"]],
  });
  const alive = new Set(bonuses.map((bonus) => bonus.id));
  const gone = rows.filter((row) => !alive.has(row.bonusUserId));

  if (gone.length) {
    await release(
      token,
      { status: "SKIPPED", lastError: "El bonus ya no existe" },
      gone.map((row) => row.id)
    );
  }
  if (!bonuses.length) return false;

  const { eventId, clientId } = rows[0];
  const [event, client, numbers] = await Promise.all([
    Event.findByPk(eventId, { attributes: ["name"] }),
    Client.findByPk(clientId, {
      attributes: ["firstName", "lastName", "dni", "email", "isVerified"],
    }),
    RaffleNumber.findAll({
      where: { eventId, userId: [...alive], status: "ASSIGNED" },
      attributes: ["number"],
      order: [["sequence", "ASC"]],
    }),
  ]);

  // El correo reúne números de varias compras: solo puede recibirlo el titular,
  // en su dirección verificada. Los correos de las compras no están verificados.
  const email = bonuses.every((bonus) => verifiedEmailOf(client, bonus.dni))
    ? verifiedEmailOf(client, client?.dni)
    : null;
  if (!email) {
    await rejectUnverified(token, bonuses);
    return false;
  }

  await emailHelper.sendSubscriptionBonusEmail({
    email,
    fullName: `${client.firstName} ${client.lastName}`.trim(),
    eventName: event?.name || "",
    bonusTickets: bonuses.reduce((sum, b) => sum + Number(b.ticketsBought), 0),
    tickets: numbers.map((row) => row.number),
  });

  return true;
}

/** Envía los avisos vencidos. Devuelve cuántos correos intentó. */
async function processDueNotifications() {
  if (!(await isBenefitAdminSchemaReady())) return 0;

  await expireLeases();
  let taken = 0;

  while (taken < MAX_EMAILS_PER_CYCLE) {
    const group = await claimGroup();
    if (!group.rows.length) break;
    taken += 1;

    let sent = false;
    try {
      sent = await sendGroup(group);
    } catch (error) {
      const lastError = cleanError(error);
      console.error(`[AVISO BONUS] Envío fallido: ${lastError}`);

      const attempts = Math.max(...group.rows.map((row) => row.attempts));
      await release(group.token, {
        status: attempts >= MAX_ATTEMPTS ? "FAILED" : "PENDING",
        lastError,
        runAt: new Date(Date.now() + RETRY_BASE_MS * 2 ** (attempts - 1)),
      });
    }

    // Fuera del try: si falla esta escritura, el correo ya salió y no debe
    // reintentarse. Quedará UNCERTAIN al vencer el arriendo.
    if (sent) {
      await release(group.token, {
        status: "SENT",
        sentAt: new Date(),
        lastError: null,
      });
    }
  }

  return taken;
}

// Independiente del interruptor: también avisa de los reprocesamientos
function startNotificationWorker() {
  let running = false;

  return setInterval(async () => {
    if (running) return;
    running = true;
    try {
      await processDueNotifications();
    } catch (error) {
      console.error("[AVISO BONUS] Ciclo fallido:", error.message);
    } finally {
      running = false;
    }
  }, POLL_MS);
}

module.exports = {
  enqueueBonusNotification,
  processDueNotifications,
  startNotificationWorker,
};
