// Motor de duplicaciones con modelos simulados: no verifica SQL, bloqueos ni
// rollback real de PostgreSQL.
const h = require("./helpers/app");
const { test, describe, before, after, beforeEach, afterEach, mock } = require("node:test");
const assert = require("node:assert/strict");

const { Subscription, Client, User, Event, RaffleNumber } = h.models;
const service = require("../services/subscriptionDuplication.service");
const {
  evaluateBenefitEligibility,
  requiresReview,
} = require("../utils/subscriptionEligibility");

const OWNER = { id: 10, dni: "12345678" };

let api;
let sub;
let event;
let rows; // tabla Users en memoria
let assignments;
let transactions;
let fail;

before(async () => {
  api = await h.start();
});
after(() => api.close());

function purchase(id, overrides = {}) {
  const at = h.inDays(-2);
  const row = h.record({
    id,
    eventId: event.id,
    dni: OWNER.dni,
    firstName: "Ana",
    status: false,
    ticketsBought: 10,
    subscriptionBenefitMode: "AUTO",
    hadActiveSubscriptionAtPurchase: true,
    subscriptionIdAtPurchase: sub.id,
    subscriptionCheckedAt: at,
    createdAt: at,
    subscriptionSnapshot: {
      id: sub.id,
      clientId: sub.clientId,
      status: "active",
      paymentValidated: true,
      startAt: sub.startAt.toISOString(),
      endAt: sub.endAt.toISOString(),
      snapshotAt: at.toISOString(),
    },
    isSubscriptionBonus: false,
    isFromSubscription: false,
    ...overrides,
  });
  rows.set(id, row);
  return row;
}

function bonusRow(id, sourceId, eventId) {
  const row = h.record({
    id,
    eventId,
    dni: OWNER.dni,
    status: true,
    ticketsBought: 10,
    isSubscriptionBonus: true,
    subscriptionIdAtPurchase: sub.id,
    subscriptionBonusOfUserId: sourceId,
  });
  rows.set(id, row);
  return row;
}

const bonuses = () => [...rows.values()].filter((row) => row.isSubscriptionBonus);

const matches = (row, where) =>
  Object.entries(where).every(([key, value]) => row[key] === value);

beforeEach(() => {
  sub = h.subscription();
  event = {
    id: 39,
    name: "Evento",
    status: true,
    raffleStatus: "ACTIVE",
    endDate: h.inDays(30).toISOString().slice(0, 10),
    ticketsGenerated: false,
    raffleMode: "INCREMENTAL_POOL",
    autoTicketAssignment: true,
  };
  rows = new Map();
  assignments = [];
  transactions = [];
  fail = {};

  mock.method(console, "log", () => {});
  mock.method(console, "warn", () => {});
  mock.method(console, "error", () => {});
  mock.method(User.sequelize, "transaction", async (work) => {
    const transaction = h.fakeTransaction();
    transactions.push(transaction);
    return work ? work(transaction) : transaction;
  });
  mock.method(User, "findByPk", async (id) => rows.get(Number(id)) || null);
  mock.method(User, "findOne", async ({ where }) =>
    [...rows.values()].find((row) => matches(row, where)) || null
  );
  mock.method(User, "findAll", async ({ where }) =>
    where.isSubscriptionBonus ? bonuses().filter((row) => matches(row, where)) : []
  );
  mock.method(User, "create", async (values) => {
    if (fail.create) throw new Error("fallo al crear el bonus");
    const row = h.record({ id: 1000 + rows.size, ...values });
    rows.set(row.id, row);
    return row;
  });
  mock.method(Event, "findByPk", async () => event);
  mock.method(RaffleNumber, "findAll", async () => []);
  mock.method(Subscription, "findByPk", async () => sub);
  mock.method(Client, "findByPk", async () => OWNER);
  mock.method(Client, "findOne", async () => OWNER);
  mock.method(h.raffleController, "assignAvailableTicketsToUser", async (user, quantity) => {
    if (fail.assign === user.isSubscriptionBonus) throw new Error("fallo al asignar tickets");
    assignments.push({ userId: user.id, quantity });
    return { assignmentId: `a-${user.id}`, tickets: [`A${user.id}`] };
  });
});
afterEach(() => mock.restoreAll());

