// Consultas de solo lectura del panel de beneficios.
//
// El estado de cada compra se calcula en SQL para poder filtrar y paginar sin
// N+1. Es una estimación para orientar: quien decide es el motor, y su
// respuesta exacta se obtiene con la simulación.
const { QueryTypes } = require("sequelize");

const sequelize = require("../db/connection");
const Subscription = require("../models/subscription");
const { BENEFIT_STATUSES } = require("../utils/subscriptionEligibility");
const { isBenefitAdminSchemaReady } = require("./benefitSchema.service");
const {
  describeSelection,
  isRetroactiveEnabled,
} = require("./retroactiveSettings.service");

const PURCHASE_STATUSES = Object.freeze([
  "APPLIED", // tiene su bonus
  "POTENTIALLY_ELIGIBLE", // validada, cubierta y con saldo, pero sin bonus
  "PENDING_VALIDATION",
  "BLOCKED", // hay suscripción, pero no puede conceder
  "NOT_ELIGIBLE",
  "REVIEW", // caso ambiguo: decide un administrador
]);

const DIAGNOSES = Object.freeze([
  "NO_TASK",
  "AUTOMATION_DISABLED",
  "TASK_PENDING",
  "TASK_FAILED",
  "EVENT_SELECTED_LATE",
  "VALIDATED_WITHOUT_BENEFIT",
]);

const select = (sql, replacements) =>
  sequelize.query(sql, { replacements, type: QueryTypes.SELECT });

// duplicationLog antiguo podría no ser un arreglo
const LOG = `CASE WHEN jsonb_typeof(g."duplicationLog") = 'array'
                  THEN g."duplicationLog" ELSE '[]'::jsonb END`;

