// Entorno de prueba aislado: sin base de datos, sin correo y sin auto-inscripción.
// Se fija antes de cargar la app; dotenv no sobrescribe variables ya definidas.
Object.assign(process.env, {
  DB_NAME: "test_isolated",
  DB_USER: "test_isolated",
  DB_PASSWORD: "test_isolated",
  DB_HOST: "127.0.0.1",
  DB_PORT: "1",
  // Secreto exclusivo de pruebas, nuevo en cada ejecución
  JWT_SECRET: require("node:crypto").randomBytes(32).toString("hex"),
});

const path = require("path");
const express = require("express");
const jwt = require("jsonwebtoken");

const root = path.join(__dirname, "..", "..");
const load = (file) => require(path.join(root, file));

function stubModule(file, exports) {
  const resolved = require.resolve(path.join(root, file));
  require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports };
}

stubModule("utils/emailHelper", {
  sendSubscriptionEmail: async () => true,
  sendCancellationEmail: async () => true,
  sendRaffleTicketsEmail: async () => true,
  sendEntryQrEmail: async () => true,
  sendSubscriptionBonusEmail: async () => true,
  sendVerificationEmail: async () => true,
  sendTemporaryPasswordEmail: async () => true,
});
stubModule("services/autoEnroll.service", {
  autoEnrollSubscribersForEvent: async () => {},
  autoEnrollSubscriberIntoEligibleEvents: async () => {},
});

// Las cuentas de prueba están activas salvo que una prueba lo cambie
stubModule("services/clientStatus.service", { isClientActive: async () => true });
stubModule("services/adminStatus.service", { isAdminActive: async () => true });

// Cualquier consulta no simulada hace fallar la prueba
const sequelize = load("db/connection");
const refuse = async () => {
  throw new Error("Las pruebas no pueden usar la base de datos");
};
sequelize.query = refuse;
sequelize.connectionManager.getConnection = refuse;

const models = {
  Subscription: load("models/subscription"),
  Plan: load("models/plan"),
  Client: load("models/client"),
  User: load("models/user"),
  Event: load("models/event"),
  RaffleNumber: load("models/RaffleNumber"),
  HomeContent: load("models/homeContent"),
  EntryPass: load("models/entryPass"),
  Admin: load("models/admin"),
  EmailVerification: load("models/emailVerification"),
  ClientIdentity: load("models/clientIdentity"),
  DniVerification: load("models/clientDniVerification"),
};

const raffleController = load("controllers/raffleNumber.controller");

const app = express();
app.use(express.json());
app.use("/api/subscriptions", load("routes/subscription.routes"));
app.use("/api/users", load("routes/user.routes"));
app.use("/api/clients", load("routes/client.routes"));
app.use("/api/auth", load("routes/auth.routes"));
app.use("/api/raffle-numbers", load("routes/raffle.routes"));
app.use("/api/entry-passes", load("routes/entrypass.routes"));
app.use("/api/events", load("routes/event.routes"));
app.use("/api/home-content", load("routes/homeContent.routes"));

app.use(load("middleware/errorHandler"));

const token = (payload) => jwt.sign(payload, process.env.JWT_SECRET);

const tokens = {
  admin: token({ id: 1, role: "admin" }),
  owner: token({ id: 10, role: "client" }),
  stranger: token({ id: 99, role: "client" }),
};

async function start() {
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;

  return {
    base,
    close: () => new Promise((resolve) => server.close(resolve)),
    async call(method, url, who, body) {
      const headers = { "Content-Type": "application/json" };
      if (who) headers.Authorization = `Bearer ${tokens[who]}`;

      const response = await fetch(base + url, {
        method,
        headers,
        body: body ? JSON.stringify(body) : undefined,
      });

      return { status: response.status, body: await response.json() };
    },
  };
}

const DAY = 24 * 60 * 60 * 1000;
const inDays = (days) => new Date(Date.now() + days * DAY);

function fakeTransaction() {
  const transaction = {
    LOCK: { UPDATE: "UPDATE" },
    finished: undefined,
    commit: async () => {
      transaction.finished = "commit";
    },
    rollback: async () => {
      transaction.finished = "rollback";
    },
  };
  return transaction;
}

// Fila en memoria con la interfaz mínima de una instancia Sequelize
function record(data) {
  const row = {
    ...data,
    saves: [],
    async save(options) {
      row.saves.push(options || {});
      return row;
    },
    async reload() {
      return row;
    },
    async update(values) {
      Object.assign(row, values);
      return row;
    },
    toJSON() {
      const { saves, save, reload, update, toJSON, ...plain } = row;
      return plain;
    },
  };
  return row;
}

const plan = { id: 1, interval: "month", intervalCount: 1, isActive: true, name: "Mensual" };

function subscription(overrides = {}) {
  return record({
    id: 5,
    clientId: 10,
    planId: 1,
    status: "active",
    paymentValidated: true,
    startAt: inDays(-5),
    endAt: inDays(25),
    autoRenew: false,
    canceledAt: null,
    notes: null,
    receiptImageUrl: null,
    duplicationLimit: 1,
    duplicationUsed: 0,
    duplicationLog: [],
    lastDuplicationAt: null,
    plan,
    client: { id: 10, dni: "12345678" },
    ...overrides,
  });
}

module.exports = {
  models,
  raffleController,
  start,
  fakeTransaction,
  record,
  subscription,
  plan,
  inDays,
  tokens,
};
