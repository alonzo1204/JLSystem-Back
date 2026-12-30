// Integración HTTP de compra y validación; modelos y asignación de números simulados.
const h = require("./helpers/app");
const { test, describe, before, after, beforeEach, afterEach, mock } = require("node:test");
const assert = require("node:assert/strict");
const { Op } = require("sequelize");

const { Subscription, Client, User, Event, RaffleNumber } = h.models;

const OWNER = { id: 10, dni: "12345678" };

let api;
let sub;
let purchase;
let event;
let createdBonuses;
let assignments;
let subscriptionLookups;

before(async () => {
  api = await h.start();
});
after(() => api.close());

// Snapshot tal como lo guarda el servidor (JSONB: fechas en texto)
function snapshotOf(subscription, purchasedAt) {
  return {
    id: subscription.id,
    clientId: subscription.clientId,
    status: "active",
    paymentValidated: true,
    startAt: new Date(subscription.startAt).toISOString(),
    endAt: new Date(subscription.endAt).toISOString(),
    snapshotAt: new Date(purchasedAt).toISOString(),
  };
}

// Deja la compra como registrada en ese momento durante `subscription`
function buyDuring(subscription, purchasedAt) {
  sub = subscription;
  purchase.subscriptionSnapshot = snapshotOf(subscription, purchasedAt);
  purchase.subscriptionCheckedAt = new Date(purchasedAt);
  purchase.createdAt = new Date(purchasedAt);
}

beforeEach(() => {
  createdBonuses = [];
  assignments = [];
  subscriptionLookups = [];
  purchase = h.record({
    id: 100,
    eventId: 39,
    dni: OWNER.dni,
    firstName: "Ana",
    lastName: "Prueba",
    status: false,
    ticketsBought: 10,
    subscriptionBenefitMode: "AUTO",
    hadActiveSubscriptionAtPurchase: true,
    subscriptionIdAtPurchase: 5,
    isSubscriptionBonus: false,
    isFromSubscription: false,
  });
  buyDuring(h.subscription(), h.inDays(-2));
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

  mock.method(console, "log", () => {});
  mock.method(console, "warn", () => {});
  mock.method(User.sequelize, "transaction", async () => h.fakeTransaction());
  mock.method(User, "findByPk", async () => purchase);
  mock.method(User, "findOne", async () => null);
  mock.method(User, "findAll", async () => []);
  mock.method(User, "create", async (values) => {
    createdBonuses.push(values);
    return h.record({ id: 101, ...values });
  });
  mock.method(Event, "findByPk", async () => event);
  mock.method(RaffleNumber, "findAll", async () => []);
  mock.method(Subscription, "findByPk", async (id) => {
    subscriptionLookups.push(Number(id));
    return sub;
  });
  mock.method(Client, "findByPk", async () => OWNER);
  mock.method(Client, "findOne", async () => OWNER);
  mock.method(h.raffleController, "assignAvailableTicketsToUser", async (user, quantity) => {
    assignments.push({ userId: user.id, quantity });
    return { assignmentId: `a-${user.id}`, tickets: [`A${user.id}`] };
  });
});
afterEach(() => {
  mock.restoreAll();
  mock.timers.reset();
});

const validatePurchase = () => api.call("PUT", "/api/users/100", "admin", { status: true });

function assertBonus(res, { uses = 1, quantity = 10 } = {}) {
  assert.equal(res.status, 200);
  assert.equal(res.body.subscriptionBenefit.reason, null);
  assert.equal(res.body.subscriptionBenefit.applied, true);
  assert.equal(createdBonuses.length, 1);
  assert.equal(createdBonuses[0].subscriptionBonusOfUserId, 100);
  assert.equal(createdBonuses[0].ticketsBought, quantity);
  assert.equal(purchase.ticketsBought, quantity);
  assert.deepEqual(assignments, [
    { userId: 100, quantity },
    { userId: 101, quantity },
  ]);
  assert.equal(sub.duplicationUsed, uses);
}

// La compra original siempre se valida y recibe sus números
function assertNoBonus(res, reason, { review } = {}) {
  assert.equal(res.status, 200);
  assert.equal(res.body.subscriptionBenefit.applied, false);
  assert.equal(res.body.subscriptionBenefit.reason, reason);
  if (review !== undefined) {
    assert.equal(res.body.subscriptionBenefit.requiresReview, review);
  }
  assert.equal(createdBonuses.length, 0);
  assert.equal(sub.saves.length, 0);
  assert.deepEqual(assignments, [{ userId: 100, quantity: 10 }]);
  assert.equal(purchase.status, true);
  assert.equal(purchase.ticketsBought, 10);
}

