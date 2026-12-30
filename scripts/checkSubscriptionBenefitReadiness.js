// Diagnóstico de SOLO LECTURA: ¿está todo listo para habilitar la retroactividad?
// No repara nada ni muestra datos personales: solo recuentos e identificadores.
//
//   node scripts/checkSubscriptionBenefitReadiness.js --database=<nombre>
//
// --database debe coincidir con DB_NAME: .env puede apuntar a producción y el
// script nunca debe conectarse por descuido. Una base que no sea local exige
// además --allow-remote.
//
// Salida: 0 sin FAIL, 1 con algún FAIL, 2 si no se pudo ejecutar.
require("dotenv").config();
const { Op, QueryTypes } = require("sequelize");

const LOCAL_HOSTS = ["localhost", "127.0.0.1", "::1"];
const MAX_EXAMPLES = 20;

const pass = (message, details) => ({ status: "PASS", message, details });
const warning = (message, details) => ({ status: "WARNING", message, details });
const fail = (message, details) => ({ status: "FAIL", message, details });

/** Motivo para no conectarse, o null. */
function getTargetError(args, env) {
  const flag = args.find((arg) => arg.startsWith("--database="));
  const database = flag?.slice("--database=".length);

  if (!database) return "Indica la base a revisar: --database=<nombre>";
  if (database !== env.DB_NAME) {
    return "--database no coincide con DB_NAME: no se abrió ninguna conexión";
  }
  if (!LOCAL_HOSTS.includes(env.DB_HOST) && !args.includes("--allow-remote")) {
    return "La base no es local: añade --allow-remote para confirmarlo";
  }
  return null;
}

// ---------- instalación ----------

// Las dependencias se cargan al usarlas: importar el script no conecta nada
function requiredModels() {
  return [
    "plan", "client", "subscription", "event", "user", "RaffleNumber",
    "retroactiveBenefitSetting", "subscriptionBenefitJob",
    "subscriptionBenefitReview", "eventModality", "subscriptionBenefitAudit",
    "subscriptionBenefitTaskState", "subscriptionBenefitReviewResolution",
    "subscriptionBenefitNotification",
  ].map((name) => require(`../models/${name}`));
}

async function checkTables({ select }) {
  const rows = await select(
    `SELECT table_name AS "table", column_name AS "column"
     FROM information_schema.columns WHERE table_schema = current_schema()`
  );
  const columns = new Map();
  for (const row of rows) {
    if (!columns.has(row.table)) columns.set(row.table, new Set());
    columns.get(row.table).add(row.column);
  }

  const missing = [];
  for (const model of requiredModels()) {
    const table = model.getTableName();
    if (!columns.has(table)) {
      missing.push(table);
      continue;
    }
    for (const attribute of Object.values(model.getAttributes())) {
      const column = attribute.field;
      if (attribute.type.key !== "VIRTUAL" && !columns.get(table).has(column)) {
        missing.push(`${table}.${column}`);
      }
    }
  }

  return missing.length
    ? fail("Faltan tablas o columnas", { missing })
    : pass("Todas las tablas y columnas existen");
}

// Índices utilizables con exactamente esas columnas. Uno parcial solo cuenta
// si excluye los NULL, que de todos modos no colisionan.
async function hasIndex({ select }, table, columns, { unique }) {
  const rows = await select(
    `SELECT i.indisunique AS "unique",
            pg_get_expr(i.indpred, i.indrelid) AS "predicate",
            ARRAY(SELECT a.attname::text
                  FROM unnest(i.indkey::int2[]) WITH ORDINALITY k(attnum, n)
                  JOIN pg_attribute a
                    ON a.attrelid = i.indrelid AND a.attnum = k.attnum
                  ORDER BY k.n) AS "columns"
     FROM pg_index i
     WHERE i.indrelid = to_regclass(:table) AND i.indisvalid AND i.indisready`,
    { table: `"${table}"` }
  );

  return rows.some(
    (row) =>
      (!unique || row.unique) &&
      (!row.predicate || /^\(+"?\w+"? IS NOT NULL\)+$/.test(row.predicate)) &&
      row.columns.join() === columns.join()
  );
}

