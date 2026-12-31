// Un cliente solo accede a lo suyo y el login no revela qué correos existen
const h = require("./helpers/app");
const { test, before, after, beforeEach, afterEach, mock } = require("node:test");
const assert = require("node:assert/strict");
const bcrypt = require("bcrypt");

const { Client, User, Event, EntryPass, RaffleNumber, Admin, EmailVerification, DniVerification } = h.models;
let api;

before(async () => {
  api = await h.start();
});
after(() => api.close());
beforeEach(() => {
  mock.method(Client, "findByPk", async (id) => ({
    dni: id === 10 ? "12345678" : "99999999",
  }));
  // DNI aprobado: la cuenta ve todo lo suyo
  mock.method(DniVerification, "findOne", async () => ({}));
  mock.method(User, "findAll", async () => []);
  mock.method(RaffleNumber, "findAll", async () => []);
  mock.method(EntryPass, "findAll", async () => [{ id: 1, userDni: "12345678" }]);
  mock.method(EntryPass, "findOne", async () => ({ id: 1, userDni: "12345678" }));
  mock.method(EmailVerification, "findOne", async () => null);
});
afterEach(() => mock.restoreAll());

test("los datos de un DNI solo los ve su dueño o el administrador", async () => {
  for (const url of [
    "/api/clients/participation/12345678",
    "/api/raffle-numbers/dni/12345678",
    "/api/entry-passes/by-purchase/7",
  ]) {
    assert.equal((await api.call("GET", url, "stranger")).status, 403, url);
    assert.equal((await api.call("GET", url)).status, 401, url);
    assert.equal((await api.call("GET", url, "owner")).status, 200, url);
    assert.equal((await api.call("GET", url, "admin")).status, 200, url);
  }
});

test("un cliente no descarga entradas ajenas", async () => {
  for (const url of [
    "/api/entry-passes/by-purchase/7/tickets.pdf",
    "/api/entry-passes/EVT-1/ticket.pdf",
  ]) {
    assert.equal((await api.call("GET", url, "stranger")).status, 403, url);
  }
});

test("el listado de compradores es solo del administrador", async () => {
  const url = "/api/raffle-numbers/raffle-numbers?eventId=1";
  assert.equal((await api.call("GET", url, "owner")).status, 403);
});

test("la contraseña temporal deja de servir al vencer", async () => {
  const password = await bcrypt.hash("temporal1", 4);
  const login = (tempPasswordExpires) => {
    mock.method(Client, "findOne", async () => ({
      id: 10, password, isVerified: true, isActive: true, tempPasswordExpires,
    }));
    return api.call("POST", "/api/clients/login", null, { email: "a@x.com", password: "temporal1" });
  };
  assert.equal((await login(new Date(Date.now() - 1000))).body.code, "TEMP_PASSWORD_EXPIRED");
  assert.equal((await login(new Date(Date.now() + 60000))).status, 200);
  assert.equal((await login(null)).status, 200);
});

test("una cuenta desactivada pierde el acceso y no se reactiva sola", async () => {
  const status = require("../services/clientStatus.service");
  assert.equal((await api.call("PATCH", "/api/clients/profile/10/reactivate", "owner")).status, 403);
  mock.method(status, "isClientActive", async () => false);
  assert.equal((await api.call("GET", "/api/clients/participation/12345678", "owner")).status, 401);
  assert.equal((await api.call("GET", "/api/clients/participation/12345678", "admin")).status, 200);
});

test("mis pases salen de la cuenta: se ignora el DNI de la URL", async () => {
  const seen = [];
  mock.method(EntryPass, "findAll", async ({ where }) => (seen.push(where.userDni), []));
  mock.method(EntryPass, "findOne", async ({ where }) => (seen.push(where.userDni), null));
  const attack = "clientId=99&dni=99999999";
  await api.call("GET", `/api/entry-passes/me?${attack}`, "owner");
  for (const path of ["tickets.pdf", "EVT-1/ticket.pdf", "EVT-1/qr.svg"]) {
    await fetch(`${api.base}/api/entry-passes/me/${path}?${attack}`, {
      headers: { Authorization: `Bearer ${h.tokens.owner}` },
    });
  }
  assert.deepEqual(seen, Array(4).fill("12345678"));
});

test("un perfil o suscripción ajenos no se ven cambiando el id", async () => {
  for (const url of ["/api/clients/profile/10", "/api/subscriptions/client/10/active", "/api/subscriptions/client/10"]) {
    assert.equal((await api.call("GET", url, "stranger")).status, 403, url);
  }
});

test("un error de la base no tumba el servicio ni revela detalles", async () => {
  const fail = async () => { throw new Error("detalle interno"); };
  mock.method(EntryPass, "findAll", fail);
  mock.method(Event, "findByPk", fail);
  mock.method(Event, "findAll", fail);
  for (const [url, who] of [
    ["/api/entry-passes/me?status=x", "owner"],
    ["/api/events/abc", "admin"],
    ["/api/events", "admin"],
    ["/api/events/available-tickets/abc", null],
    ["/api/events/public-events", null],
  ]) {
    const res = await fetch(api.base + url, {
      headers: who ? { Authorization: `Bearer ${h.tokens[who]}` } : {},
    });
    assert.equal(res.status, 500, url);
    assert.doesNotMatch(await res.text(), /detalle interno/, url);
  }
});

