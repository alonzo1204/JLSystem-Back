const Event = require('../models/event');

exports.create = async (req, res) => {
  try {
    const event = await Event.create(req.body);
    res.status(201).json(event);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
};

exports.findAll = async (_, res) => {
  const events = await Event.findAll({
    order: [['id', 'ASC']] // más recientes primero
  });
  res.json(events);
};

exports.findOne = async (req, res) => {
  const event = await Event.findByPk(req.params.id);
  if (!event) return res.status(404).json({ msg: 'Not found' });
  res.json(event);
};

exports.update = async (req, res) => {
  const [rows] = await Event.update(req.body, { where: { id: req.params.id } });
  rows ? res.json({ msg: 'Updated' }) : res.status(404).json({ msg: 'Not found' });
};

exports.remove = async (req, res) => {
  const rows = await Event.destroy({ where: { id: req.params.id } });
  rows ? res.json({ msg: 'Deleted' }) : res.status(404).json({ msg: 'Not found' });
};

exports.findPublicList = async (_, res) => {
  try {
    const events = await Event.findAll({
      attributes: ['id', 'eventCode', 'imageUrl']
    });
    res.json(events);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
};
