// Administración de beneficios en PostgreSQL REAL (ver helpers/pg.js).
const h = require("./helpers/pg");
const { test, describe, before, after, beforeEach, afterEach, mock } = require("node:test");
const assert = require("node:assert/strict");

const {
  User, Job, Review, Audit, TaskState, Notification, Setting, RaffleNumber,
} = h.models;
const queue = h.load("services/subscriptionBenefitQueue.service");
const engine = h.load("services/subscriptionDuplication.service");
const notifications = h.load("services/benefitNotification.service");
const emailHelper = h.load("utils/emailHelper");
const raffleController = h.load("controllers/raffleNumber.controller");

const URL = "/api/subscriptions/benefits";
const REASON = "Caso revisado con el cliente";

describe("administración de beneficios", { skip: !h.enabled && "requiere TEST_PG_PORT" }, () => {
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
    assert.equal((await h.select(event)).status, 200);
  });
  afterEach(() => mock.restoreAll());

  const get = (path, bearer) => h.call("GET", URL + path, undefined, bearer);
  const post = (path, body, bearer) => h.call("POST", URL + path, body, bearer);
  const paidSub = (owner = client, overrides = {}) =>
    h.createSubscription(owner, plan, { status: "active", paymentValidated: true, ...overrides });

  async function validated(tickets, owner = client, target = event) {
    const id = await h.buy(owner, target, tickets);
    const res = await h.validate(id);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    return id;
  }

  const preview = (target, eventId = event.id) =>
    post("/reprocess/preview", { eventId, ...target });
  const reprocess = (target, eventId = event.id) =>
    post("/reprocess", { eventId, reason: REASON, ...target });

  // Todo lo que una simulación tiene prohibido tocar
  async function snapshot() {
    const tables = [
      "Users", "Subscriptions", "RaffleNumbers", "Events", "SubscriptionBenefitJobs",
      "SubscriptionBenefitReviews", "SubscriptionBenefitAudits", "SubscriptionBenefitNotifications",
    ];
    const state = {};
    for (const table of tables) {
      const [rows] = await h.sequelize.query(`SELECT * FROM "${table}" ORDER BY "id"`);
      state[table] = JSON.stringify(rows);
    }
    return state;
  }

  describe("dashboard y listado", () => {
    // Una compra por situación
    async function scenario() {
      const applied = await h.createClient();
      await paidSub(applied);
      const ids = { applied: await validated(5, applied) };

      ids.eligible = await validated(4);
      await paidSub();
      ids.pending = await h.buy(client, event, 3);

      ids.none = await validated(2, await h.createClient());

      const spent = await h.createClient();
      ids.blocked = await validated(6, spent);
      await paidSub(spent, { duplicationUsed: 1, duplicationLog: [{ eventId: 999, status: "APPLIED" }] });

      const twice = await h.createClient();
      ids.review = await validated(1, twice);
      await paidSub(twice);
      await paidSub(twice);

      const other = await h.createEvent();
      await validated(50, applied, other);
      return ids;
    }

    test("cuenta originales y bonus por separado, solo del evento actual", async () => {
      await scenario();
      const { status, body } = await get("/dashboard");
      assert.equal(status, 200);
      assert.equal(body.event.id, event.id);
      assert.equal(body.automation.operational, true);
      assert.equal(body.purchases.total, 6);
      assert.equal(body.purchases.eligible, 2);
      assert.deepEqual(body.purchases.byStatus, {
        APPLIED: 1, POTENTIALLY_ELIGIBLE: 1, PENDING_VALIDATION: 1,
        BLOCKED: 1, NOT_ELIGIBLE: 1, REVIEW: 1,
      });
      assert.equal(body.purchases.withoutBonusByDiagnosis.NO_TASK, 1);
      assert.deepEqual(body.tickets, { original: 21, originalValidated: 18, bonus: 5 });
      assert.equal(body.subscriptions.consumedBenefit, 1);
      assert.deepEqual(
        body.blockReasons.map((r) => r.reason).sort(),
        ["AMBIGUOUS_SUBSCRIPTION", "DUPLICATION_LIMIT_REACHED", "NO_SUBSCRIPTION", "PURCHASE_NOT_VALIDATED"]
      );
    });

    test("la estimación coincide con lo que decide el motor", async () => {
      await scenario();
      const { body } = await get("/purchases");
      const expected = {
        APPLIED: "ALREADY_DUPLICATED", POTENTIALLY_ELIGIBLE: "ELIGIBLE",
      };
      for (const row of body.rows) {
        const res = await preview({ purchaseId: row.purchaseId });
        const [item] = res.body.purchases;
        assert.equal(item.outcome, expected[row.benefitStatus] || row.benefitStatus);
        assert.equal(item.reason, row.blockReason);
      }
    });

    test("sin evento seleccionado", async () => {
      await h.call("DELETE", "/api/subscriptions/retroactive-event");
      const { status, body } = await get("/dashboard");
      assert.equal(status, 200);
      assert.equal(body.event, null);
      assert.equal(body.automation.blockReason, "NO_EVENT_SELECTED");
      assert.equal(body.purchases, null);
      assert.equal((await get("/purchases")).body.code, "NO_EVENT_SELECTED");
    });

    test("paginación estable y con límite máximo", async () => {
      const ids = [];
      for (let i = 0; i < 5; i += 1) ids.push(await h.buy(client, event, 1));
      const seen = [];
      for (const offset of [0, 2, 4]) {
        const { body } = await get(`/purchases?limit=2&offset=${offset}`);
        assert.equal(body.count, 5);
        seen.push(...body.rows.map((row) => row.purchaseId));
      }
      assert.deepEqual(seen, ids.reverse());
      const beyond = await get("/purchases?offset=100");
      assert.deepEqual([beyond.body.count, beyond.body.rows.length], [5, 0]);
    });

    test("filtros", async () => {
      const ids = await scenario();
      const found = async (query) =>
        (await get(`/purchases?${query}`)).body.rows.map((row) => row.purchaseId).sort((a, b) => a - b);

      assert.deepEqual(await found("benefitStatus=APPLIED"), [ids.applied]);
      assert.deepEqual(await found("validated=false"), [ids.pending]);
      assert.deepEqual(await found(`dni=${client.dni}`), [ids.eligible, ids.pending]);
      assert.deepEqual(await found("reason=DUPLICATION_LIMIT_REACHED"), [ids.blocked]);
      assert.deepEqual(await found("requiresReview=true"), [ids.review]);
      assert.deepEqual(await found("diagnosis=NO_TASK"), [ids.eligible]);
      assert.deepEqual(await found(`purchaseId=${ids.none}`), [ids.none]);
      const bonus = await User.findOne({ where: { subscriptionBonusOfUserId: ids.applied } });
      assert.deepEqual(await found(`subscriptionId=${bonus.subscriptionIdAtPurchase}`), [ids.applied]);
      assert.deepEqual(await found("to=2020-01-01"), []);
      assert.equal((await found("from=2020-01-01")).length, 6);
      assert.deepEqual(await found(`dni=${client.dni}&benefitStatus=APPLIED`), []);
    });

    test("detalle del beneficio aplicado, sin datos de contacto", async () => {
      await paidSub();
      await validated(5);
      await validated(2);
      const { body } = await get("/purchases");
      const [second, first] = body.rows;
      assert.equal(first.usage, "NEW_USAGE");
      assert.equal(second.usage, "EVENT_ALREADY_CONSUMED");
      assert.equal(first.source, "PURCHASE_VALIDATION");
      assert.ok(first.appliedAt);
      assert.deepEqual([first.originalTickets, first.bonusTickets], [5, 5]);
      assert.equal(first.grantingSubscriptionId, first.originalSubscriptionId);
      assert.doesNotMatch(JSON.stringify(body), /@|999999999|paymentImage|password/);
    });

    test("rechaza filtros inválidos, fuera de rango e inyección", async () => {
      await validated(1);
      for (const query of [
        "limit=101", "limit=0", "limit=abc", "offset=-1", "purchaseId=1;DROP",
        "purchaseId=99999999999", "purchaseId=1&purchaseId=2", "eventId[]=1",
        "dni=%27%20OR%201=1--", "benefitStatus=X", "validated=1", "reason=%27--",
        "from=2026-02-31", "from=ayer", "diagnosis=%25",
      ]) {
        const res = await get(`/purchases?${query}`);
        assert.equal(res.status, 400, query);
        assert.equal(res.body.code, "INVALID_PARAMETER", query);
      }
      const other = await h.createEvent();
      const res = await get(`/purchases?eventId=${other.id}`);
      assert.deepEqual([res.status, res.body.code], [409, "EVENT_NOT_SELECTED"]);
      assert.equal((await get(`/purchases?eventId=${event.id}`)).body.count, 1);
    });
  });

  describe("selección tardía", () => {
    test("diagnostica la causa y se recupera reprocesando", async () => {
      await h.call("DELETE", "/api/subscriptions/retroactive-event");
      const id = await validated(5);
      const sub = await h.createSubscription(client, plan);
      await h.activate(sub);
      await queue.processDueJobs();
      await h.select(event);
      const before = (await User.findByPk(id)).toJSON();

      let { body } = await get("/purchases");
      assert.equal(body.rows[0].benefitStatus, "POTENTIALLY_ELIGIBLE");
      assert.equal(body.rows[0].diagnosis, "EVENT_SELECTED_LATE");
      assert.equal((await h.bonusesOf(client)).length, 0);

      assert.equal((await reprocess({ purchaseId: id })).body.summary.applied, 1);
      ({ body } = await get("/purchases"));
      assert.equal(body.rows[0].benefitStatus, "APPLIED");
      assert.equal(body.rows[0].source, "ADMIN_REPROCESS");
      assert.deepEqual((await User.findByPk(id)).toJSON(), before);
    });

    test("automatización apagada: se diagnostica y el administrador puede conceder", async () => {
      process.env.SUBSCRIPTION_RETROACTIVE_ENABLED = "false";
      const id = await validated(5);
      await h.activate(await h.createSubscription(client, plan));
      await queue.processDueJobs();
      const { body } = await get("/purchases");
      assert.equal(body.rows[0].diagnosis, "AUTOMATION_DISABLED");
      assert.equal((await reprocess({ purchaseId: id })).body.summary.applied, 1);
    });
  });

  describe("simulación", () => {
    test("proyecta sin escribir nada", async () => {
      const first = await validated(5);
      const second = await validated(3);
      const pending = await h.buy(client, event, 2);
      const sub = await paidSub(client, { duplicationLimit: 4 });
      const before = await snapshot();

      const { status, body } = await preview({ clientId: client.id });
      assert.equal(status, 200, JSON.stringify(body));
      assert.equal(body.simulation, true);
      assert.deepEqual(body.purchases.map((p) => [p.purchaseId, p.outcome]), [
        [first, "ELIGIBLE"], [second, "ELIGIBLE"], [pending, "PENDING_VALIDATION"],
      ]);
      assert.equal(body.summary.eligible, 2);
      assert.equal(body.summary.bonusTickets, 8);
      assert.equal(body.summary.newUsages, 1);
      assert.deepEqual(body.subscriptions, [
        { subscriptionId: sub.id, duplicationLimit: 4, currentUsed: 0, projectedUsed: 1 },
      ]);
      assert.deepEqual(await snapshot(), before);

      // La ejecución produce lo proyectado
      const done = await reprocess({ clientId: client.id });
      assert.equal(done.body.summary.applied, 2);
      assert.equal(done.body.summary.bonusTickets, 8);
      assert.equal(done.body.summary.newUsages, 1);
      assert.equal((await sub.reload()).duplicationUsed, 1);
    });

    test("un caso a revisar se informa, pero no se registra", async () => {
      const id = await validated(5);
      await paidSub();
      await paidSub();
      const { body } = await preview({ purchaseId: id });
      assert.deepEqual(body.summary.reviewReasons, { AMBIGUOUS_SUBSCRIPTION: 1 });
      assert.equal(await Review.count(), 0);
    });

    test("PostgreSQL rechaza cualquier escritura durante la simulación", async () => {
      const id = await validated(5);
      await paidSub();
      const real = User.findByPk;
      mock.method(User, "findByPk", async function (...args) {
        await h.sequelize.query(`UPDATE "Users" SET "firstName" = 'X'`, {
          transaction: args[1]?.transaction,
        });
        return real.apply(this, args);
      });
      await assert.rejects(
        engine.previewSubscriptionBenefits({ purchaseIds: [id], source: "ADMIN_REPROCESS" }),
        /read-only|solo lectura/
      );
    });
  });

  describe("reprocesamiento", () => {
    test("individual: solo la compra indicada, y queda auditado", async () => {
      const id = await validated(5);
      await validated(3);
      const sub = await paidSub();
      const { status, body } = await reprocess({ purchaseId: id });
      assert.equal(status, 200, JSON.stringify(body));
      assert.equal(body.purchases[0].outcome, "APPLIED");
      assert.equal(body.purchases[0].subscriptionId, sub.id);
      assert.equal((await h.bonusesOf(client)).length, 1);

      const audit = await Audit.findByPk(body.auditId);
      assert.equal(audit.adminId, 7);
      assert.equal(audit.reason, REASON);
      assert.equal(audit.eventId, event.id);
      assert.equal(audit.details.state, "COMPLETED");
      assert.equal(audit.details.summary.applied, 1);
      assert.doesNotMatch(JSON.stringify(audit), new RegExp(client.dni));
    });

    test("por cliente y repetido: no duplica", async () => {
      const ids = [await validated(5), await validated(3)];
      const sub = await paidSub();
      assert.equal((await reprocess({ dni: client.dni })).body.summary.applied, 2);
      const again = await reprocess({ clientId: client.id });
      assert.equal(again.body.summary.applied, 0);
      assert.equal(again.body.summary.alreadyDuplicated, 2);
      assert.equal(again.body.summary.newUsages, 0);
      const bonuses = await h.bonusesOf(client);
      assert.deepEqual(bonuses.map((b) => b.subscriptionBonusOfUserId), ids);
      assert.equal(await h.numbersOf(client), 16);
      assert.equal((await sub.reload()).duplicationUsed, 1);
    });

    test("cinco a la vez: un solo bonus por compra", async () => {
      await validated(5);
      await validated(3);
      const sub = await paidSub();
      const results = await Promise.all(
        [1, 2, 3, 4, 5].map(() => reprocess({ clientId: client.id }))
      );
      assert.ok(results.every((r) => r.status === 200));
      assert.equal(results.reduce((n, r) => n + r.body.summary.applied, 0), 2);
      assert.equal((await h.bonusesOf(client)).length, 2);
      assert.equal((await sub.reload()).duplicationUsed, 1);
    });

    test("compra pendiente: no se valida ni recibe bonus", async () => {
      const id = await h.buy(client, event, 5);
      await paidSub();
      const { body } = await reprocess({ purchaseId: id });
      assert.equal(body.purchases[0].outcome, "PENDING_VALIDATION");
      assert.equal((await User.findByPk(id)).status, false);
      assert.equal((await h.bonusesOf(client)).length, 0);
    });

    test("rechaza eventos anteriores, cerrados o distintos", async () => {
      const old = await h.createEvent();
      const inOld = await validated(5, client, old);
      await paidSub();
      const cases = [
        [await reprocess({ purchaseId: inOld }, old.id), "EVENT_NOT_SELECTED"],
        [await reprocess({ purchaseId: inOld }), "PURCHASE_NOT_IN_EVENT"],
      ];
      const id = await validated(5);
      await event.update({ raffleStatus: "FINALIZED" });
      cases.push([await reprocess({ purchaseId: id }), "EVENT_CLOSED"]);
      cases.push([await preview({ purchaseId: id }), "EVENT_CLOSED"]);
      for (const [res, code] of cases) {
        assert.deepEqual([res.status, res.body.code], [409, code]);
      }
      // La compra ya tenía su bonus ordinario: el cierre no añade otro
      assert.equal((await h.bonusesOf(client)).length, 1);
      assert.equal(await Review.count(), 0);
    });

    test("cambio de evento entre la simulación y la ejecución", async () => {
      const id = await validated(5);
      await paidSub();
      assert.equal((await preview({ purchaseId: id })).body.summary.eligible, 1);
      await h.select(await h.createEvent());
      const res = await reprocess({ purchaseId: id });
      assert.deepEqual([res.status, res.body.code], [409, "EVENT_NOT_SELECTED"]);
      assert.equal((await h.bonusesOf(client)).length, 0);
    });

    test("cambio de evento durante la ejecución: se detiene", async () => {
      await validated(5);
      await validated(3);
      await paidSub();
      const other = await h.createEvent();
      const real = raffleController.assignAvailableTicketsToUser;
      let changing;
      mock.method(raffleController, "assignAvailableTicketsToUser", async (...args) => {
        changing = h.select(other);
        await new Promise((resolve) => setTimeout(resolve, 200));
        return real(...args);
      });
      // Entre la primera y la segunda compra la selección ya cambió
      const find = User.findByPk;
      mock.method(User, "findByPk", async function (...args) {
        if (changing) await changing;
        return find.apply(this, args);
      });
      const res = await reprocess({ clientId: client.id });
      assert.equal(res.status, 200, JSON.stringify(res.body));
      assert.equal(res.body.stoppedBy, "EVENT_NOT_SELECTED");
      assert.equal(res.body.summary.applied, 1);
      assert.equal((await h.bonusesOf(client)).length, 1);
    });

    test("las reglas no se pueden evadir con parámetros", async () => {
      const id = await validated(5);
      const sub = await paidSub(client, {
        duplicationUsed: 1, duplicationLog: [{ eventId: 999, status: "APPLIED" }],
      });
      const { body } = await reprocess({ purchaseId: id });
      assert.equal(body.purchases[0].reason, "DUPLICATION_LIMIT_REACHED");
      for (const extra of [
        { force: true }, { subscriptionId: sub.id }, { source: "PURCHASE_VALIDATION" }, { clientId: client.id },
        { reason: "" }, { reason: "x" }, { purchaseId: "1 OR 1=1" }, { purchaseId: -1 }, { purchaseId: [id] },
      ]) {
        const res = await reprocess({ purchaseId: id, ...extra });
        assert.equal(res.status, 400, JSON.stringify(extra));
      }
      assert.equal((await post("/reprocess", { purchaseId: id, reason: REASON })).body.code, "EVENT_ID_REQUIRED");
      assert.equal((await reprocess({ purchaseId: 99999 })).status, 404);
      assert.equal((await reprocess({ clientId: 99999 })).status, 404);
      assert.equal((await h.bonusesOf(client)).length, 0);
    });

    test("un fallo técnico en una compra no detiene las demás", async () => {
      const bad = await validated(5);
      const ok = await validated(3);
      await paidSub();
      const real = raffleController.assignAvailableTicketsToUser;
      mock.method(raffleController, "assignAvailableTicketsToUser", async (user, ...rest) => {
        if (user.subscriptionBonusOfUserId === bad) throw new Error("detalle interno");
        return real(user, ...rest);
      });
      const { body } = await reprocess({ clientId: client.id });
      assert.deepEqual(body.purchases.map((p) => [p.purchaseId, p.outcome]), [[bad, "ERROR"], [ok, "APPLIED"]]);
      assert.doesNotMatch(JSON.stringify(body), /detalle interno/);
      assert.equal(await Notification.count(), 1);
    });
  });

  describe("tareas", () => {
    async function failedTask() {
      const id = await validated(5);
      const sub = await h.createSubscription(client, plan);
      await h.activate(sub);
      const job = await Job.findOne({ where: { subscriptionId: sub.id } });
      await job.update({ status: "FAILED", attempts: 5, outcome: "ATTEMPTS_EXHAUSTED", lastError: "sin conexión" });
      return { id, sub, job };
    }
    const retry = (id, eventId = event.id) =>
      post(`/tasks/${id}/retry`, { eventId, reason: REASON });

    test("lista, filtra y detalla sin exponer el arriendo", async () => {
      const { job, sub } = await failedTask();
      const list = await get(`/tasks?status=FAILED&dni=${client.dni}`);
      assert.equal(list.body.count, 1);
      assert.equal(list.body.rows[0].subscriptionId, sub.id);
      assert.equal(list.body.rows[0].retryable, true);
      assert.equal((await get("/tasks?status=DONE")).body.count, 0);
      const detail = await get(`/tasks/${job.id}`);
      assert.deepEqual([detail.body.attempts, detail.body.lastError], [5, "sin conexión"]);
      assert.equal("leaseToken" in detail.body, false);
      assert.equal((await get("/tasks/9999")).status, 404);
      assert.equal((await get("/tasks/abc")).status, 400);
    });

    test("reintenta una fallida, con registro y sin cambiar effectiveAt", async () => {
      const { job, id } = await failedTask();
      const { effectiveAt } = job;
      const res = await retry(job.id);
      assert.equal(res.status, 200, JSON.stringify(res.body));
      assert.equal(res.body.task.status, "PENDING");
      assert.equal(res.body.task.authorizedByAdminId, 7);
      await queue.processDueJobs();
      await job.reload();
      assert.equal(job.status, "DONE");
      assert.equal(job.effectiveAt.getTime(), effectiveAt.getTime());
      assert.deepEqual((await h.bonusesOf(client)).map((b) => b.subscriptionBonusOfUserId), [id]);
      const audit = await Audit.findOne({ where: { action: "TASK_RETRY" } });
      assert.deepEqual([audit.details.previousStatus, audit.details.previousAttempts], ["FAILED", 5]);
    });

    test("reintentos concurrentes: solo uno entra", async () => {
      const { job } = await failedTask();
      const results = await Promise.all([1, 2, 3, 4].map(() => retry(job.id)));
      assert.deepEqual(results.map((r) => r.status).sort(), [200, 409, 409, 409]);
      await Promise.all([queue.processDueJobs(), queue.processDueJobs()]);
      assert.equal((await h.bonusesOf(client)).length, 1);
      assert.equal(await Audit.count({ where: { action: "TASK_RETRY" } }), 1);
    });

    test("RUNNING, PENDING y DONE no se reintentan", async () => {
      const { job } = await failedTask();
      const lease = { leaseToken: "00000000-0000-4000-8000-000000000000", leaseUntil: h.inDays(1) };
      for (const [status, code] of [
        ["RUNNING", "TASK_RUNNING"], ["PENDING", "TASK_NOT_RETRYABLE"], ["DONE", "TASK_NOT_RETRYABLE"],
      ]) {
        await job.update({ status, ...lease });
        const res = await retry(job.id);
        assert.deepEqual([res.status, res.body.code], [409, code]);
        await job.reload();
        assert.deepEqual([job.status, job.leaseToken], [status, lease.leaseToken]);
      }
    });

    test("tarea omitida por selección tardía: exige autorizar el evento actual", async () => {
      await h.call("DELETE", "/api/subscriptions/retroactive-event");
      const { job } = await failedTask();
      await job.update({ status: "PENDING", attempts: 0 });
      await queue.processDueJobs();
      assert.equal((await job.reload()).outcome, "NO_EVENT_SELECTED_AT_START");
      await h.select(event);
      await queue.processDueJobs();
      assert.equal((await h.bonusesOf(client)).length, 0);

      assert.equal((await retry(job.id, 9999)).body.code, "EVENT_NOT_SELECTED");
      assert.equal((await retry(job.id)).status, 200);
      await queue.processDueJobs();
      assert.equal((await job.reload()).status, "DONE");
      const [sub] = await h.models.Subscription.findAll();
      assert.equal(sub.duplicationLog[0].grants[0].source, "ADMIN_REPROCESS");
    });

    test("autorizada para un evento, no procesa otro; reactivar anula la autorización", async () => {
      const { job, sub } = await failedTask();
      await retry(job.id);
      await h.select(await h.createEvent());
      await queue.processDueJobs();
      await job.reload();
      assert.deepEqual([job.status, job.outcome], ["SKIPPED", "AUTHORIZED_EVENT_CHANGED"]);
      assert.equal((await h.bonusesOf(client)).length, 0);

      for (const status of ["pending_validation", "active"]) {
        await h.call("PUT", `/api/subscriptions/${sub.id}`, { status });
      }
      await queue.processDueJobs();
      await job.reload();
      assert.deepEqual([job.status, job.outcome], ["DONE", "PROCESSED"]);
      assert.equal((await TaskState.findByPk(job.id)).authorizedAt, null);
    });

    test("en revisión: primero se cierra la revisión", async () => {
      const id = await validated(5);
      const sub = await h.createSubscription(client, plan, {
        duplicationLimit: 4, duplicationUsed: 2, duplicationLog: [{ eventId: 777, status: "APPLIED" }],
      });
      await h.activate(sub);
      await queue.processDueJobs();
      const job = await Job.findOne();
      assert.equal(job.status, "REVIEW");
      const review = await Review.findOne();
      const denied = await retry(job.id);
      assert.deepEqual([denied.status, denied.body.code], [409, "TASK_HAS_OPEN_REVIEWS"]);
      assert.deepEqual(denied.body.reviewIds, [review.id]);

      await sub.reload();
      await sub.update({ duplicationUsed: 1 });
      await post(`/reviews/${review.id}/close`, { status: "RESOLVED", note: "Contador corregido" });
      assert.equal((await h.bonusesOf(client)).length, 0);
      assert.equal((await retry(job.id)).status, 200);
      await queue.processDueJobs();
      assert.equal((await job.reload()).status, "DONE");
      assert.deepEqual((await h.bonusesOf(client)).map((b) => b.subscriptionBonusOfUserId), [id]);
    });

    describe("extensas", () => {
      async function manyPurchases(total) {
        const base = (await User.findByPk(await validated(1))).toJSON();
        delete base.id;
        await User.bulkCreate(Array.from({ length: total - 1 }, () => ({ ...base })));
        const sub = await h.createSubscription(client, plan);
        await h.activate(sub);
        return sub;
      }

      test("por tramos: otro proceso continúa tras una caída y nada se repite", async () => {
        const sub = await manyPurchases(130);
        const job = await Job.findOne();

        // El primer proceso cae a mitad del segundo tramo
        const assign = raffleController.assignAvailableTicketsToUser;
        let done = 0;
        const crash = mock.method(raffleController, "assignAvailableTicketsToUser", async (...args) => {
          done += 1;
          if (done === 31) {
            await Job.update(
              { leaseUntil: h.inDays(-1), leaseToken: "00000000-0000-4000-8000-000000000001" },
              { where: { id: job.id } }
            );
          }
          return assign(...args);
        });
        await queue.processDueJobs();
        crash.mock.restore();

        while ((await job.reload()).status !== "DONE") {
          assert.ok(["PENDING", "RUNNING"].includes(job.status), job.status);
          await queue.processDueJobs();
        }
        assert.ok(job.attempts <= 2, `intentos: ${job.attempts}`);
        assert.equal(job.results.length, 100);
        assert.equal((await h.bonusesOf(client)).length, 130);
        assert.equal(await RaffleNumber.count({ where: { status: "ASSIGNED" } }), 131);
        await sub.reload();
        assert.equal(sub.duplicationUsed, 1);
        assert.equal(sub.duplicationLog[0].originalUserIds.length, 130);
      });

      test("fallo en el primer tramo: termina los demás y luego reintenta", async () => {
        await manyPurchases(60);
        const job = await Job.findOne();
        const assign = raffleController.assignAvailableTicketsToUser;
        let failed = false;
        mock.method(raffleController, "assignAvailableTicketsToUser", async (...args) => {
          if (!failed) {
            failed = true;
            throw new Error("fallo pasajero");
          }
          return assign(...args);
        });
        await queue.processDueJobs();
        await job.reload();
        assert.equal(job.status, "PENDING");
        assert.equal(job.attempts, 1);
        assert.match(job.lastError, /fallo pasajero/);
        assert.equal((await h.bonusesOf(client)).length, 59);
        await job.update({ runAt: new Date(0) });
        await queue.processDueJobs();
        await job.reload();
        assert.deepEqual([job.status, job.lastError], ["DONE", null]);
        assert.equal((await h.bonusesOf(client)).length, 60);
      });
    });
  });

  describe("revisiones", () => {
    async function openReview() {
      const id = await validated(5);
      await paidSub();
      await paidSub();
      const res = await reprocess({ purchaseId: id });
      assert.equal(res.body.purchases[0].outcome, "REVIEW");
      return { id, review: await Review.findOne() };
    }
    const close = (id, status = "RESOLVED", note = "Verificado con el titular") =>
      post(`/reviews/${id}/close`, { status, note });

    test("lista, filtra, resuelve y registra al responsable, sin conceder", async () => {
      const { id, review } = await openReview();
      const list = await get(`/reviews?status=OPEN&eventId=${event.id}&clientId=${client.id}&reason=AMBIGUOUS_SUBSCRIPTION`);
      assert.deepEqual(list.body.rows.map((r) => [r.id, r.purchaseId]), [[review.id, id]]);

      const { status, body } = await close(review.id);
      assert.equal(status, 200, JSON.stringify(body));
      assert.equal(body.status, "RESOLVED");
      assert.equal(body.lastClosure.adminId, 7);
      assert.equal(body.lastClosure.note, "Verificado con el titular");
      assert.ok(body.lastClosure.resolvedAt);
      assert.equal(body.audits[0].action, "REVIEW_RESOLVED");
      assert.equal((await h.bonusesOf(client)).length, 0);

      assert.equal((await close(review.id)).body.code, "REVIEW_ALREADY_CLOSED");
      const reopened = await post(`/reviews/${review.id}/reopen`, { note: "Falta un documento" });
      assert.equal(reopened.body.status, "OPEN");
      assert.equal((await post(`/reviews/${review.id}/reopen`, { note: "Otra vez" })).status, 409);
      assert.equal((await close(review.id, "OPEN")).status, 400);
      assert.equal((await close(review.id, "RESOLVED", "")).status, 400);
      assert.equal((await close(9999)).status, 404);
    });

    test("si la inconsistencia reaparece, la resuelta se reabre", async () => {
      const { id, review } = await openReview();
      await close(review.id);
      await reprocess({ purchaseId: id });
      const { body } = await get(`/reviews/${review.id}`);
      assert.equal(body.status, "OPEN");
      assert.equal(body.recurredAfterClosure, true);
      assert.equal(body.occurrences, 2);
      assert.deepEqual([body.audits[0].action, body.audits[0].adminId], ["REVIEW_REOPENED", null]);
      assert.equal(await Review.count(), 1);
    });

    test("la descartada sigue cerrada, pero se señala", async () => {
      const { id, review } = await openReview();
      await close(review.id, "DISMISSED");
      assert.equal((await get("/reviews?recurred=true")).body.count, 0);
      await reprocess({ purchaseId: id });
      const { body } = await get("/reviews?status=DISMISSED&recurred=true");
      assert.deepEqual(body.rows.map((r) => r.id), [review.id]);
    });
  });

  describe("avisos por correo", () => {
    const sent = () => mock.method(emailHelper, "sendSubscriptionBonusEmail", async () => true);
    const ordinary = () => mock.method(emailHelper, "sendRaffleTicketsEmail", async () => true);
    // Solo un correo verificado recibe avisos agrupados
    beforeEach(() => client.update({ isVerified: true }));
    const due = async () => {
      await Notification.update({ runAt: new Date(0) }, { where: { status: "PENDING" } });
      return notifications.processDueNotifications();
    };

    test("un correo por cliente, después del commit y sin repetirse", async () => {
      await validated(5);
      await validated(3);
      await paidSub();
      const email = sent();
      await reprocess({ clientId: client.id });
      assert.equal(await notifications.processDueNotifications(), 0); // margen para agrupar
      assert.equal(await due(), 1);
      assert.equal(email.mock.callCount(), 1);
      const [args] = email.mock.calls[0].arguments;
      assert.equal(args.email, client.email);
      assert.equal(args.eventName, event.name);
      assert.equal(args.bonusTickets, 8);
      assert.equal(args.tickets.length, 8);

      await reprocess({ clientId: client.id });
      await Promise.all([due(), due()]);
      assert.equal(email.mock.callCount(), 1);
      assert.equal(await Notification.count({ where: { status: "SENT" } }), 2);
    });

    test("no avisa a correos ajenos registrados con el mismo DNI", async () => {
      await validated(5);
      await h.buy(client, event, 1, { email: "ajeno@example.com" });
      await paidSub();
      const email = sent();
      await reprocess({ clientId: client.id });
      await due();
      assert.equal(email.mock.callCount(), 1);
      assert.equal(email.mock.calls[0].arguments[0].email, client.email);
    });

    test("la activación automática también avisa; la validación ordinaria no duplica", async () => {
      await validated(5);
      const sub = await h.createSubscription(client, plan);
      await h.activate(sub);
      await queue.processDueJobs();
      assert.equal(await Notification.count(), 1);
      ordinary();
      await validated(2); // bonus ordinario: ya va en su propio correo
      assert.equal((await h.bonusesOf(client)).length, 2);
      assert.equal(await Notification.count(), 1);
    });

    test("rollback: ni bonus ni aviso", async () => {
      const id = await validated(5);
      await paidSub();
      const email = sent();
      await assert.rejects(
        h.sequelize.transaction(async (transaction) => {
          const result = await engine.applySubscriptionBenefit({
            purchaseId: id, source: "ADMIN_REPROCESS", transaction,
          });
          assert.equal(result.applied, true);
          assert.equal(await Notification.count({ transaction }), 1);
          throw new Error("fallo posterior");
        }),
        /fallo posterior/
      );
      assert.equal(await Notification.count(), 0);
      assert.equal(await due(), 0);
      assert.equal(email.mock.callCount(), 0);
      assert.equal((await h.bonusesOf(client)).length, 0);
    });

    test("fallo de correo: conserva el bonus, reintenta y admite reenvío", async () => {
      await validated(5);
      await paidSub();
      await reprocess({ clientId: client.id });
      const failing = mock.method(emailHelper, "sendSubscriptionBonusEmail", async () => {
        throw new Error(`550 ${client.email} rechazado`);
      });
      for (let i = 0; i < 5; i += 1) await due();
      const row = await Notification.findOne();
      assert.deepEqual([row.status, row.attempts], ["FAILED", 5]);
      assert.equal(row.lastError, "550 [correo] rechazado");
      assert.equal((await h.bonusesOf(client)).length, 1);
      assert.equal(await h.numbersOf(client), 10);

      failing.mock.restore();
      const email = sent();
      const retry = () => post(`/notifications/${row.id}/retry`, { reason: "Correo corregido" });
      assert.equal((await retry()).status, 200);
      await due();
      assert.equal(email.mock.callCount(), 1);
      assert.equal((await retry()).body.code, "NOTIFICATION_NOT_RETRYABLE");
      assert.equal((await get("/notifications?status=SENT")).body.count, 1);
    });

    test("proceso caído durante el envío: no se reenvía solo", async () => {
      await validated(5);
      await paidSub();
      await reprocess({ clientId: client.id });
      const email = sent();
      await Notification.update({ status: "SENDING", leaseUntil: h.inDays(-1) }, { where: {} });
      await due();
      assert.equal((await Notification.findOne()).status, "UNCERTAIN");
      assert.equal(email.mock.callCount(), 0);
    });
  });

  describe("compensaciones", () => {
    const put = (sub, body) => h.call("PUT", `/api/subscriptions/${sub.id}`, body);

    test("se conserva, exige decisión y la registra", async () => {
      const quarter = await h.createPlan("quarter");
      const sub = await paidSub(client, { duplicationLimit: 4, duplicationUsed: 2 });
      const denied = await put(sub, { planId: quarter.id });
      assert.equal(denied.status, 409);
      const { message, ...conflict } = denied.body;
      assert.deepEqual(conflict, {
        code: "DUPLICATION_COMPENSATION_DECISION_REQUIRED",
        currentLimit: 4, previousPlanLimit: 1, newPlanLimit: 3,
        currentCompensation: 3, duplicationUsed: 2, minLimit: 3, maxLimit: 12,
      });
      assert.equal((await sub.reload()).duplicationLimit, 4);
      assert.equal(await Audit.count({ where: { targetType: "SUBSCRIPTION" } }), 0);

      assert.equal((await put(sub, { planId: quarter.id, confirmedDuplicationLimit: 6 })).status, 200);
      assert.equal((await sub.reload()).duplicationLimit, 6);
      const audit = await Audit.findOne({ where: { action: "DUPLICATION_LIMIT_CONFIRMED" } });
      assert.deepEqual([audit.adminId, audit.targetId], [7, sub.id]);
      assert.deepEqual([audit.details.previousLimit, audit.details.confirmedLimit], [4, 6]);
    });

    test("nunca un límite inferior al consumo", async () => {
      const year = await h.createPlan("year");
      const used = [1, 2, 3, 4, 5].map((eventId) => ({ eventId, status: "APPLIED" }));
      const sub = await h.createSubscription(client, year, {
        status: "active", paymentValidated: true,
        duplicationLimit: 12, duplicationUsed: 5, duplicationLog: used,
      });
      const denied = await put(sub, { planId: plan.id });
      assert.deepEqual([denied.status, denied.body.minLimit], [409, 5]);
      assert.equal((await put(sub, { planId: plan.id, confirmedDuplicationLimit: 4 })).status, 409);
      assert.equal((await put(sub, { planId: plan.id, confirmedDuplicationLimit: 13 })).status, 409);
      assert.equal((await sub.reload()).duplicationLimit, 12);
      assert.equal((await put(sub, { planId: plan.id, confirmedDuplicationLimit: 5 })).status, 200);
      assert.deepEqual([(await sub.reload()).duplicationLimit, sub.duplicationUsed], [5, 5]);
    });
  });

  describe("protección de compras con bonus", () => {
    test("no se elimina ni cambia lo que define el bonus; lo demás sí", async () => {
      await paidSub();
      const id = await validated(5);
      const [bonus] = await h.bonusesOf(client);
      const other = await h.createEvent();

      for (const change of [{ ticketsBought: 9 }, { dni: "87654321" }, { eventId: other.id }]) {
        for (const target of [id, bonus.id]) {
          const res = await h.call("PUT", `/api/users/${target}`, change);
          assert.deepEqual([res.status, res.body.code], [409, "PURCHASE_HAS_BONUS"]);
        }
      }
      const purchase = await h.call("DELETE", `/api/users/${id}`);
      assert.deepEqual([purchase.status, purchase.body.code], [409, "PURCHASE_HAS_BONUS"]);
      const direct = await h.call("DELETE", `/api/users/${bonus.id}`);
      assert.deepEqual([direct.status, direct.body.code], [409, "SUBSCRIPTION_BONUS_PROTECTED"]);
      assert.equal(await h.numbersOf(client), 10);
      assert.equal((await h.bonusesOf(client)).length, 1);

      // El panel reenvía todos los campos al corregir uno
      const edit = await h.call("PUT", `/api/users/${id}`, {
        firstName: "Eva", ticketsBought: "5", dni: client.dni, eventId: event.id, status: true,
      });
      assert.equal(edit.status, 200, JSON.stringify(edit.body));
    });

    test("sin bonus se elimina como siempre y libera sus números", async () => {
      const id = await validated(5);
      const res = await h.call("DELETE", `/api/users/${id}`);
      assert.deepEqual([res.status, res.body.releasedRaffleNumbers], [200, 5]);
      assert.equal(await User.count(), 0);
    });
  });

  describe("auditoría y acceso", () => {
    test("registra la selección, el cambio y la desactivación, una vez cada uno", async () => {
      const other = await h.createEvent();
      await h.select(event); // repetida: no es un cambio
      await h.select(other);
      await h.call("DELETE", "/api/subscriptions/retroactive-event");
      const { body } = await get("/audits?targetType=EVENT");
      assert.deepEqual(body.rows.map((a) => [a.action, a.adminId, a.details.previousEventId, a.details.newEventId]), [
        ["EVENT_CLEARED", 7, other.id, null],
        ["EVENT_CHANGED", 7, event.id, other.id],
        ["EVENT_SELECTED", 7, null, event.id],
      ]);
      assert.equal((await Setting.findByPk(1)).eventId, null);
    });

    test("anónimo, token inválido y cliente quedan fuera de todos los endpoints", async () => {
      const id = await validated(5);
      await paidSub();
      const body = { eventId: event.id, purchaseId: id, reason: REASON };
      const endpoints = [
        ["GET", "/dashboard"], ["GET", "/purchases"], ["POST", "/reprocess/preview"], ["POST", "/reprocess"],
        ["GET", "/tasks"], ["GET", "/tasks/1"], ["POST", "/tasks/1/retry"],
        ["GET", "/reviews"], ["GET", "/reviews/1"], ["POST", "/reviews/1/close"], ["POST", "/reviews/1/reopen"],
        ["GET", "/notifications"], ["POST", "/notifications/1/retry"], ["GET", "/audits"],
      ];
      const routes = h.load("routes/subscriptionBenefits.routes").stack.filter((layer) => layer.route);
      assert.equal(routes.length, endpoints.length, "endpoint sin cubrir");

      for (const [method, path] of endpoints) {
        const payload = method === "POST" ? body : undefined;
        for (const [bearer, status] of [["", 401], ["no.es.jwt", 401], [h.clientToken, 403]]) {
          const res = await h.call(method, URL + path, payload, bearer);
          assert.equal(res.status, status, `${method} ${path}`);
        }
      }
      assert.equal((await h.bonusesOf(client)).length, 0);
      assert.equal(await Audit.count({ where: { action: "REPROCESS" } }), 0);
    });
  });
});
