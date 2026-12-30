const router = require("express").Router();
const jwt = require("jsonwebtoken");
const { getJwtSecret } = require("../config/jwt");
const bcrypt = require("bcrypt");
const Admin = require("../models/admin");

router.post("/login", async (req, res) => {
  const { email, password } = req.body;
  try {
    const admin = await Admin.findOne({ where: { email } });
    if (!admin) return res.status(404).json({ msg: "User not found" });

    const match = await bcrypt.compare(password, admin.password);
    if (!match) return res.status(401).json({ msg: "Incorrect password" });

    const token = jwt.sign(
      { id: admin.id, role: admin.role, name: admin.name },
      getJwtSecret(),
      {
        expiresIn: "24h",
      }
    );

    res.json({ token,       email: admin.email,
      name: admin.name,
      role: admin.role });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
