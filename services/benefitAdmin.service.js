// Operaciones administrativas sobre beneficios. Ninguna concede por su cuenta:
// todas pasan por el motor central.
const Client = require("../models/client");
const SubscriptionBenefitJob = require("../models/subscriptionBenefitJob");
const SubscriptionBenefitNotification = require("../models/subscriptionBenefitNotification");
const SubscriptionBenefitReview = require("../models/subscriptionBenefitReview");
const SubscriptionBenefitReviewResolution = require("../models/subscriptionBenefitReviewResolution");
const SubscriptionBenefitTaskState = require("../models/subscriptionBenefitTaskState");
const User = require("../models/user");
const sequelize = require("../db/connection");

const { BenefitAdminError } = require("../utils/benefitFilters");
const { ACTIONS, recordAudit } = require("./benefitAudit.service");
const { UNVERIFIED_RECIPIENT } = require("./benefitReview.service");
const { select, whereOf } = require("./benefitReport.service");
const {
  describeSelection,
  isRetroactiveEnabled,
} = require("./retroactiveSettings.service");
const {
  SOURCES,
  applySubscriptionBenefit,
  previewSubscriptionBenefits,
} = require("./subscriptionDuplication.service");

const MAX_PURCHASES_PER_REQUEST = 50;

const conflict = (code, message, extra) =>
  new BenefitAdminError(409, code, message, extra);
const notFound = (code, message) => new BenefitAdminError(404, code, message);

/** El evento indicado debe ser el seleccionado y seguir abierto. */
async function requireCurrentEvent(eventId) {
  const { event, blockReason } = await describeSelection();

  if (!event) {
    throw conflict("NO_EVENT_SELECTED", "No hay un evento actual seleccionado");
  }
  if (eventId !== undefined && event.id !== eventId) {
    throw conflict(
      "EVENT_NOT_SELECTED",
      "El evento indicado no es el evento actual",
      { currentEventId: event.id }
    );
  }
  return { event, blockReason };
}

async function requireOpenEvent(eventId) {
  const { event, blockReason } = await requireCurrentEvent(eventId);
  if (blockReason) {
    throw conflict(blockReason, "El evento actual ya no admite beneficios");
  }
  return event;
}

// ======================================================
// REPROCESAMIENTO
// ======================================================

const TARGET_ATTRIBUTES = [
  "id", "dni", "eventId", "ticketsBought", "isSubscriptionBonus",
  "isFromSubscription", "subscriptionBenefitMode",
];

/** Compras que abarca la petición: una, o un tramo de las del cliente. */
async function resolveTarget({ eventId, purchaseId, clientId, dni, afterPurchaseId }) {
  if (purchaseId) {
    const purchase = await User.findByPk(purchaseId, {
      attributes: TARGET_ATTRIBUTES,
    });
    if (!purchase) throw notFound("PURCHASE_NOT_FOUND", "Compra no encontrada");
    if (Number(purchase.eventId) !== eventId) {
      throw conflict("PURCHASE_NOT_IN_EVENT", "La compra es de otro evento");
    }
    if (purchase.isSubscriptionBonus) {
      throw conflict("PURCHASE_IS_BONUS", "Es un bonus: indica la compra original");
    }
    return { scope: "PURCHASE", purchases: [purchase], nextAfterPurchaseId: null };
  }

  const client = clientId
    ? await Client.findByPk(clientId, { attributes: ["id", "dni"] })
    : await Client.findOne({ where: { dni }, attributes: ["id", "dni"] });
  if (!client) throw notFound("CLIENT_NOT_FOUND", "Cliente no encontrado");

  const { Op } = sequelize.Sequelize;
  const rows = await User.findAll({
    where: {
      dni: client.dni,
      eventId,
      isSubscriptionBonus: false,
      id: { [Op.gt]: afterPurchaseId || 0 },
    },
    attributes: TARGET_ATTRIBUTES,
    order: [["id", "ASC"]],
    limit: MAX_PURCHASES_PER_REQUEST + 1,
  });
  const purchases = rows.slice(0, MAX_PURCHASES_PER_REQUEST);

  return {
    scope: "CLIENT",
    clientId: client.id,
    purchases,
    nextAfterPurchaseId:
      rows.length > purchases.length ? purchases.at(-1).id : null,
  };
}

