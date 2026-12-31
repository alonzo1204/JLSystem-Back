// La sesión depende del estado real de la cuenta, no solo de la firma
Object.assign(process.env, {
  DB_NAME: "test_isolated", DB_USER: "test_isolated", DB_PASSWORD: "test_isolated",
  DB_HOST: "127.0.0.1", DB_PORT: "1",
  JWT_SECRET: require("node:crypto").randomBytes(32).toString("hex"),
  PAYCAP_API_KEY: "clave-de-prueba",
});
const { test, afterEach, mock } = require("node:test");
const assert = require("node:assert/strict");
const jwt = require("jsonwebtoken");
const auth = require("../middleware/auth");
const Client = require("../models/client");
const Admin = require("../models/admin");
const { sessionVersion } = require("../utils/sessionVersion");

afterEach(() => mock.restoreAll());

const run = (middleware, headers) =>
  new Promise((resolve) => {
    const req = { headers, header: (name) => headers[name], params: {} };
    const res = { status: (code) => ({ json: () => resolve(code) }) };
    middleware(req, res, (error) => resolve(error ? "error" : req.user?.role ?? "anónimo"));
  });
const bearer = (payload, secret = process.env.JWT_SECRET, options) => ({
  authorization: `Bearer ${jwt.sign(payload, secret, options)}`,
});

test("cambiar la contraseña cierra las sesiones abiertas", async () => {
  for (const [model, role, middleware] of [
    [Client, "client", auth.verifyClient],
    [Admin, "admin", auth.verifyAdmin],
  ]) {
    let row = { id: 1, role, isActive: true, password: "hash-1" };
    mock.method(model, "findByPk", async () => row);
    const session = bearer({ id: 1, role, pv: sessionVersion("hash-1") });
    assert.equal(await run(middleware, session), role);
    assert.equal(await run(middleware, bearer({ id: 1, role })), role, "token anterior al cambio");
    row = { ...row, password: "hash-2" };
    assert.equal(await run(middleware, session), 401);
    assert.equal(await run(auth.optionalAuth, session), "anónimo");
    row = null;
    assert.equal(await run(middleware, bearer({ id: 1, role })), 401, "cuenta eliminada");
  }
});

test("un administrador degradado pierde el acceso", async () => {
  mock.method(Admin, "findByPk", async () => ({ id: 1, role: "staff", password: "x" }));
  assert.equal(await run(auth.verifyAdmin, bearer({ id: 1, role: "admin" })), 401);
});

test("si falla la base no se concede el acceso", async () => {
  for (const model of [Client, Admin]) {
    mock.method(model, "findByPk", async () => { throw new Error("sin base"); });
  }
  assert.equal(await run(auth.verifyClient, bearer({ id: 1, role: "client" })), "error");
  assert.equal(await run(auth.verifyAdmin, bearer({ id: 1, role: "admin" })), "error");
  assert.equal(await run(auth.verifySelfOrAdmin, bearer({ id: 1, role: "client" })), "error");
});

test("tokens falsificados y API Key", async () => {
  const none = Buffer.from('{"alg":"none"}').toString("base64url");
  const body = Buffer.from('{"id":1,"role":"admin"}').toString("base64url");
  assert.equal(await run(auth.verifyAdmin, { authorization: `Bearer ${none}.${body}.` }), 401);
  assert.equal(await run(auth.verifyAdmin, bearer({ id: 1, role: "admin" }, "otro-secreto")), 401);
  assert.equal(await run(auth.verifyAdmin, bearer({ id: 1, role: "admin" }, undefined, { expiresIn: -1 })), 401);
  assert.equal(await run(auth.verifyApiKey, {}), 401);
  assert.equal(await run(auth.verifyApiKey, { "x-api-key": "otra" }), 403);
  assert.equal(await run(auth.verifyApiKey, { "x-api-key": "clave-de-prueba" }), "anónimo");
  delete process.env.PAYCAP_API_KEY;
  assert.equal(await run(auth.verifyApiKey, { "x-api-key": "undefined" }), 403);
});
