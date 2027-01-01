const service = require("../services/vehicleSubmission.service");
const BrandService = require("../services/brand.service");
const { SELLER_DECLARATION } = require("../utils/sellerDeclaration");
const { validateSubmission } = require("../validators/vehicleSubmission.validator");

const STATUSES = ["PENDING", "APPROVED", "REJECTED"];

const handle = (work) => async (req, res, next) => {
  try {
    await work(req, res);
  } catch (error) {
    if (error.status && error.code) {
      return res.status(error.status).json({ message: error.message, code: error.code });
    }
    if (error.status === 404) return res.status(404).json({ message: error.message });
    return next(error);
  }
};

const badRequest = (res, message) => res.status(400).json({ message });

/** :id debe ser un entero que quepa en la base */
exports.parseId = (req, res, next, value) => {
  const id = Number(value);
  if (!Number.isInteger(id) || id < 1 || id > 2147483647) {
    return badRequest(res, "ID inválido");
  }
  req.submissionId = id;
  return next();
};

/** Sin el compromiso vigente no se recibe el anuncio, aunque se salten el formulario */
const declarationError = (body) =>
  body?.declarationVersion === SELLER_DECLARATION.version
    ? null
    : "Falta aceptar el compromiso de veracidad vigente. Recarga la página, léelo y márcalo para enviar tu moto.";

const originOf = (req) => ({ ip: req.ip, userAgent: req.get("user-agent") });

// ---------- cliente ----------

exports.declaration = (_req, res) => res.json(SELLER_DECLARATION);

exports.listBrands = handle(async (_req, res) => {
  res.json({ brands: BrandService.getBrands() });
});

exports.listMine = handle(async (req, res) => {
  res.json(await service.listMine(req.user.id));
});

exports.create = handle(async (req, res) => {
  const { value, error } = validateSubmission(req.body, BrandService.getBrands());
  if (error) return badRequest(res, error);
  const pending = declarationError(req.body);
  if (pending) return badRequest(res, pending);
  return res.status(201).json(await service.create(req.user.id, value, originOf(req)));
});

exports.update = handle(async (req, res) => {
  const { value, error } = validateSubmission(req.body, BrandService.getBrands());
  if (error) return badRequest(res, error);
  const pending = declarationError(req.body);
  if (pending) return badRequest(res, pending);
  return res.json(await service.update(req.user.id, req.submissionId, value, originOf(req)));
});

exports.withdraw = handle(async (req, res) => {
  res.json(await service.withdraw(req.user.id, req.submissionId));
});

exports.markSeen = handle(async (req, res) => {
  await service.markSeen(req.user.id);
  res.json({ message: "Avisos leídos" });
});

// ---------- administrador ----------

exports.list = handle(async (req, res) => {
  const status = req.query.status ?? "PENDING";
  if (!STATUSES.includes(status)) return badRequest(res, "Estado inválido");
  return res.json(await service.listForAdmin(status));
});

exports.counts = handle(async (_req, res) => {
  res.json(await service.countByStatus());
});

exports.approve = handle(async (req, res) => {
  const revision = req.body?.revision;
  if (!Number.isInteger(revision)) return badRequest(res, "Falta la versión revisada");
  return res.json(await service.approve(req.submissionId, revision, req.user.id));
});

exports.reject = handle(async (req, res) => {
  const { revision, reason } = req.body || {};
  if (!Number.isInteger(revision)) return badRequest(res, "Falta la versión revisada");
  const clean = typeof reason === "string" ? reason.trim() : "";
  if (clean.length < 5 || clean.length > 500) {
    return badRequest(res, "Escribe el motivo del rechazo (entre 5 y 500 caracteres).");
  }
  return res.json(await service.reject(req.submissionId, revision, clean, req.user.id));
});
