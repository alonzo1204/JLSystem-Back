const Vehicle = require("../models/vehicle");
const Client = require("../models/client");
const VehicleSubmission = require("../models/vehicleSubmission");
const VehicleSellerDeclaration = require("../models/vehicleSellerDeclaration");
const { SELLER_DECLARATION, declarationText } = require("../utils/sellerDeclaration");
const BrandService = require("./brand.service");
const email = require("../utils/emailHelper");

const MAX_PENDING = 3;

class SubmissionError extends Error {
  constructor(status, message, code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const transaction = (work) => VehicleSubmission.sequelize.transaction(work);

async function lockSubmission(where, t) {
  const submission = await VehicleSubmission.findOne({
    where,
    transaction: t,
    lock: t.LOCK.UPDATE,
  });
  if (!submission) throw new SubmissionError(404, "Anuncio no encontrado");
  return submission;
}

/** El correo es un aviso: si falla, la decisión ya quedó guardada y se ve en el perfil */
function notify(send, submission, client) {
  if (!client?.email) return;
  send({
    email: client.email,
    firstName: client.firstName,
    vehicle: [submission.brand, submission.model, submission.year].filter(Boolean).join(" "),
    reason: submission.rejectionReason,
  }).catch((error) =>
    console.error(`No se envió el aviso del anuncio ${submission.id}:`, error.message)
  );
}

// ---------- cliente ----------

/** Lo que el vendedor ve de su anuncio; sin datos internos del panel */
function toClient(submission) {
  const { reviewedByAdminId, clientId, vehicle, updatedAt, ...data } = submission.toJSON();
  return { ...data, isPublished: submission.status === "APPROVED" && vehicle?.status === true };
}

async function listMine(clientId) {
  const rows = await VehicleSubmission.findAll({
    where: { clientId },
    include: [{ model: Vehicle, as: "vehicle", attributes: ["id", "status"] }],
    order: [["id", "DESC"]],
  });
  return rows.map(toClient);
}

async function assertPendingRoom(clientId, t) {
  // Bloquea al cliente: dos envíos a la vez no pueden saltarse el tope
  await Client.findByPk(clientId, { attributes: ["id"], transaction: t, lock: t.LOCK.UPDATE });
  const pending = await VehicleSubmission.count({
    where: { clientId, status: "PENDING" },
    transaction: t,
  });
  if (pending >= MAX_PENDING) {
    throw new SubmissionError(
      409,
      `Ya tienes ${MAX_PENDING} motos en revisión. Espera la respuesta para enviar otra.`,
      "TOO_MANY_PENDING"
    );
  }
}

/** Guarda el compromiso junto con el anuncio: o quedan los dos o ninguno */
async function recordDeclaration(submission, values, origin, t) {
  const client = await Client.findByPk(submission.clientId, {
    attributes: ["dni", "firstName", "lastName"],
    transaction: t,
  });
  await VehicleSellerDeclaration.create(
    {
      submissionId: submission.id,
      revision: submission.revision,
      clientId: submission.clientId,
      clientDocument: client?.dni ?? null,
      clientName: [client?.firstName, client?.lastName].filter(Boolean).join(" ").slice(0, 200) || null,
      version: SELLER_DECLARATION.version,
      text: declarationText(),
      listing: values,
      ip: origin.ip?.slice(0, 64) ?? null,
      userAgent: origin.userAgent?.slice(0, 300) ?? null,
    },
    { transaction: t }
  );
}

const create = (clientId, values, origin) =>
  transaction(async (t) => {
    await assertPendingRoom(clientId, t);
    const submission = await VehicleSubmission.create({ ...values, clientId }, { transaction: t });
    await recordDeclaration(submission, values, origin, t);
    return toClient(submission);
  });

/** Corrige un anuncio en revisión o rechazado, que vuelve a la cola */
const update = (clientId, id, values, origin) =>
  transaction(async (t) => {
    // Mismo orden de bloqueo que create(): primero el cliente
    const current = await VehicleSubmission.findOne({ where: { id, clientId }, transaction: t });
    if (current?.status === "REJECTED") await assertPendingRoom(clientId, t);

    const submission = await lockSubmission({ id, clientId }, t);
    if (!["PENDING", "REJECTED"].includes(submission.status)) {
      throw new SubmissionError(409, "Este anuncio ya no se puede editar.", "NOT_EDITABLE");
    }
    await submission.update(
      {
        ...values,
        status: "PENDING",
        revision: submission.revision + 1,
        rejectionReason: null,
        reviewedAt: null,
        reviewedByAdminId: null,
        clientSeenAt: null,
      },
      { transaction: t }
    );
    await recordDeclaration(submission, values, origin, t);
    return toClient(submission);
  });

/** El vendedor retira su moto: si estaba publicada, deja de verse */
const withdraw = (clientId, id) =>
  transaction(async (t) => {
    const submission = await lockSubmission({ id, clientId }, t);
    if (submission.status === "WITHDRAWN") return toClient(submission);
    if (submission.vehicleId) {
      await Vehicle.update(
        { status: false },
        { where: { id: submission.vehicleId }, transaction: t }
      );
    }
    await submission.update(
      { status: "WITHDRAWN", clientSeenAt: new Date() },
      { transaction: t }
    );
    return toClient(submission);
  });

const markSeen = (clientId) =>
  VehicleSubmission.update(
    { clientSeenAt: new Date() },
    { where: { clientId, status: ["APPROVED", "REJECTED"], clientSeenAt: null } }
  );

// ---------- administrador ----------

const CLIENT_FIELDS = ["id", "firstName", "lastName", "email", "phone", "dni"];

/** Por aprobar primero la más antigua; las demás, la última resuelta */
async function listForAdmin(status) {
  const rows = await VehicleSubmission.findAll({
    where: { status },
    include: [
      { model: Client, as: "client", attributes: CLIENT_FIELDS },
      { model: Vehicle, as: "vehicle", attributes: ["id", "status"] },
    ],
    order: status === "PENDING" ? [["id", "ASC"]] : [["reviewedAt", "DESC"], ["id", "DESC"]],
  });
  const declarations = await VehicleSellerDeclaration.findAll({
    where: { submissionId: rows.map((row) => row.id) },
    attributes: ["submissionId", "revision", "version", "ip", "createdAt"],
  });
  return rows.map((row) => ({
    ...row.toJSON(),
    // Vacío en los anuncios enviados antes de que se pidiera el compromiso
    declaration:
      declarations.find((d) => d.submissionId === row.id && d.revision === row.revision) ?? null,
  }));
}

async function countByStatus() {
  const rows = await VehicleSubmission.count({ group: ["status"] });
  const total = (status) => Number(rows.find((row) => row.status === status)?.count ?? 0);
  return {
    pending: total("PENDING"),
    approved: total("APPROVED"),
    rejected: total("REJECTED"),
  };
}

async function lockForReview(id, revision, t) {
  const submission = await lockSubmission({ id }, t);
  if (submission.status !== "PENDING") {
    throw new SubmissionError(409, "Este anuncio ya no está por aprobar.", "ALREADY_REVIEWED");
  }
  if (submission.revision !== revision) {
    throw new SubmissionError(
      409,
      "El vendedor cambió el anuncio mientras lo revisabas. Revísalo otra vez.",
      "STALE_REVISION"
    );
  }
  return submission;
}

async function approve(id, revision, adminId) {
  const result = await transaction(async (t) => {
    const submission = await lockForReview(id, revision, t);
    const { brand, model, year, mileage, price, ownerCount, district, paymentMethod,
      lastMaintenance, soat, technicalInspection, description, imgUrls } = submission;

    const vehicle = await Vehicle.create(
      {
        // La lista pública incluye este campo: el nombre completo y el celular
        // del vendedor se quedan en la solicitud
        name: submission.name.split(" ")[0],
        brand, model, year, mileage, price, ownerCount, district, paymentMethod,
        lastMaintenance, soat, technicalInspection, description, imgUrls,
        type: "used",
        status: true,
      },
      { transaction: t }
    );
    await submission.update(
      {
        status: "APPROVED",
        vehicleId: vehicle.id,
        reviewedByAdminId: adminId,
        reviewedAt: new Date(),
        clientSeenAt: null,
      },
      { transaction: t }
    );
    const client = await Client.findByPk(submission.clientId, { transaction: t });
    return { submission, client };
  });

  // Así la marca aparece también en los formularios del panel
  try {
    BrandService.addBrand(result.submission.brand);
  } catch (error) {
    console.error("No se guardó la marca nueva:", error.message);
  }
  notify(email.sendVehicleApprovedEmail, result.submission, result.client);
  return { id: result.submission.id, status: "APPROVED", vehicleId: result.submission.vehicleId };
}

async function reject(id, revision, reason, adminId) {
  const { submission, client } = await transaction(async (t) => {
    const submission = await lockForReview(id, revision, t);
    await submission.update(
      {
        status: "REJECTED",
        rejectionReason: reason,
        reviewedByAdminId: adminId,
        reviewedAt: new Date(),
        clientSeenAt: null,
      },
      { transaction: t }
    );
    const client = await Client.findByPk(submission.clientId, { transaction: t });
    return { submission, client };
  });

  notify(email.sendVehicleRejectedEmail, submission, client);
  return { id: submission.id, status: "REJECTED", rejectionReason: reason };
}

module.exports = {
  MAX_PENDING,
  listMine,
  create,
  update,
  withdraw,
  markSeen,
  listForAdmin,
  countByStatus,
  approve,
  reject,
};