describe("elegibilidad actual", () => {
  for (const status of ["active", "canceled_grace"]) {
    test(`1. ${status} pagada, comprada y validada dentro de la vigencia`, async () => {
      buyDuring(h.subscription({ status, duplicationLimit: 4 }), h.inDays(-2));
      assertBonus(await validatePurchase());
      assert.equal(sub.duplicationLimit, 4); // 18. compensación conservada
      assert.equal(sub.duplicationLog[0].eventId, 39);
    });
  }

  test("6. renovación pagada que aún no empieza", async () => {
    sub = h.subscription({ startAt: h.inDays(2), endAt: h.inDays(32) });
    assertNoBonus(await validatePurchase(), "SUBSCRIPTION_NOT_IN_PERIOD");
  });

  test("suscripción en past_due", async () => {
    sub.status = "past_due";
    assertNoBonus(await validatePurchase(), "SUBSCRIPTION_STATUS_NOT_ELIGIBLE");
  });
});

describe("RN16: elegibilidad histórica", () => {
  const START = "2026-12-01T05:00:00.000Z";
  const END = "2027-01-01T04:59:59.000Z"; // 31/12 23:59:59 en Lima
  const BOUGHT = "2026-12-28T15:00:00.000Z";

  function scenario(overrides = {}) {
    mock.timers.enable({ apis: ["Date"], now: new Date("2027-01-02T15:00:00.000Z") });
    event.endDate = "2027-01-15";
    const original = { startAt: new Date(START), endAt: new Date(END) };
    buyDuring(h.subscription(original), BOUGHT);
    Object.assign(sub, overrides);
  }

  const natural = {
    "vencida y todavía marcada active": {},
    "normalizada a canceled_expired": { status: "canceled_expired", canceledAt: new Date("2027-01-01T12:00:00Z") },
    "cancelada con gracia y ya vencida": { status: "canceled_grace", canceledAt: new Date("2026-12-29T12:00:00Z") },
  };

  for (const [name, overrides] of Object.entries(natural)) {
    test(`2. ${name}: 10 originales y 10 bonus`, async () => {
      scenario({ duplicationLimit: 3, ...overrides });
      assertBonus(await validatePurchase());
      assert.equal(sub.duplicationLimit, 3);
      assert.equal(createdBonuses[0].subscriptionIdAtPurchase, 5);
    });
  }

  test("7. usa la suscripción original aunque haya una renovación vigente", async () => {
    scenario();
    const renewal = h.subscription({ id: 6, startAt: new Date(END), endAt: new Date("2027-02-01T05:00:00Z") });
    const findOne = mock.method(Subscription, "findOne", async () => renewal);

    assertBonus(await validatePurchase());
    assert.deepEqual(subscriptionLookups, [5]);
    assert.equal(findOne.mock.callCount(), 0);
    assert.equal(renewal.duplicationUsed, 0);
  });

  const cut = {
    "8. desactivada antes de vencer": [
      { status: "canceled_expired", canceledAt: new Date("2026-12-29T12:00:00Z"), notes: "[Eliminación lógica] x" },
      "SUBSCRIPTION_DEACTIVATED",
    ],
    "8. desactivada después de vencer": [
      { status: "canceled_expired", canceledAt: new Date("2027-01-01T12:00:00Z"), notes: "[Eliminación lógica] x" },
      "SUBSCRIPTION_DEACTIVATED",
    ],
    "8. revocada antes de su fin": [
      { status: "canceled_expired", canceledAt: new Date("2026-12-29T12:00:00Z") },
      "SUBSCRIPTION_ENDED_EARLY",
    ],
    "8. reemplazada acortando su vigencia": [
      { status: "canceled_expired", endAt: new Date("2026-12-29T12:00:00Z"), canceledAt: new Date("2026-12-29T12:00:00Z") },
      "SUBSCRIPTION_ENDED_EARLY",
    ],
    "8. pago retirado": [
      { status: "canceled_expired", paymentValidated: false, canceledAt: new Date("2027-01-01T12:00:00Z") },
      "SUBSCRIPTION_NOT_PAID",
    ],
    "fechas movidas y ya no cubren la compra": [
      { startAt: new Date("2026-12-30T00:00:00Z") },
      "SNAPSHOT_INCONSISTENT",
    ],
  };

  for (const [name, [overrides, reason]] of Object.entries(cut)) {
    test(name, async () => {
      scenario(overrides);
      assertNoBonus(await validatePurchase(), reason);
    });
  }

  test("11. sin saldo para un evento nuevo", async () => {
    scenario({
      duplicationLimit: 1,
      duplicationUsed: 1,
      duplicationLog: [{ eventId: 31, status: "APPLIED", originalUserIds: [50] }],
    });
    assertNoBonus(await validatePurchase(), "DUPLICATION_LIMIT_REACHED", { review: false });
  });

  test("12. evento ya consumido y saldo cero: bonus sin consumir otro uso", async () => {
    scenario({
      duplicationLimit: 1,
      duplicationUsed: 1,
      duplicationLog: [{ eventId: 39, status: "APPLIED", originalUserIds: [50], bonusUserIds: [51] }],
    });
    assertBonus(await validatePurchase(), { uses: 1 });
    assert.equal(sub.duplicationLog.length, 1);
    assert.deepEqual(sub.duplicationLog[0].originalUserIds, [50, 100]);
  });
});