const validate = (id = 100) => api.call("PUT", `/api/users/${id}`, "admin", { status: true });

// El motor sobre una compra ya validada, con transacción del llamador
const apply = (id = 100, extra = {}) =>
  service.applySubscriptionBenefit({
    purchaseId: id,
    source: service.SOURCES.PURCHASE_VALIDATION,
    transaction: h.fakeTransaction(),
    ...extra,
  });

describe("consumo por evento", () => {
  test("tres compras del mismo evento consumen un solo uso", async () => {
    for (const id of [100, 101, 102]) {
      purchase(id);
      const res = await validate(id);
      assert.equal(res.body.subscriptionBenefit.applied, true, String(id));
      assert.equal(sub.duplicationUsed, 1);
    }
    assert.equal(bonuses().length, 3);
    assert.equal(sub.duplicationLog.length, 1);
    assert.deepEqual(sub.duplicationLog[0].originalUserIds, [100, 101, 102]);
    assert.equal(sub.duplicationLog[0].ticketsDuplicated, 30);
  });

  test("la segunda aplicación sobre la misma compra no hace nada", async () => {
    purchase(100, { status: true });
    const first = await apply();
    const log = JSON.stringify(sub.duplicationLog);
    const second = await apply();

    assert.equal(first.applied, true);
    assert.equal(first.consumedNewUsage, true);
    assert.equal(second.applied, false);
    assert.equal(second.alreadyExisted, true);
    assert.equal(second.bonusUserId, first.bonusUserId);
    assert.equal(bonuses().length, 1);
    assert.equal(assignments.length, 1);
    assert.equal(JSON.stringify(sub.duplicationLog), log);
  });

  test("evento ya consumido con contador que no cuadra: bonus sin tocar el contador", async () => {
    Object.assign(sub, {
      duplicationUsed: 2,
      duplicationLimit: 2,
      duplicationLog: [{ eventId: 39, status: "APPLIED", originalUserIds: [50] }],
    });
    purchase(100, { status: true });
    const result = await apply();

    assert.equal(result.applied, true);
    assert.equal(result.consumedNewUsage, false);
    assert.equal(result.requiresReview, true);
    assert.equal(result.review.reason, "DUPLICATION_COUNTER_MISMATCH");
    assert.equal(sub.duplicationUsed, 2);
  });

  test("evento nuevo sin saldo", async () => {
    Object.assign(sub, {
      duplicationUsed: 1,
      duplicationLog: [{ eventId: 31, status: "APPLIED", originalUserIds: [50] }],
    });
    purchase(100, { status: true });
    const result = await apply();
    assert.equal(result.reason, "DUPLICATION_LIMIT_REACHED");
    assert.equal(bonuses().length, 0);
  });
});

