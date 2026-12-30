// Integración HTTP de compra y validación; modelos y asignación de números simulados.
const h = require("./helpers/app");
const { test, describe, before, after, beforeEach, afterEach, mock } = require("node:test");
const assert = require("node:assert/strict");
const { Op } = require("sequelize");

const { Subscription, Client, User, Event, RaffleNumber } = h.models;

let api;
let sub;
let purchase;
let createdBonuses;
let assignments;

before(async () => {
  api = await h.start();
});
after(() => api.close());

beforeEach(() => {
  sub = h.subscription();
  createdBonuses = [];
  assignments = [];
  purchase = h.record({
    id: 100,
    eventId: 39,
    dni: "12345678",
    firstName: "Ana",
    lastName: "Prueba",
    status: false,
    ticketsBought: 2,
    subscriptionBenefitMode: "AUTO",
    hadActiveSubscriptionAtPurchase: true,
    subscriptionIdAtPurchase: 5,
    subscriptionSnapshot: { id: 5, status: "active", paymentValidated: true },
    isSubscriptionBonus: false,
    isFromSubscription: false,
  });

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
  mock.method(Event, "findByPk", async () => ({
    id: 39,
    name: "Evento",
    raffleMode: "INCREMENTAL_POOL",
    autoTicketAssignment: true,
  }));
  mock.method(RaffleNumber, "findAll", async () => []);
  mock.method(Subscription, "findByPk", async () => sub);
  mock.method(Client, "findByPk", async () => ({ id: 10, dni: "12345678" }));
  mock.method(h.raffleController, "assignAvailableTicketsToUser", async (user, quantity) => {
    assignments.push({ userId: user.id, quantity });
    return { assignmentId: `a-${user.id}`, tickets: [`A${user.id}`] };
  });
});
afterEach(() => mock.restoreAll());

const validatePurchase = () => api.call("PUT", "/api/users/100", "admin", { status: true });

function assertNoBonus(res, reason) {
  assert.equal(res.status, 200);
  assert.equal(res.body.subscriptionBenefit.applied, false);
  assert.equal(res.body.subscriptionBenefit.reason, reason);
  assert.equal(createdBonuses.length, 0);
  assert.equal(sub.duplicationUsed, 0);
  assert.deepEqual(sub.duplicationLog, []);
  // 14. la compra original sigue validándose y recibiendo sus números
  assert.deepEqual(assignments, [{ userId: 100, quantity: 2 }]);
  assert.equal(purchase.status, true);
}

describe("sin beneficio", () => {
  const cases = [
    ["9. suscripción pendiente", { status: "pending_validation", paymentValidated: false }, "SUBSCRIPTION_NOT_PAID"],
    ["10. suscripción no pagada", { paymentValidated: false }, "SUBSCRIPTION_NOT_PAID"],
    ["10. cancelada en gracia sin pago", { status: "canceled_grace", paymentValidated: false }, "SUBSCRIPTION_NOT_PAID"],
    ["11. suscripción desactivada", { status: "canceled_expired" }, "SUBSCRIPTION_STATUS_NOT_ELIGIBLE"],
    ["past_due", { status: "past_due" }, "SUBSCRIPTION_STATUS_NOT_ELIGIBLE"],
    ["vigencia terminada", { startAt: h.inDays(-40), endAt: h.inDays(-1) }, "SUBSCRIPTION_NOT_IN_PERIOD"],
    ["vigencia aún no iniciada", { startAt: h.inDays(2) }, "SUBSCRIPTION_NOT_IN_PERIOD"],
  ];

  for (const [name, overrides, reason] of cases) {
    test(name, async () => {
      sub = h.subscription(overrides);
      assertNoBonus(await validatePurchase(), reason);
    });
  }

  test("snapshot tomado cuando no estaba pagada, aunque hoy lo esté", async () => {
    purchase.subscriptionSnapshot = { id: 5, status: "pending_validation", paymentValidated: false };
    assertNoBonus(await validatePurchase(), "SNAPSHOT_NOT_PAID");
  });

  test("la suscripción pertenece a otro DNI", async () => {
    Client.findByPk.mock.mockImplementation(async () => ({ id: 10, dni: "87654321" }));
    assertNoBonus(await validatePurchase(), "SUBSCRIPTION_OWNER_MISMATCH");
  });
});

describe("con beneficio", () => {
  for (const status of ["active", "canceled_grace"]) {
    test(`${status === "active" ? "12" : "13"}. ${status} pagada y vigente`, async () => {
      sub = h.subscription({ status, duplicationLimit: 4 });
      const res = await validatePurchase();

      assert.equal(res.status, 200);
      assert.equal(res.body.subscriptionBenefit.applied, true);
      assert.equal(res.body.subscriptionBenefit.reason, null);
      assert.equal(createdBonuses.length, 1);
      assert.equal(createdBonuses[0].subscriptionBonusOfUserId, 100);
      assert.equal(createdBonuses[0].ticketsBought, 2);
      assert.deepEqual(assignments, [
        { userId: 100, quantity: 2 },
        { userId: 101, quantity: 2 },
      ]);
      assert.equal(sub.duplicationUsed, 1);
      assert.equal(sub.duplicationLimit, 4);
      assert.equal(sub.duplicationLog[0].eventId, 39);
    });
  }

  test("compra sin snapshot detallado: decide el estado actual", async () => {
    purchase.subscriptionSnapshot = null;
    const res = await validatePurchase();
    assert.equal(res.body.subscriptionBenefit.applied, true);
  });
});

describe("snapshot al registrar la compra (ruta pública)", () => {
  test("solo busca suscripciones pagadas y no expone el snapshot", async () => {
    let where;
    mock.method(Event, "findByPk", async () => ({
      id: 39,
      status: true,
      price: 10,
      ticketCount: 100,
      raffleMode: "INCREMENTAL_POOL",
    }));
    mock.method(User, "sum", async () => 0);
    mock.method(Client, "findOne", async () => ({ id: 10, dni: "12345678" }));
    mock.method(Subscription, "findOne", async (options) => {
      where = options.where;
      return h.subscription();
    });
    mock.method(User, "create", async (values) => h.record({ id: 100, ...values }));

    const res = await api.call("POST", "/api/users", null, {
      eventId: 39,
      dni: "12345678",
      amountPaid: 10,
    });

    assert.equal(res.status, 201);
    assert.equal(where.paymentValidated, true);
    assert.deepEqual(where.status[Op.in], ["active", "canceled_grace"]);
    assert.equal(res.body.hadActiveSubscriptionAtPurchase, true);
    assert.equal("subscriptionSnapshot" in res.body, false);
  });
});
