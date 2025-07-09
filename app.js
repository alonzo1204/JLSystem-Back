const express = require("express");
require("dotenv").config();
const cors = require("cors");
const sequelize = require("./db/connection");
require("./models/event");
require("./models/user");
require("./models/RaffleNumber");
require("./models/admin");

const app = express();
const corsOptions = {
  origin: function (origin, callback) {
    const allowedOrigins = [
      "http://localhost:4200",
      "https://jlvozpasala2025.web.app",
      "https://jlvozpasala.com",
    ];
    if (!origin || allowedOrigins.includes(origin)) {
      callback(null, true);
    } else {
      callback(new Error("Not allowed by CORS"));
    }
  },
  methods: ["GET", "POST", "PUT", "DELETE", "OPTIONS"],
  allowedHeaders: ["Content-Type", "Authorization"],
  credentials: true,
};

app.use(cors(corsOptions));
app.options("*", cors(corsOptions));
app.use(express.json());

app.get("/", (req, res) => {
  res.send("¡Bienvenido a JL-WebSystem API!");
});
app.use("/api/raffle-numbers", require("./routes/raffle.routes")); // 👈 Asegúrate de montar la ruta aquí
app.use("/api/users", require("./routes/user.routes"));
app.use("/api/events", require("./routes/event.routes"));
app.use("/api/auth", require("./routes/auth.routes"));

const PORT = process.env.PORT || 3000;
app.listen(PORT, async () => {
  try {
    await sequelize.sync();
    console.log(`JLSystem API running on http://localhost:${PORT}`);
  } catch (err) {
    console.error("Failed to sync database:", err);
  }
});