// El motor no da motivo cuando la compra nunca lleva bonus
function notEligibleReason(purchase) {
  if (purchase.isFromSubscription) return "AUTO_ENROLLED";
  if (String(purchase.subscriptionBenefitMode).trim().toUpperCase() === "NONE") {
    return "BENEFIT_MODE_NONE";
  }
  return Number(purchase.ticketsBought) > 0 ? "NO_SUBSCRIPTION" : "NO_TICKETS";
}

function outcomeOf(result) {
  if (result.reason === "PURCHASE_NOT_VALIDATED") return "PENDING_VALIDATION";
  if (result.reason) return result.requiresReview ? "REVIEW" : "BLOCKED";
  if (result.applied) return "APPLIED";
  if (result.wouldApply) return "ELIGIBLE";
  if (result.alreadyExisted) return "ALREADY_DUPLICATED";
  return "NOT_ELIGIBLE";
}

function describeResult(purchase, result) {
  const outcome = outcomeOf(result);
  return {
    purchaseId: purchase.id,
    outcome,
    reason:
      result.reason ??
      (outcome === "NOT_ELIGIBLE" ? notEligibleReason(purchase) : null),
    requiresReview: result.requiresReview,
    reviewReason: result.review?.reason ?? null,
    subscriptionId: result.subscriptionId,
    eligibility: result.eligibility,
    bonusUserId: result.bonusUserId,
    bonusTickets: result.bonusTickets,
    consumesNewUsage: result.consumedNewUsage,
  };
}

function summarize(items) {
  const count = (outcome) => items.filter((i) => i.outcome === outcome).length;
  const granted = items.filter((i) => ["APPLIED", "ELIGIBLE"].includes(i.outcome));
  const reviewReasons = {};
  for (const item of items) {
    const reason = item.requiresReview && (item.reviewReason || item.reason);
    if (reason) reviewReasons[reason] = (reviewReasons[reason] || 0) + 1;
  }

  return {
    evaluated: items.length,
    alreadyDuplicated: count("ALREADY_DUPLICATED"),
    pendingValidation: count("PENDING_VALIDATION"),
    blocked: count("BLOCKED"),
    review: count("REVIEW"),
    notEligible: count("NOT_ELIGIBLE"),
    failed: count("ERROR"),
    bonusTickets: granted.reduce((total, i) => total + i.bonusTickets, 0),
    // Varias compras del evento comparten el uso de su suscripción
    newUsages: new Set(
      granted.filter((i) => i.consumesNewUsage).map((i) => i.subscriptionId)
    ).size,
    reviewReasons,
  };
}

async function previewReprocess(target) {
  const event = await requireOpenEvent(target.eventId);
  const { scope, purchases, nextAfterPurchaseId } = await resolveTarget(target);

  const results = await previewSubscriptionBenefits({
    purchaseIds: purchases.map((purchase) => purchase.id),
    source: SOURCES.ADMIN_REPROCESS,
    expectedEventId: event.id,
  });
  const items = results.map((result, i) => describeResult(purchases[i], result));

  const subscriptions = new Map();
  for (const result of results) {
    if (!result.subscriptionId || result.duplicationLimit === null) continue;
    const known = subscriptions.get(result.subscriptionId);
    subscriptions.set(result.subscriptionId, {
      subscriptionId: result.subscriptionId,
      duplicationLimit: result.duplicationLimit,
      currentUsed: result.duplicationUsed,
      projectedUsed: Math.max(
        known?.projectedUsed ?? 0,
        result.projectedUsed ?? result.duplicationUsed
      ),
    });
  }

  return {
    simulation: true,
    scope,
    event,
    summary: {
      ...summarize(items),
      eligible: items.filter((i) => i.outcome === "ELIGIBLE").length,
    },
    subscriptions: [...subscriptions.values()],
    purchases: items,
    nextAfterPurchaseId,
  };
}