async function checkBonusIndex(db) {
  const column = "subscriptionBonusOfUserId";
  if (await hasIndex(db, "Users", [column], { unique: true })) {
    return pass("El índice único impide dos bonus por compra");
  }
  const [{ count }] = await db.select(
    `SELECT COUNT(*)::int AS "count" FROM (
       SELECT 1 FROM "Users" WHERE "${column}" IS NOT NULL
       GROUP BY "${column}" HAVING COUNT(*) > 1) d`
  );
  return fail(`Falta el índice único sobre Users.${column}`, {
    purchasesWithSeveralBonuses: count,
  });
}

async function checkQueueIndexes(db) {
  const required = [
    ["SubscriptionBenefitJobs", ["subscriptionId"], true],
    ["SubscriptionBenefitReviews", ["purchaseId", "reason"], true],
    ["SubscriptionBenefitNotifications", ["bonusUserId"], true],
    ["SubscriptionBenefitTaskStates", ["jobId"], true],
    ["RetroactiveBenefitSettings", ["id"], true],
    ["EventModalities", ["eventId"], true],
    // Solo rendimiento
    ["SubscriptionBenefitJobs", ["status", "runAt"], false],
    ["SubscriptionBenefitNotifications", ["status", "runAt"], false],
  ];
  const missing = [];
  for (const [table, columns, unique] of required) {
    if (!(await hasIndex(db, table, columns, { unique }))) {
      missing.push({ table, columns, unique });
    }
  }

  if (!missing.length) return pass("Índices de la cola completos");
  return missing.some((index) => index.unique)
    ? fail("Faltan índices únicos: podrían repetirse tareas o avisos", { missing })
    : warning("Faltan índices de rendimiento", { missing });
}

async function checkAutomation() {
  const value = process.env.SUBSCRIPTION_RETROACTIVE_ENABLED;
  const note = "según las variables de este entorno";

  if (value === "true") return pass(`Automatización habilitada, ${note}`);
  if (value === undefined || value === "" || value === "false") {
    return pass(`Automatización deshabilitada, ${note}`);
  }
  return warning("Valor no reconocido: solo \"true\" habilita la automatización");
}

// ---------- evento ----------

async function loadSelection({ transaction }) {
  const Event = require("../models/event");
  const Setting = require("../models/retroactiveBenefitSetting");
  const row = await Setting.findByPk(1, { transaction });
  return {
    eventId: row?.eventId ?? null,
    event: row?.eventId ? await Event.findByPk(row.eventId, { transaction }) : null,
  };
}

const NOT_CONFIGURED = () => ({
  ...warning("Todavía no hay un evento seleccionado"),
  notConfigured: true,
});

async function checkSelectedEvent(db) {
  const { getSelectionBlockReason } = require("../services/retroactiveSettings.service");
  const { eventId, event } = await loadSelection(db);
  if (!eventId) return NOT_CONFIGURED();

  const reason = await getSelectionBlockReason(event, db.transaction);
  return reason
    ? fail("El evento seleccionado no admite beneficios", { eventId, reason })
    : pass("El evento seleccionado admite beneficios", { eventId });
}

async function checkNumbers(db) {
  const { RAFFLE_MAX_CAPACITY } = require("../controllers/raffleNumber.controller");
  const { isQrOnly } = require("../services/eventModality.service");
  const { eventId, event } = await loadSelection(db);
  if (!eventId) return NOT_CONFIGURED();
  if (!event) return fail("El evento seleccionado no existe", { eventId });
  if (await isQrOnly(eventId, db.transaction)) {
    return fail("El evento es solo QR: no tiene números", { eventId });
  }
  if (event.raffleMode !== "INCREMENTAL_POOL") {
    return event.ticketsGenerated
      ? fail("Los números del evento ya se generaron: no admite bonus", { eventId })
      : pass("Los números se generarán al cerrar el evento", { eventId });
  }

  const [pool] = await db.select(
    `SELECT COUNT(*) FILTER (WHERE "status" = 'AVAILABLE')::int AS "available",
            COALESCE(MAX("sequence"), 0)::int AS "capacity",
            COUNT(*) FILTER (WHERE "sequence" IS NULL)::int AS "legacy"
     FROM "RaffleNumbers" WHERE "eventId" = :eventId`,
    { eventId }
  );
  // Máximo que podría pedirse: un bonus por cada compra validada sin bonus
  const [{ demand }] = await db.select(
    `SELECT COALESCE(SUM(p."ticketsBought"), 0)::int AS "demand"
     FROM "Users" p
     WHERE p."eventId" = :eventId AND p."status" = true
       AND p."isSubscriptionBonus" IS NOT TRUE
       AND NOT EXISTS (SELECT 1 FROM "Users" b
                       WHERE b."subscriptionBonusOfUserId" = p."id")`,
    { eventId }
  );

  const obtainable = pool.available + Math.max(0, RAFFLE_MAX_CAPACITY - pool.capacity);
  const details = {
    eventId,
    available: pool.available,
    obtainable,
    maximumPossibleDemand: demand,
  };

  if (Number(event.raffleCurrentCapacity || 0) !== pool.capacity) {
    return fail("La capacidad del evento no coincide con sus números", {
      ...details,
      eventCapacity: Number(event.raffleCurrentCapacity || 0),
      numbersCapacity: pool.capacity,
    });
  }
  if (pool.capacity === 0 && pool.legacy > 0) {
    return fail("Hay números antiguos: el pool no puede iniciarse", details);
  }
  if (obtainable === 0) return fail("No quedan números", details);
  return demand > obtainable
    ? warning("Podrían no alcanzar los números para todas las compras", details)
    : pass("Hay números suficientes", details);
}

