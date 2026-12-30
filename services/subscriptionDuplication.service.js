// Motor único del bonus de duplicación por suscripción.
//
// Ningún otro módulo debe crear filas con isSubscriptionBonus ni escribir
// duplicationUsed / duplicationLog al conceder el beneficio.
//
// Transacciones: si el llamador pasa `transaction`, el commit y el rollback
// son suyos; el servicio nunca los ejecuta. Sin ella, el servicio abre una
// propia y la confirma o revierte.
//
// Orden de bloqueos: cliente -> compra -> bonus -> evento -> selección del
// evento actual -> suscripción. El bloqueo del cliente serializa la validación
// de sus compras con la activación de sus suscripciones.
const { Op } = require("sequelize");

const sequelize = require("../db/connection");
const Client = require("../models/client");
const Event = require("../models/event");
const Plan = require("../models/plan");
const RaffleNumber = require("../models/RaffleNumber");
const Subscription = require("../models/subscription");
const SubscriptionBenefitReview = require("../models/subscriptionBenefitReview");
const User = require("../models/user");

const {
  BENEFIT_STATUSES,
  evaluateBenefitEligibility,
  evaluateRetroactiveEligibility,
  getEventBlockReason,
  getDuplicationLimitByPlan,
  requiresReview,
} = require("../utils/subscriptionEligibility");
const { ACTIONS, recordAudit } = require("./benefitAudit.service");
const { enqueueBonusNotification } = require("./benefitNotification.service");
const { isBenefitSchemaReady } = require("./benefitSchema.service");
const { isQrOnly } = require("./eventModality.service");
const {
  getSelection,
  isRetroactiveEnabled,
} = require("./retroactiveSettings.service");

const ENABLE_SUBSCRIPTION_BONUS = true;

const SOURCES = Object.freeze({
  PURCHASE_VALIDATION: "PURCHASE_VALIDATION",
  SUBSCRIPTION_ACTIVATION: "SUBSCRIPTION_ACTIVATION",
  ADMIN_REPROCESS: "ADMIN_REPROCESS",
  RENEWAL_EFFECTIVE_START: "RENEWAL_EFFECTIVE_START",
});

// La activación y la renovación dependen del interruptor de retroactividad.
// ADMIN_REPROCESS no: es una decisión explícita, limitada al evento actual.
function isSourceEnabled(source) {
  return (
    source === SOURCES.PURCHASE_VALIDATION ||
    source === SOURCES.ADMIN_REPROCESS ||
    isRetroactiveEnabled()
  );
}

const MAX_TRANSACTION_ATTEMPTS = 3;

const DUPLICATION_STATUS = Object.freeze({
  APPLIED: "APPLIED",
  REVERTED: "REVERTED",
});

// ======================================================
// HISTORIAL
// ======================================================

function normalizeDuplicationLog(value) {
  return Array.isArray(value) ? value : [];
}

function getActiveDuplicationUsages(log) {
  return normalizeDuplicationLog(log).filter(
    (entry) => entry.status === DUPLICATION_STATUS.APPLIED
  );
}

/** Eventos consumidos: el mayor entre el contador y el historial. */
function countRegisteredUsages(subscription) {
  const events = new Set(
    getActiveDuplicationUsages(subscription.duplicationLog).map((entry) =>
      Number(entry.eventId)
    )
  );
  return Math.max(Number(subscription.duplicationUsed || 0), events.size);
}

// Lista de ids de una entrada, incluyendo el campo singular antiguo
function idsOf(entry, listKey, singleKey) {
  const ids = Array.isArray(entry?.[listKey]) ? entry[listKey].map(Number) : [];
  const single = Number(entry?.[singleKey] || 0);

  if (single > 0 && !ids.includes(single)) ids.push(single);
  return ids;
}

function union(...lists) {
  return [...new Set(lists.flat())];
}

/**
 * Compara contador, historial y filas bonus de una suscripción. Solo lee lo
 * que recibe: lo usan el motor y el diagnóstico.
 */
