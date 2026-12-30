// Despliegue sobre una base existente sin las tablas de MP04 (PostgreSQL real).
const h = require("./helpers/pg");
const { test, describe, before, after, mock } = require("node:test");
const assert = require("node:assert/strict");

const migration = h.load("migrations/20261230200000-create-retroactive-benefit-tables.js");
const TABLES = [
  "EventModalities",
  "RetroactiveBenefitSettings",
  "SubscriptionBenefitJobs",
  "SubscriptionBenefitReviews",
];

async function describeTables() {
  const [columns] = await h.sequelize.query(
    `SELECT table_name, column_name, data_type, character_maximum_length, is_nullable
     FROM information_schema.columns WHERE table_name IN (:tables)
     ORDER BY table_name, column_name`,
    { replacements: { tables: TABLES } }
  );
  const [indexes] = await h.sequelize.query(
    `SELECT indexname, indexdef FROM pg_indexes WHERE tablename IN (:tables) ORDER BY indexname`,
    { replacements: { tables: TABLES } }
  );
  return { columns, indexes };
}

describe("esquema de MP04", { skip: !h.enabled && "requiere TEST_PG_PORT" }, () => {
  before(() => h.start());
  after(() => h.stop());

  test("sin tablas todo sigue como antes; la migración y sync() crean lo mismo", async () => {
    mock.method(console, "warn", () => {});
    const queryInterface = h.sequelize.getQueryInterface();
    const fromSync = await describeTables();
    await migration.down(queryInterface);
    assert.equal((await describeTables()).columns.length, 0);

    // Beneficio ordinario y activación sin las tablas
    const plan = await h.createPlan();
    const client = await h.createClient();
    const event = await h.createEvent();
    const before = await h.buy(client, event, 2);
    const sub = await h.createSubscription(client, plan);
    assert.equal((await h.activate(sub)).status, 200);
    const during = await h.buy(client, event, 3);
    assert.equal((await h.validate(during)).body.subscriptionBenefit.applied, true);
    assert.equal((await h.validate(before)).status, 200);
    assert.equal(await h.numbersOf(client), 8);
    assert.equal((await h.select(event)).status, 503);
    assert.equal((await h.call("GET", "/api/subscriptions/retroactive-event")).body.schemaReady, false);

    const users = await h.models.User.count();
    await migration.up(queryInterface);
    await migration.up(queryInterface); // repetible
    await h.sequelize.sync(); // y compatible con el arranque
    assert.deepEqual(await describeTables(), fromSync);
    assert.equal(await h.models.User.count(), users);
    assert.equal((await h.select(event)).status, 200);
  });
});
