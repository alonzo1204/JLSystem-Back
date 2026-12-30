// PostgreSQL REAL (ver helpers/pg.js): SQL, bloqueos, rollback, índices y
// asignación de números sin simular. Sin TEST_PG_PORT se omite.
const h = require("./helpers/pg");
const { test, describe, before, after, beforeEach, afterEach, mock } = require("node:test");
const assert = require("node:assert/strict");

const { Subscription, User, Event, RaffleNumber, Setting, Job, Review } = h.models;
const queue = h.load("services/subscriptionBenefitQueue.service");
const engine = h.load("services/subscriptionDuplication.service");
const raffleController = h.load("controllers/raffleNumber.controller");

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

describe("retroactividad en PostgreSQL", { skip: !h.enabled && "requiere TEST_PG_PORT" }, () => {
  let plan;
  let client;
  let event;

  before(() => h.start());
  after(() => h.stop());

  beforeEach(async () => {
    await h.reset();
    mock.method(console, "warn", () => {});
    mock.method(console, "error", () => {});
    process.env.SUBSCRIPTION_RETROACTIVE_ENABLED = "true";
    plan = await h.createPlan();
    client = await h.createClient();
    event = await h.createEvent();
    const res = await h.select(event);
    assert.equal(res.status, 200, JSON.stringify(res.body));
  });
  afterEach(() => mock.restoreAll());

  const pendingSub = (overrides) => h.createSubscription(client, plan, overrides);

  // Inserta sin pasar por la API una suscripción ya pagada y efectiva
  const paidSub = (overrides) =>
    pendingSub({ status: "active", paymentValidated: true, ...overrides });

  async function validated(tickets = 10, extra) {
    const id = await h.buy(client, event, tickets, extra);
    const res = await h.validate(id);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    return { id, benefit: res.body.subscriptionBenefit };
  }

  async function activateAndProcess(sub) {
    const res = await h.activate(sub);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    await queue.processDueJobs();
    await sub.reload();
    return Job.findOne({ where: { subscriptionId: sub.id } });
  }

  // Contador, historial, bonus y números cuentan la misma historia
  async function assertConsistent(sub, purchaseIds, tickets) {
    await sub.reload();
    const bonuses = await h.bonusesOf(client);
    assert.deepEqual(
      bonuses.map((b) => b.subscriptionBonusOfUserId).sort((a, b) => a - b),
      [...purchaseIds].sort((a, b) => a - b)
    );
    assert.ok(bonuses.every((b) => Number(b.subscriptionIdAtPurchase) === sub.id));
    assert.equal(sub.duplicationUsed, 1);
    assert.equal(sub.duplicationLog.length, 1);
    assert.deepEqual(
      [...sub.duplicationLog[0].originalUserIds].sort((a, b) => a - b),
      [...purchaseIds].sort((a, b) => a - b)
    );
    assert.equal(sub.duplicationLog[0].ticketsDuplicated, tickets);
    assert.equal(await h.numbersOf(client), tickets * 2);
  }

  describe("escenarios principales", () => {
    test("aceptación: 10 validados + 15 pendientes + 20 nuevos = 90 tickets y un uso", async () => {
      const first = await validated(10);
      const pending = await h.buy(client, event, 15);
      const sub = await pendingSub();

      const job = await activateAndProcess(sub);
      assert.equal(job.status, "DONE");
      assert.equal((await h.bonusesOf(client)).length, 1);

      const second = await h.validate(pending);
      assert.equal(second.body.subscriptionBenefit.applied, true);
      assert.equal(second.body.subscriptionBenefit.eligibility, "RETROACTIVE");
      assert.equal(second.body.subscriptionBenefit.eligibleAtPurchase, false);
      assert.equal(second.body.subscriptionBenefit.subscriptionId, sub.id);

      const third = await validated(20);
      assert.equal(third.benefit.eligibility, "ORDINARY");

      await assertConsistent(sub, [first.id, pending, third.id], 45);
      assert.equal(sub.duplicationLimit, 1);
      assert.equal(sub.duplicationLog[0].status, "APPLIED");
      assert.deepEqual(
        sub.duplicationLog[0].grants.map((g) => [g.source, g.eligibility, g.tickets]),
        [
          ["SUBSCRIPTION_ACTIVATION", "RETROACTIVE", 10],
          ["PURCHASE_VALIDATION", "RETROACTIVE", 15],
          ["PURCHASE_VALIDATION", "ORDINARY", 20],
        ]
      );

      const numbers = await RaffleNumber.findAll({ where: { dni: client.dni } });
      assert.equal(new Set(numbers.map((n) => n.number)).size, 90);
    });

    test("varias compras validadas antes de suscribirse", async () => {
      const ids = [];
      for (const tickets of [3, 4, 5]) ids.push((await validated(tickets)).id);
      const sub = await pendingSub();
      await activateAndProcess(sub);
      await assertConsistent(sub, ids, 12);
    });

    test("el bonus retroactivo no altera la compra ni finge suscripción previa", async () => {
      const { id } = await validated(5);
      const original = (await User.findByPk(id)).toJSON();
      const sub = await pendingSub();
      await activateAndProcess(sub);

      assert.deepEqual((await User.findByPk(id)).toJSON(), original);
      const [bonus] = await h.bonusesOf(client);
      assert.equal(bonus.hadActiveSubscriptionAtPurchase, false);
      assert.equal(bonus.subscriptionSnapshot, null);
      assert.match(bonus.autoNote, /retroactivo/);
    });

    test("activación desde la edición administrativa", async () => {
      const { id } = await validated(5);
      const sub = await pendingSub();
      const res = await h.call("PUT", `/api/subscriptions/${sub.id}`, { status: "active" });
      assert.equal(res.status, 200, JSON.stringify(res.body));
      await queue.processDueJobs();
      await assertConsistent(sub, [id], 5);
    });

    test("RN16: comprada durante la suscripción y validada tras vencer, sin tocar la renovación", async () => {
      const sub = await paidSub({ startAt: h.inDays(-29), endAt: h.inDays(1) });
      const id = await h.buy(client, event, 5);
      // Pasa el tiempo: todo ocurrió dos días antes
      const purchase = await User.findByPk(id);
      const back = (value) => new Date(new Date(value).getTime() - 2 * 86400000);
      const s = purchase.subscriptionSnapshot;
      await sub.update({ startAt: back(sub.startAt), endAt: back(sub.endAt) });
      await User.update(
        {
          createdAt: back(purchase.createdAt),
          subscriptionCheckedAt: back(purchase.subscriptionCheckedAt),
          subscriptionSnapshot: {
            ...s,
            startAt: back(s.startAt),
            endAt: back(s.endAt),
            snapshotAt: back(s.snapshotAt),
          },
        },
        { where: { id }, silent: true }
      );
      const renewal = await paidSub({ startAt: h.inDays(-1), endAt: h.inDays(29) });

      const res = await h.validate(id);
      assert.equal(res.body.subscriptionBenefit.eligibility, "HISTORICAL");
      await assertConsistent(sub, [id], 5);

      await queue.processDueJobs();
      await renewal.reload();
      assert.equal(renewal.duplicationUsed, 0);
    });
  });

  describe("suscripción", () => {
    test("pendiente de pago no concede", async () => {
      await pendingSub();
      const { benefit } = await validated();
      await queue.processDueJobs();
      assert.equal(benefit.applied, false);
      assert.equal((await h.bonusesOf(client)).length, 0);
    });

    test("pagada con inicio futuro: espera a startAt y entonces concede", async () => {
      const { id } = await validated(5);
      const sub = await pendingSub({ startAt: h.inDays(3), endAt: h.inDays(33) });
      let job = await activateAndProcess(sub);
      assert.equal(job.source, "RENEWAL_EFFECTIVE_START");
      assert.equal(job.status, "PENDING");
      assert.equal(job.attempts, 0);
      assert.equal((await validated(4)).benefit.applied, false);
      assert.equal((await h.bonusesOf(client)).length, 0);

      // Llega el inicio; el proceso pudo reiniciarse, la tarea sigue en la base
      const now = new Date();
      await sub.update({ startAt: now });
      await Setting.update({ changedAt: h.inDays(-1) }, { where: { id: 1 } });
      await job.update({ runAt: now, effectiveAt: now });
      await queue.processDueJobs();
      await job.reload();
      assert.equal(job.status, "DONE");
      assert.equal((await h.bonusesOf(client)).length, 2);
      assert.equal((await sub.reload()).duplicationUsed, 1);
      assert.ok(sub.duplicationLog[0].originalUserIds.includes(id));
    });

    test("tarea adelantada a un inicio movido: se reprograma sin gastar intentos", async () => {
      const sub = await paidSub({ startAt: h.inDays(2) });
      const now = new Date();
      const job = await Job.create({
        subscriptionId: sub.id, source: "RENEWAL_EFFECTIVE_START", runAt: now, effectiveAt: now,
      });
      await queue.processDueJobs();
      await job.reload();
      assert.equal(job.status, "PENDING");
      assert.equal(job.attempts, 0);
      assert.equal(job.runAt.getTime(), sub.startAt.getTime());
    });

    test("renovación pagada antes de existir la cola: se descubre al empezar", async () => {
      const { id } = await validated(5);
      await Setting.update({ changedAt: h.inDays(-2) }, { where: { id: 1 } });
      const sub = await paidSub({ startAt: h.inDays(-1) });
      const old = await h.createSubscription(await h.createClient(), plan, {
        status: "active", paymentValidated: true, startAt: h.inDays(-10),
      });
      await queue.processDueJobs();
      await assertConsistent(sub, [id], 5);
      // Las que ya estaban en curso no se procesan en masa
      assert.equal(await Job.count({ where: { subscriptionId: old.id } }), 0);
    });

    test("revalidar el pago no repite nada", async () => {
      const { id } = await validated(5);
      const sub = await pendingSub();
      await activateAndProcess(sub);
      await activateAndProcess(sub);
      await assertConsistent(sub, [id], 5);
    });

    test("volver a pendiente y reactivar reabre la tarea sin duplicar", async () => {
      const { id } = await validated(5);
      const sub = await pendingSub();
      await activateAndProcess(sub);
      for (const status of ["pending_validation", "active"]) {
        await h.call("PUT", `/api/subscriptions/${sub.id}`, { status });
      }
      assert.equal((await Job.findOne()).status, "PENDING");
      await queue.processDueJobs();
      assert.equal((await Job.findOne()).status, "DONE");
      await assertConsistent(sub, [id], 5);
    });

    test("venció antes de validar una compra previa: a revisión", async () => {
      const id = await h.buy(client, event, 5);
      await User.update({ createdAt: h.inDays(-20) }, { where: { id }, silent: true });
      await paidSub({ startAt: h.inDays(-15), endAt: h.inDays(-1) });
      const res = await h.validate(id);
      assert.equal(res.body.subscriptionBenefit.reason, "RETROACTIVE_SUBSCRIPTION_EXPIRED");
      const review = await Review.findOne();
      assert.equal(review.purchaseId, id);
      assert.equal(review.status, "OPEN");
      assert.equal((await User.findByPk(id)).status, true);
    });

    test("dos suscripciones efectivas: ambigua, a revisión", async () => {
      await paidSub();
      await paidSub();
      const id = await h.buy(client, event, 5);
      await User.update(
        { hadActiveSubscriptionAtPurchase: false, subscriptionIdAtPurchase: null, subscriptionSnapshot: null },
        { where: { id } }
      );
      const res = await h.validate(id);
      assert.equal(res.body.subscriptionBenefit.reason, "AMBIGUOUS_SUBSCRIPTION");
      assert.equal((await h.bonusesOf(client)).length, 0);
    });

    test("desactivada antes de procesar la tarea", async () => {
      await validated(5);
      const sub = await pendingSub();
      await h.activate(sub);
      await h.call("DELETE", `/api/subscriptions/${sub.id}`);
      await queue.processDueJobs();
      const job = await Job.findOne();
      assert.equal(job.status, "SKIPPED");
      assert.equal(job.outcome, "SUBSCRIPTION_DEACTIVATED");
      assert.equal((await h.bonusesOf(client)).length, 0);
    });
  });

  describe("evento actual", () => {
    test("solo un administrador lo cambia; se registra quién y cuándo", async () => {
      const denied = await h.call("PUT", "/api/subscriptions/retroactive-event", { eventId: event.id }, h.clientToken);
      assert.equal(denied.status, 403);
      const res = await h.call("GET", "/api/subscriptions/retroactive-event");
      assert.equal(res.body.event.id, event.id);
      assert.equal(res.body.changedByAdminId, 7);
      assert.equal(res.body.operational, true);

      const again = await h.select(event);
      assert.equal(again.body.changedAt, res.body.changedAt);

      const cleared = await h.call("DELETE", "/api/subscriptions/retroactive-event");
      assert.equal(cleared.body.event, null);
      assert.equal(cleared.body.operational, false);
      assert.equal(await Setting.count(), 1);
    });

    test("rechaza eventos inexistentes, cerrados o LEGACY ya generados", async () => {
      const cases = [
        [{ id: 9999 }, 404, "EVENT_NOT_FOUND"],
        [await h.createEvent({ status: false }), 409, "EVENT_CLOSED"],
        [await h.createEvent({ raffleStatus: "DRAWN" }), 409, "EVENT_CLOSED"],
        [await h.createEvent({ endDate: "2020-01-01" }), 409, "EVENT_ENDED"],
        [await h.createEvent({ raffleMode: "LEGACY", ticketsGenerated: true }), 409, "LEGACY_NUMBERS_ALREADY_GENERATED"],
      ];
      for (const [target, status, code] of cases) {
        const res = await h.select(target);
        assert.equal(res.status, status);
        assert.equal(res.body.code, code);
      }
      assert.equal((await Setting.findByPk(1)).eventId, event.id);
      const invalid = await h.call("PUT", "/api/subscriptions/retroactive-event", { eventId: "1" });
      assert.equal(invalid.status, 400);
    });

    test("con varios eventos abiertos solo cuenta el seleccionado", async () => {
      const other = await h.createEvent();
      const inOther = await h.buy(client, other, 7);
      await h.validate(inOther);
      const { id } = await validated(5);
      const pendingOther = await h.buy(client, other, 3);
      const sub = await pendingSub();
      await activateAndProcess(sub);
      const res = await h.validate(pendingOther);
      assert.equal(res.body.subscriptionBenefit.reason, "EVENT_NOT_SELECTED");
      const bonuses = await h.bonusesOf(client);
      assert.deepEqual(bonuses.map((b) => b.subscriptionBonusOfUserId), [id]);
    });

    test("sin evento seleccionado: se registra y no se concede, ni al elegir otro después", async () => {
      await h.call("DELETE", "/api/subscriptions/retroactive-event");
      await validated(5);
      const sub = await pendingSub();
      let job = await activateAndProcess(sub);
      assert.equal(job.status, "SKIPPED");
      assert.equal(job.outcome, "NO_EVENT_SELECTED_AT_START");
      await h.select(event);
      await queue.processDueJobs();
      assert.equal((await h.bonusesOf(client)).length, 0);
    });

    test("finalizado entre la activación y el proceso", async () => {
      await validated(5);
      const sub = await pendingSub();
      await h.activate(sub);
      await h.call("PUT", `/api/events/${event.id}`, { raffleStatus: "FINALIZED" });
      await queue.processDueJobs();
      const job = await Job.findOne();
      assert.equal(job.outcome, "EVENT_CLOSED");
      assert.equal((await h.bonusesOf(client)).length, 0);
      assert.equal((await h.call("GET", "/api/subscriptions/retroactive-event")).body.operational, false);
    });

    test("LEGACY con números generados", async () => {
      await event.update({ raffleMode: "LEGACY" });
      await validated(5);
      const sub = await pendingSub();
      await h.activate(sub);
      await event.update({ ticketsGenerated: true });
      await queue.processDueJobs();
      assert.equal((await Job.findOne()).outcome, "LEGACY_NUMBERS_ALREADY_GENERATED");
      assert.equal((await h.bonusesOf(client)).length, 0);
    });

    test("LEGACY sin generar: bonus sin números hasta el lote", async () => {
      await event.update({ raffleMode: "LEGACY" });
      await validated(5);
      await activateAndProcess(await pendingSub());
      assert.equal((await h.bonusesOf(client)).length, 1);
      assert.equal(await h.numbersOf(client), 0);
    });

    test("cambiar la selección espera a la operación en curso", async () => {
      const { id } = await validated(5);
      const sub = await paidSub();
      const other = await h.createEvent();
      let changed = false;

      await h.sequelize.transaction(async (transaction) => {
        const result = await engine.applySubscriptionBenefit({
          purchaseId: id, source: "SUBSCRIPTION_ACTIVATION", transaction,
        });
        assert.equal(result.applied, true);
        const pending = h.select(other).then(() => (changed = true));
        await sleep(300);
        assert.equal(changed, false);
        return { pending };
      }).then(({ pending }) => pending);

      assert.equal(changed, true);
      await assertConsistent(sub, [id], 5);
    });
  });

  describe("compras excluidas", () => {
    test("modo NONE, autoinscripción, otro titular y pendientes", async () => {
      const none = await h.buy(client, event, 5, { subscriptionBenefitMode: "NONE" });
      await h.validate(none);
      const auto = await validated(5);
      await User.update({ isFromSubscription: true }, { where: { id: auto.id } });
      await h.buy(client, event, 5); // nunca validada
      const stranger = await h.createClient();
      const foreign = await h.buy(stranger, event, 5);
      await h.validate(foreign);

      await activateAndProcess(await pendingSub());
      assert.equal(await User.count({ where: { isSubscriptionBonus: true } }), 0);
      assert.equal((await Job.findOne()).status, "DONE");
    });

    test("compra ligada a otra suscripción", async () => {
      const { id } = await validated(5);
      await User.update(
        { hadActiveSubscriptionAtPurchase: true, subscriptionIdAtPurchase: 999 },
        { where: { id } }
      );
      await activateAndProcess(await pendingSub());
      assert.equal((await h.bonusesOf(client)).length, 0);
    });
  });

  describe("saldo e historial", () => {
    const entry = (eventId, extra = {}) => ({ eventId, status: "APPLIED", originalUserIds: [], ...extra });

    test("evento nuevo sin saldo", async () => {
      const { id } = await validated(5);
      const sub = await pendingSub({ duplicationUsed: 1, duplicationLog: [entry(777)] });
      const job = await activateAndProcess(sub);
      assert.equal(job.status, "DONE");
      assert.deepEqual(
        job.results.map((r) => [r.purchaseId, r.reason]),
        [[id, "DUPLICATION_LIMIT_REACHED"]]
      );
      assert.equal(sub.duplicationUsed, 1);
    });

    test("historial con el evento repetido: no concede un evento nuevo", async () => {
      await validated(5);
      const sub = await pendingSub({
        duplicationLimit: 4, duplicationUsed: 2, duplicationLog: [entry(777), entry(777)],
      });
      const job = await activateAndProcess(sub);
      assert.equal(job.status, "REVIEW");
      assert.equal(job.results[0].reason, "DUPLICATE_EVENT_USAGE");
      assert.equal(sub.duplicationUsed, 2);
      assert.equal(sub.duplicationLog.length, 2);
    });

    test("historial que cita un bonus inexistente: concede y avisa", async () => {
      await validated(5);
      const sub = await pendingSub({
        duplicationLimit: 4, duplicationUsed: 1, duplicationLog: [entry(777, { bonusUserIds: [4444] })],
      });
      const job = await activateAndProcess(sub);
      assert.equal(job.status, "REVIEW");
      assert.equal((await Review.findOne()).reason, "LOGGED_BONUS_MISSING");
      assert.equal(sub.duplicationUsed, 2);
    });

    test("consumo revertido con el bonus vivo: a revisión", async () => {
      const { id } = await validated(5);
      const sub = await pendingSub();
      await activateAndProcess(sub);
      const log = [{ ...sub.duplicationLog[0], status: "REVERTED" }];
      await sub.update({ duplicationLog: log, duplicationUsed: 0 });
      const res = await validated(6);
      assert.equal(res.benefit.reason, "REVERTED_USAGE_WITH_BONUS");
      assert.deepEqual((await h.bonusesOf(client)).map((b) => b.subscriptionBonusOfUserId), [id]);
    });

    for (const [name, change] of Object.entries({
      "cantidad distinta": { ticketsBought: 99 },
      "sin validar": { status: false },
      "de otro titular": { dni: "00000000" },
    })) {
      test(`bonus existente inconsistente (${name})`, async () => {
        const { id } = await validated(5);
        const sub = await pendingSub();
        await activateAndProcess(sub);
        const [bonus] = await h.bonusesOf(client);
        await User.update(change, { where: { id: bonus.id } });

        const result = await engine.applySubscriptionBenefit({
          purchaseId: id, source: "PURCHASE_VALIDATION",
        });
        assert.equal(result.reason, "EXISTING_BONUS_MISMATCH");
        assert.equal(await User.count({ where: { isSubscriptionBonus: true } }), 1);
        assert.equal((await Review.findOne()).reason, "EXISTING_BONUS_MISMATCH");
      });
    }

    test("compensación: se conserva al activar y exige decisión al cambiar de plan", async () => {
      const year = await h.createPlan("quarter");
      const sub = await pendingSub({ duplicationLimit: 4 });
      await activateAndProcess(sub);
      assert.equal(sub.duplicationLimit, 4);

      const url = `/api/subscriptions/${sub.id}`;
      const denied = await h.call("PUT", url, { planId: year.id });
      assert.equal(denied.status, 409);
      assert.equal(denied.body.code, "DUPLICATION_COMPENSATION_DECISION_REQUIRED");
      await sub.reload();
      assert.equal(sub.planId, plan.id);
      assert.equal(sub.duplicationLimit, 4);

      const low = await h.call("PUT", url, { planId: year.id, confirmedDuplicationLimit: 2 });
      assert.equal(low.status, 409);
      const ok = await h.call("PUT", url, { planId: year.id, confirmedDuplicationLimit: 6 });
      assert.equal(ok.status, 200, JSON.stringify(ok.body));
      await sub.reload();
      assert.equal(sub.duplicationLimit, 6);
      assert.equal(sub.planId, year.id);
    });
  });

  describe("modalidad exclusivamente QR", () => {
    const body = () => ({
      eventCode: `EVT-${Math.random().toString(36).slice(2, 8)}`,
      name: "Ingreso", startDate: h.dateOnly(0), endDate: h.dateOnly(10),
      price: 10, ticketCount: 100, ticketsPerSlot: 1, qrEnabled: true,
    });

    test("no genera números ni bonus, y no puede ser el evento actual", async () => {
      const res = await h.call("POST", "/api/events", { ...body(), qrOnly: true });
      assert.equal(res.status, 201, JSON.stringify(res.body));
      const qr = res.body.event;
      assert.equal((await h.call("GET", `/api/events/${qr.id}`)).body.qrOnly, true);
      assert.equal((await h.select(qr)).body.code, "QR_ONLY_EVENT");

      await paidSub();
      const id = await h.buy(client, qr, 3);
      const done = await h.validate(id);
      assert.equal(done.status, 200, JSON.stringify(done.body));
      assert.equal(done.body.subscriptionBenefit.reason, "QR_ONLY_EVENT");
      await assert.rejects(raffleController.generateRaffleBlockForEvent(qr.id), /exclusivamente QR/);
      assert.equal(await RaffleNumber.count({ where: { eventId: qr.id } }), 0);
    });

    test("evento mixto: qrEnabled conserva números y bonus", async () => {
      const res = await h.call("POST", "/api/events", body());
      assert.equal(res.body.initialBlock.blockSize, 3952);
      const mixed = await Event.findByPk(res.body.event.id);
      await paidSub();
      const id = await h.buy(client, mixed, 3);
      const done = await h.validate(id);
      assert.equal(done.body.subscriptionBenefit.applied, true);
      assert.equal(await h.numbersOf(client), 6);

      const late = await h.call("PUT", `/api/events/${mixed.id}`, { qrOnly: true, name: "Otro" });
      assert.equal(late.status, 409);
      assert.equal((await mixed.reload()).name, "Ingreso");
    });
  });

  describe("cola persistente", () => {
    test("tarea de un proceso caído: se recupera al vencer su arriendo", async () => {
      const { id } = await validated(5);
      const sub = await pendingSub();
      await h.activate(sub);
      const job = await Job.findOne();
      const token = "00000000-0000-4000-8000-000000000000";
      await job.update({ status: "RUNNING", leaseToken: token, leaseUntil: h.inDays(1), attempts: 1 });
      assert.equal(await queue.processDueJobs(), 0);
      await job.update({ leaseUntil: h.inDays(-1) });
      assert.equal(await queue.processDueJobs(), 1);
      assert.equal((await job.reload()).status, "DONE");
      await assertConsistent(sub, [id], 5);
    });

    test("una tarea que otra instancia está tomando se salta sin esperar", async () => {
      await h.activate(await pendingSub());
      const transaction = await h.sequelize.transaction();
      await Job.findOne({ transaction, lock: transaction.LOCK.UPDATE });
      const first = await Promise.race([queue.processDueJobs(), sleep(1500).then(() => "esperó")]);
      await transaction.rollback();
      assert.equal(first, 0);
      assert.equal(await queue.processDueJobs(), 1);
    });

    test("repetir la tarea varias veces no duplica", async () => {
      const { id } = await validated(5);
      const sub = await pendingSub();
      const job = await activateAndProcess(sub);
      for (let i = 0; i < 3; i += 1) {
        await job.update({ status: "PENDING", runAt: new Date(0) });
        await queue.processDueJobs();
      }
      await assertConsistent(sub, [id], 5);
    });

    test("un fallo se reintenta, conserva lo hecho y acaba en FAILED si persiste", async () => {
      const ok = await validated(5);
      const bad = await validated(6);
      const sub = await pendingSub();
      const real = raffleController.assignAvailableTicketsToUser;
      const failing = mock.method(raffleController, "assignAvailableTicketsToUser", async (user, ...rest) => {
        if (user.subscriptionBonusOfUserId === bad.id) throw new Error("sin números");
        return real(user, ...rest);
      });

      let job = await activateAndProcess(sub);
      assert.equal(job.status, "PENDING");
      assert.ok(job.runAt > new Date());
      assert.match(job.lastError, /sin números/);
      await assertConsistent(sub, [ok.id], 5).catch((e) => {
        // 6 tickets originales extra de la compra que aún no tiene bonus
        assert.match(e.message, /16 !== 10/);
      });

      for (let i = 0; i < 4; i += 1) {
        await job.update({ runAt: new Date(0) });
        await queue.processDueJobs();
        await job.reload();
      }
      assert.equal(job.status, "FAILED");
      assert.equal(job.attempts, 5);
      assert.equal((await sub.reload()).status, "active");

      failing.mock.restore();
      await job.update({ status: "PENDING", attempts: 0, runAt: new Date(0) });
      await queue.processDueJobs();
      await job.reload();
      assert.equal(job.status, "DONE");
      assert.equal(job.results.length, 2);
      await assertConsistent(sub, [ok.id, bad.id], 11);
    });

    test("interruptor apagado: guarda la tarea, no procesa y lo ordinario sigue igual", async () => {
      process.env.SUBSCRIPTION_RETROACTIVE_ENABLED = "false";
      await validated(5);
      const pending = await h.buy(client, event, 4);
      const sub = await pendingSub();
      const job = await activateAndProcess(sub);
      assert.equal(job.status, "PENDING");
      const before = await h.validate(pending);
      assert.equal(before.body.subscriptionBenefit.applied, false);
      assert.equal(before.body.subscriptionBenefit.reason, null);
      assert.equal((await h.bonusesOf(client)).length, 0);
      assert.equal((await validated(3)).benefit.applied, true);
      assert.equal(queue.startWorker(), null);
    });
  });

  describe("concurrencia y atomicidad reales", () => {
    test("activar mientras se valida: la activación espera y hay un solo bonus", async () => {
      const id = await h.buy(client, event, 5);
      const sub = await pendingSub();
      const real = raffleController.assignAvailableTicketsToUser;
      let release;
      let entered;
      const inside = new Promise((resolve) => (entered = resolve));
      const gate = new Promise((resolve) => (release = resolve));
      mock.method(raffleController, "assignAvailableTicketsToUser", async (...args) => {
        entered();
        await gate;
        return real(...args);
      });

      const validation = h.validate(id);
      await inside;
      let activated = false;
      const activation = h.activate(sub).then((r) => ((activated = true), r));
      await sleep(400);
      const activatedEarly = activated;
      release();
      assert.equal((await validation).status, 200);
      assert.equal((await activation).status, 200);
      assert.equal(activatedEarly, false);
      await queue.processDueJobs();
      await assertConsistent(sub, [id], 5);
    });

    test("activación y validación simultáneas, 25 rondas", async () => {
      for (let round = 0; round < 25; round += 1) {
        client = await h.createClient();
        const done = (await validated(2)).id;
        const id = await h.buy(client, event, 3);
        const sub = await pendingSub();
        const activation = round % 2
          ? h.activate(sub)
          : h.call("PUT", `/api/subscriptions/${sub.id}`, { status: "active" });
        const [a, b] = await Promise.all([h.validate(id), activation, queue.processDueJobs()]);
        assert.equal(a.status, 200, JSON.stringify(a.body));
        assert.equal(b.status, 200, JSON.stringify(b.body));
        await queue.processDueJobs();
        await assertConsistent(sub, [done, id], 5);
      }
    });

    test("la misma compra validada dos veces a la vez", async () => {
      const sub = await paidSub();
      const id = await h.buy(client, event, 5);
      await Promise.all([h.validate(id), h.validate(id), h.validate(id)]);
      await assertConsistent(sub, [id], 5);
    });

    test("dos compras del mismo evento a la vez: un uso", async () => {
      const sub = await paidSub();
      const ids = [await h.buy(client, event, 5), await h.buy(client, event, 6)];
      await Promise.all(ids.map((id) => h.validate(id)));
      await assertConsistent(sub, ids, 11);
    });

    test("dos eventos a la vez con un uso restante: solo uno concede", async () => {
      const sub = await paidSub();
      const other = await h.createEvent();
      const ids = [await h.buy(client, event, 5), await h.buy(client, other, 5)];
      const results = await Promise.all(ids.map((id) => h.validate(id)));
      const reasons = results.map((r) => r.body.subscriptionBenefit.reason).sort();
      assert.deepEqual(reasons, ["DUPLICATION_LIMIT_REACHED", null]);
      assert.equal((await sub.reload()).duplicationUsed, 1);
    });

    test("tres trabajadores sobre las mismas tareas", async () => {
      const subs = [];
      for (let i = 0; i < 6; i += 1) {
        client = await h.createClient();
        const { id } = await validated(3);
        const sub = await pendingSub();
        await h.activate(sub);
        subs.push([client, sub, id]);
      }
      const taken = await Promise.all([1, 2, 3].map(() => queue.processDueJobs()));
      assert.equal(taken.reduce((a, b) => a + b), 6);
      for (const [owner, sub, id] of subs) {
        client = owner;
        await assertConsistent(sub, [id], 3);
      }
    });

    test("el motor ejecutado en paralelo sobre la misma compra", async () => {
      const { id } = await validated(5);
      const sub = await paidSub();
      const results = await Promise.all(
        [1, 2, 3, 4].map(() =>
          engine.applySubscriptionBenefit({ purchaseId: id, source: "SUBSCRIPTION_ACTIVATION" })
        )
      );
      assert.equal(results.filter((r) => r.applied).length, 1);
      await assertConsistent(sub, [id], 5);
    });

    test("cerrar el evento a la vez que se valida: nunca un bonus posterior al cierre", async () => {
      for (let round = 0; round < 10; round += 1) {
        client = await h.createClient();
        event = await h.createEvent();
        await paidSub();
        const id = await h.buy(client, event, 2);
        const [res] = await Promise.all([
          h.validate(id),
          h.call("PUT", `/api/events/${event.id}`, { status: false }),
        ]);
        const { applied, reason } = res.body.subscriptionBenefit;
        assert.ok(applied || reason === "EVENT_CLOSED", reason);
        assert.equal((await h.bonusesOf(client)).length, applied ? 1 : 0);
      }
    });

    test("índice único: la base rechaza un segundo bonus", async () => {
      const { id } = await validated(5);
      await activateAndProcess(await pendingSub());
      const [{ id: _, ...bonus }] = (await h.bonusesOf(client)).map((b) => b.toJSON());
      await assert.rejects(User.create(bonus), { name: "SequelizeUniqueConstraintError" });
      assert.equal(bonus.subscriptionBonusOfUserId, id);
    });

    for (const [name, breakIt] of Object.entries({
      "asignar los tickets del bonus": () => {
        const real = raffleController.assignAvailableTicketsToUser;
        mock.method(raffleController, "assignAvailableTicketsToUser", async (user, ...rest) => {
          const result = await real(user, ...rest);
          if (user.isSubscriptionBonus) throw new Error("fallo provocado");
          return result;
        });
      },
      "registrar el consumo": () =>
        mock.method(Subscription.prototype, "update", async () => {
          throw new Error("fallo provocado");
        }),
    })) {
      test(`rollback real al ${name}`, async () => {
        const sub = await paidSub();
        const id = await h.buy(client, event, 5);
        breakIt();
        const res = await h.validate(id);
        assert.equal(res.status, 400);
        mock.restoreAll();
        assert.equal((await User.findByPk(id)).status, false);
        assert.equal((await h.bonusesOf(client)).length, 0);
        assert.equal(await h.numbersOf(client), 0);
        assert.equal((await sub.reload()).duplicationUsed, 0);
        assert.equal((await Event.findByPk(event.id)).raffleCurrentCapacity, 0);

        assert.equal((await h.validate(id)).status, 200);
        await assertConsistent(sub, [id], 5);
      });
    }
  });
});
