// controllers/client.controller.js
const bcrypt = require("bcrypt");
const jwt = require("jsonwebtoken");
const { getJwtSecret } = require("../config/jwt");
const { Op } = require("sequelize");
const crypto = require("crypto");

const Client = require("../models/client");
const EmailVerification = require("../models/emailVerification");
const User = require("../models/user");
const Event = require("../models/event");
const Subscription = require("../models/subscription");
const { sendVerificationEmail, sendTemporaryPasswordEmail } = require("../utils/emailHelper");
const { generateTempPassword } = require("../utils/passwordHelper");
/* --------------------- Helpers --------------------- */
const pick = (obj, allowed) =>
  Object.fromEntries(
    Object.entries(obj || {}).filter(([k, v]) => allowed.includes(k))
  );

// Mismo mínimo que el formulario de registro
const MIN_PASSWORD_LENGTH = 6;
// Se compara siempre contra un hash: el tiempo no revela si el correo existe
const DUMMY_HASH = bcrypt.hashSync("sin-uso", 10);
const isValidPassword = (value) =>
  typeof value === "string" && value.length >= MIN_PASSWORD_LENGTH;

/* --------------------- 1) Registro --------------------- */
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

    if (!isValidPassword(password)) {
      return res.status(400).json({
        message: `La contraseña debe tener al menos ${MIN_PASSWORD_LENGTH} caracteres.`,
      });
    }

    const existing = await Client.findOne({
      where: { [Op.or]: [{ email }, { dni }] },
    });
    if (existing) {
      return res
        .status(400)
        .json({ message: "Ya existe un cliente con ese email o DNI." });
    }

    const hashed = await bcrypt.hash(password, 10);

    await Client.create({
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
    const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);

    await EmailVerification.create({ email, token, expiresAt });
    await sendVerificationEmail(email, token);

    return res.json({
      message: "Registro exitoso. Revisa tu correo para verificar tu cuenta.",
    });
  } catch (err) {
    console.error("Error al registrar cliente:", err);
    return res.status(500).json({ message: "Error interno" });
  }
};

/* --------------------- 2) Verificar email --------------------- */
exports.verifyEmail = async (req, res) => {
  try {
    const { token } = req.query;
    const record = await EmailVerification.findOne({ where: { token } });
    if (!record || new Date(record.expiresAt) <= new Date())
      return res.status(400).json({ message: "Token inválido o expirado." });

    await Client.update(
      { isVerified: true },
      { where: { email: record.email } }
    );
    await record.destroy();

    return res.json({ message: "Correo verificado exitosamente." });
  } catch (err) {
    console.error("❗ Error al verificar email:", err);
    return res.status(500).json({ message: "Error interno del servidor." });
  }
};

/* --------------------- 3) Login --------------------- */
exports.loginClient = async (req, res) => {
  try {
    const { email, password } = req.body || {};
    if (typeof email !== "string" || typeof password !== "string") {
      return res.status(400).json({ message: "Correo y contraseña requeridos" });
    }

    // El mismo mensaje si falla el correo o la contraseña. El estado de la
    // cuenta solo se informa a quien conoce la contraseña.
    const client = await Client.findOne({ where: { email } });
    const match = await bcrypt.compare(
      password,
      client?.password || DUMMY_HASH
    );
    if (!client || !match) {
      return res
        .status(401)
        .json({ message: "Correo o contraseña incorrectos" });
    }

    if (!client.isVerified)
      return res.status(401).json({ message: "Cuenta no verificada" });

    if (!client.isActive)
      return res.status(403).json({ message: "Cuenta desactivada, contacta con soporte" });

    // Solo tiene fecha mientras se usa la contraseña temporal enviada por correo
    if (
      client.tempPasswordExpires &&
      new Date(client.tempPasswordExpires) <= new Date()
    ) {
      return res.status(401).json({
        message:
          "Tu contraseña temporal venció. Solicita una nueva desde «Olvidé mi contraseña».",
        code: "TEMP_PASSWORD_EXPIRED",
      });
    }

    const token = jwt.sign(
      { id: client.id, email: client.email, role: "client" },
      getJwtSecret(),
      { expiresIn: "30d" }
    );

    return res.json({
      token,
      client: {
        id: client.id,
        email: client.email,
        firstName: client.firstName,
        lastName: client.lastName,
        dni: client.dni,
        imageUrl: client.imageUrl,
        phone: client.phone
      },
    });
  } catch (err) {
    console.error("Error al hacer login:", err);
    return res.status(500).json({ message: "Error interno" });
  }
};

