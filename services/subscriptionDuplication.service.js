// Motor único del bonus de duplicación por suscripción.
//
// Ningún otro módulo debe crear filas con isSubscriptionBonus ni escribir
// duplicationUsed / duplicationLog al conceder el beneficio.
//
// Transacciones: si el llamador pasa `transaction`, el commit y el rollback
// son suyos; el servicio nunca los ejecuta. Sin ella, el servicio abre una
// propia y la confirma o revierte.
//
// Orden de bloqueos: compra -> evento -> suscripción -> bonus.
const Client = require("../models/client");
const Event = require("../models/event");
const Plan = require("../models/plan");
const RaffleNumber = require("../models/RaffleNumber");
const Subscription = require("../models/subscription");
const User = require("../models/user");

const {
  evaluateBenefitEligibility,
  getEventBlockReason,
  getDuplicationLimitByPlan,
  requiresReview,
} = require("../utils/subscriptionEligibility");

const ENABLE_SUBSCRIPTION_BONUS = true;

const SOURCES = Object.freeze({
  PURCHASE_VALIDATION: "PURCHASE_VALIDATION",
  SUBSCRIPTION_ACTIVATION: "SUBSCRIPTION_ACTIVATION",
  ADMIN_REPROCESS: "ADMIN_REPROCESS",
  RENEWAL_EFFECTIVE_START: "RENEWAL_EFFECTIVE_START",
});