function inspectSubscriptionUsage(
  subscription,
  bonuses = [],
  missingBonusIds = []
) {
  const log = normalizeDuplicationLog(subscription.duplicationLog);
  const activeUsages = getActiveDuplicationUsages(log);
  const storedUsed = Number(subscription.duplicationUsed || 0);

  const appliedEventIds = union(
    activeUsages.map((entry) => Number(entry.eventId))
  );
  const loggedEventIds = union(log.map((entry) => Number(entry.eventId)));

  // Eventos con bonus real que el historial no menciona de ninguna forma
  const unrecorded = bonuses.filter(
    (bonus) => !loggedEventIds.includes(Number(bonus.eventId))
  );
  const unrecordedEventIds = union(
    unrecorded.map((bonus) => Number(bonus.eventId))
  );

  // Consumo revertido cuyo bonus sigue existiendo
  const revertedWithBonusEventIds = loggedEventIds.filter(
    (eventId) =>
      !appliedEventIds.includes(eventId) &&
      bonuses.some((bonus) => Number(bonus.eventId) === eventId)
  );

  const reasons = [];
  if (activeUsages.length !== appliedEventIds.length) {
    reasons.push("DUPLICATE_EVENT_USAGE");
  }
  if (storedUsed !== appliedEventIds.length) {
    reasons.push("DUPLICATION_COUNTER_MISMATCH");
  }
  if (revertedWithBonusEventIds.length) {
    reasons.push("REVERTED_USAGE_WITH_BONUS");
  }
  if (unrecorded.length) reasons.push("UNRECORDED_BONUS_USAGE");
  if (missingBonusIds.length) reasons.push("LOGGED_BONUS_MISSING");

  return {
    log,
    activeUsages,
    storedUsed,
    appliedEventIds,
    unrecorded,
    unrecordedEventIds,
    revertedWithBonusEventIds,
    // Eventos que consta que consumieron, estén o no anotados
    knownUsed:
      appliedEventIds.length +
      unrecordedEventIds.length +
      revertedWithBonusEventIds.length,
    reasons,
  };
}

/** Bonus reales de la suscripción y los que el historial cita sin existir. */
async function loadSubscriptionBonuses(subscription, transaction) {
  const bonuses = await User.findAll({
    where: {
      isSubscriptionBonus: true,
      subscriptionIdAtPurchase: Number(subscription.id),
    },
    transaction,
  });

  const known = new Set(bonuses.map((bonus) => Number(bonus.id)));
  const loggedIds = union(
    ...getActiveDuplicationUsages(subscription.duplicationLog).map((entry) =>
      idsOf(entry, "bonusUserIds", "bonusUserId")
    )
  );
  const pending = loggedIds.filter((id) => !known.has(id));

  if (!pending.length) return { bonuses, missingBonusIds: [] };

  // Puede existir con otra suscripción anotada: solo falta si no hay fila
  const found = await User.findAll({
    where: { id: pending },
    attributes: ["id"],
    transaction,
  });
  const foundIds = new Set(found.map((row) => Number(row.id)));

  return {
    bonuses,
    missingBonusIds: pending.filter((id) => !foundIds.has(id)),
  };
}

function inspectWithBonuses(subscription, { bonuses, missingBonusIds }) {
  return inspectSubscriptionUsage(subscription, bonuses, missingBonusIds);
}

// ======================================================
// ASIGNACIÓN DE TICKETS (mecanismo existente)
// ======================================================

async function assignTicketsIfNecessary({
  event,
  targetUser,
  quantity,
  transaction,
}) {
  if (
    event.raffleMode !== "INCREMENTAL_POOL" ||
    event.autoTicketAssignment === false
  ) {
    return null;
  }

  if (await isQrOnly(event.id, transaction)) {
    return {
      skipped: true,
      reason: "QR_ONLY_EVENT",
      assignedCount: 0,
      tickets: [],
    };
  }

  if (!Number.isInteger(quantity) || quantity <= 0) {
    return {
      skipped: true,
      reason: "NO_TICKETS_TO_ASSIGN",
      assignedCount: 0,
      tickets: [],
    };
  }

  const existingTickets = await RaffleNumber.findAll({
    where: {
      eventId: targetUser.eventId,
      userId: targetUser.id,
      status: "ASSIGNED",
    },
    attributes: ["number", "sequence", "assignmentId"],
    order: [["sequence", "ASC"]],
    transaction,
  });

  if (existingTickets.length > 0) {
    return {
      skipped: true,
      reason: "ALREADY_ASSIGNED",
      assignmentId: existingTickets[0]?.assignmentId || null,
      assignedCount: existingTickets.length,
      tickets: existingTickets.map((ticket) => ticket.number),
    };
  }

  // require diferido, como hacía el controlador de usuarios
  const {
    assignAvailableTicketsToUser,
  } = require("../controllers/raffleNumber.controller");

  return assignAvailableTicketsToUser(targetUser, quantity, transaction);
}