/* --------------------- 4) Perfiles --------------------- */
// GET /clients/profile/:id  (admin o dueño: ya lo asegura verifyClientOrAdmin)
exports.getClientProfile = async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isFinite(id))
      return res.status(400).json({ message: "ID inválido" });

    const client = await Client.findByPk(id, {
      attributes: { exclude: ["password"] },
    });
    if (!client)
      return res.status(404).json({ message: "Cliente no encontrado" });

    return res.json({ client });
  } catch (err) {
    console.error("Error getClientProfile:", err);
    return res.status(500).json({ message: "Error interno al obtener perfil" });
  }
};

// GET /clients/profile/me (solo cliente autenticado)
exports.getMyProfile = async (req, res) => {
  try {
    const client = await Client.findByPk(Number(req.user?.id), {
      attributes: { exclude: ["password"] },
    });
    if (!client)
      return res.status(404).json({ message: "Cliente no encontrado" });
    return res.json({ client });
  } catch (err) {
    console.error("Error getMyProfile:", err);
    return res.status(500).json({ message: "Error interno" });
  }
};

/* --------------------- 5) Editar perfil --------------------- */
// PUT /clients/profile/:id (admin o dueño)
exports.updateClientProfile = async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isFinite(id))
      return res.status(400).json({ message: "ID inválido" });

    // El DNI enlaza compras, bonus, números y suscripciones: no se cambia aquí.
    // Antes se ignoraba y se respondía que el perfil estaba actualizado.
    if (req.body?.dni !== undefined) {
      const current = await Client.findByPk(id, { attributes: ["dni"] });

      if (
        current &&
        String(req.body.dni ?? "").trim() !== String(current.dni).trim()
      ) {
        return res.status(409).json({
          message:
            "El DNI no se puede cambiar: enlaza las compras y suscripciones del cliente.",
          code: "CLIENT_DNI_LOCKED",
        });
      }
    }

    // Solo campos permitidos:
    const body = pick(req.body, [
      "firstName",
      "lastName",
      "phone",
      "gender",
      "address",
      "birthday",
      "notes",
      "imageUrl",
    ]);

    const [updated] = await Client.update(body, { where: { id } });
    if (!updated) {
      return res
        .status(404)
        .json({ message: "Cliente no encontrado o sin cambios" });
    }
    return res.json({ message: "Perfil actualizado" });
  } catch (error) {
    console.error("Error updateClientProfile:", error);
    return res.status(500).json({ message: "Error interno" });
  }
};

/* --------------------- 6) Cambiar contraseña --------------------- */
// PUT /clients/change-password/:id (admin o dueño)
// - dueño: debe enviar oldPassword / currentPassword
// - admin: puede cambiarla sin contraseña actual
exports.changePassword = async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isFinite(id))
      return res.status(400).json({ message: "ID inválido" });

    const isAdmin = req.user?.role === "admin";
    const oldPassword = req.body.oldPassword || req.body.currentPassword || "";
    const newPassword = req.body.newPassword || "";

    if (!isValidPassword(newPassword))
      return res.status(400).json({
        message: `La nueva contraseña debe tener al menos ${MIN_PASSWORD_LENGTH} caracteres.`,
      });

    const client = await Client.findByPk(id);
    if (!client)
      return res.status(404).json({ message: "Cliente no encontrado" });

    if (!isAdmin) {
      const ok = await bcrypt.compare(oldPassword, client.password);
      if (!ok)
        return res
          .status(400)
          .json({ message: "Contraseña actual incorrecta" });
    }

    const hashed = await bcrypt.hash(newPassword, 10);
    await client.update({ password: hashed, tempPasswordExpires: null });

    return res.json({ message: "Contraseña actualizada" });
  } catch (err) {
    console.error("Error changePassword:", err);
    return res.status(500).json({ message: "Error al cambiar contraseña" });
  }
};

