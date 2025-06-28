const User = require('../models/user');
const Event = require('../models/event');

exports.create = async (req, res) => {
  try {
    const user = await User.create(req.body);
    res.status(201).json(user);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
};

exports.findAll = async (_, res) => {
  const users = await User.findAll({ include: ['event'] });
  res.json(users);
};

exports.findOne = async (req, res) => {
  const user = await User.findByPk(req.params.id, { include: ['event'] });
  if (!user) return res.status(404).json({ msg: 'Not found' });
  res.json(user);
};

exports.update = async (req, res) => {
  const [rows] = await User.update(req.body, { where: { id: req.params.id } });
  rows ? res.json({ msg: 'Updated' }) : res.status(404).json({ msg: 'Not found' });
};

exports.remove = async (req, res) => {
  const rows = await User.destroy({ where: { id: req.params.id } });
  rows ? res.json({ msg: 'Deleted' }) : res.status(404).json({ msg: 'Not found' });
};

exports.getCodeByDni = async (req, res) => {
  const { dni } = req.params;
  try {
    const user = await User.findOne({ where: { dni } });
    if (!user) return res.status(404).json({ msg: 'User not found' });
    res.json({ code: user.code });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
};
