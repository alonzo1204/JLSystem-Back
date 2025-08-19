const Plan = require("../models/plan");
const { Op } = require("sequelize");

exports.create = async (req, res) => {
  try {
    const plan = await Plan.create(req.body);
    res.json({ message: "Plan creado", plan });
  } catch (err) { res.status(500).json({ message: err.message }); }
};

exports.list = async (req, res) => {
  try {
    const { all } = req.query; // ?all=true para ver inactivos
    const where = all ? {} : { isActive: true };
    const plans = await Plan.findAll({ where, order: [["price","ASC"]] });
    res.json(plans);
  } catch (err) { res.status(500).json({ message: err.message }); }
};

exports.update = async (req, res) => {
  try {
    const { id } = req.params;
    const [n] = await Plan.update(req.body, { where: { id }});
    if (!n) return res.status(404).json({ message: "Plan no encontrado o sin cambios" });
    res.json({ message: "Plan actualizado" });
  } catch (err) { res.status(500).json({ message: err.message }); }
};

exports.toggle = async (req, res) => {
  try {
    const { id } = req.params;
    const plan = await Plan.findByPk(id);
    if (!plan) return res.status(404).json({ message: "No encontrado" });
    await plan.update({ isActive: !plan.isActive });
    res.json({ message: "Estado actualizado", isActive: plan.isActive });
  } catch (err) { res.status(500).json({ message: err.message }); }
};

exports.delete = async (req, res) => {
  try {
    const { id } = req.params;
    const deleted = await Plan.destroy({ where: { id } });
    if (!deleted) return res.status(404).json({ message: "Plan no encontrado" });
    res.json({ message: "Plan eliminado" });
  } catch (err) {
    res.status(500).json({ message: err.message });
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
    res.status(500).json({ message: err.message });
  }
};

exports.getById = async (req, res) => {
  try {
    const { id } = req.params;
    const plan = await Plan.findByPk(id);
    if (!plan) return res.status(404).json({ message: "Plan no encontrado" });
    res.json(plan);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};