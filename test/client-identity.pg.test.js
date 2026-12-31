// Acceso con Google y compras visibles según el DNI (PostgreSQL real)
const h = require("./helpers/pg");
const { test, describe, before, after, beforeEach, afterEach, mock } = require("node:test");
const assert = require("node:assert/strict");
const axios = require("axios");
const bcrypt = require("bcrypt");
const jwt = require("jsonwebtoken");
const google = require("./helpers/google");

const { Client, ClientIdentity, DniVerification, EntryPass } = h.models;
const migration = h.load("migrations/20261231020000-create-client-identity-tables.js");
const EMAIL = "ana@example.com";
const OTHER = "victima@example.com";

const bearerOf = (client) =>
  jwt.sign({ id: client.id, role: "client" }, process.env.JWT_SECRET);

describe("identidad del cliente", { skip: !h.enabled && "requiere TEST_PG_PORT" }, () => {
  before(() => h.start());
  after(() => h.stop());
  beforeEach(async () => {
    await h.reset();
    process.env.FIREBASE_PROJECT_ID = google.PROJECT;
    mock.method(axios, "get", google.certs);
  });
  afterEach(() => mock.restoreAll());

  const login = (options) =>
    h.call("POST", "/api/clients/google", { idToken: google.idToken(options) }, "");
  const register = (body, options) =>
    h.call("POST", "/api/clients/google/register", {
      idToken: google.idToken(options), dni: "12345678", firstName: "Ana", lastName: "Prueba", ...body,
    }, "");

  describe("Google", () => {
    test("la primera vez pide los datos; después entra directo", async () => {
      const first = await login();
      assert.equal(first.status, 200);
      assert.deepEqual(first.body, {
        needsProfile: true,
        profile: {
          email: EMAIL, firstName: "Ana", lastName: "María Prueba",
          imageUrl: "https://lh3.googleusercontent.com/a/x",
        },
      });
      assert.equal(await Client.count(), 0);

      const created = await register({ email: "otro@x.com", isVerified: false, notes: "x", id: 77 });
      assert.equal(created.status, 201, JSON.stringify(created.body));
      assert.equal(created.body.client.email, EMAIL);
      assert.notEqual(created.body.client.id, 77);
      const again = await login();
      assert.equal(again.body.client.id, created.body.client.id);
      const me = await h.call("GET", "/api/clients/profile/me", undefined, again.body.token);
      assert.equal(me.status, 200);
      assert.equal(me.body.client.password, undefined);
    });

    test("valida los datos y no duplica correo ni DNI", async () => {
      for (const bad of [
        { dni: "12 34" }, { firstName: " " }, { gender: "X" }, { birthday: "2000-02-31" },
        { phone: "9".repeat(21) }, { imageUrl: "javascript:x" },
      ]) {
        assert.equal((await register(bad)).status, 400, JSON.stringify(bad));
      }
      await h.createClient({ dni: "12345678" });
      assert.equal((await register()).status, 409);
      await h.createClient({ email: "Ana@Example.com" });
      assert.equal((await register({ dni: "87654321" })).status, 409);
      assert.equal(await ClientIdentity.count(), 0);
    });

    test("dos registros a la vez crean una sola cuenta", async () => {
      const statuses = (await Promise.all([register(), register()])).map((r) => r.status);
      assert.deepEqual(statuses.sort(), [201, 409]);
      assert.deepEqual([await Client.count(), await ClientIdentity.count()], [1, 1]);
    });

    test("enlaza la cuenta verificada y conserva su contraseña", async () => {
      const password = await bcrypt.hash("secreta1", 4);
      const client = await h.createClient({ email: "Ana@Example.com", isVerified: true, password });
      const responses = await Promise.all([login(), login()]);
      for (const res of responses) assert.equal(res.body.client?.id, client.id, JSON.stringify(res.body));
      assert.equal((await client.reload()).password, password);
      assert.equal(await ClientIdentity.count(), 1);
    });

    test("una cuenta sin verificar con ese correo pierde la contraseña anterior", async () => {
      const client = await h.createClient({
        email: EMAIL, isVerified: false, password: await bcrypt.hash("intruso1", 4),
      });
      assert.equal((await login()).body.client.id, client.id);
      assert.equal((await client.reload()).isVerified, true);
      const byPassword = await h.call("POST", "/api/clients/login", { email: EMAIL, password: "intruso1" }, "");
      assert.equal(byPassword.status, 401);
    });

    test("no entra una cuenta desactivada ni una enlazada a otro Google", async () => {
      const client = await h.createClient({ email: EMAIL, isVerified: true, isActive: false });
      assert.equal((await login()).status, 403);
      assert.equal(await ClientIdentity.count(), 0);
      await client.update({ isActive: true });
      assert.equal((await login()).status, 200);
      const other = await login({ uid: "g-2" });
      assert.deepEqual([other.status, other.body.code], [409, "SOCIAL_ACCOUNT_CONFLICT"]);
      await client.update({ isActive: false });
      assert.equal((await login()).status, 403);
    });

    test("un token inválido no pasa", async () => {
      const res = await h.call("POST", "/api/clients/google", { idToken: "x" }, "");
      assert.deepEqual([res.status, res.body.code], [401, "SOCIAL_TOKEN_INVALID"]);
    });
  });

  describe("Facebook", () => {
    const facebook = (path = "", body = {}, options = {}) =>
      h.call("POST", `/api/clients/facebook${path}`, {
        idToken: google.idToken({ provider: "facebook.com", uid: "f-1", ...options }), ...body,
      }, "");
    const data = { dni: "12345678", firstName: "Ana", lastName: "Prueba" };
    const verify = async () => {
      const { token } = await h.models.EmailVerification.findOne();
      return h.call("GET", `/api/clients/verify-email?token=${token}`, undefined, "");
    };

    test("se registra, confirma el correo y recién entonces entra", async () => {
      const first = await facebook();
      assert.deepEqual([first.status, first.body.needsProfile, first.body.profile.email], [200, true, EMAIL]);
      const created = await facebook("/register", { ...data, email: OTHER });
      assert.equal(created.status, 201, JSON.stringify(created.body));
      assert.deepEqual(
        [created.body.needsVerification, created.body.token, created.body.email],
        [true, undefined, EMAIL]
      );
      const pending = await facebook();
      assert.deepEqual([pending.status, pending.body.code], [401, "EMAIL_NOT_VERIFIED"]);
      assert.equal((await verify()).status, 200);
      assert.ok((await facebook()).body.token);
    });

    test("nunca entra por correo a una cuenta existente", async () => {
      await h.createClient({ email: EMAIL, isVerified: true });
      const res = await facebook();
      assert.deepEqual([res.body.needsProfile, res.body.token], [true, undefined]);
      assert.equal((await facebook("/register", data)).status, 409);
      assert.equal(await ClientIdentity.count(), 0);
    });

    test("sin correo en Facebook lo pide en el formulario", async () => {
      const options = { claims: { email: undefined } };
      assert.equal((await facebook("", {}, options)).body.profile.email, null);
      assert.equal((await facebook("/register", data, options)).status, 400);
      const res = await facebook("/register", { ...data, email: "Nueva@Example.com" }, options);
      assert.deepEqual([res.status, res.body.email], [201, "nueva@example.com"]);
    });

    test("el dueño del correo entra con Google y el Facebook de otro deja de servir", async () => {
      await facebook("/register", data);
      const owner = await login();
      assert.ok(owner.body.token);
      assert.deepEqual((await ClientIdentity.findAll()).map((i) => i.provider), ["google"]);
      assert.equal((await facebook()).body.needsProfile, true);
    });

    test("cada ruta acepta solo su proveedor", async () => {
      assert.equal((await facebook("", { idToken: google.idToken() })).status, 401);
      assert.equal((await login({ provider: "facebook.com" })).status, 401);
    });
  });

  describe("compras visibles", () => {
    let client, bearer, event, own, foreign;
    beforeEach(async () => {
      client = await h.createClient({ isVerified: true });
      bearer = bearerOf(client);
      event = await h.createEvent();
      own = await h.buy(client, event, 2, { email: client.email.toUpperCase() });
      foreign = await h.buy(client, event, 3, { email: OTHER });
      for (const id of [own, foreign]) assert.equal((await h.validate(id)).status, 200);
      for (const [purchaseId, code] of [[own, "PROPIA"], [foreign, "AJENA"], [null, "SUELTA"]]) {
        await EntryPass.create({ eventId: event.id, userDni: client.dni, purchaseId, code });
      }
    });

    const get = (url, who = bearer) => h.call("GET", url, undefined, who);
    const seen = async (who) => ({
      purchases: (await get(`/api/clients/participation/${client.dni}`, who)).body.map((p) => p.id).sort(),
      passes: (await get("/api/entry-passes/me", who)).body.data.map((p) => p.code).sort(),
    });
    const status = async () => {
      const { client: me } = (await get("/api/clients/profile/me")).body;
      return [me.dniVerified, me.hasHiddenPurchases];
    };

    test("solo las de su correo hasta que un administrador aprueba el DNI", async () => {
      assert.deepEqual(await seen(), { purchases: [own], passes: ["PROPIA"] });
      assert.deepEqual(await status(), [false, true]);
      assert.equal((await get(`/api/entry-passes/by-purchase/${own}`)).status, 200);
      assert.equal((await get(`/api/entry-passes/by-purchase/${foreign}`)).status, 403);

      const reviews = await get("/api/clients/dni-reviews", h.token);
      assert.deepEqual(reviews.body.map((r) => [r.id, r.hiddenPurchases.map((p) => p.id)]), [[client.id, [foreign]]]);
      assert.equal(reviews.body[0].password, undefined);

      assert.equal((await h.call("POST", `/api/clients/${client.id}/verify-dni`, {}, bearer)).status, 403);
      assert.equal((await get("/api/clients/dni-reviews")).status, 403);
      for (let i = 0; i < 2; i++) {
        assert.equal((await h.call("POST", `/api/clients/${client.id}/verify-dni`, {})).status, 200);
      }
      assert.deepEqual(await seen(), { purchases: [own, foreign], passes: ["AJENA", "PROPIA", "SUELTA"] });
      assert.deepEqual(await status(), [true, false]);
      assert.deepEqual((await get("/api/clients/dni-reviews", h.token)).body, []);

      assert.equal((await h.call("POST", `/api/clients/${client.id}/unverify-dni`, {})).status, 200);
      assert.deepEqual((await seen()).purchases, [own]);
      assert.equal((await h.call("POST", "/api/clients/999/verify-dni", {})).status, 404);
    });

    test("los números de sorteo siguen la misma regla", async () => {
      const url = `/api/raffle-numbers/dni/${client.dni}`;
      assert.equal((await get(url)).body.events[0].totalTickets, 2);
      assert.equal((await get(url, h.token)).body.events[0].totalTickets, 5);
    });

    test("ve lo que generó su suscripción aunque no tenga su correo", async () => {
      const sub = await h.createSubscription(client, await h.createPlan(), { status: "active", paymentValidated: true });
      const row = await h.models.User.create({
        firstName: "A", lastName: "B", dni: client.dni, phone: "999999999",
        eventId: event.id, isFromSubscription: true, subIdSnapshot: sub.id,
      });
      const other = await h.createClient();
      const otherSub = await h.createSubscription(other, await h.models.Plan.findOne());
      await h.models.User.create({
        firstName: "A", lastName: "B", dni: client.dni, phone: "999999999",
        eventId: event.id, isFromSubscription: true, subIdSnapshot: otherSub.id,
      });
      assert.deepEqual((await seen()).purchases, [own, row.id]);
    });

    test("un correo sin verificar no da acceso", async () => {
      await client.update({ isVerified: false });
      assert.deepEqual(await seen(), { purchases: [], passes: [] });
    });

    test("los números de una compra ajena no llegan a quien registró el DNI", async () => {
      h.raffleEmails.length = 0;
      const id = await h.buy(client, event, 1, { email: OTHER });
      await h.validate(id);
      assert.deepEqual(h.raffleEmails.map((m) => m.emails), [[OTHER]]);
    });
  });

  test("migración: mantiene a los clientes anteriores salvo si hay otro correo", async () => {
    const event = await h.createEvent();
    const purchase = (client, email) =>
      h.models.User.create({
        firstName: "A", lastName: "B", dni: client.dni, phone: "999999999", eventId: event.id, email,
      });
    const old = await h.createClient({ isVerified: true });
    const mixed = await h.createClient({ isVerified: true });
    const conflict = await h.createClient({ isVerified: true });
    const unverified = await h.createClient();
    await h.createClient({ isVerified: true }); // sin compras
    await purchase(old, null);
    await purchase(mixed, null);
    await purchase(mixed, mixed.email.toUpperCase());
    await purchase(conflict, null);
    await purchase(conflict, OTHER);
    await purchase(unverified, null);

    const describeTables = async () => {
      const tables = ["ClientIdentities", "ClientDniVerifications"];
      const query = async (sql) => (await h.sequelize.query(sql, { replacements: { tables } }))[0];
      return [
        await query(`SELECT table_name, column_name, data_type, character_maximum_length, is_nullable
                     FROM information_schema.columns WHERE table_name IN (:tables) ORDER BY 1, 2`),
        await query(`SELECT indexname, indexdef FROM pg_indexes WHERE tablename IN (:tables) ORDER BY 1`),
        await query(`SELECT conrelid::regclass::text AS t, pg_get_constraintdef(oid) AS d FROM pg_constraint
                     WHERE conrelid::regclass::text IN ('"ClientIdentities"', '"ClientDniVerifications"')
                       AND contype IN ('p', 'f') ORDER BY 1, 2`),
      ];
    };
    const synced = await describeTables();
    const qi = h.sequelize.getQueryInterface();
    await migration.down(qi);
    await migration.up(qi);
    await migration.up(qi);
    assert.deepEqual(await describeTables(), synced);
    const rows = await DniVerification.findAll({ order: [["clientId", "ASC"]] });
    assert.deepEqual(rows.map((r) => [r.clientId, r.source]), [[old.id, "LEGACY"], [mixed.id, "LEGACY"]]);

    await old.destroy();
    assert.equal(await DniVerification.count(), 1, "se borra con la cuenta");
  });
});
