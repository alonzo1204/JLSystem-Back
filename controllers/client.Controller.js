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
const ClientDniVerification = require("../models/clientDniVerification");
const {
  canSeePurchase,
  getDniStatus,
  listPendingReviews,
} = require("../services/purchaseAccess.service");
const { verifySocialToken } = require("../services/firebaseToken.service");
const socialLogin = require("../services/socialLogin.service");
const { sendVerificationEmail, sendTemporaryPasswordEmail } = require("../utils/emailHelper");
const { generateTempPassword } = require("../utils/passwordHelper");
const { sessionVersion } = require("../utils/sessionVersion");
const { isImageUrl } = require("../validators/homeContent.validator");
const {
  isDate,
  isDocument,
  isEmail,
} = require("../validators/identity.validator");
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

const signClientToken = (client) =>
  jwt.sign(
    {
      id: client.id,
      email: client.email,
      role: "client",
      pv: sessionVersion(client.password),
    },
    getJwtSecret(),
    { expiresIn: "30d" }
  );

/* Respuesta de un inicio de sesión correcto */
const sessionOf = (client) => ({
  token: signClientToken(client),
  client: {
    id: client.id,
    email: client.email,
    firstName: client.firstName,
    lastName: client.lastName,
    dni: client.dni,
    imageUrl: client.imageUrl,
    phone: client.phone,
  },
});

async function sendVerificationLink(email) {
  const token = crypto.randomBytes(32).toString("hex");
  const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);
  await EmailVerification.create({ email, token, expiresAt });
  await sendVerificationEmail(email, token);
}

/* Contraseña temporal: se guarda aparte y solo reemplaza a la actual cuando se
   usa. Así, quien conozca el correo y el DNI de alguien no puede dejarlo fuera. */
const TEMP_PREFIX = "pwtemp:";
const tempPasswordOf = (email) => ({
  email,
  token: { [Op.startsWith]: TEMP_PREFIX },
});
const clearTempPasswords = (email) =>
  EmailVerification.destroy({ where: tempPasswordOf(email) });

async function useTempPassword(client, password) {
  const record = await EmailVerification.findOne({
    where: tempPasswordOf(client.email),
    order: [["id", "DESC"]],
  });
  if (!record) return false;

  const hash = record.token.slice(TEMP_PREFIX.length);
  if (!(await bcrypt.compare(password, hash))) return false;

  await client.update({
    password: hash,
    tempPasswordExpires: record.expiresAt,
  });
  await clearTempPasswords(client.email);
  return true;
}

/* --------------------- 1) Registro --------------------- */
exports.registerClient = async (req, res) => {
  try {
    const {
      firstName,
      lastName,
      phone,
      password,
      gender,
      address,
      birthday,
      imageUrl,
    } = req.body || {};
    const dni = String(req.body?.dni ?? "").trim();
    const email = String(req.body?.email ?? "").trim();

    // El DNI da acceso a las compras: "12345678 " no puede pasar por otro
    if (!isDocument(dni)) {
      return res.status(400).json({ message: "DNI inválido." });
    }
    if (!isEmail(email)) {
      return res.status(400).json({ message: "Correo inválido." });
    }
    if (imageUrl && !isImageUrl(imageUrl)) {
      return res.status(400).json({ message: "Imagen inválida." });
    }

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
      imageUrl,
    });

    // Si el envío falla, la cuenta existe y puede pedir otro enlace
    await sendVerificationLink(email).catch((error) =>
      console.error("Error al enviar la verificación:", error)
    );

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
    // Solo enlaces de correo; en la tabla también hay contraseñas temporales
    if (!/^[0-9a-f]{64}$/.test(String(token ?? ""))) {
      return res.status(400).json({ message: "Token inválido o expirado." });
    }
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
    let match = await bcrypt.compare(
      password,
      client?.password || DUMMY_HASH
    );
    if (client && !match) match = await useTempPassword(client, password);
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

    return res.json(sessionOf(client));
  } catch (err) {
    console.error("Error al hacer login:", err);
    return res.status(500).json({ message: "Error interno" });
  }
};

