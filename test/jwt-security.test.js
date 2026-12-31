// 19. Configuración JWT y autorización por rol.
const h = require("./helpers/app");
const { test, describe, before, after, afterEach } = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const os = require("node:os");
const path = require("node:path");
const jwt = require("jsonwebtoken");

const { getJwtSecret } = require("../config/jwt");
const { verifyToken, verifyAdmin, verifyClient, optionalAuth } = require("../middleware/auth");

const TEST_SECRET = process.env.JWT_SECRET;

afterEach(() => {
  process.env.JWT_SECRET = TEST_SECRET;
});

describe("configuración", () => {
  for (const value of ["", "   ", "dev_secret_change_me", "SECRET", "changeme"]) {
    test(`rechaza ${JSON.stringify(value)}`, () => {
      process.env.JWT_SECRET = value;
      assert.throws(getJwtSecret, /JWT_SECRET/);
    });
  }

  test("rechaza la ausencia", () => {
    delete process.env.JWT_SECRET;
    assert.throws(getJwtSecret, /no está definido/);
  });

  test("devuelve el secreto sin alterarlo", () => {
    process.env.JWT_SECRET = "  un-secreto-propio-con-espacios  ";
    assert.equal(getJwtSecret(), "  un-secreto-propio-con-espacios  ");
  });
});

describe("arranque de la aplicación", () => {
  const appFile = path.join(__dirname, "..", "app.js");

  // cwd fuera del proyecto: dotenv no encuentra el .env real
  function boot(secret) {
    const env = { ...process.env, PORT: "0" };
    if (secret === undefined) delete env.JWT_SECRET;
    else env.JWT_SECRET = secret;

    return spawnSync(process.execPath, [appFile], {
      cwd: os.tmpdir(),
      env,
      encoding: "utf8",
      timeout: 20000,
    });
  }

  for (const [name, secret] of [
    ["ausente", undefined],
    ["inseguro", "dev_secret_change_me"],
  ]) {
    test(`no arranca con JWT_SECRET ${name}`, () => {
      const result = boot(secret);
      assert.equal(result.status, 1);
      assert.match(result.stderr, /Configuración inválida: JWT_SECRET/);
    });
  }
});

describe("tokens y roles", () => {
  let api;

  before(async () => {
    api = await h.start();
  });
  after(() => api.close());

  async function run(middleware, authorization) {
    const req = { headers: authorization ? { authorization } : {} };
    const result = { status: 200, next: false, req };
    const res = {
      status(code) {
        result.status = code;
        return this;
      },
      json() {
        return this;
      },
    };
    await middleware(req, res, () => (result.next = true));
    // Los middleware de rol esperan a verifyToken
    await new Promise(setImmediate);
    return result;
  }

  const bearer = (payload, secret = TEST_SECRET, options) =>
    `Bearer ${jwt.sign(payload, secret, options)}`;

  test("acepta un token firmado como antes (HS256, 24h)", async () => {
    const result = await run(verifyToken, bearer({ id: 10, role: "client" }, TEST_SECRET, { expiresIn: "24h" }));
    assert.equal(result.next, true);
    assert.equal(result.req.user.id, 10);
  });

  test("rechaza ausente, mal formado, de otro secreto y vencido", async () => {
    assert.equal((await run(verifyToken)).status, 401);
    assert.equal((await run(verifyToken, "Bearer basura")).status, 401);
    assert.equal((await run(verifyToken, bearer({ role: "admin" }, "dev_secret_change_me"))).status, 401);
    assert.equal((await run(verifyToken, bearer({ role: "admin" }, TEST_SECRET, { expiresIn: -10 }))).status, 401);
  });

  test("separa los roles", async () => {
    assert.equal((await run(verifyAdmin, bearer({ id: 1, role: "admin" }))).next, true);
    assert.equal((await run(verifyAdmin, bearer({ id: 10, role: "client" }))).status, 403);
    assert.equal((await run(verifyClient, bearer({ id: 1, role: "admin" }))).status, 403);
  });

  test("en rutas públicas un token inválido queda como anónimo", async () => {
    const result = await run(optionalAuth, bearer({ role: "admin" }, "dev_secret_change_me"));
    assert.equal(result.next, true);
    assert.equal(result.req.user, undefined);
  });

});
