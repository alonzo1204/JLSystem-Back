// Cola persistente en PostgreSQL: cuando una suscripción pagada se vuelve
// efectiva, evalúa las compras validadas de su titular en el evento actual.
//
// La tarea se guarda en la misma transacción que activa la suscripción y se
// procesa después del commit, con una transacción por compra.
const crypto = require("node:crypto");
const { Op, QueryTypes } = require("sequelize");

const sequelize = require("../db/connection");
const Client = require("../models/client");
const Event = require("../models/event");
const Subscription = require("../models/subscription");
const SubscriptionBenefitJob = require("../models/subscriptionBenefitJob");
const User = require("../models/user");

const {
  BENEFIT_STATUSES,
  evaluateRetroactiveEligibility,
} = require("../utils/subscriptionEligibility");
const { isBenefitSchemaReady } = require("./benefitSchema.service");
const {
  getSelection,
  getSelectionBlockReason,
  isRetroactiveEnabled,
} = require("./retroactiveSettings.service");
const {
  SOURCES,
  applySubscriptionBenefit,
} = require("./subscriptionDuplication.service");

const BATCH_SIZE = 20;
const MAX_ATTEMPTS = 5;
const LEASE_MS = 5 * 60 * 1000;
const POLL_MS = 15 * 1000;
const RETRY_BASE_MS = 30 * 1000;

// ======================================================
// DISPARADOR
// ======================================================

const activationState = (subscription) => ({
  enabled:
    subscription.paymentValidated === true &&
    BENEFIT_STATUSES.includes(subscription.status),
  startAt: new Date(subscription.startAt).getTime(),
});

/**
 * Único punto de disparo. Todo flujo que pueda activar una suscripción debe
 * llamarlo tras guardar, dentro de la misma transacción.
 *
 * @param before resultado de activationState() antes de los cambios
 */
async function onSubscriptionSaved({ before, subscription, transaction }) {
  const now = new Date();
  const after = activationState(subscription);

  if (!after.enabled || !(new Date(subscription.endAt) > now)) return false;
  if (before.enabled && before.startAt === after.startAt) return false;

  if (!(await isBenefitSchemaReady(transaction))) {
    console.warn(
      `[RETROACTIVO] Suscripción #${subscription.id} activada sin tarea: faltan las tablas de MP04`
    );
    return false;
  }

  const future = after.startAt > now.getTime();
  const effectiveAt = future ? new Date(after.startAt) : now;

  // Reactivar reabre la tarea; el motor impide repetir bonus
  await sequelize.query(
    `INSERT INTO "SubscriptionBenefitJobs"
       ("subscriptionId", "source", "status", "runAt", "effectiveAt",
        "attempts", "results", "createdAt", "updatedAt")
     VALUES (:id, :source, 'PENDING', :effectiveAt, :effectiveAt,
             0, '[]', :now, :now)
     ON CONFLICT ("subscriptionId") DO UPDATE
       SET "source" = EXCLUDED."source", "status" = 'PENDING',
           "runAt" = EXCLUDED."runAt",
           "effectiveAt" = EXCLUDED."effectiveAt",
           "attempts" = 0, "leaseToken" = NULL, "leaseUntil" = NULL,
           "outcome" = NULL, "lastError" = NULL, "finishedAt" = NULL,
           "updatedAt" = EXCLUDED."updatedAt"`,
    {
      replacements: {
        id: Number(subscription.id),
        source: future
          ? SOURCES.RENEWAL_EFFECTIVE_START
          : SOURCES.SUBSCRIPTION_ACTIVATION,
        effectiveAt,
        now,
      },
      transaction,
    }
  );

  return true;
}

// ======================================================
// TRABAJADOR
// ======================================================

