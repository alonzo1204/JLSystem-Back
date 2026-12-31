const Plan = require("../models/plan");
const Subscription = require("../models/subscription");

const conflict = (code, message) =>
  Object.assign(new Error(message), { status: 409, code });

// Los errores previstos llevan status; de los demás no se envía el detalle
const fail = (res, err) => {
  if (err.status) {
    return res.status(err.status).json({ message: err.message, code: err.code });
  }
  console.error("Error en planes:", err);
  return res.status(500).json({ message: "Error interno" });
};

// Bloquea el plan: ninguna suscripción nueva puede referirlo entretanto
async function lockPlan(id, transaction) {
  const plan = await Plan.findByPk(id, {
    transaction,
    lock: transaction.LOCK.UPDATE,
  });
  const subscriptions = plan
    ? await Subscription.count({ where: { planId: plan.id }, transaction })
    : 0;
  return { plan, subscriptions };
}

exports.create = async (req, res) => {
  try {
    const plan = await Plan.create(req.body);
    res.json({ message: "Plan creado", plan });
  } catch (err) { fail(res, err); }
};

exports.list = async (req, res) => {
  try {
    const { all } = req.query; // ?all=true para ver inactivos
    const where = all ? {} : { isActive: true };
    const plans = await Plan.findAll({ where, order: [["price","ASC"]] });
    res.json(plans);
  } catch (err) { fail(res, err); }
};

exports.update = async (req, res) => {
  try {
    const { id } = req.params;
    const found = await Plan.sequelize.transaction(async (transaction) => {
      const { plan, subscriptions } = await lockPlan(id, transaction);
      if (!plan) return false;

      // El intervalo determina los usos y la vigencia de quienes ya lo tienen
      const changesTerms = ["interval", "intervalCount"].some(
        (field) =>
          req.body[field] !== undefined &&
          String(req.body[field]) !== String(plan[field])
      );
      if (changesTerms && subscriptions > 0) {
        throw conflict(
          "PLAN_TERMS_LOCKED",
          "El plan tiene suscripciones: crea otro plan en lugar de cambiar su intervalo."
        );
      }

      const { id: ignoredId, ...values } = req.body;
      await plan.update(values, { transaction });
      return true;
    });

    if (!found) return res.status(404).json({ message: "Plan no encontrado o sin cambios" });
    res.json({ message: "Plan actualizado" });
  } catch (err) { fail(res, err); }
};

exports.toggle = async (req, res) => {
  try {
    const { id } = req.params;
    const plan = await Plan.findByPk(id);
    if (!plan) return res.status(404).json({ message: "No encontrado" });
    await plan.update({ isActive: !plan.isActive });
    res.json({ message: "Estado actualizado", isActive: plan.isActive });
  } catch (err) { fail(res, err); }
};

exports.delete = async (req, res) => {
  try {
    const { id } = req.params;
    const deleted = await Plan.sequelize.transaction(async (transaction) => {
      const { plan, subscriptions } = await lockPlan(id, transaction);
      if (!plan) return false;

      // La base dejaría esas suscripciones sin plan
      if (subscriptions > 0) {
        throw conflict(
          "PLAN_HAS_SUBSCRIPTIONS",
          "El plan tiene suscripciones: desactívalo en lugar de eliminarlo."
        );
      }
      await plan.destroy({ transaction });
      return true;
    });

    if (!deleted) return res.status(404).json({ message: "Plan no encontrado" });
    res.json({ message: "Plan eliminado" });
  } catch (err) {
    fail(res, err);
  }
};

exports.activeList = async (req, res) => {
  try {
    const plans = await Plan.findAll({
      where: { isActive: true },
      order: [["price", "ASC"]],
    });
    res.json(plans);
  } catch (err) {
    fail(res, err);
  }
};

exports.getById = async (req, res) => {
  try {
    const { id } = req.params;
    const plan = await Plan.findByPk(id);
    if (!plan) return res.status(404).json({ message: "Plan no encontrado" });
    res.json(plan);
  } catch (err) {
    fail(res, err);
  }
};