/* --------------------- 3.1) Acceso con Google y Facebook --------------------- */
const sendSocialError = (res, error) => {
  if (error.status) {
    return res
      .status(error.status)
      .json({ message: error.message, code: error.code });
  }
  console.error("Error en el acceso social:", error);
  return res.status(500).json({ message: "Error interno" });
};

// POST /clients/google y /clients/facebook { idToken }
// Inicia sesión, o responde needsProfile si aún falta crear la cuenta.
exports.socialLogin = (provider) => async (req, res) => {
  try {
    const profile = await verifySocialToken(req.body?.idToken, provider);
    const { client, claimed, ambiguous } =
      await socialLogin.resolveClient(profile);

    if (ambiguous) {
      return res.status(409).json({
        message: "No pudimos enlazar tu cuenta. Contacta con soporte.",
        code: "SOCIAL_ACCOUNT_CONFLICT",
      });
    }

    if (!client) {
      const [firstName = "", ...rest] = profile.name.split(/\s+/);
      return res.json({
        needsProfile: true,
        profile: {
          email: profile.email,
          firstName,
          lastName: rest.join(" "),
          imageUrl: isImageUrl(profile.picture) ? profile.picture : null,
        },
      });
    }

    if (!client.isActive) {
      return res
        .status(403)
        .json({ message: "Cuenta desactivada, contacta con soporte" });
    }
    if (!client.isVerified) {
      return res.status(401).json({
        message: "Confirma tu correo para entrar. Revisa el enlace que te enviamos.",
        code: "EMAIL_NOT_VERIFIED",
      });
    }
    if (claimed) await clearTempPasswords(client.email);

    return res.json(sessionOf(client));
  } catch (error) {
    return sendSocialError(res, error);
  }
};

// POST /clients/{google,facebook}/register { idToken, dni, firstName, ... }
// Con Facebook no hay sesión hasta confirmar el correo.
exports.socialRegister = (provider) => async (req, res) => {
  try {
    const profile = await verifySocialToken(req.body?.idToken, provider);

    const text = (field) => String(req.body[field] ?? "").trim();
    if (!profile.email) profile.email = text("email").toLowerCase();
    const dni = text("dni");
    const firstName = text("firstName");
    const lastName = text("lastName");
    const phone = text("phone");
    const address = text("address");
    const { gender, birthday, imageUrl } = req.body;

    const invalid =
      (!isDocument(dni) && "DNI inválido.") ||
      (!isEmail(profile.email) && "Correo inválido.") ||
      ((!firstName || !lastName) && "Nombres y apellidos requeridos.") ||
      ((firstName.length > 255 || lastName.length > 255) &&
        "Nombres o apellidos demasiado largos.") ||
      (phone.length > 20 && "Teléfono inválido.") ||
      (gender && !["M", "F", "Otro"].includes(gender) && "Género inválido.") ||
      (birthday && !isDate(birthday) && "Fecha de nacimiento inválida.") ||
      (address.length > 255 && "Dirección demasiado larga.") ||
      (imageUrl && !isImageUrl(imageUrl) && "Imagen inválida.");
    if (invalid) return res.status(400).json({ message: invalid });

    const client = await socialLogin.createClient(profile, {
      dni,
      firstName,
      lastName,
      phone: phone || null,
      gender: gender || null,
      address: address || null,
      birthday: birthday || null,
      imageUrl: imageUrl || null,
    });
    if (!client) {
      return res.status(409).json({
        message: "Ya existe un cliente con ese email o DNI.",
        code: "CLIENT_EXISTS",
      });
    }

    if (!client.isVerified) {
      // Si el envío falla, la cuenta existe y puede pedir otro enlace
      await sendVerificationLink(client.email).catch((error) =>
        console.error("Error al enviar la verificación:", error)
      );
      return res.status(201).json({
        needsVerification: true,
        email: client.email,
        message: "Registro exitoso. Revisa tu correo para verificar tu cuenta.",
      });
    }
    return res.status(201).json(sessionOf(client));
  } catch (error) {
    return sendSocialError(res, error);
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

    return res.json({
      client: { ...client.toJSON(), ...(await getDniStatus(id)) },
    });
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
    return res.json({
      client: { ...client.toJSON(), ...(await getDniStatus(client.id)) },
    });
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
      "imageUrl",
      // Son las notas del administrador
      ...(req.user?.role === "admin" ? ["notes"] : []),
    ]);
    if (body.imageUrl && !isImageUrl(body.imageUrl)) {
      return res.status(400).json({ message: "Imagen inválida" });
    }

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
    const oldPassword = String(
      req.body.oldPassword || req.body.currentPassword || ""
    );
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
    await clearTempPasswords(client.email);

    // Se cerraron todas las sesiones: el dueño recibe un token nuevo
    return res.json({
      message: "Contraseña actualizada",
      ...(!isAdmin && { token: signClientToken(client) }),
    });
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

    return res.json(
      participations.filter(({ id }) => canSeePurchase(req.access, id))
    );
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
    const email = String(req.body?.email ?? "").trim();
    // La misma respuesta exista o no la cuenta
    const message =
      "Si la cuenta existe y falta verificarla, te enviamos un correo.";

    const client = email ? await Client.findOne({ where: { email } }) : null;
    if (!client || client.isVerified) return res.json({ message });

    const token = crypto.randomBytes(32).toString("hex");
    const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);
    await EmailVerification.create({ email: client.email, token, expiresAt });
    // Sin esperar el envío: la demora revelaría que la cuenta existe
    sendVerificationEmail(client.email, token).catch((error) =>
      console.error("Error al reenviar la verificación:", error)
    );

    return res.json({ message });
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

