const User = require("../models/user");
const Event = require("../models/event");

exports.create = async (req, res) => {
  try {
    const user = await User.create(req.body);

    // Obtener el eventCode del evento asociado
    const event = await Event.findByPk(user.eventId, {
      attributes: ["eventCode"],
    });

    // Convertir el usuario a JSON plano
    const plainUser = user.toJSON();
    plainUser.eventCode = event?.eventCode;
    delete plainUser.eventId; // Opcional: ocultar eventId si quieres aún más limpio

    res.status(201).json(plainUser);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
};

exports.findAll = async (_, res) => {
  const users = await User.findAll({
    include: ["event"],
    order: [["id", "ASC"]],
  });
  res.json(users);
};
exports.findOne = async (req, res) => {
  const user = await User.findByPk(req.params.id, { include: ["event"] });
  if (!user) return res.status(404).json({ msg: "Not found" });
  res.json(user);
};

exports.update = async (req, res) => {
  const [rows] = await User.update(req.body, { where: { id: req.params.id } });
  rows
    ? res.json({ msg: "Updated" })
    : res.status(404).json({ msg: "Not found" });
};

exports.remove = async (req, res) => {
  const rows = await User.destroy({ where: { id: req.params.id } });
  rows
    ? res.json({ msg: "Deleted" })
    : res.status(404).json({ msg: "Not found" });
};

exports.getCodeByDni = async (req, res) => {
  const { dni } = req.params;

  try {
    const user = await User.findOne({ where: { dni } });

    if (!user) {
      return res.status(404).json({ msg: "Usuario no encontrado" });
    }

    if (!user.status) {
      return res.status(403).json({ msg: "Usuario aún no validado" });
    }

    res.json({ code: user.code });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
};

exports.findUsersByEventCode = async (req, res) => {
  const { code } = req.params;

  try {
    const event = await Event.findOne({ where: { eventCode: code } });
    if (!event) return res.status(404).json({ msg: "Event not found" });

    // 1. Obtener todos los usuarios por evento
    const users = await User.findAll({
      where: { eventId: event.id },
      include: [
        {
          model: Event,
          attributes: ["eventCode"],
          as: "event",
        },
      ],
      order: [["id", "DESC"]],
    });

    // 2. Agrupar por DNI
    const groupMap = new Map();
    for (const user of users) {
      const dni = user.dni;
      if (!groupMap.has(dni)) {
        groupMap.set(dni, []);
      }
      groupMap.get(dni).push(user);
    }

    // 3. Ordenar los grupos por ID más reciente dentro del grupo
    const sortedGroups = [...groupMap.values()].sort((a, b) => {
      const maxIdA = Math.max(...a.map((u) => u.id));
      const maxIdB = Math.max(...b.map((u) => u.id));
      return maxIdB - maxIdA; // descendente
    });

    // 4. Aplanar grupos
    const sortedUsers = sortedGroups.flat();

    // 5. Formatear con eventCode arriba
    const result = sortedUsers.map((user) => {
      const { event, ...rest } = user.toJSON();
      return {
        ...rest,
        eventCode: event?.eventCode || null,
      };
    });

    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
};
