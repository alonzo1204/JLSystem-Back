// controllers/subscription.controller.js
const { Op } = require("sequelize");

const Plan = require("../models/plan");
const Client = require("../models/client");
const Subscription = require("../models/subscription");

const { addInterval } = require("../utils/subscriptionDate");
const { cancelOverlappingActives } = require("../utils/subscriptions");

const {
  activateFromValidation,
  normalizeByTime,
  cancelNow,
} = require("../utils/subscriptionStates");

const {
  autoEnrollSubscribersForEvent, // disponible si lo usas en otros flujos
  autoEnrollSubscriberIntoEligibleEvents, // 👉 se usa aquí (clientId)
} = require("../services/autoEnroll.service");

/**
 * Crear suscripción: queda pendiente de validación
 */
exports.create = async (req, res) => {
  try {
    const { clientId, planId, planCode, startAt } = req.body;

    const client = await Client.findByPk(clientId);
    if (!client)
      return res.status(404).json({ message: "Cliente no encontrado" });

    const plan = planId
      ? await Plan.findByPk(planId)
      : await Plan.findOne({ where: { code: planCode, isActive: true } });

    if (!plan)
      return res.status(404).json({ message: "Plan no encontrado o inactivo" });

    const start = startAt ? new Date(startAt) : new Date();
    const end = addInterval(start, plan.interval, plan.intervalCount);

    // Importante: NO cancelar las activas aquí; se hace al validar el pago.
    const sub = await Subscription.create({
      clientId,
      planId: plan.id,
      startAt: start,
      endAt: end,
      status: "pending_validation",
      paymentValidated: false,
      autoRenew: true,
      receiptImageUrl: receiptImageUrl || paymentImageUrl || imgUrl || null,
    });

    return res.json({
      message: "Suscripción creada (pendiente de validación)",
      subscription: sub,
    });
  } catch (err) {
    console.error("create error:", err);
    return res.status(500).json({ message: "Error al crear suscripción" });
  }
};

/**
 * Listar suscripciones de un cliente (histórico)
 */
exports.listByClient = async (req, res) => {
  try {
    const { id } = req.params; // clientId
    const subs = await Subscription.findAll({
      where: { clientId: id },
      include: [{ model: Plan }],
      order: [["startAt", "DESC"]],
    });
    return res.json(subs);
  } catch (err) {
    console.error("listByClient error:", err);
    return res.status(500).json({ message: "Error al listar suscripciones" });
  }
};

/**
 * Obtener la suscripción vigente de un cliente (activa o en gracia)
 */
exports.getActiveByClient = async (req, res) => {
  try {
    const clientId = Number(req.params.id);
    if (!Number.isFinite(clientId)) {
      return res.status(400).json({ message: "ID inválido" });
    }

    const now = new Date();
    const sub = await Subscription.findOne({
      where: {
        clientId,
        startAt: { [Op.lte]: now },
        endAt: { [Op.gte]: now },
        status: { [Op.in]: ["active", "canceled_grace"] },
      },
      include: [{ model: Plan }],
      order: [
        ["endAt", "DESC"],
        ["createdAt", "DESC"],
      ],
    });

    if (!sub)
      return res.status(404).json({ message: "Sin suscripción vigente" });
    return res.json(sub);
  } catch (err) {
    console.error("getActiveByClient error:", err);
    return res.status(500).json({ message: "Error al obtener suscripción" });
  }
};

/**
 * Cancelar (decide gracia vs expirada según endAt)
 */
exports.cancel = async (req, res) => {
  try {
    const { id } = req.params;
    const sub = await Subscription.findByPk(id);
    if (!sub) return res.status(404).json({ message: "No encontrada" });

    const raw = (req.body?.reason ?? "").toString().trim();
    const reason = raw.slice(0, 500);
    const stamped = reason
      ? `[Cancelacion] ${reason}${sub.notes ? `\n${sub.notes}` : ""}`
      : sub.notes;

    cancelNow(sub); // establece canceled_grace o canceled_expired
    sub.paymentValidated = false; // ya no validada
    sub.notes = stamped;

    await sub.save();
    return res.json({ message: "Suscripción cancelada", subscription: sub });
  } catch (err) {
    console.error("cancel error:", err);
    return res.status(500).json({ message: "Error al cancelar" });
  }
};

/**
 * Renovar: genera siguiente ventana y vuelve a pending_validation
 */