const PURCHASES = `
  WITH effective AS (
    SELECT "clientId", COUNT(*) AS n, MIN("id") AS id
    FROM "Subscriptions"
    WHERE "paymentValidated" = true AND "status" IN (:benefitStatuses)
      AND "startAt" <= :now AND "endAt" > :now
      AND COALESCE("notes", '') NOT LIKE '%[Eliminación lógica]%'
    GROUP BY "clientId"
  ),
  base AS (
    SELECT u."id", u."firstName", u."lastName", TRIM(u."dni") AS dni,
           u."ticketsBought", u."status" AS validated, u."validationStatus",
           u."createdAt", u."isFromSubscription",
           UPPER(TRIM(u."subscriptionBenefitMode")) AS mode,
           c."id" AS "clientId",
           (u."hadActiveSubscriptionAtPurchase"
             AND u."subscriptionIdAtPurchase" IS NOT NULL) AS "hasOriginal",
           u."subscriptionIdAtPurchase"::int AS "originalSubscriptionId",
           b."id" AS "bonusUserId", b."ticketsBought" AS "bonusTickets",
           b."createdAt" AS "bonusCreatedAt",
           COALESCE(e.n, 0) AS "effectiveCount",
           COALESCE(
             b."subscriptionIdAtPurchase",
             CASE WHEN u."hadActiveSubscriptionAtPurchase"
                  THEN u."subscriptionIdAtPurchase" END,
             CASE WHEN e.n = 1 THEN e.id END
           )::int AS "grantingSubscriptionId",
           r."reason" AS "reviewReason", COALESCE(r.n, 0)::int AS "openReviews"
    FROM "Users" u
    LEFT JOIN LATERAL (
      SELECT * FROM "Users" x WHERE x."subscriptionBonusOfUserId" = u."id"
      ORDER BY x."id" LIMIT 1
    ) b ON true
    LEFT JOIN "Clients" c ON c."dni" = TRIM(u."dni")
    LEFT JOIN effective e ON e."clientId" = c."id"
    LEFT JOIN LATERAL (
      SELECT v."reason", COUNT(*) OVER () AS n
      FROM "SubscriptionBenefitReviews" v
      WHERE v."purchaseId" = u."id" AND v."status" = 'OPEN'
      ORDER BY v."updatedAt" DESC, v."id" DESC LIMIT 1
    ) r ON true
    WHERE u."eventId" = :eventId AND u."isSubscriptionBonus" = false
  ),
  classified AS (
    SELECT base.*,
      CASE
        WHEN "bonusUserId" IS NOT NULL THEN 'APPLIED:'
        WHEN validated IS NOT TRUE THEN 'PENDING_VALIDATION:PURCHASE_NOT_VALIDATED'
        WHEN "isFromSubscription" THEN 'NOT_ELIGIBLE:AUTO_ENROLLED'
        WHEN mode = 'NONE' THEN 'NOT_ELIGIBLE:BENEFIT_MODE_NONE'
        WHEN "ticketsBought" <= 0 THEN 'NOT_ELIGIBLE:NO_TICKETS'
        WHEN "reviewReason" IS NOT NULL THEN 'REVIEW:' || "reviewReason"
        WHEN "hasOriginal" AND g."id" IS NULL THEN 'BLOCKED:SUBSCRIPTION_NOT_FOUND'
        WHEN "hasOriginal" AND (
               g."paymentValidated" IS NOT TRUE
               OR g."status" NOT IN (:benefitStatuses, 'canceled_expired')
               OR COALESCE(g."notes", '') LIKE '%[Eliminación lógica]%')
          THEN 'BLOCKED:SUBSCRIPTION_NOT_ELIGIBLE'
        WHEN NOT "hasOriginal" AND "effectiveCount" > 1
          THEN 'REVIEW:AMBIGUOUS_SUBSCRIPTION'
        WHEN NOT "hasOriginal" AND "effectiveCount" = 0 THEN
          CASE WHEN EXISTS (
                 SELECT 1 FROM "Subscriptions" s
                 WHERE s."clientId" = base."clientId"
                   AND s."paymentValidated" = true
                   AND s."status" IN (:benefitStatuses, 'canceled_expired')
                   AND s."startAt" <= :now AND s."endAt" <= :now
                   AND s."endAt" > base."createdAt")
               THEN 'REVIEW:RETROACTIVE_SUBSCRIPTION_EXPIRED'
               ELSE 'NOT_ELIGIBLE:NO_SUBSCRIPTION' END
        WHEN g."duplicationLimit" > 0
             AND g."duplicationUsed" >= g."duplicationLimit"
             AND NOT EXISTS (
               SELECT 1 FROM jsonb_array_elements(${LOG}) entry
               WHERE entry->>'status' = 'APPLIED'
                 AND entry->>'eventId' = CAST(:eventId AS text))
          THEN 'BLOCKED:DUPLICATION_LIMIT_REACHED'
        ELSE 'POTENTIALLY_ELIGIBLE:'
      END AS verdict,
      j."id" AS "taskId",
      CASE
        WHEN "hasOriginal" THEN 'VALIDATED_WITHOUT_BENEFIT'
        WHEN j."id" IS NULL THEN 'NO_TASK'
        WHEN j."status" = 'FAILED' THEN 'TASK_FAILED'
        WHEN j."status" IN ('PENDING', 'RUNNING') THEN
          CASE WHEN :automation THEN 'TASK_PENDING' ELSE 'AUTOMATION_DISABLED' END
        WHEN j."outcome" IN ('NO_EVENT_SELECTED_AT_START', 'AUTHORIZED_EVENT_CHANGED')
          THEN 'EVENT_SELECTED_LATE'
        ELSE 'VALIDATED_WITHOUT_BENEFIT'
      END AS cause
    FROM base
    LEFT JOIN "Subscriptions" g ON g."id" = base."grantingSubscriptionId"
    LEFT JOIN "SubscriptionBenefitJobs" j
           ON j."subscriptionId" = base."grantingSubscriptionId"
  ),
  purchases AS (
    SELECT classified.*,
           split_part(verdict, ':', 1) AS "benefitStatus",
           NULLIF(split_part(verdict, ':', 2), '') AS "blockReason",
           CASE WHEN verdict = 'POTENTIALLY_ELIGIBLE:' THEN cause END AS diagnosis,
           ("openReviews" > 0 OR verdict LIKE 'REVIEW:%') AS "requiresReview"
    FROM classified
  )`;

const purchaseParams = (eventId) => ({
  eventId,
  now: new Date(),
  benefitStatuses: BENEFIT_STATUSES,
  automation: isRetroactiveEnabled(),
});

