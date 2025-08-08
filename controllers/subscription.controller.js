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
    if (!client) return res.status(404).json({ message: "Cliente no encontrado" });

    const plan = planId
      ? await Plan.findByPk(planId)
      : await Plan.findOne({ where: { code: planCode, isActive: true }});
    if (!plan) return res.status(404).json({ message: "Plan no encontrado o inactivo" });

    const start = startAt ? new Date(startAt) : new Date();
    const end = addInterval(start, plan.interval, plan.intervalCount);

    // Regla: solo una activa a la vez
    await Subscription.update(
      { status: "canceled", autoRenew: false, canceledAt: new Date() },
      { where: { clientId, status: "active", endAt: { [Op.gte]: new Date() } } }
    );

    const sub = await Subscription.create({
      clientId, planId: plan.id, startAt: start, endAt: end, status: "active", autoRenew: true
    });

    res.json({ message: "Suscripción creada", subscription: sub });
  } catch (err) { console.error(err); res.status(500).json({ message: "Error al crear suscripción" }); }
};

exports.listByClient = async (req, res) => {
  try {
    const { id } = req.params; // clientId
    const subs = await Subscription.findAll({
      where: { clientId: id },
      include: [{ model: Plan }],
      order: [["startAt","DESC"]]
    });
    res.json(subs);
  } catch (err) { res.status(500).json({ message: "Error al listar suscripciones" }); }
};

exports.getActiveByClient = async (req, res) => {
  try {
    const { id } = req.params; // clientId
    const now = new Date();
    const sub = await Subscription.findOne({
      where: { clientId: id, status: "active", startAt: { [Op.lte]: now }, endAt: { [Op.gte]: now } },
      include: [{ model: Plan }]
    });
    if (!sub) return res.status(404).json({ message: "Sin suscripción activa" });
    res.json(sub);
  } catch (err) { res.status(500).json({ message: "Error al obtener suscripción" }); }
};

exports.cancel = async (req, res) => {
  try {
    const { id } = req.params;
    const sub = await Subscription.findByPk(id);
    if (!sub) return res.status(404).json({ message: "No encontrada" });
    await sub.update({ status: "canceled", autoRenew: false, canceledAt: new Date() });
    res.json({ message: "Suscripción cancelada" });
  } catch (err) { res.status(500).json({ message: "Error al cancelar" }); }
};

exports.renew = async (req, res) => {
  try {
    const { id } = req.params;
    const sub = await Subscription.findByPk(id, { include: [ Plan ] });
    if (!sub) return res.status(404).json({ message: "No encontrada" });

    const newEnd = addInterval(sub.endAt, sub.Plan.interval, sub.Plan.intervalCount);
    await sub.update({ endAt: newEnd, status: "active" });
    res.json({ message: "Renovada", endAt: newEnd });
  } catch (err) { res.status(500).json({ message: "Error al renovar" }); }
};
