// Entorno con PostgreSQL REAL y aislado. Solo se activa con TEST_PG_PORT, se
// conecta siempre a 127.0.0.1 y trabaja en una base nueva que borra al final.
// Nunca usa las credenciales de .env.
const crypto = require("node:crypto");
const path = require("node:path");
const { Sequelize } = require("sequelize");

const enabled = Boolean(process.env.TEST_PG_PORT);
const database = `jl_test_${crypto.randomBytes(6).toString("hex")}`;
const connection = {
  host: "127.0.0.1",
  port: Number(process.env.TEST_PG_PORT || 1),
  dialect: "postgres",
  logging: false,
};
const user = process.env.TEST_PG_USER || "jl_test";
const password = process.env.TEST_PG_PASSWORD || "";

// Antes de cargar modelos; dotenv no sobrescribe variables definidas
Object.assign(process.env, {
  DB_NAME: database,
  DB_USER: user,
  DB_PASSWORD: password,
  DB_HOST: connection.host,
  DB_PORT: String(connection.port),
  JWT_SECRET: crypto.randomBytes(32).toString("hex"),
  SUBSCRIPTION_RETROACTIVE_ENABLED: "true",
});

const root = path.join(__dirname, "..", "..");
const load = (file) => require(path.join(root, file));

function stubModule(file, exports) {
  const resolved = require.resolve(path.join(root, file));
  require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports };
}
// Correos de números de compra "enviados" (nada sale del proceso)
const raffleEmails = [];
// Avisos al vendedor de una moto: [aprobada o rechazada, datos]
const vehicleEmails = [];
stubModule("utils/emailHelper", {
  sendSubscriptionEmail: async () => true,
  sendSubscriptionActivatedEmail: async () => true,
  sendCancellationEmail: async () => true,
  sendRaffleTicketsEmail: async (data) => {
    raffleEmails.push(data);
    return true;
  },
  sendVehicleApprovedEmail: async (data) => vehicleEmails.push(["APPROVED", data]),
  sendVehicleRejectedEmail: async (data) => vehicleEmails.push(["REJECTED", data]),
  sendEntryQrEmail: async () => true,
  sendSubscriptionBonusEmail: async () => true,
  sendVerificationEmail: async () => true,
  sendTemporaryPasswordEmail: async () => true,
});
stubModule("services/autoEnroll.service", {
  autoEnrollSubscribersForEvent: async () => {},
  autoEnrollSubscriberIntoEligibleEvents: async () => {},
});

// El administrador de prueba no tiene fila en Admins
stubModule("services/adminStatus.service", { isAdminActive: async () => true });

const express = require("express");
const jwt = require("jsonwebtoken");
const sequelize = load("db/connection");
const models = {
  Plan: load("models/plan"),
  Client: load("models/client"),
  Subscription: load("models/subscription"),
  Event: load("models/event"),
  User: load("models/user"),
  RaffleNumber: load("models/RaffleNumber"),
  Setting: load("models/retroactiveBenefitSetting"),
  Job: load("models/subscriptionBenefitJob"),
  Review: load("models/subscriptionBenefitReview"),
  Modality: load("models/eventModality"),
  Audit: load("models/subscriptionBenefitAudit"),
  TaskState: load("models/subscriptionBenefitTaskState"),
  Resolution: load("models/subscriptionBenefitReviewResolution"),
  Notification: load("models/subscriptionBenefitNotification"),
  EntryPass: load("models/entryPass"),
  EmailVerification: load("models/emailVerification"),
  ClientIdentity: load("models/clientIdentity"),
  Vehicle: load("models/vehicle"),
  VehicleSubmission: load("models/vehicleSubmission"),
  VehicleSellerDeclaration: load("models/vehicleSellerDeclaration"),
  DniVerification: load("models/clientDniVerification"),
};

// Como en app.js
for (const model of Object.values(sequelize.models)) {
  if (typeof model.associate === "function" && !model.associations.event) {
    model.associate(sequelize.models);
  }
}

const app = express();
app.use(express.json());
app.use("/api/subscriptions", load("routes/subscription.routes"));
app.use("/api/users", load("routes/user.routes"));
app.use("/api/events", load("routes/event.routes"));
app.use("/api/clients", load("routes/client.routes"));
app.use("/api/plans", load("routes/plan.routes"));
app.use("/api/entry-passes", load("routes/entrypass.routes"));
app.use("/api/campaign", load("routes/campaign.routes"));
app.use("/api/vehicles", load("routes/vehicle.routes"));
app.use("/api/vehicle-submissions", load("routes/vehicleSubmission.routes"));
app.use("/api/raffle-numbers", load("routes/raffle.routes"));
app.use(load("middleware/errorHandler"));