const sum = (rows, field, filter = () => true) =>
  rows.filter(filter).reduce((total, row) => total + Number(row[field]), 0);

const countBy = (values, rows, field = "status") =>
  Object.fromEntries(
    values.map((value) => [
      value,
      sum(rows, "count", (row) => row[field] === value),
    ])
  );

async function getDashboard() {
  const { event, ...automation } = await describeSelection();
  const adminSchemaReady = await isBenefitAdminSchemaReady();
  const base = {
    event,
    automation: { ...automation, adminSchemaReady },
    purchases: null,
    tickets: null,
    subscriptions: null,
    tasks: null,
    reviews: null,
    notifications: null,
    blockReasons: [],
  };
  if (!event || !adminSchemaReady) return base;

  const params = purchaseParams(event.id);
  const [groups, [granting], tasks, reviews, notifications] = await Promise.all([
    select(
      `${PURCHASES}
       SELECT "benefitStatus", "blockReason", diagnosis, validated,
              COUNT(*)::int AS count,
              COALESCE(SUM("ticketsBought"), 0)::int AS tickets,
              COALESCE(SUM("bonusTickets"), 0)::int AS "bonusTickets"
       FROM purchases GROUP BY 1, 2, 3, 4`,
      params
    ),
    select(
      `SELECT COUNT(DISTINCT "subscriptionIdAtPurchase")::int AS count
       FROM "Users"
       WHERE "eventId" = :eventId AND "isSubscriptionBonus" = true`,
      params
    ),
    // Una tarea sin evento aún no eligió ninguno: cuenta si puede afectar al actual
    select(
      `SELECT j."status", COUNT(*)::int AS count
       FROM "SubscriptionBenefitJobs" j
       LEFT JOIN "Subscriptions" s ON s."id" = j."subscriptionId"
       WHERE j."status" IN ('PENDING', 'RUNNING')
          OR j."eventId" = :eventId
          OR (j."eventId" IS NULL AND s."endAt" > :now)
       GROUP BY 1`,
      params
    ),
    select(
      `SELECT "status", COUNT(*)::int AS count
       FROM "SubscriptionBenefitReviews"
       WHERE "eventId" = :eventId GROUP BY 1`,
      params
    ),
    select(
      `SELECT "status", COUNT(*)::int AS count
       FROM "SubscriptionBenefitNotifications"
       WHERE "eventId" = :eventId GROUP BY 1`,
      params
    ),
  ]);

  const byStatus = countBy(PURCHASE_STATUSES, groups, "benefitStatus");
  const byReason = new Map();
  for (const { benefitStatus, blockReason, count } of groups) {
    if (!blockReason) continue;
    const key = `${benefitStatus}:${blockReason}`;
    const entry = byReason.get(key) || {
      status: benefitStatus,
      reason: blockReason,
      count: 0,
    };
    entry.count += count;
    byReason.set(key, entry);
  }

  return {
    ...base,
    purchases: {
      total: sum(groups, "count"),
      eligible: byStatus.APPLIED + byStatus.POTENTIALLY_ELIGIBLE,
      withBonus: byStatus.APPLIED,
      potentiallyEligibleWithoutBonus: byStatus.POTENTIALLY_ELIGIBLE,
      byStatus,
      withoutBonusByDiagnosis: countBy(DIAGNOSES, groups, "diagnosis"),
    },
    tickets: {
      original: sum(groups, "tickets"),
      originalValidated: sum(groups, "tickets", (row) => row.validated),
      bonus: sum(groups, "bonusTickets"),
    },
    subscriptions: { consumedBenefit: granting.count },
    tasks: countBy(
      ["PENDING", "RUNNING", "DONE", "REVIEW", "SKIPPED", "FAILED"],
      tasks
    ),
    reviews: countBy(["OPEN", "RESOLVED", "DISMISSED"], reviews),
    notifications: countBy(
      ["PENDING", "SENDING", "SENT", "FAILED", "UNCERTAIN", "SKIPPED"],
      notifications
    ),
    blockReasons: [...byReason.values()].sort((a, b) => b.count - a.count),
  };
}