describe("evidencia insuficiente o manipulada", () => {
  test("3. compra registrada antes de la suscripción", async () => {
    purchase.hadActiveSubscriptionAtPurchase = false;
    purchase.subscriptionIdAtPurchase = null;
    purchase.subscriptionSnapshot = null;
    assertNoBonus(await validatePurchase(), null);
  });

  test("4. suscripción sin pagar al comprar", async () => {
    purchase.subscriptionSnapshot.status = "pending_validation";
    purchase.subscriptionSnapshot.paymentValidated = false;
    assertNoBonus(await validatePurchase(), "SNAPSHOT_NOT_PAID", { review: true });
  });

  test("5. pagada hoy pero sin evidencia histórica", async () => {
    purchase.subscriptionSnapshot = null;
    assertNoBonus(await validatePurchase(), "HISTORICAL_EVIDENCE_MISSING", { review: true });
  });

  test("5. snapshot que no registra el pago", async () => {
    delete purchase.subscriptionSnapshot.paymentValidated;
    assertNoBonus(await validatePurchase(), "HISTORICAL_EVIDENCE_MISSING", { review: true });
  });

  const tampered = {
    "de otra suscripción": (s) => (s.id = 8),
    "de otro cliente": (s) => (s.clientId = 11),
    "con compra anterior al inicio": (s) => (s.startAt = h.inDays(-1).toISOString()),
    "con compra posterior al fin": (s) => (s.endAt = h.inDays(-3).toISOString()),
    "con fecha distinta a la de la compra": (s) => (s.snapshotAt = h.inDays(-4).toISOString()),
  };

  for (const [name, change] of Object.entries(tampered)) {
    test(`9. snapshot ${name}`, async () => {
      change(purchase.subscriptionSnapshot);
      assertNoBonus(await validatePurchase(), "SNAPSHOT_INCONSISTENT", { review: true });
    });
  }

  test("10. DNI de la compra distinto al del titular", async () => {
    purchase.dni = "87654321";
    assertNoBonus(await validatePurchase(), "SUBSCRIPTION_OWNER_MISMATCH", { review: true });
  });

  test("contador que no coincide con el historial: no concede ni lo sobrescribe", async () => {
    sub.duplicationLimit = 6;
    sub.duplicationUsed = 2;
    assertNoBonus(await validatePurchase(), "DUPLICATION_COUNTER_MISMATCH", { review: true });
    assert.equal(sub.duplicationUsed, 2);
  });

  test("el administrador no puede reescribir el snapshot al validar", async () => {
    purchase.subscriptionSnapshot = null;
    const res = await api.call("PUT", "/api/users/100", "admin", {
      status: true,
      subscriptionSnapshot: snapshotOf(sub, h.inDays(-2)),
    });
    assertNoBonus(res, "HISTORICAL_EVIDENCE_MISSING");
    assert.equal(purchase.subscriptionSnapshot, null);
  });
});

describe("compra ya duplicada", () => {
  test("13. registrada en el historial: no se repite", async () => {
    sub.duplicationUsed = 1;
    sub.duplicationLog = [{ eventId: 39, status: "APPLIED", originalUserIds: [100] }];
    assertNoBonus(await validatePurchase(), "SOURCE_USER_ALREADY_DUPLICATED");
  });

  test("13. con bonus existente: no crea un segundo", async () => {
    mock.method(User, "findOne", async () => h.record({ id: 101, ticketsBought: 10 }));
    const res = await validatePurchase();
    assert.equal(res.status, 200);
    assert.equal(createdBonuses.length, 0);
  });
});