// ======================================================
// REGISTRO DEL CONSUMO
// ======================================================
//
// Una entrada APPLIED por evento. `bonuses` son las filas bonus que la
// entrada debe reflejar; `assignment` la asignación recién hecha, si la hay.
async function registerUsage({
  subscription,
  log,
  limit,
  event,
  dni,
  bonuses,
  assignment,
  grant,
  transaction,
}) {
  const now = new Date();
  const eventId = Number(event.id);

  const tickets = Array.isArray(assignment?.tickets) ? assignment.tickets : [];
  const assignmentId = assignment?.assignmentId || null;

  const index = log.findIndex(
    (entry) =>
      entry.status === DUPLICATION_STATUS.APPLIED &&
      Number(entry.eventId) === eventId
  );
  const previous = index >= 0 ? log[index] : null;

  const originalUserIds = union(
    idsOf(previous, "originalUserIds", "originalUserId"),
    bonuses.map((bonus) => Number(bonus.subscriptionBonusOfUserId))
  );
  const bonusUserIds = union(
    idsOf(previous, "bonusUserIds", "bonusUserId"),
    bonuses.map((bonus) => Number(bonus.id))
  );
  const assignmentIds = union(
    previous?.assignmentIds || [],
    [previous?.assignmentId, assignmentId].filter(Boolean)
  );

  const usage = {
    ...previous,

    usageNumber: previous
      ? previous.usageNumber
      : Math.max(0, ...log.map((entry) => Number(entry.usageNumber || 0))) + 1,

    eventId,
    eventName: event.name || previous?.eventName || null,
    eventCode: event.eventCode || previous?.eventCode || null,
    source: previous?.source || "SUBSCRIPTION_DUPLICATION",
    status: DUPLICATION_STATUS.APPLIED,

    // Campos singulares por compatibilidad
    originalUserId: Number(previous?.originalUserId || originalUserIds[0]),
    originalUserIds,
    bonusUserId: Number(previous?.bonusUserId || bonusUserIds[0]),
    bonusUserIds,

    assignmentId: previous?.assignmentId || assignmentId,
    assignmentIds,

    dni: previous?.dni || dni || null,

    ticketsDuplicated:
      Number(previous?.ticketsDuplicated || 0) +
      bonuses.reduce((sum, bonus) => sum + Number(bonus.ticketsBought || 0), 0),
    sourceTransactions: originalUserIds.length,
    assignedTicketNumbers: union(
      previous?.assignedTicketNumbers || [],
      tickets
    ),

    // Auditoría por compra: quién, por qué vía y cuándo
    grants: [
      ...(previous?.grants || []),
      { ...grant, appliedAt: now.toISOString() },
    ],

    appliedAt: previous?.appliedAt || now.toISOString(),
    lastUpdatedAt: now.toISOString(),
    revertedAt: null,
    revertedReason: null,
  };

  const updatedLog = [...log];
  if (previous) updatedLog[index] = usage;
  else updatedLog.push(usage);

  const values = {
    duplicationLimit: limit,
    duplicationLog: updatedLog,
    lastDuplicationAt: now,
  };

  let duplicationUsed = Number(subscription.duplicationUsed || 0);

  // Sumar una compra a un evento ya consumido no toca el contador.
  // Al anotar un evento, el contador nunca disminuye.
  if (!previous) {
    duplicationUsed = Math.max(
      duplicationUsed,
      getActiveDuplicationUsages(updatedLog).length
    );
    values.duplicationUsed = duplicationUsed;
  }

  await subscription.update(values, { transaction });

  return { duplicationUsed, appendedToExistingEvent: Boolean(previous) };
}

// ======================================================
// BONUS
// ======================================================