// Condiciones por filtro. Los valores viajan siempre como parámetros.
const PURCHASE_FILTERS = {
  purchaseId: `"id" = :purchaseId`,
  subscriptionId: `:subscriptionId IN ("grantingSubscriptionId", "originalSubscriptionId")`,
  dni: `dni = :dni`,
  benefitStatus: `"benefitStatus" = :benefitStatus`,
  validated: `validated = :validated`,
  reason: `(COALESCE("blockReason", '') = :reason OR EXISTS (
             SELECT 1 FROM "SubscriptionBenefitReviews" v
             WHERE v."purchaseId" = purchases."id" AND v."status" = 'OPEN'
               AND v."reason" = :reason))`,
  diagnosis: `diagnosis = :diagnosis`,
  requiresReview: `"requiresReview" = :requiresReview`,
  from: `"createdAt" >= :from`,
  to: `"createdAt" < :to`,
};

function whereOf(conditions, filters) {
  const used = Object.keys(filters).map((name) => conditions[name]);
  return used.length ? `WHERE ${used.join(" AND ")}` : "";
}

// Cuándo, por qué vía y si gastó un uso: consta en el historial otorgante
function describeGrant(row, subscription) {
  if (!row.bonusUserId) {
    return { appliedAt: null, source: null, eligibility: null, usage: null };
  }

  const log = Array.isArray(subscription?.duplicationLog)
    ? subscription.duplicationLog
    : [];
  const entry = log.find((item) =>
    [...(item.originalUserIds || []), item.originalUserId]
      .map(Number)
      .includes(row.id)
  );
  const grant = entry?.grants?.find(
    (item) => Number(item.originalUserId) === row.id
  );
  const first = Number(entry?.originalUserId ?? entry?.originalUserIds?.[0]);

  return {
    appliedAt: grant?.appliedAt ?? row.bonusCreatedAt,
    source: grant?.source ?? null,
    eligibility: grant?.eligibility ?? null,
    // null: el historial no lo menciona
    usage: entry ? (first === row.id ? "NEW_USAGE" : "EVENT_ALREADY_CONSUMED") : null,
  };
}

async function listPurchases(eventId, filters, { limit, offset }) {
  const where = whereOf(PURCHASE_FILTERS, filters);
  const params = { ...purchaseParams(eventId), ...filters, limit, offset };

  const [[{ count }], rows] = await Promise.all([
    select(`${PURCHASES} SELECT COUNT(*)::int AS count FROM purchases ${where}`, params),
    select(
      `${PURCHASES} SELECT * FROM purchases ${where}
       ORDER BY "id" DESC LIMIT :limit OFFSET :offset`,
      params
    ),
  ]);

  const ids = rows
    .filter((row) => row.bonusUserId && row.grantingSubscriptionId)
    .map((row) => row.grantingSubscriptionId);
  const subscriptions = await Subscription.findAll({
    where: { id: [...new Set(ids)] },
    attributes: ["id", "duplicationLog"],
  });
  const byId = new Map(subscriptions.map((sub) => [Number(sub.id), sub]));

  return {
    count,
    limit,
    offset,
    rows: rows.map((row) => ({
      purchaseId: row.id,
      client: {
        id: row.clientId,
        firstName: row.firstName,
        lastName: row.lastName,
        dni: row.dni,
      },
      purchasedAt: row.createdAt,
      validated: row.validated,
      validationStatus: row.validationStatus,
      originalTickets: row.ticketsBought,
      bonusTickets: row.bonusTickets ?? 0,
      bonusUserId: row.bonusUserId,
      originalSubscriptionId: row.hasOriginal ? row.originalSubscriptionId : null,
      grantingSubscriptionId: row.grantingSubscriptionId,
      benefitStatus: row.benefitStatus,
      blockReason: row.blockReason,
      diagnosis: row.diagnosis,
      taskId: row.taskId,
      requiresReview: row.requiresReview,
      openReviews: row.openReviews,
      ...describeGrant(row, byId.get(row.grantingSubscriptionId)),
    })),
  };
}

module.exports = {
  PURCHASE_STATUSES,
  DIAGNOSES,
  select,
  whereOf,
  getDashboard,
  listPurchases,
};