/* --------------------- 14) DNI de la cuenta (admin) --------------------- */
// GET /clients/dni-reviews: cuentas cuyo DNI tiene compras con otro correo
exports.listDniReviews = async (_req, res, next) => {
  try {
    return res.json(await listPendingReviews());
  } catch (error) {
    return next(error);
  }
};

// POST /clients/:id/verify-dni: la cuenta pasa a ver todas las compras del DNI
exports.approveDni = async (req, res, next) => {
  try {
    const client = await Client.findByPk(Number(req.params.id) || 0, {
      attributes: ["id", "dni"],
    });
    if (!client)
      return res.status(404).json({ message: "Cliente no encontrado" });

    await ClientDniVerification.upsert({
      clientId: client.id,
      dni: client.dni,
      source: "ADMIN",
      adminId: req.user.id,
    });
    return res.json({ message: "DNI aprobado", dniVerified: true });
  } catch (error) {
    return next(error);
  }
};

// POST /clients/:id/unverify-dni
exports.revokeDni = async (req, res, next) => {
  try {
    await ClientDniVerification.destroy({
      where: { clientId: Number(req.params.id) || 0 },
    });
    return res.json({ message: "Aprobación retirada", dniVerified: false });
  } catch (error) {
    return next(error);
  }
};

exports.forgotPassword = async (req, res) => {
  try {
    const email = String(req.body?.email ?? "").trim();
    const dni = String(req.body?.dni ?? "").trim();

    if (!email || !dni) {
      return res.status(400).json({ message: "Email y DNI son requeridos." });
    }

    // La misma respuesta exista o no la cuenta
    const message =
      "Si los datos coinciden con una cuenta, te enviamos una contraseña temporal a tu correo.";

    // El hash se calcula siempre, para que el tiempo de respuesta sea parecido
    const tempPassword = generateTempPassword();
    const hashed = await bcrypt.hash(tempPassword, 10);

    const client = await Client.findOne({ where: { email, dni } });
    if (!client) return res.json({ message });

    await clearTempPasswords(client.email);
    await EmailVerification.create({
      email: client.email,
      token: TEMP_PREFIX + hashed,
      expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
    });
    sendTemporaryPasswordEmail(client.email, tempPassword).catch((error) =>
      console.error("Error al enviar la contraseña temporal:", error)
    );

    return res.json({ message });

  } catch (err) {
    console.error("Error forgotPassword:", err);
    return res.status(500).json({ message: "Error interno" });
  }
};