// ---------- datos ----------

async function checkQrModality({ select }) {
  const rows = await select(
    `SELECT m."eventId",
            EXISTS (SELECT 1 FROM "RaffleNumbers" r
                    WHERE r."eventId" = m."eventId") AS "hasNumbers",
            EXISTS (SELECT 1 FROM "Users" u WHERE u."eventId" = m."eventId"
                    AND u."isSubscriptionBonus" = true) AS "hasBonuses"
     FROM "EventModalities" m WHERE m."qrOnly" = true ORDER BY m."eventId"`
  );
  const wrong = rows.filter((row) => row.hasNumbers || row.hasBonuses);

  return wrong.length
    ? fail("Hay eventos solo QR con números o bonus", {
        count: wrong.length,
        examples: wrong.slice(0, MAX_EXAMPLES),
      })
    : pass("Ningún evento solo QR tiene números ni bonus", { qrOnly: rows.length });
}

async function checkCounters({ transaction }) {
  const Subscription = require("../models/subscription");
  const { BENEFIT_STATUSES } = require("../utils/subscriptionEligibility");
  const {
    inspectSubscriptionUsage,
    loadSubscriptionBonuses,
  } = require("../services/subscriptionDuplication.service");

  const now = new Date();
  const subscriptions = await Subscription.findAll({
    where: {
      paymentValidated: true,
      status: BENEFIT_STATUSES,
      startAt: { [Op.lte]: now },
      endAt: { [Op.gt]: now },
    },
    order: [["id", "ASC"]],
    transaction,
  });

  const wrong = [];
  for (const subscription of subscriptions) {
    const { bonuses, missingBonusIds } = await loadSubscriptionBonuses(
      subscription,
      transaction
    );
    const { reasons } = inspectSubscriptionUsage(subscription, bonuses, missingBonusIds);
    if (reasons.length) wrong.push({ subscriptionId: subscription.id, reasons });
  }

  return wrong.length
    ? warning("Hay suscripciones vigentes con contadores inconsistentes", {
        count: wrong.length,
        examples: wrong.slice(0, MAX_EXAMPLES),
      })
    : pass("Contadores consistentes", { reviewed: subscriptions.length });
}

async function checkOverlaps({ select }) {
  const { BENEFIT_STATUSES } = require("../utils/subscriptionEligibility");
  const rows = await select(
    `SELECT a."id" AS "subscriptionId", b."id" AS "overlapsWith"
     FROM "Subscriptions" a
     JOIN "Subscriptions" b
       ON b."clientId" = a."clientId" AND b."id" > a."id"
      AND b."startAt" < a."endAt" AND b."endAt" > a."startAt"
     WHERE a."paymentValidated" AND b."paymentValidated"
       AND a."status" IN (:statuses) AND b."status" IN (:statuses)
       AND a."endAt" > :now AND b."endAt" > :now
     ORDER BY 1, 2`,
    { statuses: [...BENEFIT_STATUSES], now: new Date() }
  );

  return rows.length
    ? warning("Hay suscripciones vigentes que se cruzan: quedarán en revisión", {
        count: rows.length,
        examples: rows.slice(0, MAX_EXAMPLES),
      })
    : pass("Ninguna suscripción vigente se cruza con otra");
}