/* --------------------- 7) Participaciones por DNI --------------------- */
// GET /clients/participation/:dni  (admin o dueño)
exports.getClientParticipation = async (req, res) => {
  try {
    const { dni } = req.params;

    const participations = await User.findAll({
      where: { dni },
      include: [{ model: Event, as: "event" }],
    });

    return res.json(participations);
  } catch (err) {
    console.error("❌ Sequelize Error:", err);
    return res
      .status(500)
      .json({ message: "Error al consultar participaciones" });
  }
};

/* --------------------- 8) Listado (admin) --------------------- */
exports.getAllClients = async (req, res) => {
  try {
    const clients = await Client.findAll({
      attributes: { exclude: ["password"] },
      order: [["createdAt", "DESC"]],
    });
    return res.json(clients);
  } catch (error) {
    console.error("Error al obtener clientes:", error);
    return res
      .status(500)
      .json({ message: "Error al obtener la lista de clientes" });
  }
};

/* --------------------- 9) Eliminar (admin) --------------------- */
exports.deleteClient = async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isFinite(id))
      return res.status(400).json({ message: "ID inválido" });

    const result = await Client.sequelize.transaction(async (transaction) => {
      const client = await Client.findByPk(id, {
        transaction,
        lock: transaction.LOCK.UPDATE,
      });
      if (!client) return "NOT_FOUND";

      // La base dejaría sus suscripciones sin titular, y otra persona podría
      // registrarse con ese DNI y heredar sus compras
      const history =
        (await Subscription.count({ where: { clientId: id }, transaction })) ||
        (await User.count({
          where: { dni: client.dni, status: true },
          transaction,
        }));
      if (history) return "HAS_HISTORY";

      await client.destroy({ transaction });
      return "DELETED";
    });

    if (result === "NOT_FOUND") {
      return res.status(404).json({ message: "Cliente no encontrado" });
    }
    if (result === "HAS_HISTORY") {
      return res.status(409).json({
        message:
          "El cliente tiene suscripciones o compras validadas: desactiva la cuenta en lugar de eliminarla.",
        code: "CLIENT_HAS_HISTORY",
      });
    }
    return res.json({ message: "Cliente eliminado correctamente" });
  } catch (error) {
    console.error("Error al eliminar cliente:", error);
    return res
      .status(500)
      .json({ message: "Error interno al eliminar cliente" });
  }
};

/* --------------------- 10) Reenviar verificación --------------------- */
exports.resendVerificationEmail = async (req, res) => {
  try {
    const { email } = req.body;

    const client = await Client.findOne({ where: { email } });
    if (!client)
      return res.status(404).json({ message: "Cliente no encontrado" });
    if (client.isVerified)
      return res.status(400).json({ message: "La cuenta ya fue verificada" });

    const token = crypto.randomBytes(32).toString("hex");
    const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);
    await EmailVerification.create({ email: client.email, token, expiresAt });
    await sendVerificationEmail(email, token);

    return res.json({ message: "Correo de verificación reenviado con éxito" });
  } catch (error) {
    console.error("Error al reenviar correo de verificación:", error);
    return res
      .status(500)
      .json({ message: "Error interno al reenviar correo" });
  }
};

/* --------------------- 11) Desactivar (admin o dueño) --------------------- */
// PATCH /clients/profile/:id/deactivate
exports.deactivateSelf = async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isFinite(id))
      return res.status(400).json({ message: "ID inválido" });

    const isAdmin = req.user?.role === "admin";
    const currentPassword = req.body?.currentPassword || "";

    const client = await Client.findByPk(id);
    if (!client)
      return res.status(404).json({ message: "Cliente no encontrado" });

    if (client.isActive === false) {
      return res.status(409).json({ message: "La cuenta ya está desactivada" });
    }

    if (!isAdmin) {
      let ok = false;
      try {
        ok = await bcrypt.compare(
          String(currentPassword),
          String(client.password)
        );
      } catch {
        return res
          .status(400)
          .json({ message: "Formato de contraseña inválido" });
      }
      if (!ok)
        return res
          .status(400)
          .json({ message: "Contraseña actual incorrecta" });
    }

    await client.update({
      isActive: false,
      deactivatedAt: new Date(),
      deactivationReason: req.body?.reason || null,
    });

    return res.json({ message: "Cuenta desactivada correctamente" });
  } catch (err) {
    console.error("Error desactivando cuenta:", err);
    return res
      .status(500)
      .json({ message: "Error interno al desactivar cuenta" });
  }
};