// En la fila bonus, subscriptionIdAtPurchase es la suscripción otorgante. En
// un beneficio retroactivo la compra no tenía suscripción, y así se refleja.
function createBonus({
  purchase,
  subscriptionId,
  eligibility,
  quantity,
  note,
  transaction,
}) {
  const retroactive = eligibility === "RETROACTIVE";

  return User.create(
    {
      firstName: purchase.firstName,
      lastName: purchase.lastName,
      email: purchase.email,
      dni: purchase.dni,
      phone: purchase.phone,
      location: purchase.location,
      eventId: purchase.eventId,
      code: purchase.code,

      amountPaid: 0,
      partialAmountPaid: 0,
      paymentImage: null,
      hasPaid: true,
      status: true,
      ticketsBought: quantity,

      isSubscriptionBonus: true,
      subscriptionBonusOfUserId: purchase.id,

      hadActiveSubscriptionAtPurchase: !retroactive,
      subscriptionIdAtPurchase: subscriptionId,
      subscriptionCheckedAt: purchase.subscriptionCheckedAt,
      subscriptionSnapshot: retroactive ? null : purchase.subscriptionSnapshot,
      subscriptionBenefitMode: "NONE",

      isFromSubscription: false,
      subIdSnapshot: null,
      imgQr: "",
      statusQr: false,

      ocrStatus: "SKIPPED",
      validationStatus: "VALIDATED",
      paymentNotificationId: null,
      ocrTransaction: null,
      ocrError: null,
      ocrAttempts: 0,
      matchScore: null,
      ocrStartedAt: null,
      ocrFinishedAt: null,
      matchedAt: new Date(),

      autoNote: note,
    },
    { transaction }
  );
}

// ======================================================
// CLIENTE Y SUSCRIPCIÓN
// ======================================================

/**
 * Bloquea al cliente titular. Debe ser el primer bloqueo de la transacción,
 * igual que en la validación del pago de una suscripción.
 */
function lockClientByDni(dni, transaction, lock = transaction.LOCK.UPDATE) {
  const normalized = String(dni ?? "").trim();
  if (!normalized) return null;

  return Client.findOne({ where: { dni: normalized }, transaction, lock });
}

/**
 * Suscripción que puede cubrir una compra hecha sin suscripción.
 * @returns {{ skip?: true, reason?: string, subscriptionId?: number }}
 */
async function findRetroactiveSubscription({
  client,
  purchase,
  selected,
  subscriptionId,
  transaction,
}) {
  if (!client) return { skip: true };

  const now = new Date();
  const paid = await Subscription.findAll({
    where: {
      clientId: client.id,
      paymentValidated: true,
      startAt: { [Op.lte]: now },
      endAt: { [Op.gt]: purchase.createdAt },
    },
    order: [["id", "ASC"]],
    transaction,
  });

  const effective = paid.filter(
    (row) =>
      !evaluateRetroactiveEligibility({ subscription: row, now }).reason
  );

  if (!effective.length) {
    if (subscriptionId != null) return { reason: "SUBSCRIPTION_NOT_EFFECTIVE" };

    // Hubo una suscripción que venció antes de validar la compra: no se
    // presume el derecho, lo decide un administrador
    const expired = paid.some(
      (row) =>
        new Date(row.endAt) <= now &&
        [...BENEFIT_STATUSES, "canceled_expired"].includes(row.status)
    );
    return expired && selected
      ? { reason: "RETROACTIVE_SUBSCRIPTION_EXPIRED" }
      : { skip: true };
  }

  if (!selected) return { reason: "EVENT_NOT_SELECTED" };
  if (effective.length > 1) return { reason: "AMBIGUOUS_SUBSCRIPTION" };

  const id = Number(effective[0].id);
  if (subscriptionId != null && Number(subscriptionId) !== id) {
    return { reason: "SUBSCRIPTION_NOT_EFFECTIVE" };
  }
  return { subscriptionId: id };
}