// El evento dejó de admitir beneficios mientras se procesaba
const EVENT_REASONS = new Set([
  "EVENT_NOT_SELECTED", "EVENT_CLOSED", "EVENT_ENDED",
  "LEGACY_NUMBERS_ALREADY_GENERATED",
]);

async function executeReprocess(target, { adminId, reason }) {
  const event = await requireOpenEvent(target.eventId);
  const { scope, clientId, purchases, nextAfterPurchaseId } =
    await resolveTarget(target);

  const request = {
    scope,
    clientId: clientId ?? null,
    purchaseId: target.purchaseId ?? null,
    afterPurchaseId: target.afterPurchaseId ?? null,
  };
  // Se guarda antes de empezar: si el proceso cae, consta el intento
  const audit = await recordAudit({
    action: ACTIONS.REPROCESS,
    adminId,
    eventId: event.id,
    targetType: scope,
    targetId: target.purchaseId ?? clientId,
    reason,
    details: { ...request, state: "STARTED" },
  });

  const items = [];
  let stoppedBy = null;

  for (const purchase of purchases) {
    try {
      const result = await applySubscriptionBenefit({
        purchaseId: purchase.id,
        source: SOURCES.ADMIN_REPROCESS,
        expectedEventId: event.id,
      });
      items.push(describeResult(purchase, result));

      if (EVENT_REASONS.has(result.reason)) {
        stoppedBy = result.reason;
        break;
      }
    } catch (error) {
      console.error(`[REPROCESO] Compra #${purchase.id}:`, error.message);
      items.push({
        purchaseId: purchase.id,
        outcome: "ERROR",
        reason: "TECHNICAL_ERROR",
        requiresReview: false,
        reviewReason: null,
        subscriptionId: null,
        eligibility: null,
        bonusUserId: null,
        bonusTickets: 0,
        consumesNewUsage: false,
      });
    }
  }

  const applied = items.filter((item) => item.outcome === "APPLIED");
  const summary = { ...summarize(items), applied: applied.length };

  await audit.update({
    details: {
      ...request,
      state: stoppedBy ? "STOPPED" : "COMPLETED",
      stoppedBy,
      summary,
      results: items.map((item) => ({
        purchaseId: item.purchaseId,
        outcome: item.outcome,
        reason: item.reason,
        bonusUserId: item.bonusUserId,
      })),
    },
  });

  if (stoppedBy && !applied.length) {
    throw conflict(stoppedBy, "El evento actual cambió durante la operación", {
      auditId: audit.id,
    });
  }

  return {
    simulation: false,
    auditId: audit.id,
    scope,
    event,
    summary,
    stoppedBy,
    purchases: items,
    nextAfterPurchaseId: stoppedBy ? null : nextAfterPurchaseId,
  };
}

// ======================================================
// CONSULTAS PAGINADAS
// ======================================================

async function paginate({ columns, from, conditions, filters, page, order }) {
  const where = whereOf(conditions, filters);
  const params = { ...filters, ...page };
  const [[{ count }], rows] = await Promise.all([
    select(`SELECT COUNT(*)::int AS count FROM ${from} ${where}`, params),
    select(
      `SELECT ${columns} FROM ${from} ${where}
       ORDER BY ${order} LIMIT :limit OFFSET :offset`,
      params
    ),
  ]);
  return { count, ...page, rows };
}

const AUDITS = {
  from: `"SubscriptionBenefitAudits" a`,
  columns: `a."id", a."action", a."adminId", a."eventId", a."targetType",
            a."targetId", a."reason", a."details", a."createdAt"`,
  conditions: {
    action: `a."action" = :action`,
    adminId: `a."adminId" = :adminId`,
    eventId: `a."eventId" = :eventId`,
    targetType: `a."targetType" = :targetType`,
    targetId: `a."targetId" = :targetId`,
  },
  order: `a."id" DESC`,
};