// Renovaciones pagadas antes de existir la cola que ya alcanzaron su inicio.
// Solo las que empiezan después de seleccionar el evento.
async function discoverStartedSubscriptions(selection) {
  await sequelize.query(
    `INSERT INTO "SubscriptionBenefitJobs"
       ("subscriptionId", "source", "status", "runAt", "effectiveAt",
        "attempts", "results", "createdAt", "updatedAt")
     SELECT s."id", :source, 'PENDING', s."startAt", s."startAt",
            0, '[]', :now, :now
     FROM "Subscriptions" s
     WHERE s."paymentValidated" = true
       AND s."status" IN (:statuses)
       AND s."startAt" <= :now AND s."endAt" > :now
       AND s."startAt" >= :selectedAt
       AND NOT EXISTS (SELECT 1 FROM "SubscriptionBenefitJobs" j
                       WHERE j."subscriptionId" = s."id")
     ORDER BY s."startAt" LIMIT :limit
     ON CONFLICT ("subscriptionId") DO NOTHING`,
    {
      replacements: {
        source: SOURCES.RENEWAL_EFFECTIVE_START,
        statuses: BENEFIT_STATUSES,
        selectedAt: selection.changedAt,
        now: new Date(),
        limit: BATCH_SIZE,
      },
    }
  );
}

// Toma una tarea vencida. SKIP LOCKED y el arriendo evitan que dos instancias
// tomen la misma; un arriendo vencido recupera la de un proceso caído.
async function claimJob() {
  const now = new Date();
  const [job] = await sequelize.query(
    `UPDATE "SubscriptionBenefitJobs"
     SET "status" = 'RUNNING', "leaseToken" = :token, "leaseUntil" = :until,
         "attempts" = "attempts" + 1, "updatedAt" = :now
     WHERE "id" = (
       SELECT "id" FROM "SubscriptionBenefitJobs"
       WHERE ("status" = 'PENDING' AND "runAt" <= :now)
          OR ("status" = 'RUNNING' AND "leaseUntil" < :now)
       ORDER BY "runAt", "id" LIMIT 1
       FOR UPDATE SKIP LOCKED)
     RETURNING *`,
    {
      replacements: {
        token: crypto.randomUUID(),
        until: new Date(now.getTime() + LEASE_MS),
        now,
      },
      type: QueryTypes.SELECT,
    }
  );

  return job || null;
}

// Solo escribe quien conserva el arriendo
function release(job, values) {
  return SubscriptionBenefitJob.update(
    { leaseToken: null, leaseUntil: null, ...values },
    { where: { id: job.id, leaseToken: job.leaseToken } }
  );
}

const finish = (job, status, outcome, extra = {}) =>
  release(job, { status, outcome, finishedAt: new Date(), ...extra });

async function findCandidatePurchases({ dni, eventId, subscriptionId }) {
  const purchases = await User.findAll({
    where: {
      dni,
      eventId,
      status: true,
      isSubscriptionBonus: false,
      isFromSubscription: false,
      subscriptionBenefitMode: { [Op.ne]: "NONE" },
      ticketsBought: { [Op.gt]: 0 },
      // Una compra ligada a otra suscripción conserva ese derecho
      subscriptionIdAtPurchase: { [Op.or]: [null, subscriptionId] },
    },
    attributes: ["id"],
    order: [["id", "ASC"]],
  });

  const ids = purchases.map((purchase) => purchase.id);
  const bonuses = await User.findAll({
    where: { subscriptionBonusOfUserId: ids },
    attributes: ["subscriptionBonusOfUserId"],
  });
  const done = new Set(bonuses.map((b) => Number(b.subscriptionBonusOfUserId)));

  return ids.filter((id) => !done.has(Number(id)));
}