// Un caso por compra y motivo; repetirlo suma ocurrencias. Si estaba resuelto,
// vuelve a abrirse. Uno descartado sigue cerrado, pero el panel lo señala.
async function saveReview(review, transaction) {
  if (!(await isBenefitSchemaReady(transaction))) return;

  const previous = await SubscriptionBenefitReview.findOne({
    where: { purchaseId: review.purchaseId, reason: review.reason },
    transaction,
    lock: transaction.LOCK.UPDATE,
  });

  await sequelize.query(
    `INSERT INTO "SubscriptionBenefitReviews"
       ("purchaseId", "reason", "source", "subscriptionId", "eventId",
        "status", "occurrences", "createdAt", "updatedAt")
     VALUES (:purchaseId, :reason, :source, :subscriptionId, :eventId,
             'OPEN', 1, :now, :now)
     ON CONFLICT ("purchaseId", "reason") DO UPDATE
       SET "source" = EXCLUDED."source",
           "status" = CASE "SubscriptionBenefitReviews"."status"
                        WHEN 'RESOLVED' THEN 'OPEN'
                        ELSE "SubscriptionBenefitReviews"."status" END,
           "subscriptionId" = EXCLUDED."subscriptionId",
           "eventId" = EXCLUDED."eventId",
           "occurrences" = "SubscriptionBenefitReviews"."occurrences" + 1,
           "updatedAt" = EXCLUDED."updatedAt"`,
    { replacements: { ...review, now: new Date() }, transaction }
  );

  if (previous?.status === "RESOLVED") {
    await recordAudit(
      {
        action: ACTIONS.REVIEW_REOPENED,
        adminId: null,
        eventId: review.eventId,
        targetType: "REVIEW",
        targetId: previous.id,
        reason: "El motor volvió a detectar la misma inconsistencia",
        details: { purchaseId: review.purchaseId, reason: review.reason },
      },
      transaction
    );
  }
}

// ======================================================
// MOTOR
// ======================================================