exports.renew = async (req, res) => {
  try {
    const { id } = req.params;
    const sub = await Subscription.findByPk(id, { include: [Plan] });
    if (!sub) return res.status(404).json({ message: "No encontrada" });

    // Nueva ventana comienza al terminar la actual
    const baseStart = new Date(sub.endAt);
    const newEnd = addInterval(
      baseStart,
      sub.Plan.interval,
      sub.Plan.intervalCount
    );

    await sub.update({
      startAt: baseStart,
      endAt: newEnd,
      status: "pending_validation",
      paymentValidated: false,
      autoRenew: true,
      canceledAt: null,
      receiptImageUrl: receiptImageUrl || paymentImageUrl || imgUrl || null,
    });

    return res.json({
      message: "Renovación creada (pendiente de validación)",
      subscription: sub,
    });
  } catch (err) {
    console.error("renew error:", err);
    return res.status(500).json({ message: "Error al renovar" });
  }
};

/**
 * Listado general con filtros (admin)
 */
exports.listAll = async (req, res) => {
  try {
    const {
      status,
      q,
      limit = 50,
      offset = 0,
      order = "DESC",
      paymentValidated,
    } = req.query;

    const now = new Date();
    const where = {};

    if (
      [
        "pending_validation",
        "active",
        "past_due",
        "canceled_grace",
        "canceled_expired",
      ].includes(status)
    ) {
      where.status = status;
    } else if (status === "expired") {
      Object.assign(where, { endAt: { [Op.lt]: now } });
    }

    if (paymentValidated === "true") where.paymentValidated = true;
    if (paymentValidated === "false") where.paymentValidated = false;

    const clientWhere = q
      ? {
          [Op.or]: [
            { firstName: { [Op.iLike]: `%${q}%` } },
            { lastName: { [Op.iLike]: `%${q}%` } },
            { email: { [Op.iLike]: `%${q}%` } },
            { dni: { [Op.iLike]: `%${q}%` } },
          ],
        }
      : undefined;

    const rows = await Subscription.findAndCountAll({
      where,
      include: [
        {
          model: Client,
          attributes: ["id", "firstName", "lastName", "email", "dni"],
          where: clientWhere,
          required: true,
        },
        {
          model: Plan,
          attributes: ["id", "name", "code", "interval", "intervalCount"],
        },
      ],
      order: [["startAt", order]],
      limit: Number(limit),
      offset: Number(offset),
    });

    return res.json(rows);
  } catch (err) {
    console.error("listAll error:", err);
    return res.status(500).json({ message: "Error al listar suscripciones" });
  }
};

/**
 * Activas (para tu card "Suscripciones Activas")
 * Si quieres incluir en gracia, cambia a: status: { [Op.in]: ['active','canceled_grace'] }
 */
exports.listClientsWithSubscriptions = async (req, res) => {
  try {
    const now = new Date();
    const activeSubs = await Subscription.findAll({
      where: {
        status: { [Op.in]: ["active"] },
        paymentValidated: true,
        startAt: { [Op.lte]: now },
        endAt: { [Op.gte]: now },
      },
      include: [
        {
          model: Plan,
          attributes: [
            "id",
            "code",
            "name",
            "interval",
            "intervalCount",
            "price",
            "currency",
            "isActive",
            "createdAt",
            "updatedAt",
          ],
        },
        {
          model: Client,
          attributes: ["id", "firstName", "lastName", "email", "dni"],
        },
      ],
      order: [["startAt", "DESC"]],
    });

    return res.json(activeSubs);
  } catch (err) {
    console.error("listClientsWithSubscriptions error:", err);
    return res
      .status(500)
      .json({ message: "Error al listar suscripciones activas" });
  }
};

/**
 * Pendientes (para tu card "Suscripciones Pendientes")
 */
exports.listClientsWithPendingSubscriptions = async (req, res) => {
  try {
    const now = new Date();
    const pendingSubs = await Subscription.findAll({
      where: {
        status: "pending_validation",
        paymentValidated: false,
        startAt: { [Op.lte]: now },
        endAt: { [Op.gte]: now },
      },
      include: [
        {
          model: Plan,
          attributes: [
            "id",
            "code",
            "name",
            "interval",
            "intervalCount",
            "price",
            "currency",
            "isActive",
            "createdAt",
            "updatedAt",
          ],
        },
        {
          model: Client,
          attributes: ["id", "firstName", "lastName", "email", "dni"],
        },
      ],
      order: [["startAt", "DESC"]],
    });

    return res.json(pendingSubs);
  } catch (err) {
    console.error("listClientsWithPendingSubscriptions error:", err);
    return res
      .status(500)
      .json({ message: "Error al listar suscripciones pendientes" });
  }
};

/**
 * Update genérico (cambio de plan/fechas/estado/autoRenew)
 * Si te llega status = 'canceled', convertimos a canceled_grace / canceled_expired.
 */
