const admin = require("../services/benefitAdmin.service");
const report = require("../services/benefitReport.service");
const { isBenefitAdminSchemaReady } = require("../services/benefitSchema.service");
const {
  BenefitAdminError,
  toInteger,
  parseFilters,
  parsePage,
  parseReason,
  parseBody,
} = require("../utils/benefitFilters");

// Traduce los errores previstos; los demás no revelan detalles internos
const handle = (action, { needsSchema = true } = {}) => async (req, res) => {
  try {
    if (needsSchema && !(await isBenefitAdminSchemaReady())) {
      throw new BenefitAdminError(
        503,
        "SCHEMA_NOT_READY",
        "Las tablas de administración de beneficios aún no existen"
      );
    }
    return res.json(await action(req));
  } catch (error) {
    if (error instanceof BenefitAdminError) {
      return res
        .status(error.status)
        .json({ message: error.message, code: error.code, ...error.extra });
    }
    console.error("Error en administración de beneficios:", error);
    return res.status(500).json({ message: "Error interno", code: "INTERNAL_ERROR" });
  }
};

const idOf = (req) => toInteger(req.params.id, "id");

exports.dashboard = handle(() => report.getDashboard(), { needsSchema: false });

exports.purchases = handle(async (req) => {
  const { eventId, ...filters } = parseFilters(req.query, {
    eventId: "id",
    purchaseId: "id",
    subscriptionId: "id",
    dni: "dni",
    benefitStatus: report.PURCHASE_STATUSES,
    validated: "boolean",
    reason: "code",
    diagnosis: report.DIAGNOSES,
    requiresReview: "boolean",
    from: "dayStart",
    to: "dayEnd",
  });
  const page = parsePage(req.query);
  const { event } = await admin.requireCurrentEvent(eventId);

  return { event, ...(await report.listPurchases(event.id, filters, page)) };
});

// ---------- reprocesamiento ----------

const TARGET_FIELDS = ["eventId", "purchaseId", "clientId", "dni", "afterPurchaseId"];

function parseTarget(body) {
  const target = parseFilters(body, {
    eventId: "id",
    purchaseId: "id",
    clientId: "id",
    dni: "dni",
    afterPurchaseId: "id",
  });

  if (!target.eventId) {
    throw new BenefitAdminError(400, "EVENT_ID_REQUIRED", "eventId es obligatorio");
  }
  const scopes = ["purchaseId", "clientId", "dni"].filter((key) => target[key]);
  if (scopes.length !== 1) {
    throw new BenefitAdminError(
      400,
      "INVALID_TARGET",
      "Indica solo uno: purchaseId, clientId o dni"
    );
  }
  return target;
}

exports.preview = handle((req) =>
  admin.previewReprocess(parseTarget(parseBody(req.body, TARGET_FIELDS)))
);

exports.reprocess = handle((req) => {
  const body = parseBody(req.body, [...TARGET_FIELDS, "reason"]);
  return admin.executeReprocess(parseTarget(body), {
    adminId: req.user.id,
    reason: parseReason(body.reason),
  });
});

// ---------- tareas ----------

exports.tasks = handle((req) =>
  admin.listTasks(
    parseFilters(req.query, {
      status: ["PENDING", "RUNNING", "DONE", "REVIEW", "SKIPPED", "FAILED"],
      outcome: "code",
      eventId: "id",
      subscriptionId: "id",
      clientId: "id",
      dni: "dni",
    }),
    parsePage(req.query)
  )
);

exports.task = handle((req) => admin.getTask(idOf(req)));

exports.retryTask = handle((req) => {
  const body = parseBody(req.body, ["eventId", "reason"]);
  return admin.retryTask(idOf(req), {
    eventId: toInteger(body.eventId, "eventId"),
    adminId: req.user.id,
    reason: parseReason(body.reason),
  });
});

// ---------- revisiones ----------

exports.reviews = handle((req) =>
  admin.listReviews(
    parseFilters(req.query, {
      status: ["OPEN", "RESOLVED", "DISMISSED"],
      reason: "code",
      eventId: "id",
      purchaseId: "id",
      clientId: "id",
      dni: "dni",
      recurred: "boolean",
    }),
    parsePage(req.query)
  )
);

exports.review = handle((req) => admin.getReview(idOf(req)));

exports.closeReview = handle((req) => {
  const body = parseBody(req.body, ["status", "note"]);
  if (!["RESOLVED", "DISMISSED"].includes(body.status)) {
    throw new BenefitAdminError(
      400,
      "INVALID_PARAMETER",
      "status: RESOLVED o DISMISSED",
      { field: "status" }
    );
  }
  return admin.changeReview(idOf(req), {
    status: body.status,
    adminId: req.user.id,
    note: parseReason(body.note, "note"),
  });
});

exports.reopenReview = handle((req) => {
  const body = parseBody(req.body, ["note"]);
  return admin.changeReview(idOf(req), {
    status: "OPEN",
    adminId: req.user.id,
    note: parseReason(body.note, "note"),
  });
});

// ---------- avisos y auditoría ----------

exports.notifications = handle((req) =>
  admin.listNotifications(
    parseFilters(req.query, {
      status: ["PENDING", "SENDING", "SENT", "FAILED", "UNCERTAIN", "SKIPPED"],
      eventId: "id",
      clientId: "id",
      purchaseId: "id",
    }),
    parsePage(req.query)
  )
);

exports.retryNotification = handle((req) => {
  const body = parseBody(req.body, ["reason"]);
  return admin.retryNotification(idOf(req), {
    adminId: req.user.id,
    reason: parseReason(body.reason),
  });
});

exports.audits = handle((req) =>
  admin.listAudits(
    parseFilters(req.query, {
      action: "code",
      adminId: "id",
      eventId: "id",
      targetType: ["EVENT", "PURCHASE", "CLIENT", "TASK", "REVIEW", "SUBSCRIPTION", "NOTIFICATION"],
      targetId: "id",
    }),
    parsePage(req.query)
  )
);
