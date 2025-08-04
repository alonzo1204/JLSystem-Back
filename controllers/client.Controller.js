const bcrypt = require("bcrypt");
const jwt = require("jsonwebtoken");
const { Op } = require("sequelize");
const crypto = require("crypto");
const Client = require("../models/client");
const EmailVerification = require("../models/emailVerification");
const User = require("../models/user");
const { sendVerificationEmail } = require("../utils/emailHelper");

// ✅ 1. Registro de nuevo cliente con verificación
exports.registerClient = async (req, res) => {
  try {
    const {
      firstName,
      lastName,
      dni,
      email,
      phone,
      password,
      gender,
      address,
      birthday,
      notes,
      imageUrl,
    } = req.body;

    const existing = await Client.findOne({
      where: { [Op.or]: [{ email }, { dni }] },
    });
    if (existing)
      return res
        .status(400)
        .json({ message: "Ya existe un cliente con ese email o DNI." });

    const hashed = await bcrypt.hash(password, 10);
    const client = await Client.create({
      firstName,
      lastName,
      dni,
      email,
      phone,
      password: hashed,
      gender,
      address,
      birthday,
      notes,
      imageUrl,
    });

    const token = crypto.randomBytes(32).toString("hex");
    const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000); // 24h desde ahora

    await EmailVerification.create({ email, token, expiresAt });


    await sendVerificationEmail(email, token);
    res.json({
      message: "Registro exitoso. Revisa tu correo para verificar tu cuenta.",
    });
  } catch (err) {
    console.error("Error al registrar cliente:", err);
    res.status(500).json({ message: "Error interno" });
  }
};

// ✅ 2. Verificar cuenta por token
exports.verifyEmail = async (req, res) => {
  try {
    const { token } = req.query;
    const record = await EmailVerification.findOne({ where: { token } });
    if (!record) return res.status(400).send("Token inválido o expirado.");

    await Client.update(
      { isVerified: true },
      { where: { email: record.email } }
    );
    await record.destroy();

    res.redirect("http://localhost:4200/login?verified=true");

  } catch (err) {
    console.error("Error al verificar email:", err);
    res.status(500).send("Error interno");
  }
};

// ✅ 3. Login
exports.loginClient = async (req, res) => {
  try {
    const { email, password } = req.body;

    const client = await Client.findOne({ where: { email } });
    if (!client) return res.status(401).json({ message: "Correo incorrecto" });

    if (!client.isVerified)
      return res.status(401).json({ message: "Cuenta no verificada" });

    const match = await bcrypt.compare(password, client.password);
    if (!match)
      return res.status(401).json({ message: "Contraseña incorrecta" });

    // ✅ Generar token JWT con rol y datos clave
    const token = jwt.sign(
      {
        id: client.id,
        email: client.email,
        role: "client",
      },
      process.env.JWT_SECRET,
      { expiresIn: "7d" } // o el tiempo que desees
    );

    // ✅ Respuesta completa
    res.json({
      token,
      client: {
        id: client.id,
        email: client.email,
        firstName: client.firstName,
        lastName: client.lastName,
        dni: client.dni,
        imageUrl: client.imageUrl,
        // Agrega más si necesitas
      },
    });
  } catch (err) {
    console.error("Error al hacer login:", err);
    res.status(500).json({ message: "Error interno" });
  }
};

// ✅ 4. Obtener perfil
exports.getClientProfile = async (req, res) => {
  try {
    const client = await Client.findOne({
      where: { id: req.user.id },
      attributes: { exclude: ["password"] },
    });
    if (!client)
      return res.status(404).json({ message: "Cliente no encontrado" });
    res.json(client);
  } catch (err) {
    res.status(500).json({ message: "Error al obtener perfil" });
  }
};

// ✅ 5. Editar perfil
exports.updateClientProfile = async (req, res) => {
  try {
    const data = req.body;
    delete data.password;

    const updated = await Client.update(data, { where: { id: req.user.id } });
    res.json({ message: "Perfil actualizado", updated });
  } catch (err) {
    res.status(500).json({ message: "Error al actualizar perfil" });
  }
};

// ✅ 6. Cambiar contraseña
exports.changePassword = async (req, res) => {
  try {
    const { oldPassword, newPassword } = req.body;
    const client = await Client.findByPk(req.user.id);

    if (!client)
      return res.status(404).json({ message: "Cliente no encontrado" });

    const match = await bcrypt.compare(oldPassword, client.password);
    if (!match)
      return res.status(400).json({ message: "Contraseña actual incorrecta" });

    const hashed = await bcrypt.hash(newPassword, 10);
    await client.update({ password: hashed });

    res.json({ message: "Contraseña actualizada" });
  } catch (err) {
    res.status(500).json({ message: "Error al cambiar contraseña" });
  }
};

// ✅ 7. Consultar eventos donde participó por DNI
exports.getClientParticipation = async (req, res) => {
  try {
    const client = await Client.findByPk(req.user.id);
    const dni = client?.dni;

    if (!dni) return res.status(404).json({ message: "DNI no disponible" });

    const participations = await User.findAll({
      where: { dni },
      include: ["Event"],
    });
    res.json(participations);
  } catch (err) {
    res.status(500).json({ message: "Error al consultar participaciones" });
  }
};

// ✅ 8. Obtener todos los clientes
exports.getAllClients = async (req, res) => {
  try {
    const clients = await Client.findAll({
      attributes: {
        exclude: ["password"],
      },
      order: [["createdAt", "DESC"]],
    });
    res.json(clients);
  } catch (error) {
    console.error("Error al obtener clientes:", error);
    res.status(500).json({ error: "Error al obtener la lista de clientes" });
  }
};

// ✅ 9. Eliminar cliente (por ID)
exports.deleteClient = async (req, res) => {
  const { id } = req.params;
  try {
    const deleted = await Client.destroy({ where: { id } });
    if (!deleted) {
      return res.status(404).json({ error: "Cliente no encontrado" });
    }
    res.json({ message: "Cliente eliminado correctamente" });
  } catch (error) {
    console.error("Error al eliminar cliente:", error);
    res.status(500).json({ error: "Error interno al eliminar cliente" });
  }
};

// ✅ 10. Reenviar email de verificación (corregido)
exports.resendVerificationEmail = async (req, res) => {
  const { email } = req.body;

  try {
    const client = await Client.findOne({ where: { email } });
    if (!client) {
      return res.status(404).json({ error: "Cliente no encontrado" });
    }

    if (client.isVerified) {
      return res.status(400).json({ error: "La cuenta ya fue verificada" });
    }

    // Generar nuevo token y guardar
    const token = crypto.randomBytes(32).toString("hex");
    await EmailVerification.create({ email, token });

    // Enviar correo con token
    await sendVerificationEmail(email, token);

    res.json({ message: "Correo de verificación reenviado con éxito" });
  } catch (error) {
    console.error("Error al reenviar correo de verificación:", error);
    res.status(500).json({ error: "Error interno al reenviar correo" });
  }
};