exports.update = async (req, res) => {
  try {
    const { id } = req.params;
    const {
      planId,
      planCode,
      startAt,
      status, // 'active' | 'canceled'
      autoRenew, // boolean
      recalcEnd = false,
    } = req.body;

    const sub = await Subscription.findByPk(id, { include: [Plan] });
    if (!sub)
      return res.status(404).json({ message: "Suscripción no encontrada" });

    // Cambiar plan
    if (planId || planCode) {
      const plan = planId
        ? await Plan.findByPk(planId)
        : await Plan.findOne({ where: { code: planCode, isActive: true } });
      if (!plan)
        return res
          .status(404)
          .json({ message: "Plan no encontrado o inactivo" });
      sub.planId = plan.id;
      sub.Plan = plan;
    }

    if (startAt) sub.startAt = new Date(startAt);
    if (typeof autoRenew === "boolean") sub.autoRenew = autoRenew;

    if (status === "active") {
      sub.status = "active";
      sub.canceledAt = null;
    } else if (status === "canceled") {
      cancelNow(sub); // decide grace/expired
    }

    // Recalcular endAt si corresponde
    if (recalcEnd || planId || planCode || startAt) {
      const base = sub.startAt || new Date();
      const plan = sub.Plan || (await Plan.findByPk(sub.planId));
      sub.endAt = addInterval(base, plan.interval, plan.intervalCount);
    }
    if (typeof (receiptImageUrl ?? paymentImageUrl ?? imgUrl) !== "undefined") {
      sub.receiptImageUrl =
        receiptImageUrl || paymentImageUrl || imgUrl || null;
    }
    await sub.save();
    await sub.reload({ include: [Plan, Client] });
    // Auto-enroll (con clientId correcto)
    if (typeof autoEnrollSubscriberIntoEligibleEvents === "function") {
      setImmediate(() => autoEnrollSubscriberIntoEligibleEvents(sub.clientId));
    }

    return res.json({ message: "Suscripción actualizada", subscription: sub });
  } catch (err) {
    console.error("update error:", err);
    return res.status(500).json({ message: "Error al actualizar suscripción" });
  }
};

/**
 * Eliminar (hard delete)
 */
exports.destroy = async (req, res) => {
  try {
    const { id } = req.params;
    const sub = await Subscription.findByPk(id);
    if (!sub)
      return res.status(404).json({ message: "Suscripción no encontrada" });

    await sub.destroy();
    return res.json({ message: "Suscripción eliminada" });
  } catch (err) {
    console.error("destroy error:", err);
    return res.status(500).json({ message: "Error al eliminar suscripción" });
  }
};

/**
 * Canceled list (ambas: en gracia y expirada)
 */
exports.listCanceled = async (req, res) => {
  try {
    const canceledSubs = await Subscription.findAll({
      where: { status: { [Op.in]: ["canceled_grace", "canceled_expired"] } },
      include: [
        {
          model: Plan,
          attributes: [
            "id",
            "code",
            "name",
            "interval",
            "intervalCount",
            "price",
            "currency",
            "isActive",
            "createdAt",
            "updatedAt",
          ],
        },
        {
          model: Client,
          attributes: ["id", "firstName", "lastName", "email", "dni"],
        },
      ],
      order: [["createdAt", "DESC"]],
    });

    return res.json(canceledSubs);
  } catch (error) {
    console.error("listCanceled error:", error);
    return res
      .status(500)
      .json({ error: "Error listing canceled subscriptions" });
  }
};

/**
 * Validar pago -> activar + auto-enrolar + cancelar solapadas
 */
// controllers/subscription.controller.js

exports.validatePayment = async (req, res) => {
  try {
    const { id } = req.params;

    // 👇 Incluye Plan y Client desde el inicio
    let sub = await Subscription.findByPk(id, { include: [Plan, Client] });
    if (!sub)
      return res.status(404).json({ message: "Suscripción no encontrada" });

    // Normaliza por si ya venció
    normalizeByTime(sub);
    if (sub.status === "canceled_expired") {
      return res
        .status(400)
        .json({ message: "La suscripción ya está vencida" });
    }

    // Activa y marca pago validado
    activateFromValidation(sub);
    await sub.save();

    // Cancela activas solapadas del mismo cliente
    await cancelOverlappingActives(sub.clientId, sub.id);

    // 🔄 Vuelve a cargar con includes (por si algo cambió)
    await sub.reload({ include: [Plan, Client] });

    // Auto-enrolar a eventos elegibles
    if (typeof autoEnrollSubscriberIntoEligibleEvents === "function") {
      setImmediate(() => autoEnrollSubscriberIntoEligibleEvents(sub.clientId));
    }

    return res.json({
      message: "Pago validado y suscripción activada",
      subscription: sub,
    });
  } catch (err) {
    console.error("validatePayment error:", err);
    return res.status(500).json({ message: "Error al validar pago" });
  }
};