async function run({
  purchaseId,
  subscriptionId,
  source,
  expectedEventId,
  dryRun = false,
  transaction,
}) {
  // La simulación corre en una transacción de solo lectura, que no admite bloqueos
  const lock = dryRun ? null : transaction.LOCK.UPDATE;

  const result = {
    evaluated: false,
    applied: false,
    alreadyExisted: false,
    reason: null,
    requiresReview: false,
    review: null,
    source,
    // ORDINARY, HISTORICAL, RETROACTIVE o RECOGNIZED
    eligibility: null,
    purchaseId: Number(purchaseId),
    bonusUserId: null,
    subscriptionId: null,
    eventId: null,
    bonusTickets: 0,
    consumedNewUsage: false,
    duplicationUsed: null,
    duplicationLimit: null,
    assignment: null,
  };

  // Datos suficientes para registrar más adelante el caso a revisar
  const flag = (reason) => {
    result.requiresReview = true;
    result.review = {
      reason,
      source,
      purchaseId: result.purchaseId,
      subscriptionId: result.subscriptionId,
      eventId: result.eventId,
      evaluatedAt: new Date().toISOString(),
    };
  };

  const reject = (reason) => {
    result.reason = reason;
    if (requiresReview(reason)) flag(reason);
    return result;
  };

  if (!isSourceEnabled(source)) return reject("SOURCE_NOT_ENABLED");

  const preview = await User.findByPk(purchaseId, {
    attributes: ["id", "dni"],
    transaction,
  });
  if (!preview) return reject("PURCHASE_NOT_FOUND");

  const client = await lockClientByDni(preview.dni, transaction, lock);

  const purchase = await User.findByPk(purchaseId, { transaction, lock });

  if (!purchase) return reject("PURCHASE_NOT_FOUND");
  if (purchase.dni !== preview.dni) {
    throw new Error("La compra cambió de titular durante la operación.");
  }
  if (purchase.status !== true) return reject("PURCHASE_NOT_VALIDATED");

  result.eventId = Number(purchase.eventId);

  const quantity = Number(purchase.ticketsBought || 0);

  // Compras que nunca llevan bonus: no hay nada que evaluar
  if (
    !ENABLE_SUBSCRIPTION_BONUS ||
    String(purchase.subscriptionBenefitMode || "AUTO").trim().toUpperCase() ===
      "NONE" ||
    purchase.isSubscriptionBonus === true ||
    purchase.isFromSubscription === true ||
    !Number.isInteger(quantity) ||
    quantity <= 0
  ) {
    return result;
  }

  const hasOriginalSubscription =
    purchase.hadActiveSubscriptionAtPurchase === true &&
    purchase.subscriptionIdAtPurchase != null;

  const existingBonus = await User.findOne({
    where: { subscriptionBonusOfUserId: purchase.id },
    transaction,
    lock,
  });

  const isAdminReprocess = source === SOURCES.ADMIN_REPROCESS;

  // Sin suscripción original ni retroactividad no hay nada que evaluar
  if (
    !hasOriginalSubscription &&
    !existingBonus &&
    !isAdminReprocess &&
    !isRetroactiveEnabled()
  ) {
    return result;
  }

  result.evaluated = true;

  if (hasOriginalSubscription) {
    const originalId = Number(purchase.subscriptionIdAtPurchase);

    if (!Number.isInteger(originalId) || originalId <= 0) {
      return reject("INVALID_SUBSCRIPTION_ID");
    }

    // La suscripción original manda: nunca se consume otra en su lugar
    result.subscriptionId = originalId;

    if (subscriptionId != null && Number(subscriptionId) !== originalId) {
      return reject("SUBSCRIPTION_MISMATCH");
    }
  }

  if (
    expectedEventId != null &&
    Number(expectedEventId) !== result.eventId
  ) {
    return reject("PURCHASE_EVENT_CHANGED");
  }

  const event = await Event.findByPk(purchase.eventId, { transaction, lock });

  if (!event) return reject("EVENT_NOT_FOUND");

  // Un administrador solo reprocesa el evento actual y abierto, ni siquiera
  // para anotar un bonus existente
  if (isAdminReprocess) {
    const selection = await getSelection({ transaction, lock: !dryRun });
    if (Number(selection?.eventId) !== result.eventId) {
      return reject("EVENT_NOT_SELECTED");
    }

    const eventBlockReason = getEventBlockReason(event);
    if (eventBlockReason) return reject(eventBlockReason);
  }

  if (existingBonus) {
    const grantingId = Number(existingBonus.subscriptionIdAtPurchase);

    result.alreadyExisted = true;

    if (
      !(grantingId > 0) ||
      (hasOriginalSubscription && grantingId !== result.subscriptionId)
    ) {
      return reject("EXISTING_BONUS_MISMATCH");
    }
    result.subscriptionId = grantingId;
  } else {
    if (await isQrOnly(event.id, transaction)) return reject("QR_ONLY_EVENT");

    // RN01/RN12: fuera de la validación ordinaria, solo el evento seleccionado
    if (!hasOriginalSubscription || source !== SOURCES.PURCHASE_VALIDATION) {
      const selection = await getSelection({ transaction, lock: !dryRun });
      const selected = Number(selection?.eventId) === result.eventId;

      if (hasOriginalSubscription) {
        if (!selected) return reject("EVENT_NOT_SELECTED");
      } else {
        const target = await findRetroactiveSubscription({
          client,
          purchase,
          selected,
          subscriptionId,
          transaction,
        });

        if (target.skip) {
          result.evaluated = false;
          return result;
        }
        if (target.reason) return reject(target.reason);
        result.subscriptionId = target.subscriptionId;
      }
    }
  }

  const grantingSubscriptionId = result.subscriptionId;

  const subscription = await Subscription.findByPk(grantingSubscriptionId, {
    include: [{ model: Plan, as: "plan", required: true }],
    transaction,
    // Sin `of` también se bloquearía la fila del plan
    lock: lock && { level: lock, of: Subscription },
  });

  const ownsSubscription = async () => {
    const owner = await Client.findByPk(subscription.clientId, {
      attributes: ["dni"],
      transaction,
    });

    return Boolean(
      owner &&
        String(owner.dni).trim() === String(purchase.dni || "").trim()
    );
  };

  // Sin bonus previo, el evento y la elegibilidad deciden antes que el saldo
  if (!existingBonus) {
    const eventBlockReason = getEventBlockReason(event);
    if (eventBlockReason) return reject(eventBlockReason);

    const { reason, context } = hasOriginalSubscription
      ? evaluateBenefitEligibility({ purchase, subscription })
      : evaluateRetroactiveEligibility({ subscription });
    if (reason) return reject(reason);

    result.eligibility = context === "CURRENT" ? "ORDINARY" : context;

    if (!(await ownsSubscription())) {
      return reject("SUBSCRIPTION_OWNER_MISMATCH");
    }
  } else {
    // RN05: reconocer lo ya concedido, sin generar tickets
    if (
      !subscription ||
      existingBonus.isSubscriptionBonus !== true ||
      existingBonus.status !== true ||
      Number(existingBonus.eventId) !== result.eventId ||
      Number(existingBonus.ticketsBought) !== quantity ||
      String(existingBonus.dni || "").trim() !==
        String(purchase.dni || "").trim() ||
      !(await ownsSubscription())
    ) {
      return reject("EXISTING_BONUS_MISMATCH");
    }

    result.eligibility = "RECOGNIZED";
    result.bonusUserId = existingBonus.id;
    result.bonusTickets = quantity;
  }

  const storedLimit = Number(subscription.duplicationLimit || 0);
  const limit =
    storedLimit > 0
      ? storedLimit
      : getDuplicationLimitByPlan(subscription.plan);

  if (!Number.isInteger(limit) || limit <= 0) {
    return reject("INVALID_DUPLICATION_LIMIT");
  }

  const usage = inspectWithBonuses(
    subscription,
    await loadSubscriptionBonuses(subscription, transaction)
  );

  result.duplicationLimit = limit;
  result.duplicationUsed = usage.storedUsed;

  const alreadyLogged = usage.activeUsages.some((entry) =>
    idsOf(entry, "originalUserIds", "originalUserId").includes(
      Number(purchase.id)
    )
  );

  if (alreadyLogged) {
    result.alreadyExisted = true;
    return existingBonus ? result : reject("SOURCE_USER_ALREADY_DUPLICATED");
  }

  const eventLogged = usage.activeUsages.some(
    (entry) => Number(entry.eventId) === result.eventId
  );
  // Consumo real del evento que nunca se anotó
  const unrecordedForEvent = usage.unrecorded.filter(
    (bonus) => Number(bonus.eventId) === result.eventId
  );
  const eventConsumed = eventLogged || unrecordedForEvent.length > 0;

  let blocked = null;

  if (!eventLogged) {
    const used = usage.appliedEventIds.length;

    if (usage.reasons.includes("DUPLICATE_EVENT_USAGE")) {
      blocked = "DUPLICATE_EVENT_USAGE";
    } else if (usage.revertedWithBonusEventIds.includes(result.eventId)) {
      blocked = "REVERTED_USAGE_WITH_BONUS";
    } else if (unrecordedForEvent.length > 0) {
      // Anotarlo no puede superar el límite
      if (used >= limit) blocked = "UNRECORDED_BONUS_USAGE";
    } else if (usage.storedUsed !== used) {
      // Ante un contador que no cuadra no se concede un uso nuevo
      blocked = "DUPLICATION_COUNTER_MISMATCH";
    } else if (used >= limit) {
      blocked = "DUPLICATION_LIMIT_REACHED";
    } else if (usage.knownUsed >= limit) {
      blocked = "UNRECORDED_BONUS_USAGE";
    }
  }

  if (blocked) {
    // El bonus ya concedido se conserva; solo queda pendiente su anotación
    if (existingBonus) {
      flag(blocked);
      return result;
    }
    return reject(blocked);
  }

  // Se concede, pero la suscripción tiene datos que conviene revisar
  if (usage.reasons.length) flag(usage.reasons[0]);

  if (dryRun) {
    // Mismos números que producirían createBonus y registerUsage
    if (!existingBonus) {
      result.wouldApply = true;
      result.bonusTickets = quantity;
      result.consumedNewUsage = !eventConsumed;
    }
    result.projectedUsed = eventLogged
      ? usage.storedUsed
      : Math.max(usage.storedUsed, usage.activeUsages.length + 1);
    return result;
  }

  let bonus = existingBonus;

  if (!bonus) {
    const useNumber = eventConsumed ? usage.storedUsed : usage.storedUsed + 1;

    bonus = await createBonus({
      purchase,
      subscriptionId: grantingSubscriptionId,
      eligibility: result.eligibility,
      quantity,
      note:
        `Uso ${useNumber} de ${limit}. ` +
        `Evento #${event.id}. ` +
        `Compra origen #${purchase.id}. ` +
        `Tickets duplicados: ${quantity}. ` +
        `Suscripción #${grantingSubscriptionId}.` +
        (result.eligibility === "RETROACTIVE"
          ? ` Beneficio retroactivo (${source}).`
          : ""),
      transaction,
    });

    result.assignment = await assignTicketsIfNecessary({
      event,
      targetUser: bonus,
      quantity,
      transaction,
    });

    result.applied = true;
    result.bonusUserId = bonus.id;
    result.bonusTickets = quantity;
    result.consumedNewUsage = !eventConsumed;
  }

  const registered = await registerUsage({
    subscription,
    log: usage.log,
    limit,
    event,
    dni: purchase.dni,
    bonuses: [
      // Lo que ya había ocurrido sin anotarse, más esta compra
      ...unrecordedForEvent.filter(
        (row) => !eventLogged && Number(row.id) !== Number(bonus.id)
      ),
      bonus,
    ],
    assignment: result.assignment,
    grant: {
      originalUserId: Number(purchase.id),
      bonusUserId: Number(bonus.id),
      source,
      eligibility: result.eligibility,
      tickets: Number(bonus.ticketsBought || 0),
    },
    transaction,
  });

  result.duplicationUsed = registered.duplicationUsed;

  // El correo de validación ya incluye los números del bonus
  if (result.applied && source !== SOURCES.PURCHASE_VALIDATION) {
    await enqueueBonusNotification(
      { bonus, clientId: subscription.clientId },
      transaction
    );
  }

  return result;
}

