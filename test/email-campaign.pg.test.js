// La campaña de correos continúa tras un reinicio (PostgreSQL real)
const h = require("./helpers/pg");
const fs = require("node:fs");
const { test, describe, before, after, beforeEach, mock } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");

// Sin escribir archivos de campaña en el repositorio
const storage = h.load("services/campaignStorage.service.js");
for (const name of ["saveCampaign", "finishCampaign"]) mock.method(storage, name, () => {});
const createCampaign = storage.createCampaign;
mock.method(storage, "createCampaign", (event) => {
  const write = mock.method(fs, "writeFileSync", () => {});
  const mkdir = mock.method(fs, "mkdirSync", () => {});
  try {
    return createCampaign(event);
  } finally {
    write.mock.restore();
    mkdir.mock.restore();
  }
});

const queue = h.load("services/emailQueue.service.js");
const EmailCampaign = h.load("models/emailCampaign.js");
const event = { id: 1, name: "Sorteo" };
const people = (count) =>
  Array.from({ length: count }, (_, i) => ({
    dni: `1000000${i}`, fullName: `P${i}`, emails: [`p${i}@example.com`], tickets: [`A-${i}`],
  }));
const sentTo = () => h.raffleEmails.map((mail) => mail.emails[0]);

const interrupted = (values = {}) =>
  EmailCampaign.create({
    eventId: 1, eventName: "Sorteo", queue: people(5), position: 2, sent: 2,
    ownerToken: crypto.randomUUID(), heartbeatAt: new Date(Date.now() - 5 * 60 * 1000), ...values,
  });

describe("campaña de correos", { skip: !h.enabled && "requiere TEST_PG_PORT" }, () => {
  before(() => h.start());
  after(() => h.stop());
  beforeEach(async () => {
    await queue.cancel();
    await queue.loop;
    await h.reset();
    mock.method(queue, "getDelay", () => 20);
  });

  test("envía uno a cada persona y no conserva la lista al terminar", async () => {
    await queue.start(event, people(4));
    await queue.loop;
    assert.deepEqual(sentTo(), people(4).map((p) => p.emails[0]));
    const row = await EmailCampaign.findOne();
    assert.deepEqual([row.status, row.sent, row.queue], ["FINISHED", 4, []]);
  });

  test("tras un reinicio sigue donde quedó", async () => {
    const row = await interrupted();
    assert.equal(await queue.recover(), true);
    await queue.loop;
    assert.deepEqual(sentTo(), ["p2@example.com", "p3@example.com", "p4@example.com"]);
    await row.reload();
    assert.deepEqual([row.status, row.sent], ["FINISHED", 5]);
  });

  test("no toma una campaña que otro proceso sigue enviando, ni una cancelada", async () => {
    await interrupted({ heartbeatAt: new Date() });
    await interrupted({ status: "CANCELLED" });
    assert.equal(await queue.recover(), false);
    await assert.rejects(queue.start(event, people(1)), /se retomará/);
    assert.equal(queue.isRunning(), false);
    assert.deepEqual(sentTo(), []);
  });

  test("una campaña pausada se retoma en pausa", async () => {
    await interrupted({ paused: true });
    await queue.recover();
    assert.equal(queue.getProgress().paused, true);
    assert.deepEqual(sentTo(), []);
  });

  test("se detiene si otro proceso la tomó", async () => {
    await queue.start(event, people(50));
    await EmailCampaign.update({ ownerToken: crypto.randomUUID() }, { where: {} });
    await queue.loop;
    assert.ok(sentTo().length < 50);
    assert.equal(queue.isRunning(), false);
  });

  test("cancelar en pausa y volver a empezar deja un solo envío activo", async () => {
    await queue.start(event, people(3));
    queue.pause();
    await queue.cancel();
    h.raffleEmails.length = 0;
    await queue.start(event, people(3));
    await queue.loop;
    const sent = sentTo();
    assert.deepEqual(sent.slice(-3), people(3).map((p) => p.emails[0]));
    assert.ok(sent.length <= 4);
    assert.equal(queue.getProgress().sent, 3);
  });
});