test("no se registra una cuenta con el DNI de otro más espacios u otros tipos", async () => {
  const created = [];
  mock.method(Client, "findOne", async ({ where }) => (created.push(where), { id: 1 }));
  const register = (extra) =>
    api.call("POST", "/api/clients/register", null, {
      firstName: "A", lastName: "B", email: "a@x.com", password: "secreta1", dni: "12345678", ...extra,
    });
  await register({ dni: "12345678 " });
  assert.equal(JSON.stringify(created[0][Reflect.ownKeys(created[0])[0]][1]), '{"dni":"12345678"}');
  for (const bad of [{ dni: "1234\u00a05678" }, { dni: ["1", "2"] }, { dni: {} }, { email: ["a@x.com", "b@x.com"] }, { email: "a@x.com,b@x.com" }]) {
    assert.equal((await register(bad)).status, 400, JSON.stringify(bad));
  }
  // Una cuenta antigua creada así tampoco pasa por el dueño
  mock.method(Client, "findByPk", async () => ({ dni: "12345678 " }));
  assert.equal((await api.call("GET", "/api/raffle-numbers/dni/12345678", "stranger")).status, 403);
});

test("la compra pública solo acepta datos del comprador", async () => {
  let saved;
  mock.method(Event, "findByPk", async () => ({ id: 1, price: 10, ticketCount: 100, status: true, eventCode: "E" }));
  mock.method(User, "sum", async () => 0);
  mock.method(User, "findOne", async () => ({ code: "SECRET" }));
  mock.method(Client, "findOne", async () => null);
  mock.method(User, "create", async (values) => ((saved = values), { toJSON: () => ({ ...values }) }));
  const buyer = { eventId: 1, dni: "12345678", firstName: "A", lastName: "B", phone: "999999999", amountPaid: 10 };
  const res = await api.call("POST", "/api/users", null, {
    ...buyer, id: 5, status: true, validationStatus: "MATCHED", paymentNotificationId: 3,
    ocrStatus: "COMPLETED", matchScore: 100, imgQr: "x", statusQr: true, code: "HACK",
  });
  assert.equal(res.status, 201);
  for (const field of ["id", "paymentNotificationId", "ocrStatus", "matchScore", "imgQr", "statusQr"]) {
    assert.ok(!(field in saved), field);
  }
  assert.equal(saved.status, false);
  assert.equal(saved.validationStatus, "PENDING");
  assert.equal(res.body.code, undefined);
  for (const paymentImage of ["javascript:alert(1)", "http://169.254.169.254/"]) {
    assert.equal((await api.call("POST", "/api/users", null, { ...buyer, paymentImage })).status, 400);
  }
});

test("un cliente no edita las notas del administrador", async () => {
  let values;
  mock.method(Client, "update", async (body) => ((values = body), [1]));
  await api.call("PUT", "/api/clients/profile/10", "owner", { phone: "1", notes: "x", isVerified: true });
  assert.deepEqual(values, { phone: "1" });
  await api.call("PUT", "/api/clients/profile/10", "admin", { notes: "x" });
  assert.deepEqual(values, { notes: "x" });
});

test("recuperar contraseña no revela cuentas ni cambia la contraseña vigente", async () => {
  const password = await bcrypt.hash("original1", 4);
  const client = { id: 10, email: "a@x.com", password, isVerified: true, isActive: true };
  client.update = async (values) => Object.assign(client, values);
  let stored = null;
  mock.method(EmailVerification, "destroy", async () => ((stored = null), 1));
  mock.method(EmailVerification, "create", async (row) => (stored = row));
  mock.method(EmailVerification, "findOne", async () => stored);
  mock.method(Client, "findOne", async ({ where }) => (where.email === "a@x.com" ? client : null));

  const forgot = (email) => api.call("POST", "/api/clients/forgot-password", null, { email, dni: "12345678" });
  assert.deepEqual(await forgot("no@x.com"), await forgot("a@x.com"));
  assert.equal(client.password, password);

  stored.token = "pwtemp:" + (await bcrypt.hash("temporal1", 4));
  const login = (pass) => api.call("POST", "/api/clients/login", null, { email: "a@x.com", password: pass });
  assert.equal((await login("original1")).status, 200);
  assert.equal((await login("temporal1")).status, 200);
  assert.notEqual(client.password, password);
  assert.equal(stored, null);
  // El registro de la contraseña temporal no sirve para verificar correos
  assert.equal((await api.call("GET", "/api/clients/verify-email?token=pwtemp:x")).status, 400);
});

test("nadie consulta números ni códigos de un DNI sin iniciar sesión", async () => {
  for (const url of ["/api/raffle-numbers/by-dni?dni=12345678", "/api/users/code/12345678"]) {
    for (const who of [null, "stranger"]) {
      const res = await fetch(api.base + url, {
        headers: who ? { Authorization: `Bearer ${h.tokens[who]}` } : {},
      });
      assert.equal(res.status, 404, url);
    }
  }
  assert.equal((await api.call("GET", "/api/raffle-numbers/dni/12345678")).status, 401);
});

// Al final: agota el límite de intentos
test("el login responde igual si falla el correo o la contraseña, y se limita", async () => {
  const password = await bcrypt.hash("correcta", 4);
  for (const [model, url] of [
    [Client, "/api/clients/login"],
    [Admin, "/api/auth/login"],
  ]) {
    mock.method(model, "findOne", async ({ where }) =>
      where.email === "si@x.com" ? { email: "si@x.com", password } : null
    );
    const a = await api.call("POST", url, null, { email: "no@x.com", password: "x" });
    const b = await api.call("POST", url, null, { email: "si@x.com", password: "x" });
    assert.equal(a.status, 401);
    assert.deepEqual(a, b);
    assert.equal((await api.call("POST", url, null, { email: {}, password: "x" })).status, 400);
  }

  let last;
  for (let i = 0; i < 10; i++) {
    last = await api.call("POST", "/api/auth/login", null, { email: "a@x.com", password: "x" });
  }
  assert.equal(last.status, 429);
});