/**
 * Concede, o reconoce, el bonus de una compra ya validada.
 *
 * @param {object} args
 * @param {number} args.purchaseId compra original
 * @param {number} [args.subscriptionId] si se indica, debe ser la de la compra
 * @param {string} args.source uno de SOURCES
 * @param {number} [args.expectedEventId] evento que el llamador tiene bloqueado
 * @param {object} [args.transaction] transacción del llamador
 * @returns resultado estructurado; los rechazos no lanzan, los fallos sí
 */
async function applySubscriptionBenefit(args) {
  if (!Object.values(SOURCES).includes(args.source)) {
    throw new Error(`Origen de beneficio inválido: ${args.source}`);
  }

  const execute = async (transaction) => {
    const result = await run({ ...args, dryRun: false, transaction });
    if (result.review) await saveReview(result.review, transaction);
    return result;
  };

  if (args.transaction) return execute(args.transaction);

  // Tras un conflicto la transacción queda abortada: se repite entera
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await User.sequelize.transaction(execute);
    } catch (error) {
      if (attempt >= MAX_TRANSACTION_ATTEMPTS || !isRetryable(error)) {
        throw error;
      }
    }
  }
}

/**
 * Qué haría applySubscriptionBenefit con cada compra, sin escribir nada:
 * PostgreSQL rechaza cualquier escritura en esta transacción. El resultado no
 * se reserva; al ejecutar se evalúa todo otra vez.
 *
 * Cada compra se evalúa por separado: varias del mismo evento y suscripción
 * pueden indicar consumedNewUsage, pero consumirán un solo uso.
 */
function previewSubscriptionBenefits({ purchaseIds, source, expectedEventId }) {
  return sequelize.transaction(async (transaction) => {
    await sequelize.query(
      "SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY",
      { transaction }
    );

    const results = [];
    for (const purchaseId of purchaseIds) {
      results.push(
        await run({
          purchaseId,
          source,
          expectedEventId,
          dryRun: true,
          transaction,
        })
      );
    }
    return results;
  });
}

// Unicidad, interbloqueo o fallo de serialización
function isRetryable(error) {
  return (
    error.name === "SequelizeUniqueConstraintError" ||
    ["40P01", "40001"].includes(error.original?.code)
  );
}

module.exports = {
  SOURCES,
  applySubscriptionBenefit,
  previewSubscriptionBenefits,
  assignTicketsIfNecessary,
  lockClientByDni,
  countRegisteredUsages,
  inspectSubscriptionUsage,
  loadSubscriptionBonuses,
};
