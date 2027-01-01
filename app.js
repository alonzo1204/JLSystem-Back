const express = require("express");
require("dotenv").config();
// Antes de cargar nada más: sin un JWT_SECRET válido no se arranca
require("./config/jwt").assertJwtConfig();
const cors = require("cors");
const helmet = require("helmet");
const sequelize = require("./db/connection");
const notificationSequelize = require("./db/notificationConnection");
require("./models/event");
require("./models/entryPass");
require("./models/user");
require("./models/RaffleNumber");
require("./models/admin");
require("./models/product");
require("./models/vehicle");
require("./models/client");
require("./models/vehicleSubmission");
require("./models/clientIdentity");
require("./models/clientDniVerification");
require("./models/emailVerification");
require("./models/plan")
require("./models/subscription");
require("./models/PaymentNotification");

const models = sequelize.models;

Object.values(models).forEach(m => {
  if (typeof m.associate === "function") {
    m.associate(models);
  }
});


const app = express();
const corsOptions = {
  origin: function (origin, callback) {
    const allowedOrigins = [
      "http://localhost:4200",
      "https://jlvozpasala2025.web.app",
      "https://jlvozpasala.com",
      'http://192.168.3.149:4200'
    ];
    if (!origin || allowedOrigins.includes(origin)) {
      callback(null, true);
    } else {
      callback(null, false); // sin cabeceras CORS el navegador lo bloquea
    }
  },
  methods: ["GET", "POST", "PUT", "DELETE", "OPTIONS", "PATCH"],
  allowedHeaders: ["Content-Type", "Authorization"],
  credentials: true,
};

// Detrás del proxy de Railway: req.ip es la del visitante
app.set("trust proxy", 1);
// Los QR se muestran desde el dominio del front
app.use(helmet({ crossOriginResourcePolicy: { policy: "cross-origin" } }));
app.use(cors(corsOptions));
app.options("*", cors(corsOptions));
app.use("/api", require("./middleware/rateLimit").globalLimiter);
app.use(express.json());

app.get("/", (req, res) => {
  res.send("¡Bienvenido a JL-WebSystem API!");
});
app.use("/api/raffle-numbers", require("./routes/raffle.routes"));
app.use("/api/users", require("./routes/user.routes"));
app.use("/api/events", require("./routes/event.routes"));
app.use("/api/products", require("./routes/product.routes"));
app.use("/api/vehicles", require("./routes/vehicle.routes"));
app.use("/api/vehicle-submissions", require("./routes/vehicleSubmission.routes"));
app.use("/api/auth", require("./routes/auth.routes"));
app.use("/api/clients", require("./routes/client.routes"));
app.use("/api/plans", require("./routes/plan.routes"));
app.use("/api/brands", require("./routes/brand.routes"));
app.use("/api/entry-passes", require("./routes/entrypass.routes"));
app.use("/api/subscriptions", require("./routes/subscription.routes"));
app.use("/api/campaign", require("./routes/campaign.routes"));
app.use("/api/home-content", require("./routes/homeContent.routes"));
app.use("/api/notification", require("./routes/paymentNotification.routes"));

app.use(require("./middleware/errorHandler"));


// Un error no capturado se registra; no debe apagar el servicio
process.on("unhandledRejection", (error) => {
  console.error("Promesa rechazada sin capturar:", error);
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, async () => {
  try {

    await sequelize.sync();
    console.log("✅ Base principal sincronizada");

    require("./services/subscriptionBenefitQueue.service").startWorker();
    require("./services/benefitNotification.service").startNotificationWorker();
    require("./services/emailQueue.service").startRecoveryWorker();

    await notificationSequelize.sync();
    console.log("✅ Base de notificaciones sincronizada");

    console.log(`JLSystem API running on http://localhost:${PORT}`);

  } catch (err) {
    console.error("Failed to sync database:", err);
  }
});