describe("RN05 e historial incompleto", () => {
  test("bonus sin consumo: se anota una vez y no se generan tickets", async () => {
    purchase(100, { status: true });
    bonusRow(101, 100, 39);

    const result = await apply();
    assert.equal(result.applied, false);
    assert.equal(result.alreadyExisted, true);
    assert.equal(result.consumedNewUsage, false);
    assert.equal(sub.duplicationUsed, 1);
    assert.deepEqual(sub.duplicationLog[0].bonusUserIds, [101]);

    await apply();
    assert.equal(sub.duplicationUsed, 1);
    assert.equal(sub.duplicationLog.length, 1);
    assert.equal(bonuses().length, 1);
    assert.equal(assignments.length, 0);
  });

  test("bonus sin consumo en otro evento impide un uso adicional", async () => {
    bonusRow(51, 50, 31);
    purchase(100, { status: true });
    const result = await apply();

    assert.equal(result.reason, "UNRECORDED_BONUS_USAGE");
    assert.equal(result.requiresReview, true);
    assert.equal(bonuses().length, 1);
    assert.equal(sub.duplicationUsed, 0);
  });

  test("bonus sin consumo del mismo evento: nueva compra sin consumir otro uso", async () => {
    sub.duplicationUsed = 1; // contador usado, historial vacío
    bonusRow(51, 50, 39);
    purchase(100, { status: true });
    const result = await apply();

    assert.equal(result.applied, true);
    assert.equal(result.consumedNewUsage, false);
    assert.equal(sub.duplicationUsed, 1);
    assert.deepEqual(sub.duplicationLog[0].originalUserIds, [50, 100]);
  });

  test("bonus de otra suscripción: a revisión, sin escribir", async () => {
    purchase(100, { status: true });
    bonusRow(101, 100, 39).subscriptionIdAtPurchase = 77;
    const result = await apply();

    assert.equal(result.reason, "EXISTING_BONUS_MISMATCH");
    assert.equal(result.bonusUserId, null);
    assert.equal(sub.duplicationLog.length, 0);
  });

  test("diagnóstico de solo lectura", () => {
    sub.duplicationUsed = 2;
    const usage = service.inspectSubscriptionUsage(sub, [{ eventId: 31 }]);
    assert.deepEqual(usage.reasons, ["DUPLICATION_COUNTER_MISMATCH", "UNRECORDED_BONUS_USAGE"]);
    assert.equal(sub.duplicationUsed, 2);
    assert.equal(sub.duplicationLog.length, 0);
  });
});

describe("contrato del servicio", () => {
  for (const [source, reason] of [
    ["SUBSCRIPTION_ACTIVATION", "SOURCE_NOT_ENABLED"],
    ["RENEWAL_EFFECTIVE_START", "SOURCE_NOT_ENABLED"],
    // No depende del interruptor, pero sí del evento seleccionado
    ["ADMIN_REPROCESS", "EVENT_NOT_SELECTED"],
  ]) {
    test(`${source} no concede sin configurar la retroactividad`, async () => {
      purchase(100, { status: true });
      const result = await apply(100, { source });
      assert.equal(result.reason, reason);
      assert.equal(bonuses().length, 0);
    });
  }

  test("origen desconocido", async () => {
    await assert.rejects(apply(100, { source: "OTRO" }), /Origen/);
  });

  test("compra sin validar", async () => {
    purchase(100);
    assert.equal((await apply()).reason, "PURCHASE_NOT_VALIDATED");
  });

  test("suscripción distinta de la de la compra", async () => {
    purchase(100, { status: true });
    assert.equal((await apply(100, { subscriptionId: 8 })).reason, "SUBSCRIPTION_MISMATCH");
  });

  test("no confirma ni revierte la transacción del llamador", async () => {
    purchase(100, { status: true });
    const transaction = h.fakeTransaction();
    await apply(100, { transaction });
    assert.equal(transaction.finished, undefined);
    assert.equal(transactions.length, 0);
  });

  test("sin transacción abre una gestionada", async () => {
    purchase(100, { status: true });
    const result = await apply(100, { transaction: undefined });
    assert.equal(result.applied, true);
    assert.equal(transactions.length, 1);
  });
});

describe("fallos a mitad de la validación: rollback", () => {
  const cases = {
    "crear el bonus": () => (fail.create = true),
    "asignar los tickets originales": () => (fail.assign = false),
    "asignar los tickets del bonus": () => (fail.assign = true),
    "registrar el consumo": () =>
      (sub.update = async () => {
        throw new Error("fallo al registrar");
      }),
  };

  for (const [name, breakIt] of Object.entries(cases)) {
    test(`al ${name}`, async () => {
      // El registro simulado no define isSubscriptionBonus=false por defecto
      purchase(100);
      breakIt();
      const res = await validate();
      assert.equal(res.status, 400);
      assert.equal(transactions.length, 1);
      assert.equal(transactions[0].finished, "rollback");
    });
  }
});