const token = jwt.sign({ id: 7, role: "admin" }, process.env.JWT_SECRET);
const clientToken = jwt.sign({ id: 1, role: "client" }, process.env.JWT_SECRET);

let server;
let base;

async function admin(sql) {
  const root = new Sequelize("postgres", user, password, connection);
  try {
    await root.query(sql);
  } finally {
    await root.close();
  }
}

async function start({ sync = true } = {}) {
  await admin(`CREATE DATABASE "${database}"`);
  if (sync) await sequelize.sync();
  server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
}

async function stop() {
  await new Promise((resolve) => server.close(resolve));
  await sequelize.close();
  await admin(`DROP DATABASE "${database}" WITH (FORCE)`);
}

// Cada prueba es otro visitante: los límites por IP no se acumulan
let visitor = 0;
async function reset() {
  visitor += 1;
  raffleEmails.length = 0;
  vehicleEmails.length = 0;
  await sequelize.truncate({ cascade: true, restartIdentity: true });
}

async function call(method, url, body, bearer = token) {
  const response = await fetch(base + url, {
    method,
    headers: {
      "Content-Type": "application/json",
      "X-Real-IP": `10.0.${visitor >> 8}.${visitor & 255}`,
      Authorization: `Bearer ${bearer}`,
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: response.status, body: await response.json() };
}

const DAY = 24 * 60 * 60 * 1000;
const inDays = (days) => new Date(Date.now() + days * DAY);
const dateOnly = (days) => inDays(days).toISOString().slice(0, 10);

// ---------- datos ----------

const createPlan = (interval = "month") =>
  models.Plan.create({ code: interval.toUpperCase(), name: interval, interval });

let sequence = 0;
function createClient(overrides = {}) {
  sequence += 1;
  return models.Client.create({
    firstName: "Ana",
    lastName: "Prueba",
    dni: String(10000000 + sequence),
    email: `c${sequence}@example.com`,
    password: "x",
    ...overrides,
  });
}

const approveDni = (client) =>
  models.DniVerification.create({
    clientId: client.id,
    dni: client.dni,
    source: "ADMIN",
  });

const createEvent = (overrides = {}) =>
  models.Event.create({
    name: "Evento",
    startDate: dateOnly(-5),
    endDate: dateOnly(20),
    price: 10,
    ticketCount: 5000,
    ticketsPerSlot: 1,
    status: true,
    raffleMode: "INCREMENTAL_POOL",
    raffleStatus: "ACTIVE",
    raffleManualExpansion: false,
    ...overrides,
  });

const createSubscription = (client, plan, overrides = {}) =>
  models.Subscription.create({
    clientId: client.id,
    planId: plan.id,
    status: "pending_validation",
    paymentValidated: false,
    startAt: inDays(-1),
    endAt: inDays(29),
    duplicationLimit: 1,
    ...overrides,
  });

// Compra por la ruta pública real: genera su propio snapshot
async function buy(client, event, tickets, extra = {}) {
  const res = await call("POST", "/api/users", {
    eventId: event.id,
    dni: client.dni,
    firstName: "Ana",
    lastName: "Prueba",
    phone: "999999999",
    email: client.email,
    amountPaid: tickets * 10,
    ...extra,
  });
  if (res.status !== 201) throw new Error(JSON.stringify(res.body));
  return res.body.id;
}

const validate = (id, extra = {}) =>
  call("PUT", `/api/users/${id}`, { status: true, ...extra });
const activate = (subscription) =>
  call("POST", `/api/subscriptions/${subscription.id}/validate-payment`);
const select = (event) =>
  call("PUT", "/api/subscriptions/retroactive-event", { eventId: event.id });

const bonusesOf = (client) =>
  models.User.findAll({
    where: { dni: client.dni, isSubscriptionBonus: true },
    order: [["id", "ASC"]],
  });
const numbersOf = (client) =>
  models.RaffleNumber.count({ where: { dni: client.dni, status: "ASSIGNED" } });

module.exports = {
  enabled, sequelize, models, raffleEmails, vehicleEmails, load, start, stop, reset, call, token, clientToken,
  inDays, dateOnly, createPlan, createClient, approveDni, createEvent, createSubscription,
  buy, validate, activate, select, bonusesOf, numbersOf,
};