// Los demás orígenes existen en el contrato, pero aún no conceden nada
const ENABLED_SOURCES = new Set([SOURCES.PURCHASE_VALIDATION]);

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
function inspectSubscriptionUsage(subscription, bonuses = []) {
  const log = normalizeDuplicationLog(subscription.duplicationLog);
  const activeUsages = getActiveDuplicationUsages(log);
  const storedUsed = Number(subscription.duplicationUsed || 0);

  // Eventos con bonus real que el historial no menciona de ninguna forma
  const logged = new Set(log.map((entry) => Number(entry.eventId)));
  const unrecorded = bonuses.filter(
    (bonus) => !logged.has(Number(bonus.eventId))
  );
  const unrecordedEventIds = union(
    unrecorded.map((bonus) => Number(bonus.eventId))
  );

  const reasons = [];
  if (storedUsed !== activeUsages.length) {
    reasons.push("DUPLICATION_COUNTER_MISMATCH");
  }
  if (unrecorded.length) reasons.push("UNRECORDED_BONUS_USAGE");

  return {
    log,
    activeUsages,
    storedUsed,
    unrecorded,
    unrecordedEventIds,
    // Usos que consta que ocurrieron, estén o no anotados
    knownUsed: activeUsages.length + unrecordedEventIds.length,
    reasons,
  };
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

function createBonus({ purchase, quantity, note, transaction }) {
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

      hadActiveSubscriptionAtPurchase: true,
      subscriptionIdAtPurchase: purchase.subscriptionIdAtPurchase,
      subscriptionCheckedAt: purchase.subscriptionCheckedAt,
      subscriptionSnapshot: purchase.subscriptionSnapshot,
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
// MOTOR
// ======================================================

async function run({
  purchaseId,
  subscriptionId,
  source,
  expectedEventId,
  transaction,
}) {
  const result = {
    evaluated: false,
    applied: false,
    alreadyExisted: false,
    reason: null,
    requiresReview: false,
    review: null,
    source,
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

  if (!ENABLED_SOURCES.has(source)) return reject("SOURCE_NOT_ENABLED");

  const purchase = await User.findByPk(purchaseId, {
    transaction,
    lock: transaction.LOCK.UPDATE,
  });

  if (!purchase) return reject("PURCHASE_NOT_FOUND");
  if (purchase.status !== true) return reject("PURCHASE_NOT_VALIDATED");

  result.eventId = Number(purchase.eventId);

  const quantity = Number(purchase.ticketsBought || 0);

  // Compras que nunca llevan bonus: no hay nada que evaluar
  if (
    !ENABLE_SUBSCRIPTION_BONUS ||
    String(purchase.subscriptionBenefitMode || "AUTO").trim().toUpperCase() ===
      "NONE" ||
    purchase.hadActiveSubscriptionAtPurchase !== true ||
    purchase.subscriptionIdAtPurchase == null ||
    purchase.isSubscriptionBonus === true ||
    purchase.isFromSubscription === true ||
    !Number.isInteger(quantity) ||
    quantity <= 0
  ) {
    return result;
  }

  result.evaluated = true;

  const normalizedSubscriptionId = Number(purchase.subscriptionIdAtPurchase);

  if (
    !Number.isInteger(normalizedSubscriptionId) ||
    normalizedSubscriptionId <= 0
  ) {
    return reject("INVALID_SUBSCRIPTION_ID");
  }

  result.subscriptionId = normalizedSubscriptionId;

  if (
    subscriptionId != null &&
    Number(subscriptionId) !== normalizedSubscriptionId
  ) {
    return reject("SUBSCRIPTION_MISMATCH");
  }

  if (
    expectedEventId != null &&
    Number(expectedEventId) !== result.eventId
  ) {
    return reject("PURCHASE_EVENT_CHANGED");
  }

  const event = await Event.findByPk(purchase.eventId, {
    transaction,
    lock: transaction.LOCK.UPDATE,
  });

  if (!event) return reject("EVENT_NOT_FOUND");

  const subscription = await Subscription.findByPk(normalizedSubscriptionId, {
    include: [{ model: Plan, as: "plan", required: true }],
    transaction,
    lock: transaction.LOCK.UPDATE,
  });

  const existingBonus = await User.findOne({
    where: { subscriptionBonusOfUserId: purchase.id },
    transaction,
    lock: transaction.LOCK.UPDATE,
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

  const eventBlockReason = getEventBlockReason(event);

  // Sin bonus previo, el evento y la elegibilidad deciden antes que el saldo
  if (!existingBonus) {
    if (eventBlockReason) return reject(eventBlockReason);

    const { reason } = evaluateBenefitEligibility({ purchase, subscription });
    if (reason) return reject(reason);

    if (!(await ownsSubscription())) {
      return reject("SUBSCRIPTION_OWNER_MISMATCH");
    }
  } else {
    // RN05: reconocer lo ya concedido, sin generar tickets
    if (
      !subscription ||
      Number(existingBonus.subscriptionIdAtPurchase) !==
        normalizedSubscriptionId ||
      Number(existingBonus.eventId) !== result.eventId ||
      !(await ownsSubscription())
    ) {
      result.alreadyExisted = true;
      return reject("EXISTING_BONUS_MISMATCH");
    }

    result.alreadyExisted = true;
    result.bonusUserId = existingBonus.id;
    result.bonusTickets = Number(existingBonus.ticketsBought || 0);
  }

  const storedLimit = Number(subscription.duplicationLimit || 0);
  const limit =
    storedLimit > 0
      ? storedLimit
      : getDuplicationLimitByPlan(subscription.plan);

  if (!Number.isInteger(limit) || limit <= 0) {
    return reject("INVALID_DUPLICATION_LIMIT");
  }

  const bonuses = await User.findAll({
    where: {
      isSubscriptionBonus: true,
      subscriptionIdAtPurchase: normalizedSubscriptionId,
    },
    transaction,
  });

  const usage = inspectSubscriptionUsage(subscription, bonuses);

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
    if (unrecordedForEvent.length > 0) {
      // Anotarlo no puede superar el límite
      if (usage.activeUsages.length >= limit) {
        blocked = "UNRECORDED_BONUS_USAGE";
      }
    } else if (usage.storedUsed !== usage.activeUsages.length) {
      // Ante un contador que no cuadra no se concede un uso nuevo
      blocked = "DUPLICATION_COUNTER_MISMATCH";
    } else if (usage.activeUsages.length >= limit) {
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

  let bonus = existingBonus;

  if (!bonus) {
    const useNumber = eventConsumed ? usage.storedUsed : usage.storedUsed + 1;

    bonus = await createBonus({
      purchase,
      quantity,
      note:
        `Uso ${useNumber} de ${limit}. ` +
        `Evento #${event.id}. ` +
        `Compra origen #${purchase.id}. ` +
        `Tickets duplicados: ${quantity}. ` +
        `Suscripción #${normalizedSubscriptionId}.`,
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
    transaction,
  });

  result.duplicationUsed = registered.duplicationUsed;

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

  if (args.transaction) return run(args);

  return User.sequelize.transaction((transaction) =>
    run({ ...args, transaction })
  );
}

module.exports = {
  SOURCES,
  applySubscriptionBenefit,
  assignTicketsIfNecessary,
  inspectSubscriptionUsage,
};