async function checkTasks({ select }) {
  const [counts] = await select(
    `SELECT COUNT(*) FILTER (WHERE "status" = 'FAILED')::int AS "failed",
            COUNT(*) FILTER (WHERE "status" = 'RUNNING'
                             AND "leaseUntil" < :now)::int AS "interrupted"
     FROM "SubscriptionBenefitJobs"`,
    { now: new Date() }
  );
  return counts.failed || counts.interrupted
    ? warning("Hay tareas fallidas o interrumpidas", counts)
    : pass("Sin tareas fallidas");
}

async function checkReviews({ select }) {
  const rows = await select(
    `SELECT "reason", COUNT(*)::int AS "count" FROM "SubscriptionBenefitReviews"
     WHERE "status" = 'OPEN' GROUP BY "reason" ORDER BY "reason"`
  );
  return rows.length
    ? warning("Hay revisiones abiertas", { byReason: rows })
    : pass("Sin revisiones abiertas");
}

async function checkNotifications({ select }) {
  const rows = await select(
    `SELECT "status", COUNT(*)::int AS "count"
     FROM "SubscriptionBenefitNotifications"
     WHERE "status" IN ('PENDING', 'SENDING', 'FAILED', 'UNCERTAIN')
     GROUP BY "status" ORDER BY "status"`
  );
  return rows.length
    ? warning("Hay avisos sin entregar o sin confirmar", { byStatus: rows })
    : pass("Sin avisos pendientes ni inciertos");
}

const CHECKS = [
  ["INSTALLATION", "Tablas", checkTables],
  ["INSTALLATION", "Un bonus por compra", checkBonusIndex],
  ["INSTALLATION", "Índices de la cola", checkQueueIndexes],
  ["INSTALLATION", "Automatización", checkAutomation],
  ["EVENT", "Evento seleccionado", checkSelectedEvent],
  ["EVENT", "Disponibilidad de números", checkNumbers],
  ["DATA", "Modalidad QR", checkQrModality],
  ["DATA", "Contadores", checkCounters],
  ["DATA", "Solapamientos", checkOverlaps],
  ["DATA", "Tareas", checkTasks],
  ["DATA", "Revisiones", checkReviews],
  ["DATA", "Avisos", checkNotifications],
];

async function runCheck(sequelize, check) {
  try {
    return await sequelize.transaction(async (transaction) => {
      // PostgreSQL rechaza cualquier escritura dentro de esta transacción
      await sequelize.query("SET TRANSACTION READ ONLY", { transaction });
      const select = (sql, replacements = {}) =>
        sequelize.query(sql, { replacements, transaction, type: QueryTypes.SELECT });
      return await check({ select, transaction });
    });
  } catch (error) {
    // Sin el texto del error: podría citar datos. El código basta para buscarlo.
    return fail("No se pudo comprobar", {
      code: error.original?.code || error.name,
    });
  }
}

/** Ejecuta todas las comprobaciones sobre la conexión configurada. */
async function diagnose() {
  const sequelize = require("../db/connection");
  await sequelize.authenticate();

  const checks = [];
  for (const [area, name, check] of CHECKS) {
    checks.push({ area, name, ...(await runCheck(sequelize, check)) });
  }

  const failed = (area) =>
    checks.some((c) => c.area === area && c.status === "FAIL");
  const notConfigured = checks.some((c) => c.notConfigured);

  let event = "READY";
  if (failed("EVENT")) event = "NOT_READY";
  else if (notConfigured) event = "NOT_CONFIGURED";

  return {
    installation: failed("INSTALLATION") ? "NOT_READY" : "PREPARED",
    event,
    checks,
  };
}

const SUMMARY = {
  PREPARED: "preparada",
  READY: "preparado",
  NOT_CONFIGURED: "todavía no configurado",
  NOT_READY: "con problemas",
};

async function main() {
  const targetError = getTargetError(process.argv.slice(2), process.env);
  if (targetError) {
    console.error(targetError);
    process.exitCode = 2;
    return;
  }

  try {
    const report = await diagnose();
    for (const { status, area, name, message, details } of report.checks) {
      console.log(`${status.padEnd(7)} [${area}] ${name}: ${message}`);
      if (details) console.log(`        ${JSON.stringify(details)}`);
    }
    console.log(`\nInstalación: ${SUMMARY[report.installation]}`);
    console.log(`Evento: ${SUMMARY[report.event]}`);
    if (report.checks.some((check) => check.status === "FAIL")) {
      process.exitCode = 1;
    }
  } finally {
    await require("../db/connection").close();
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error("Diagnóstico fallido:", error.original?.code || error.name);
    process.exitCode = 2;
  });
}

module.exports = { diagnose, getTargetError };
