// MP06-A: destinatarios, integridad, solapamientos y diagnóstico en PostgreSQL
// REAL (ver helpers/pg.js).
const h = require("./helpers/pg");
const { test, describe, before, after, beforeEach, afterEach, mock } = require("node:test");
const assert = require("node:assert/strict");

const {
  Client, User, Plan, Event, Subscription, RaffleNumber, Review, Notification,
  Job, EntryPass, EmailVerification, Modality,
} = h.models;
const notifications = h.load("services/benefitNotification.service");
const emailQueue = h.load("services/emailQueue.service");
const emailHelper = h.load("utils/emailHelper");
const { planDeliveries } = h.load("services/ticketRecipients.service");
const { diagnose, getTargetError } = h.load("scripts/checkSubscriptionBenefitReadiness");

const STRANGER = "ajeno@example.com";

test("reparto: cada dirección recibe solo lo suyo", () => {
  const rows = [
    { number: "A", email: "Titular@x.com" },
    { number: "B", email: STRANGER },
    { number: "C", email: STRANGER, isBonus: true },
  ];
  assert.deepEqual(planDeliveries(rows, { email: "titular@x.com", ownsDni: true }), {
    deliveries: [
      { email: "titular@x.com", tickets: ["A", "B", "C"] },
      { email: STRANGER, tickets: ["B"] },
    ],
    withheld: [],
  });
  // DNI sin aprobar: sus compras y sus bonus, no las compras con otro correo
  assert.deepEqual(
    planDeliveries([...rows, { number: "D" }], { email: "titular@x.com", ownsDni: false }),
    {
      deliveries: [
        { email: "titular@x.com", tickets: ["A", "C"] },
        { email: STRANGER, tickets: ["B"] },
      ],
      withheld: ["D"],
    }
  );
  assert.deepEqual(planDeliveries(rows, { email: null, ownsDni: false }), {
    deliveries: [
      { email: "titular@x.com", tickets: ["A"] },
      { email: STRANGER, tickets: ["B"] },
    ],
    withheld: ["C"],
  });
});

test("el diagnóstico no se conecta sin confirmar la base", () => {
  const env = { DB_NAME: "jl", DB_HOST: "db.example.com" };
  assert.match(getTargetError([], env), /--database/);
  assert.match(getTargetError(["--database=otra"], env), /no coincide/);
  assert.match(getTargetError(["--database=jl"], env), /--allow-remote/);
  assert.equal(getTargetError(["--database=jl", "--allow-remote"], env), null);
  assert.equal(getTargetError(["--database=jl"], { ...env, DB_HOST: "localhost" }), null);
});

