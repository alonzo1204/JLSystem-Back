const router = require("express").Router();
const jwt = require("jsonwebtoken");
const { getJwtSecret } = require("../config/jwt");
const bcrypt = require("bcrypt");
const { sessionVersion } = require("../utils/sessionVersion");
const Admin = require("../models/admin");
const { loginLimiter } = require("../middleware/rateLimit");

// Se compara siempre contra un hash: el tiempo no revela si el correo existe
const DUMMY_HASH = bcrypt.hashSync("sin-uso", 10);

router.post("/login", loginLimiter, async (req, res) => {
  const { email, password } = req.body || {};
  if (typeof email !== "string" || typeof password !== "string") {
    return res.status(400).json({ message: "Correo y contraseña requeridos" });
  }
  try {
    const admin = await Admin.findOne({ where: { email } });
    const match = await bcrypt.compare(password, admin?.password || DUMMY_HASH);
    if (!admin || !match) {
      return res.status(401).json({ message: "Correo o contraseña incorrectos" });
    }

    const token = jwt.sign(
      {
        id: admin.id,
        role: admin.role,
        name: admin.name,
        pv: sessionVersion(admin.password),
      },
      getJwtSecret(),
      {
        expiresIn: "24h",
      }
    );

    res.json({
      token,
      email: admin.email,
      name: admin.name,
      role: admin.role,
    });
  } catch (err) {
    console.error("Error en login admin:", err);
    res.status(500).json({ message: "Error interno" });
  }
});

module.exports = router;
