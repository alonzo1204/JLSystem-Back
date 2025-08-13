const { Op } = require("sequelize");
const Plan = require("../models/plan");
const Client = require("../models/client");
const Subscription = require("../models/subscription");
const { addInterval } = require("../utils/subscriptionDate");

// Crear suscripción para clientId y planId/planCode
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

    // Regla: solo una activa a la vez
    await Subscription.update(
      { status: "canceled", autoRenew: false, canceledAt: new Date() },
      { where: { clientId, status: "active", endAt: { [Op.gte]: new Date() } } }
    );

    const sub = await Subscription.create({
      clientId,
      planId: plan.id,
      startAt: start,
      endAt: end,
      status: "active",
      autoRenew: true,
    });

    res.json({ message: "Suscripción creada", subscription: sub });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "Error al crear suscripción" });
  }
};

exports.listByClient = async (req, res) => {
  try {
    const { id } = req.params; // clientId
    const subs = await Subscription.findAll({
      where: { clientId: id },
      include: [{ model: Plan }],
      order: [["startAt", "DESC"]],
    });
    res.json(subs);
  } catch (err) {
    res.status(500).json({ message: "Error al listar suscripciones" });
  }
};

exports.getActiveByClient = async (req, res) => {
  try {
    const { id } = req.params; // clientId
    const now = new Date();
    const sub = await Subscription.findOne({
      where: {
        clientId: id,
        status: "active",
        startAt: { [Op.lte]: now },
        endAt: { [Op.gte]: now },
      },
      include: [{ model: Plan }],
    });
    if (!sub)
      return res.status(404).json({ message: "Sin suscripción activa" });
    res.json(sub);
  } catch (err) {
    res.status(500).json({ message: "Error al obtener suscripción" });
  }
};

exports.cancel = async (req, res) => {
  try {
    const { id } = req.params;
    const sub = await Subscription.findByPk(id);
    if (!sub) return res.status(404).json({ message: "No encontrada" });
    await sub.update({
      status: "canceled",
      autoRenew: false,
      canceledAt: new Date(),
    });
    res.json({ message: "Suscripción cancelada" });
  } catch (err) {
    res.status(500).json({ message: "Error al cancelar" });
  }
};

exports.renew = async (req, res) => {
  try {
    const { id } = req.params;
    const sub = await Subscription.findByPk(id, { include: [Plan] });
    if (!sub) return res.status(404).json({ message: "No encontrada" });

    const newEnd = addInterval(
      sub.endAt,
      sub.Plan.interval,
      sub.Plan.intervalCount
    );
    await sub.update({ endAt: newEnd, status: "active" });
    res.json({ message: "Renovada", endAt: newEnd });
  } catch (err) {
    res.status(500).json({ message: "Error al renovar" });
  }
};

// 1) Listar TODAS las suscripciones (con filtros)  [ADMIN]
exports.listAll = async (req, res) => {
  try {
    const {
      status, // "active" | "canceled" | "expired"
      q, // búsqueda por cliente: nombre, apellido, email, dni
      limit = 50,
      offset = 0,
      order = "DESC", // por fecha de inicio
    } = req.query;

    const now = new Date();
    const where = {};

    if (status === "active") {
      Object.assign(where, {
        status: "active",
        startAt: { [Op.lte]: now },
        endAt: { [Op.gte]: now },
      });
    } else if (status === "canceled") {
      where.status = "canceled";
    } else if (status === "expired") {
      Object.assign(where, {
        status: { [Op.ne]: "canceled" },
        endAt: { [Op.lt]: now },
      });
    }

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

    res.json(rows);
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "Error al listar suscripciones" });
  }
};

// 2) Listar CLIENTES que tienen al menos una suscripción (opcional filtrar por estado) [ADMIN]
exports.listClientsWithSubscriptions = async (req, res) => {
  try {
    const now = new Date();

    const activeSubs = await Subscription.findAll({
      where: {
        status: "active",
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

    res.json(activeSubs);
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "Error al listar suscripciones activas" });
  }
};



// 3) Actualizar/editar una suscripción (cambiar plan/fechas/estado/autoRenew) [ADMIN]
exports.update = async (req, res) => {
  try {
    const { id } = req.params;
    const {
      planId,
      planCode,
      startAt,
      status, // "active" | "canceled"
      autoRenew, // boolean
      recalcEnd = false, // si true, recalcula endAt (útil al cambiar plan o startAt)
    } = req.body;

    const sub = await Subscription.findByPk(id, { include: [Plan] });
    if (!sub)
      return res.status(404).json({ message: "Suscripción no encontrada" });

    // Cambiar plan (por id o code)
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

    if (status && ["active", "canceled"].includes(status)) {
      sub.status = status;
      if (status === "canceled") {
        sub.autoRenew = false;
        sub.canceledAt = new Date();
      } else {
        sub.canceledAt = null;
      }
    }

    // Recalcular endAt si corresponde
    if (recalcEnd || planId || planCode || startAt) {
      const base = sub.startAt || new Date();
      const plan = sub.Plan || (await Plan.findByPk(sub.planId));
      sub.endAt = addInterval(base, plan.interval, plan.intervalCount);
    }

    await sub.save();
    res.json({ message: "Suscripción actualizada", subscription: sub });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "Error al actualizar suscripción" });
  }
};

// 4) Eliminar suscripción (hard delete) [ADMIN]
exports.destroy = async (req, res) => {
  try {
    const { id } = req.params;
    const sub = await Subscription.findByPk(id);
    if (!sub)
      return res.status(404).json({ message: "Suscripción no encontrada" });
    await sub.destroy();
    res.json({ message: "Suscripción eliminada" });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "Error al eliminar suscripción" });
  }
};

// 5) Listar sólo canceladas (atajo; equivalente a ?status=canceled) [ADMIN]
exports.listCanceled = async (req, res) => {
  try {
    const canceledSubs = await Subscription.findAll({
      where: {
        status: "canceled",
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
      order: [["createdAt", "DESC"]],
    });

    res.json(canceledSubs);
  } catch (error) {
    console.error("Error listing canceled subscriptions:", error);
    res.status(500).json({ error: "Error listing canceled subscriptions" });
  }
};