const listAudits = (filters, page) => paginate({ ...AUDITS, filters, page });

const auditsOf = async (targetType, targetId) =>
  (await listAudits({ targetType, targetId }, { limit: 50, offset: 0 })).rows;

// ======================================================
// TAREAS
// ======================================================

const RETRYABLE_TASKS = ["FAILED", "REVIEW", "SKIPPED"];

// Sin leaseToken: no se expone ni se modifica
const TASKS = {
  from: `"SubscriptionBenefitJobs" j
         LEFT JOIN "Subscriptions" s ON s."id" = j."subscriptionId"
         LEFT JOIN "Clients" c ON c."id" = s."clientId"
         LEFT JOIN "SubscriptionBenefitTaskStates" t
                ON t."jobId" = j."id" AND t."effectiveAt" = j."effectiveAt"`,
  columns: `j."id", j."subscriptionId", j."source", j."status", j."outcome",
            j."eventId", j."attempts", j."runAt", j."effectiveAt",
            j."leaseUntil", j."lastError", j."finishedAt", j."createdAt",
            j."updatedAt", t."evaluated", t."applied", t."failed",
            t."authorizedByAdminId", t."authorizedAt",
            CASE WHEN t."authorizedAt" IS NOT NULL THEN t."eventId" END
              AS "authorizedEventId",
            c."id" AS "clientId", c."firstName", c."lastName", c."dni"`,
  conditions: {
    id: `j."id" = :id`,
    status: `j."status" = :status`,
    outcome: `j."outcome" = :outcome`,
    eventId: `j."eventId" = :eventId`,
    subscriptionId: `j."subscriptionId" = :subscriptionId`,
    clientId: `c."id" = :clientId`,
    dni: `c."dni" = :dni`,
  },
  order: `j."updatedAt" DESC, j."id" DESC`,
};

const describeTask = ({ clientId, firstName, lastName, dni, ...task }) => ({
  ...task,
  client: clientId ? { id: clientId, firstName, lastName, dni } : null,
  retryable: RETRYABLE_TASKS.includes(task.status),
});

async function listTasks(filters, page) {
  const result = await paginate({ ...TASKS, filters, page });
  return { ...result, rows: result.rows.map(describeTask) };
}

async function getTask(id) {
  const [task] = (await listTasks({ id }, { limit: 1, offset: 0 })).rows;
  if (!task) throw notFound("TASK_NOT_FOUND", "Tarea no encontrada");

  const { results } = await SubscriptionBenefitJob.findByPk(id, {
    attributes: ["results"],
  });
  return { ...task, results, audits: await auditsOf("TASK", id) };
}

/**
 * Devuelve la tarea a la cola para el evento actual. No cambia effectiveAt: la
 * autorización queda en su propio registro, con el administrador que la dio.
 */