describe("fechas de la evidencia", () => {
  const evaluate = (change) => {
    const row = purchase(100);
    change(row);
    return evaluateBenefitEligibility({ purchase: row, subscription: sub }).reason;
  };

  for (const field of ["createdAt", "subscriptionCheckedAt"]) {
    test(`${field} inválida o ausente`, () => {
      assert.equal(evaluate((row) => (row[field] = "no-es-fecha")), "HISTORICAL_EVIDENCE_MISSING");
      assert.equal(evaluate((row) => (row[field] = null)), "HISTORICAL_EVIDENCE_MISSING");
    });
  }

  test("fechas inválidas en el snapshot", () => {
    assert.equal(
      evaluate((row) => (row.subscriptionSnapshot.endAt = "x")),
      "HISTORICAL_EVIDENCE_MISSING"
    );
  });

  test("LEGACY ya generado va a revisión", () => {
    assert.equal(requiresReview("LEGACY_NUMBERS_ALREADY_GENERATED"), true);
  });
});

describe("compensaciones administrativas", () => {
  beforeEach(() => {
    mock.method(Subscription.sequelize, "transaction", async () => h.fakeTransaction());
    mock.method(Subscription, "update", async () => [0]);
    mock.method(Subscription, "findOne", async () => null);
    mock.method(Client, "findByPk", async () => OWNER);
  });

  test("revalidar el pago conserva un límite ampliado", async () => {
    sub.duplicationLimit = 4;
    const res = await api.call("POST", "/api/subscriptions/5/validate-payment", "admin");
    assert.equal(res.status, 200);
    assert.equal(sub.duplicationLimit, 4);
  });

  test("validar el pago corrige un límite menor que el del plan", async () => {
    Object.assign(sub, { duplicationLimit: 0, status: "pending_validation", paymentValidated: false });
    await api.call("POST", "/api/subscriptions/5/validate-payment", "admin");
    assert.equal(sub.duplicationLimit, 1);
  });

  test("editar sin cambiar de plan conserva el límite ampliado", async () => {
    sub.duplicationLimit = 4;
    const { Plan } = h.models;
    mock.method(Plan, "findOne", async () => h.plan);
    const res = await api.call("PUT", "/api/subscriptions/5", "admin", {
      planId: 1,
      recalcEnd: true,
    });
    assert.equal(res.status, 200);
    assert.equal(sub.duplicationLimit, 4);
  });

  test("un cambio real de plan aplica el límite nuevo", async () => {
    sub.duplicationLimit = 1;
    const { Plan } = h.models;
    mock.method(Plan, "findOne", async () => ({ ...h.plan, id: 2, interval: "year" }));
    const res = await api.call("PUT", "/api/subscriptions/5", "admin", { planId: 2 });
    assert.equal(res.status, 200);
    assert.equal(sub.duplicationLimit, 12);
  });
});

describe("generación LEGACY concurrente", () => {
  let created;
  let cupos;

  beforeEach(() => {
    created = 0;
    cupos = 1;
    Object.assign(event, {
      raffleMode: "LEGACY",
      update: async (values) => Object.assign(event, values),
    });
    mock.method(RaffleNumber.sequelize, "transaction", async () => h.fakeTransaction());
    mock.method(User, "findAll", async () => [{ id: 1, code: "A", ticketsBought: 1 }]);
    mock.method(User, "sum", async () => cupos);
    mock.method(RaffleNumber, "bulkCreate", async (values) => (created += values.length));
  });

  const generate = async () => {
    let status = 200;
    const res = {
      status(code) {
        status = code;
        return res;
      },
      json: () => res,
    };
    await h.raffleController.generateRaffleNumbers({ body: { eventId: 39 } }, res);
    return status;
  };

  test("sin cambios genera", async () => {
    assert.equal(await generate(), 200);
    assert.equal(created, 10);
  });

  test("si entró un bonus mientras tanto, no genera", async () => {
    cupos = 2;
    assert.equal(await generate(), 409);
    assert.equal(created, 0);
    assert.equal(event.ticketsGenerated, false);
  });
});
