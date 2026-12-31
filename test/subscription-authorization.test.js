// Integración HTTP: routers, middleware JWT y controladores reales; modelos simulados.
const h = require("./helpers/app");
const { test, describe, before, after, beforeEach, afterEach, mock } = require("node:test");
const assert = require("node:assert/strict");

const { Subscription, Client, Plan } = h.models;

let api;
let sub;
let writes;

before(async () => {
  api = await h.start();
});
after(() => api.close());

beforeEach(() => {
  sub = h.subscription();
  writes = [];

  mock.method(console, "log", () => {});
  mock.method(Subscription.sequelize, "transaction", async () => h.fakeTransaction());
  mock.method(Subscription, "findByPk", async () => sub);
  mock.method(Subscription, "findAll", async () => [sub]);
  mock.method(Subscription, "findOne", async () => null);
  mock.method(Subscription, "update", async (values) => {
    writes.push(values);
    return [0];
  });
  mock.method(Subscription, "create", async (values) => {
    writes.push(values);
    return h.record({ id: 6, ...values });
  });
  mock.method(Client, "findByPk", async (id) => ({ id, isVerified: true }));
  mock.method(Plan, "findOne", async () => h.plan);
});
afterEach(() => mock.restoreAll());

const untouched = () => {
  assert.equal(sub.saves.length, 0);
  assert.equal(writes.length, 0);
};

describe("consultas", () => {
  test("1. el cliente consulta su propio historial", async () => {
    const res = await api.call("GET", "/api/subscriptions/client/10", "owner");
    assert.equal(res.status, 200);
    assert.equal(res.body[0].id, 5);
  });

  test("2. el cliente no consulta suscripciones ajenas", async () => {
    for (const url of ["/api/subscriptions/client/10", "/api/subscriptions/client/10/active"]) {
      const res = await api.call("GET", url, "stranger");
      assert.equal(res.status, 403, url);
    }
    untouched();
  });

  test("el administrador consulta la de cualquier cliente", async () => {
    const res = await api.call("GET", "/api/subscriptions/client/10", "admin");
    assert.equal(res.status, 200);
  });

  test("sin token se rechaza", async () => {
    const res = await api.call("GET", "/api/subscriptions/client/10");
    assert.equal(res.status, 401);
  });
});

describe("actualización por cliente", () => {
  const attempts = {
    "3. activar": { status: "active" },
    "4. validar el pago": { paymentValidated: true },
    "5. cambiar duplicationLimit": { duplicationLimit: 12 },
    "6. cambiar duplicationUsed": { duplicationUsed: 0 },
    "7. cambiar fechas": { startAt: "2020-01-01", endAt: "2099-01-01", recalcEnd: true },
    "7. cambiar propietario": { clientId: 99 },
    "cambiar plan": { planId: 2 },
    "mezclar comprobante y estado": { receiptImageUrl: "https://x.com/r.png", status: "active" },
  };

  for (const [name, body] of Object.entries(attempts)) {
    test(`${name}: rechazado`, async () => {
      sub = h.subscription({ status: "pending_validation", paymentValidated: false });
      const res = await api.call("PUT", "/api/subscriptions/5", "owner", body);
      assert.equal(res.status, 403);
      assert.equal(res.body.code, "FIELDS_NOT_ALLOWED");
      assert.equal(sub.status, "pending_validation");
      assert.equal(sub.paymentValidated, false);
      untouched();
    });
  }

  test("sobre una suscripción ajena responde 404", async () => {
    const res = await api.call("PUT", "/api/subscriptions/5", "stranger", { receiptImageUrl: "https://x.com/r.png" });
    assert.equal(res.status, 404);
    untouched();
  });

  test("cambia el comprobante de su solicitud pendiente y nada más", async () => {
    sub = h.subscription({
      status: "pending_validation",
      paymentValidated: false,
      duplicationLimit: 4, // compensación administrativa
    });
    const res = await api.call("PUT", "/api/subscriptions/5", "owner", { receiptImageUrl: "https://x.com/nuevo.png" });
    assert.equal(res.status, 200);
    assert.equal(sub.receiptImageUrl, "https://x.com/nuevo.png");
    assert.equal(sub.duplicationLimit, 4);
    assert.deepEqual(sub.saves, [{ fields: ["receiptImageUrl"] }]);
  });

  test("no cambia el comprobante de una suscripción ya pagada", async () => {
    const res = await api.call("PUT", "/api/subscriptions/5", "owner", { receiptImageUrl: "https://x.com/r.png" });
    assert.equal(res.status, 409);
    untouched();
  });
});