async function processJob(job) {
  if (job.attempts > MAX_ATTEMPTS) {
    return finish(job, "FAILED", "ATTEMPTS_EXHAUSTED");
  }

  const subscription = await Subscription.findByPk(job.subscriptionId);
  const { reason } = evaluateRetroactiveEligibility({ subscription });

  if (reason === "SUBSCRIPTION_NOT_IN_PERIOD") {
    // Se movió el inicio: esperar al nuevo, sin gastar intentos
    return release(job, {
      status: "PENDING",
      attempts: 0,
      runAt: subscription.startAt,
      effectiveAt: subscription.startAt,
    });
  }
  if (reason) return finish(job, "SKIPPED", reason);

  // Un evento elegido después del inicio efectivo no recibe nada automático
  const selection = await getSelection();
  if (
    !selection ||
    new Date(selection.changedAt) > new Date(job.effectiveAt)
  ) {
    return finish(job, "SKIPPED", "NO_EVENT_SELECTED_AT_START");
  }

  const event = await Event.findByPk(selection.eventId);
  const blockReason = await getSelectionBlockReason(event);
  if (blockReason) {
    return finish(job, "SKIPPED", blockReason, { eventId: selection.eventId });
  }

  const client = await Client.findByPk(subscription.clientId);
  const purchaseIds = await findCandidatePurchases({
    dni: client.dni,
    eventId: event.id,
    subscriptionId: Number(subscription.id),
  });

  const results = [];
  const errors = [];

  for (const purchaseId of purchaseIds) {
    try {
      const result = await applySubscriptionBenefit({
        purchaseId,
        subscriptionId: Number(subscription.id),
        source: job.source,
        expectedEventId: event.id,
      });
      const { assignment, review, ...summary } = result;
      results.push(summary);
    } catch (error) {
      errors.push(`Compra #${purchaseId}: ${error.message}`);
    }
  }

  // Conservar lo resuelto en intentos anteriores de este evento
  const seen = new Set(results.map((result) => result.purchaseId));
  const merged = [
    ...(job.results || []).filter(
      (result) => result.eventId === event.id && !seen.has(result.purchaseId)
    ),
    ...results,
  ];
  const progress = { eventId: event.id, results: merged };

  if (errors.length) {
    const lastError = errors.join("\n").slice(0, 2000);
    console.error(`[RETROACTIVO] Tarea #${job.id}: ${lastError}`);

    if (job.attempts >= MAX_ATTEMPTS) {
      return finish(job, "FAILED", "ATTEMPTS_EXHAUSTED", {
        ...progress,
        lastError,
      });
    }

    return release(job, {
      ...progress,
      status: "PENDING",
      lastError,
      runAt: new Date(Date.now() + RETRY_BASE_MS * 2 ** (job.attempts - 1)),
    });
  }

  const review = merged.some((result) => result.requiresReview);
  return finish(job, review ? "REVIEW" : "DONE", "PROCESSED", {
    ...progress,
    lastError: null,
  });
}

/** Procesa un lote de tareas vencidas. Devuelve cuántas tomó. */
async function processDueJobs() {
  if (!isRetroactiveEnabled() || !(await isBenefitSchemaReady())) return 0;

  const selection = await getSelection();
  if (selection) await discoverStartedSubscriptions(selection);

  let taken = 0;

  while (taken < BATCH_SIZE) {
    const job = await claimJob();
    if (!job) break;
    taken += 1;

    try {
      await processJob(job);
    } catch (error) {
      console.error(`[RETROACTIVO] Tarea #${job.id}:`, error.message);
      await release(job, {
        status: job.attempts >= MAX_ATTEMPTS ? "FAILED" : "PENDING",
        lastError: String(error.message).slice(0, 2000),
        runAt: new Date(Date.now() + RETRY_BASE_MS * 2 ** (job.attempts - 1)),
      });
    }
  }

  return taken;
}

// El temporizador solo consulta la cola: el trabajo pendiente vive en la base
function startWorker() {
  if (!isRetroactiveEnabled()) {
    console.log("Retroactividad automática deshabilitada");
    return null;
  }

  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      await processDueJobs();
    } catch (error) {
      console.error("[RETROACTIVO] Ciclo fallido:", error.message);
    } finally {
      running = false;
    }
  };

  console.log("Retroactividad automática habilitada");
  tick();
  return setInterval(tick, POLL_MS);
}

module.exports = {
  activationState,
  onSubscriptionSaved,
  processDueJobs,
  startWorker,
};