describe("restricciones del evento", () => {
  const closed = {
    "14. evento inactivo": [{ status: false }, "EVENT_CLOSED"],
    "14. sorteo finalizado": [{ raffleStatus: "FINALIZED" }, "EVENT_CLOSED"],
    "14. fecha de fin pasada": [{ endDate: "2000-01-01" }, "EVENT_ENDED"],
  };

  for (const [name, [overrides, reason]] of Object.entries(closed)) {
    test(name, async () => {
      Object.assign(event, overrides);
      assertNoBonus(await validatePurchase(), reason);
    });
  }

  test("14. el último día cuenta según la hora de Lima", async () => {
    // 03/01 04:00 UTC todavía es 02/01 en Lima
    mock.timers.enable({ apis: ["Date"], now: new Date("2027-01-03T04:00:00.000Z") });
    buyDuring(h.subscription({ startAt: h.inDays(-5), endAt: h.inDays(25) }), h.inDays(-2));
    event.endDate = "2027-01-02";
    assertBonus(await validatePurchase());
  });

  test("15. LEGACY con números ya generados", async () => {
    Object.assign(event, { raffleMode: "LEGACY", ticketsGenerated: true });
    const res = await validatePurchase();
    assert.equal(res.body.subscriptionBenefit.reason, "LEGACY_NUMBERS_ALREADY_GENERATED");
    assert.equal(createdBonuses.length, 0);
    assert.equal(assignments.length, 0);
    assert.equal(purchase.status, true);
  });

  test("15. LEGACY sin generar: hay bonus y los números esperan al lote", async () => {
    event.raffleMode = "LEGACY";
    const res = await validatePurchase();
    assert.equal(res.body.subscriptionBenefit.applied, true);
    assert.equal(assignments.length, 0);
  });
});

describe("16. registro de compra (ruta pública)", () => {
  let created;
  let where;
  let found;

  beforeEach(() => {
    created = null;
    where = null;
    found = h.subscription();
    Object.assign(event, { price: 10, ticketCount: 100 });
    mock.method(User, "sum", async () => 0);
    mock.method(Client, "findOne", async () => OWNER);
    mock.method(Subscription, "findOne", async (options) => {
      where = options.where;
      return found;
    });
    mock.method(User, "create", async (values) => {
      created = values;
      return h.record({ id: 100, ...values });
    });
  });

  const buy = (who, extra = {}) =>
    api.call("POST", "/api/users", who, { eventId: 39, dni: OWNER.dni, amountPaid: 10, ...extra });

  test("solo busca suscripciones pagadas y no expone el snapshot", async () => {
    const res = await buy(null);
    assert.equal(res.status, 201);
    assert.equal(where.paymentValidated, true);
    assert.deepEqual(where.status[Op.in], ["active", "canceled_grace"]);
    assert.equal("subscriptionSnapshot" in res.body, false);
  });

  test("ignora los campos internos enviados por el cliente", async () => {
    found = null;
    const res = await buy(null, {
      id: 999,
      status: true,
      hadActiveSubscriptionAtPurchase: true,
      subscriptionIdAtPurchase: 77,
      subscriptionSnapshot: { id: 77, paymentValidated: true },
      subscriptionCheckedAt: "2020-01-01",
      isSubscriptionBonus: true,
      subscriptionBonusOfUserId: 1,
      isFromSubscription: true,
    });
    assert.equal(res.status, 201);
    assert.equal(created.id, undefined);
    assert.equal(created.status, false);
    assert.equal(created.hadActiveSubscriptionAtPurchase, false);
    assert.equal(created.subscriptionIdAtPurchase, null);
    assert.equal(created.subscriptionSnapshot, null);
    assert.ok(created.subscriptionCheckedAt.getFullYear() > 2020);
    assert.equal(created.isSubscriptionBonus, false);
    assert.equal(created.subscriptionBonusOfUserId, null);
    assert.equal(created.isFromSubscription, false);
  });

  for (const [who, sent, stored] of [
    [null, "NONE", "AUTO"],
    [null, "FORCE", "AUTO"],
    ["owner", "NONE", "AUTO"],
    ["admin", "NONE", "NONE"],
    ["admin", "FORCE", "FORCE"],
    ["admin", "AUTO", "AUTO"],
  ]) {
    test(`modo ${sent} enviado por ${who || "anónimo"} queda ${stored}`, async () => {
      const res = await buy(who, { subscriptionBenefitMode: sent });
      assert.equal(res.status, 201);
      assert.equal(created.subscriptionBenefitMode, stored);
    });
  }
});