describe("operaciones de administrador", () => {
  test("el cliente no valida pagos ni desactiva", async () => {
    const validate = await api.call("POST", "/api/subscriptions/5/validate-payment", "owner");
    const destroy = await api.call("DELETE", "/api/subscriptions/5", "owner");
    assert.equal(validate.status, 403);
    assert.equal(destroy.status, 403);
    untouched();
  });

  test("8. el administrador valida un pago pendiente", async () => {
    sub = h.subscription({ status: "pending_validation", paymentValidated: false });
    const res = await api.call("POST", "/api/subscriptions/5/validate-payment", "admin");
    assert.equal(res.status, 200);
    assert.equal(sub.status, "active");
    assert.equal(sub.paymentValidated, true);
  });

  test("el administrador conserva la edición completa", async () => {
    sub = h.subscription({ status: "pending_validation", paymentValidated: false });
    const res = await api.call("PUT", "/api/subscriptions/5", "admin", { status: "active" });
    assert.equal(res.status, 200);
    assert.equal(sub.status, "active");
    assert.equal(sub.paymentValidated, true);
  });

  test("el administrador desactiva", async () => {
    const res = await api.call("DELETE", "/api/subscriptions/5", "admin");
    assert.equal(res.status, 200);
    assert.equal(sub.status, "canceled_expired");
  });
});

describe("15. creación, renovación y cancelación", () => {
  test("el cliente crea la suya; queda pendiente y sin pago", async () => {
    const res = await api.call("POST", "/api/subscriptions", "owner", {
      clientId: 10,
      planId: 1,
      startAt: "2020-01-01",
      status: "active",
      paymentValidated: true,
    });
    assert.equal(res.status, 201);
    assert.equal(writes.at(-1).status, "pending_validation");
    assert.equal(writes.at(-1).paymentValidated, false);
    assert.equal(writes.at(-1).clientId, 10);
  });

  test("el cliente no crea a nombre de otro", async () => {
    const res = await api.call("POST", "/api/subscriptions", "stranger", { clientId: 10, planId: 1 });
    assert.equal(res.status, 403);
    untouched();
  });

  test("el administrador crea para un cliente", async () => {
    const res = await api.call("POST", "/api/subscriptions", "admin", { clientId: 10, planId: 1 });
    assert.equal(res.status, 201);
  });

  test("el cliente renueva la suya", async () => {
    sub = h.subscription({ endAt: h.inDays(3) });
    const res = await api.call("POST", "/api/subscriptions/5/renew", "owner", {});
    assert.equal(res.status, 201);
    assert.equal(writes.at(-1).status, "pending_validation");
    assert.equal(writes.at(-1).paymentValidated, false);
  });

  test("el cliente cancela la suya y queda en gracia", async () => {
    const res = await api.call("POST", "/api/subscriptions/5/cancel", "owner", { reason: "prueba" });
    assert.equal(res.status, 200);
    assert.equal(sub.status, "canceled_grace");
    assert.equal(sub.paymentValidated, true);
  });

  test("el cliente no renueva ni cancela la de otro", async () => {
    sub = h.subscription({ endAt: h.inDays(3) });
    for (const action of ["renew", "cancel"]) {
      const res = await api.call("POST", `/api/subscriptions/5/${action}`, "stranger", {});
      assert.equal(res.status, 404, action);
    }
    assert.equal(sub.status, "active");
    untouched();
  });
});
