// Un cliente solo accede a lo suyo y el login no revela qué correos existen
const h = require("./helpers/app");
const { test, before, after, beforeEach, afterEach, mock } = require("node:test");
const assert = require("node:assert/strict");
const bcrypt = require("bcrypt");

const { Client, User, EntryPass, RaffleNumber, Admin } = h.models;
let api;

before(async () => {
  api = await h.start();
});
after(() => api.close());
beforeEach(() => {
  mock.method(Client, "findByPk", async (id) => ({
    dni: id === 10 ? "12345678" : "99999999",
  }));
  mock.method(User, "findAll", async () => []);
  mock.method(RaffleNumber, "findAll", async () => []);
  mock.method(EntryPass, "findAll", async () => [{ id: 1, userDni: "12345678" }]);
  mock.method(EntryPass, "findOne", async () => ({ id: 1, userDni: "12345678" }));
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

test("el login responde igual si falla el correo o la contraseña, y se limita", async () => {
  const password = await bcrypt.hash("correcta", 4);
  for (const [model, url] of [
    [Client, "/api/clients/login"],
    [Admin, "/api/auth/login"],
  ]) {
    mock.method(model, "findOne", async ({ where }) =>
      where.email === "si@x.com" ? { password } : null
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

test("una cuenta desactivada pierde el acceso y no se reactiva sola", async () => {
  const status = require("../services/clientStatus.service");
  assert.equal((await api.call("PATCH", "/api/clients/profile/10/reactivate", "owner")).status, 403);
  mock.method(status, "isClientActive", async () => false);
  assert.equal((await api.call("GET", "/api/clients/participation/12345678", "owner")).status, 401);
  assert.equal((await api.call("GET", "/api/clients/participation/12345678", "admin")).status, 200);
});