async function retryTask(id, { eventId, adminId, reason }) {
  await requireOpenEvent(eventId);

  await sequelize.transaction(async (transaction) => {
    const job = await SubscriptionBenefitJob.findByPk(id, {
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (!job) throw notFound("TASK_NOT_FOUND", "Tarea no encontrada");
    if (!RETRYABLE_TASKS.includes(job.status)) {
      throw conflict(
        job.status === "RUNNING" ? "TASK_RUNNING" : "TASK_NOT_RETRYABLE",
        `Una tarea ${job.status} no se puede reintentar`,
        { status: job.status }
      );
    }

    // La causa se da por corregida cuando un administrador cierra la revisión
    if (job.status === "REVIEW") {
      const open = await sequelize.query(
        `SELECT r."id" FROM "SubscriptionBenefitReviews" r
         JOIN "Users" u ON u."id" = r."purchaseId"
         JOIN "Clients" c ON c."dni" = TRIM(u."dni")
         JOIN "Subscriptions" s ON s."clientId" = c."id"
         WHERE s."id" = :subscriptionId AND r."eventId" = :jobEventId
           AND r."status" = 'OPEN' AND r."reason" <> :unrelated
         ORDER BY r."id" LIMIT 50`,
        {
          replacements: {
            subscriptionId: job.subscriptionId,
            jobEventId: job.eventId,
            // Un aviso sin destinatario no impide conceder
            unrelated: UNVERIFIED_RECIPIENT,
          },
          type: sequelize.QueryTypes.SELECT,
          transaction,
        }
      );
      if (open.length) {
        throw conflict(
          "TASK_HAS_OPEN_REVIEWS",
          "Resuelve primero las revisiones abiertas de esta tarea",
          { reviewIds: open.map((row) => row.id) }
        );
      }
    }

    await SubscriptionBenefitTaskState.upsert(
      {
        jobId: job.id,
        effectiveAt: job.effectiveAt,
        eventId,
        lastPurchaseId: null,
        evaluated: 0,
        applied: 0,
        failed: 0,
        authorizedByAdminId: adminId,
        authorizedAt: new Date(),
      },
      { transaction }
    );
    await recordAudit(
      {
        action: ACTIONS.TASK_RETRY,
        adminId,
        eventId,
        targetType: "TASK",
        targetId: job.id,
        reason,
        details: {
          subscriptionId: job.subscriptionId,
          previousStatus: job.status,
          previousOutcome: job.outcome,
          previousEventId: job.eventId,
          previousAttempts: job.attempts,
          previousError: job.lastError?.slice(0, 500) ?? null,
        },
      },
      transaction
    );
    await job.update(
      {
        status: "PENDING",
        attempts: 0,
        runAt: new Date(),
        outcome: null,
        finishedAt: null,
      },
      { transaction }
    );
  });

  return {
    task: await getTask(id),
    // Con el interruptor apagado la tarea espera; el reprocesamiento no
    automationEnabled: isRetroactiveEnabled(),
  };
}

// ======================================================
// REVISIONES
// ======================================================

const REVIEWS = {
  from: `"SubscriptionBenefitReviews" r
         LEFT JOIN "Users" u ON u."id" = r."purchaseId"
         LEFT JOIN "Clients" c ON c."dni" = TRIM(u."dni")
         LEFT JOIN "SubscriptionBenefitReviewResolutions" x
                ON x."reviewId" = r."id"`,
  columns: `r."id", r."purchaseId", r."reason", r."source", r."subscriptionId",
            r."eventId", r."status", r."occurrences", r."createdAt",
            r."updatedAt", x."status" AS "closedAs",
            x."adminId" AS "resolvedByAdminId", x."resolvedAt", x."note",
            COALESCE(r."occurrences" > x."occurrencesAtClosure", false)
              AS "recurredAfterClosure",
            u."firstName", u."lastName", u."dni", u."ticketsBought",
            u."status" AS validated, c."id" AS "clientId"`,
  conditions: {
    id: `r."id" = :id`,
    status: `r."status" = :status`,
    reason: `r."reason" = :reason`,
    eventId: `r."eventId" = :eventId`,
    purchaseId: `r."purchaseId" = :purchaseId`,
    clientId: `c."id" = :clientId`,
    dni: `TRIM(u."dni") = :dni`,
    recurred: `COALESCE(r."occurrences" > x."occurrencesAtClosure", false) = :recurred`,
  },
  order: `r."updatedAt" DESC, r."id" DESC`,
};

function describeReview(row) {
  const {
    closedAs, resolvedByAdminId, resolvedAt, note, clientId, firstName,
    lastName, dni, ticketsBought, validated, ...review
  } = row;
  return {
    ...review,
    // null si la compra ya no existe
    purchase: dni ? { ticketsBought, validated } : null,
    client: dni ? { id: clientId, firstName, lastName, dni } : null,
    lastClosure: closedAs
      ? { status: closedAs, adminId: resolvedByAdminId, resolvedAt, note }
      : null,
  };
}

async function listReviews(filters, page) {
  const result = await paginate({ ...REVIEWS, filters, page });
  return { ...result, rows: result.rows.map(describeReview) };
}

async function getReview(id) {
  const [review] = (await listReviews({ id }, { limit: 1, offset: 0 })).rows;
  if (!review) throw notFound("REVIEW_NOT_FOUND", "Revisión no encontrada");
  return { ...review, audits: await auditsOf("REVIEW", id) };
}

/** Cierra (RESOLVED, DISMISSED) o reabre (OPEN). Nunca concede un bonus. */
async function changeReview(id, { status, adminId, note }) {
  const closing = status !== "OPEN";

  await sequelize.transaction(async (transaction) => {
    const review = await SubscriptionBenefitReview.findByPk(id, {
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (!review) throw notFound("REVIEW_NOT_FOUND", "Revisión no encontrada");
    if (closing !== (review.status === "OPEN")) {
      throw conflict(
        closing ? "REVIEW_ALREADY_CLOSED" : "REVIEW_ALREADY_OPEN",
        closing ? "La revisión ya está cerrada" : "La revisión ya está abierta",
        { status: review.status }
      );
    }

    if (closing) {
      await SubscriptionBenefitReviewResolution.upsert(
        {
          reviewId: id,
          status,
          adminId,
          note,
          resolvedAt: new Date(),
          occurrencesAtClosure: review.occurrences,
        },
        { transaction }
      );
    }
    await recordAudit(
      {
        action: closing ? ACTIONS[`REVIEW_${status}`] : ACTIONS.REVIEW_REOPENED,
        adminId,
        eventId: review.eventId,
        targetType: "REVIEW",
        targetId: id,
        reason: note,
        details: {
          purchaseId: review.purchaseId,
          reason: review.reason,
          previousStatus: review.status,
          occurrences: review.occurrences,
        },
      },
      transaction
    );
    await review.update({ status }, { transaction });
  });

  return getReview(id);
}

// ======================================================
// AVISOS
// ======================================================

const NOTIFICATIONS = {
  from: `"SubscriptionBenefitNotifications" n`,
  columns: `n."id", n."bonusUserId", n."purchaseId", n."eventId", n."clientId",
            n."status", n."attempts", n."runAt", n."lastError", n."sentAt",
            n."createdAt", n."updatedAt"`,
  conditions: {
    status: `n."status" = :status`,
    eventId: `n."eventId" = :eventId`,
    clientId: `n."clientId" = :clientId`,
    purchaseId: `n."purchaseId" = :purchaseId`,
  },
  order: `n."id" DESC`,
};

const listNotifications = (filters, page) =>
  paginate({ ...NOTIFICATIONS, filters, page });

/** Reenvío explícito. Con UNCERTAIN el cliente podría recibirlo dos veces. */
async function retryNotification(id, { adminId, reason }) {
  return sequelize.transaction(async (transaction) => {
    const row = await SubscriptionBenefitNotification.findByPk(id, {
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (!row) throw notFound("NOTIFICATION_NOT_FOUND", "Aviso no encontrado");
    if (!["FAILED", "UNCERTAIN"].includes(row.status)) {
      throw conflict(
        "NOTIFICATION_NOT_RETRYABLE",
        `Un aviso ${row.status} no se puede reintentar`,
        { status: row.status }
      );
    }

    await recordAudit(
      {
        action: ACTIONS.NOTIFICATION_RETRY,
        adminId,
        eventId: row.eventId,
        targetType: "NOTIFICATION",
        targetId: id,
        reason,
        details: { previousStatus: row.status, previousError: row.lastError },
      },
      transaction
    );
    await row.update(
      { status: "PENDING", attempts: 0, runAt: new Date() },
      { transaction }
    );
    return { id, status: row.status };
  });
}

module.exports = {
  requireCurrentEvent,
  previewReprocess,
  executeReprocess,
  listTasks,
  getTask,
  retryTask,
  listReviews,
  getReview,
  changeReview,
  listNotifications,
  retryNotification,
  listAudits,
};