/* --------------------- 12) Reactivar (admin o dueño) --------------------- */
// PATCH /clients/profile/:id/reactivate
exports.reactivateSelf = async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isFinite(id))
      return res.status(400).json({ message: "ID inválido" });

    const client = await Client.findByPk(id);
    if (!client)
      return res.status(404).json({ message: "Cliente no encontrado" });

    if (client.isActive === true) {
      return res.status(409).json({ message: "La cuenta ya está activa" });
    }

    await client.update({
      isActive: true,
      deactivatedAt: null,
      deactivationReason: null,
    });

    return res.json({ message: "Cuenta reactivada" });
  } catch (err) {
    console.error("Error reactivando cuenta:", err);
    return res.status(500).json({ message: "Error interno al reactivar" });
  }
};

//  13) Buscar cliente por DNI (devuelve nombre)
// GET /clients/lookup/:dni   (recomendado: solo ADMIN)
exports.getClientNameByDni = async (req, res) => {
  try {
    const { dni } = req.params;

    // valida DNI básico (ajusta si usas otra longitud)
    if (!/^\d{6,12}$/.test(String(dni)))
      return res.status(400).json({ message: "DNI inválido" });

    const client = await Client.findOne({
      where: { dni },
      attributes: ["id", "firstName", "lastName", "dni", "email", "isVerified"], // lo mínimo
    });

    if (!client) return res.status(404).json({ message: "No encontrado" });

    const fullName = `${client.firstName} ${client.lastName}`.trim();

    return res.json({
      id: client.id,
      dni: client.dni,
      firstName: client.firstName,
      lastName: client.lastName,
      fullName,
      email: client.email,
      isVerified: client.isVerified, // si no lo quieres, elimínalo
    });
  } catch (err) {
    console.error("Error getClientNameByDni:", err);
    return res.status(500).json({ message: "Error interno" });
  }
};

// ✅ Admin: verificar cuenta de un cliente (sin token)
exports.adminVerifyClient = async (req, res) => {
  try {
    const id = req.params.id;
    const client = await Client.findByPk(id);
    if (!client)
      return res
        .status(404)
        .json({ ok: false, message: "Cliente no encontrado" });

    // Marca verificado (usa el campo que ya tengas; asumo isVerified)
    client.isVerified = true;

    // Si tienes verifiedAt en el modelo, descomenta:
    // client.verifiedAt = new Date();

    await client.save();
    return res.json({
      ok: true,
      message: "Cuenta verificada por admin",
      client,
    });
  } catch (err) {
    console.error("adminVerifyClient error:", err);
    return res
      .status(500)
      .json({ ok: false, message: "Error al verificar cuenta" });
  }
};

// (Opcional) Admin: revertir verificación
exports.adminUnverifyClient = async (req, res) => {
  try {
    const id = req.params.id;
    const client = await Client.findByPk(id);
    if (!client)
      return res
        .status(404)
        .json({ ok: false, message: "Cliente no encontrado" });

    client.isVerified = false;
    // if (client.verifiedAt) client.verifiedAt = null;

    await client.save();
    return res.json({
      ok: true,
      message: "Cuenta desverificada por admin",
      client,
    });
  } catch (err) {
    console.error("adminUnverifyClient error:", err);
    return res
      .status(500)
      .json({ ok: false, message: "Error al desverificar cuenta" });
  }
};

exports.forgotPassword = async (req, res) => {
  try {
    const { email, dni } = req.body;

    if (!email || !dni) {
      return res.status(400).json({ message: "Email y DNI son requeridos." });
    }

    const client = await Client.findOne({ where: { email, dni } });
    if (!client) {
      return res
        .status(404)
        .json({ message: "No se encontró un cliente con esos datos." });
    }

    // 🔥 Generar y hashear contraseña temporal  
    const tempPassword = generateTempPassword();
    const hashed = await bcrypt.hash(tempPassword, 10);

    await client.update({
      password: hashed,
      tempPasswordExpires: new Date(Date.now() + 24 * 60 * 60 * 1000),
    });

    // 🔥 Enviar correo
    await sendTemporaryPasswordEmail(client.email, tempPassword);

    return res.json({
      message: "Se envió una contraseña temporal a tu correo.",
    });

  } catch (err) {
    console.error("Error forgotPassword:", err);
    return res.status(500).json({ message: "Error interno" });
  }
};