describe("cierre del backend de beneficios", { skip: !h.enabled && "requiere TEST_PG_PORT" }, () => {
  let plan;
  let client;
  let event;

  before(() => h.start());
  after(() => h.stop());
  beforeEach(async () => {
    await h.reset();
    for (const method of ["log", "warn", "error"]) mock.method(console, method, () => {});
    process.env.SUBSCRIPTION_RETROACTIVE_ENABLED = "true";
    plan = await h.createPlan();
    client = await h.createClient({ isVerified: true });
    await h.approveDni(client);
    event = await h.createEvent();
  });
  afterEach(() => mock.restoreAll());

  const paidSub = (overrides = {}) =>
    h.createSubscription(client, plan, { status: "active", paymentValidated: true, ...overrides });
  const rejected = (res, code, status = 409) =>
    assert.deepEqual([res.status, res.body.code], [status, code], JSON.stringify(res.body));
  const accepted = (res) => assert.equal(res.status, 200, JSON.stringify(res.body));

  async function validated(tickets, extra) {
    const id = await h.buy(client, event, tickets, extra);
    accepted(await h.validate(id));
    return id;
  }

  describe("destinatarios", () => {
    test("validación: titular verificado recibe todo; el correo de la compra, solo la suya", async () => {
      await h.buy(client, event, 1, { email: "pendiente@example.com" });
      await paidSub();
      await validated(3, { email: STRANGER });
      const sent = Object.fromEntries(h.raffleEmails.map((m) => [m.emails.join(), m.tickets.length]));
      assert.deepEqual(sent, { [client.email]: 6, [STRANGER]: 3 });
    });

    test("titular sin verificar: el bonus no viaja y queda en revisión", async () => {
      await client.update({ isVerified: false });
      await paidSub();
      const id = await validated(3);
      assert.equal(h.raffleEmails.length, 1);
      assert.equal(h.raffleEmails[0].tickets.length, 3);

      const email = mock.method(emailHelper, "sendSubscriptionBonusEmail", async () => true);
      const due = async () => {
        await Notification.update({ runAt: new Date(0) }, { where: { status: "PENDING" } });
        await notifications.processDueNotifications();
        return Notification.findOne();
      };
      const row = await due();
      assert.equal(email.mock.callCount(), 0);
      assert.deepEqual([row.status, row.lastError], ["FAILED", "NOTIFICATION_RECIPIENT_UNVERIFIED"]);
      const review = await Review.findOne();
      assert.deepEqual(
        [review.purchaseId, review.reason, review.status],
        [id, "NOTIFICATION_RECIPIENT_UNVERIFIED", "OPEN"]
      );
      assert.equal((await h.bonusesOf(client)).length, 1);

      // Verificado el correo, el reenvío manual funciona
      await client.update({ isVerified: true });
      accepted(await h.call("POST", `/api/subscriptions/benefits/notifications/${row.id}/retry`, {
        reason: "Correo verificado",
      }));
      assert.equal((await due()).status, "SENT");
      assert.equal(email.mock.calls[0].arguments[0].email, client.email);
    });

    test("campaña: exige administrador y no mezcla destinatarios", async () => {
      await paidSub();
      await validated(2, { email: STRANGER });
      const start = mock.method(emailQueue, "start", async () => {});
      for (const [bearer, status] of [["", 401], [h.clientToken, 403]]) {
        for (const [method, path] of [
          ["POST", "start"], ["GET", "progress"], ["POST", "pause"], ["POST", "resume"], ["POST", "cancel"],
        ]) {
          const res = await h.call(method, `/api/campaign/${path}`, method === "POST" ? {} : undefined, bearer);
          assert.equal(res.status, status, path);
        }
      }
      assert.equal(start.mock.callCount(), 0);
      accepted(await h.call("POST", "/api/campaign/start", { eventId: event.id }));
      await client.update({ isVerified: false });
      const res = await h.call("POST", "/api/campaign/start", { eventId: event.id });
      assert.equal(res.body.withheldTickets, 2);
      const [first, second] = start.mock.calls.map((c) =>
        Object.fromEntries(c.arguments[1].map((u) => [u.emails.join(), u.tickets.length])));
      assert.deepEqual(first, { [client.email]: 4, [STRANGER]: 2 });
      assert.deepEqual(second, { [STRANGER]: 2 });
    });

    test("verificación de correo: reenvío utilizable y enlace vencido rechazado", async () => {
      await client.update({ isVerified: false });
      accepted(await h.call("POST", "/api/clients/resend-verification", { email: client.email }));
      const record = await EmailVerification.findOne();
      await record.update({ expiresAt: h.inDays(-1) });
      const verify = () => h.call("GET", `/api/clients/verify-email?token=${record.token}`);
      assert.equal((await verify()).status, 400);
      assert.equal((await client.reload()).isVerified, false);
      await record.update({ expiresAt: h.inDays(1) });
      accepted(await verify());
      assert.equal((await client.reload()).isVerified, true);
    });
  });

  describe("compras, identidad y configuración", () => {
    test("una compra con números no cambia de titular, evento ni cantidad", async () => {
      const id = await validated(3);
      const other = await h.createEvent();
      for (const change of [{ dni: "87654321" }, { eventId: other.id }, { ticketsBought: 4 }]) {
        rejected(await h.call("PUT", `/api/users/${id}`, change), "PURCHASE_HAS_ASSIGNED_NUMBERS");
      }
      accepted(await h.call("PUT", `/api/users/${id}`, { firstName: "Eva", dni: client.dni }));
      assert.equal(await h.numbersOf(client), 3);
    });

    test("sin validar se corrige; validada sin números protege al cliente registrado", async () => {
      const pending = await h.buy(client, event, 3);
      accepted(await h.call("PUT", `/api/users/${pending}`, { dni: "87654321" }));

      const legacy = await h.createEvent({ raffleMode: "LEGACY" });
      const id = await h.buy(client, legacy, 2);
      accepted(await h.validate(id));
      rejected(await h.call("PUT", `/api/users/${id}`, { dni: "87654321" }), "PURCHASE_IDENTITY_LOCKED");

      // Números LEGACY ya generados: ni editar ni eliminar
      await legacy.update({ ticketsGenerated: true });
      rejected(await h.call("PUT", `/api/users/${id}`, { ticketsBought: 5 }), "PURCHASE_HAS_ASSIGNED_NUMBERS");
      rejected(await h.call("DELETE", `/api/users/${id}`), "PURCHASE_HAS_ASSIGNED_NUMBERS");
    });

    test("cliente: DNI bloqueado, perfil propio e historial conservado", async () => {
      const url = `/api/clients/profile/${client.id}`;
      rejected(await h.call("PUT", url, { dni: "87654321" }), "CLIENT_DNI_LOCKED");
      accepted(await h.call("PUT", url, { dni: client.dni, firstName: "Eva" }));
      assert.equal((await h.call("GET", url)).body.client.password, undefined);

      const stranger = await h.createClient(); // el token de cliente es del id 1
      assert.equal((await h.call("GET", `/api/clients/profile/${stranger.id}`, undefined, h.clientToken)).status, 403);
      accepted(await h.call("GET", url, undefined, h.clientToken));

      const sub = await paidSub();
      rejected(await h.call("DELETE", `/api/clients/${client.id}`), "CLIENT_HAS_HISTORY");
      assert.equal((await sub.reload()).clientId, client.id);
      accepted(await h.call("DELETE", `/api/clients/${stranger.id}`));
      assert.equal(await Client.count(), 1);
    });

    test("plan con suscripciones: no se elimina ni cambia de intervalo", async () => {
      const sub = await paidSub();
      const url = `/api/plans/${plan.id}`;
      rejected(await h.call("DELETE", url), "PLAN_HAS_SUBSCRIPTIONS");
      rejected(await h.call("PUT", url, { interval: "year" }), "PLAN_TERMS_LOCKED");
      accepted(await h.call("PUT", url, { name: "Mensual", interval: "month" }));
      assert.equal((await sub.reload()).planId, plan.id);

      const unused = await h.createPlan("year");
      accepted(await h.call("PUT", `/api/plans/${unused.id}`, { interval: "quarter" }));
      accepted(await h.call("DELETE", `/api/plans/${unused.id}`));
      assert.equal(await Plan.count(), 1);
    });

    test("evento: un panel desactualizado no desincroniza el pool", async () => {
      await validated(3);
      const { raffleCurrentCapacity } = await event.reload();
      const url = `/api/events/${event.id}`;
      accepted(await h.call("PUT", url, { name: "Nuevo", raffleCurrentCapacity: 0, ticketsGenerated: true }));
      await event.reload();
      assert.deepEqual(
        [event.name, event.raffleCurrentCapacity, event.ticketsGenerated],
        ["Nuevo", raffleCurrentCapacity, false]
      );
      rejected(await h.call("PUT", url, { name: "X", raffleMode: "LEGACY" }), "RAFFLE_MODE_LOCKED");
      assert.equal((await event.reload()).name, "Nuevo");
      await validated(1);

      const empty = await h.createEvent();
      accepted(await h.call("PUT", `/api/events/${empty.id}`, { raffleMode: "LEGACY" }));
    });
  });

  test("pases QR: nunca desde un bonus; la compra original, como siempre", async () => {
    await event.update({ qrEnabled: true });
    await paidSub();
    const id = await validated(2);
    const [bonus] = await h.bonusesOf(client);
    const generate = (body) =>
      h.call("POST", "/api/entry-passes/generate", { eventId: event.id, quantity: 2, ...body });

    rejected(await generate({ purchaseId: bonus.id }), "BONUS_NOT_VALID_FOR_ENTRY_PASS");
    rejected(await generate({ purchaseId: bonus.id, dni: client.dni }), "BONUS_NOT_VALID_FOR_ENTRY_PASS");
    assert.equal(await EntryPass.count(), 0);

    assert.ok((await generate({ purchaseId: id })).status < 300);
    assert.equal(await EntryPass.count({ where: { purchaseId: id } }), 2);
    assert.equal(await h.numbersOf(client), 4);
  });

  describe("suscripciones simultáneas", () => {
    const put = (sub, body) => h.call("PUT", `/api/subscriptions/${sub.id}`, body);

    test("validar un pago no vence otra activa en silencio", async () => {
      const current = await paidSub();
      const next = await h.createSubscription(client, plan);
      rejected(await h.activate(next), "SUBSCRIPTION_DATE_OVERLAP");
      assert.equal((await current.reload()).status, "active");
      assert.equal((await next.reload()).status, "pending_validation");
      assert.equal(await Job.count(), 0);
    });

    test("la edición no crea cruces ni cancela renovaciones; las consecutivas valen", async () => {
      const current = await paidSub();
      const renewal = await paidSub({ startAt: current.endAt, endAt: h.inDays(59) });
      const pending = await h.createSubscription(client, plan);
      rejected(await put(pending, { status: "active" }), "SUBSCRIPTION_OVERLAP_DETECTED");

      // Una cancelada en gracia sigue concediendo beneficios
      await current.update({ status: "canceled_grace" });
      rejected(await put(pending, { status: "active" }), "SUBSCRIPTION_OVERLAP_DETECTED");
      accepted(await put(current, { status: "active" }));
      assert.equal((await renewal.reload()).status, "active");
    });

    test("un cruce anterior no impide editar otros datos", async () => {
      const first = await paidSub();
      const second = await paidSub();
      accepted(await put(first, { receiptImageUrl: "https://example.com/r.png" }));
      assert.equal((await second.reload()).status, "active");
    });

    test("activaciones simultáneas: solo una", async () => {
      const subs = [
        await h.createSubscription(client, plan),
        await h.createSubscription(client, plan),
      ];
      const results = await Promise.all([put(subs[0], { status: "active" }), h.activate(subs[1])]);
      assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
      assert.equal(await Subscription.count({ where: { status: "active" } }), 1);
    });

    test("renovación futura válida: se activa y conserva la vigente", async () => {
      const current = await paidSub();
      const renewal = await h.createSubscription(client, plan, {
        startAt: current.endAt, endAt: h.inDays(59),
      });
      accepted(await h.activate(renewal));
      assert.equal(await Subscription.count({ where: { status: "active" } }), 2);
    });
  });

  describe("diagnóstico", () => {
    const statusOf = (report) => Object.fromEntries(report.checks.map((c) => [c.name, c.status]));

    async function dump() {
      const [tables] = await h.sequelize.query(
        "SELECT table_name AS t FROM information_schema.tables WHERE table_schema = 'public' ORDER BY 1");
      const state = {};
      for (const { t } of tables) {
        const [rows] = await h.sequelize.query(`SELECT to_jsonb(x)::text AS r FROM "${t}" x ORDER BY 1`);
        state[t] = rows;
      }
      return JSON.stringify(state);
    }

    test("instalación preparada, evento sin configurar y luego listo", async () => {
      let report = await diagnose();
      assert.deepEqual([report.installation, report.event], ["PREPARED", "NOT_CONFIGURED"]);
      assert.equal(report.checks.length, 12);
      assert.ok(report.checks.every((c) => c.status !== "FAIL"), JSON.stringify(report.checks));

      accepted(await h.select(event));
      await validated(2);
      report = await diagnose();
      assert.equal(report.event, "READY", JSON.stringify(report.checks));
      assert.ok(report.checks.every((c) => c.status === "PASS"));
    });

    test("detecta los problemas, sin escribir ni mostrar datos personales", async () => {
      accepted(await h.select(event));
      const id = await validated(2);
      const first = await paidSub({ duplicationUsed: 1 });
      await paidSub();
      await Job.create({
        subscriptionId: first.id, source: "TEST", status: "FAILED", runAt: new Date(), effectiveAt: new Date(),
      });
      await Review.create({ purchaseId: id, reason: "AMBIGUOUS_SUBSCRIPTION", source: "TEST", eventId: event.id });
      await Notification.create({
        bonusUserId: 1, purchaseId: id, eventId: event.id, clientId: client.id, status: "UNCERTAIN", runAt: new Date(),
      });
      await Modality.create({ eventId: event.id, qrOnly: true });
      await event.update({ raffleCurrentCapacity: 1 });

      const previous = await dump();
      const report = await diagnose();
      assert.equal(await dump(), previous);

      const status = statusOf(report);
      for (const name of ["Contadores", "Solapamientos", "Tareas", "Revisiones", "Avisos"]) {
        assert.equal(status[name], "WARNING", name);
      }
      for (const name of ["Modalidad QR", "Evento seleccionado", "Disponibilidad de números"]) {
        assert.equal(status[name], "FAIL", name);
      }
      const text = JSON.stringify(report);
      for (const secret of [client.dni, client.email, client.lastName]) assert.ok(!text.includes(secret));
    });

    test("capacidad desincronizada", async () => {
      accepted(await h.select(event));
      await validated(2);
      await event.update({ raffleCurrentCapacity: 1 });
      assert.equal(statusOf(await diagnose())["Disponibilidad de números"], "FAIL");
    });

    // Último: altera el esquema de esta base temporal
    test("índice o tabla ausentes: instalación no preparada", async () => {
      await h.sequelize.query('DROP INDEX "ux_users_subscriptionBonusOfUserId"');
      await h.sequelize.query('DROP INDEX "ix_benefit_jobs_status_runAt"');
      let report = await diagnose();
      assert.equal(report.installation, "NOT_READY");
      assert.equal(statusOf(report)["Un bonus por compra"], "FAIL");
      assert.equal(statusOf(report)["Índices de la cola"], "WARNING");

      await h.sequelize.query('DROP TABLE "SubscriptionBenefitNotifications"');
      report = await diagnose();
      assert.equal(statusOf(report).Tablas, "FAIL");
      assert.equal(statusOf(report)["Índices de la cola"], "FAIL");
      assert.equal(report.checks.length, 12);
    });
  });
});
