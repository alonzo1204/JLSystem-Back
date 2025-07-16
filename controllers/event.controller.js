const Event = require("../models/event");
const User = require("../models/user");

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
    order: [["id", "DESC"]], // más recientes primero
  });
  res.json(events);
};

exports.findOne = async (req, res) => {
  const event = await Event.findByPk(req.params.id);
  if (!event) return res.status(404).json({ msg: "Not found" });
  res.json(event);
};

exports.update = async (req, res) => {
  try {
    const [rows] = await Event.update(req.body, {
      where: { id: req.params.id },
    });

    if (!rows) {
      return res.status(404).json({ msg: "Not found" });
    }

    // Luego de actualizar, obtengo la lista completa ordenada por ID ascendente
    const allEvents = await Event.findAll({
      order: [["id", "ASC"]],
    });

    res.json({
      msg: "Updated",
      data: allEvents,
    });
  } catch (error) {
    console.error("Error al actualizar el evento:", error);
    res.status(500).json({ error: "Error interno al actualizar" });
  }
};

exports.remove = async (req, res) => {
  try {
    const rows = await Event.destroy({ where: { id: req.params.id } });

    if (rows) {
      return res.json({ msg: "Deleted" });
    } else {
      return res.status(404).json({ msg: "Event not found" });
    }
  } catch (error) {
    // Si hay error por claves foráneas (usuarios registrados, etc.)
    if (error.name === "SequelizeForeignKeyConstraintError") {
      return res.status(409).json({
        error:
          "No se puede eliminar el evento porque tiene usuarios registrados.",
      });
    }

    // Otros errores (desconocidos)
    console.error("Error al eliminar el evento:", error);
    return res.status(500).json({
      error: "Error interno al eliminar el evento. Intenta nuevamente.",
    });
  }
};

exports.findPublicList = async (_, res) => {
  try {
    const events = await Event.findAll({
      where: { status: true },
      order: [["id", "DESC"]],
      attributes: ["id", "name", "eventCode", "imageUrl"],
    });
    res.json(events);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
};

exports.getAvailableTickets = async (req, res) => {
  try {
    const eventId = req.params.id;

    // Buscar evento
    const event = await Event.findByPk(eventId, {
      attributes: [
        "id",
        "imageUrl",
        "eventCode",
        "ticketCount",
        "endDate",
        "price",
        "name",
      ],
    });

    if (!event) {
      return res.status(404).json({ error: "Evento no encontrado" });
    }

    // Sumar los tickets comprados por los usuarios
    const totalVendidos =
      (await User.sum("ticketsBought", { where: { eventId } })) || 0;

    const disponibles = Math.max(event.ticketCount - totalVendidos, 0); // nunca negativo

    res.json({
      id: event.id,
      eventCode: event.eventCode,
      name: event.name,
      imageUrl: event.imageUrl,
      endDate: event.endDate,
      price: event.price,
      totalTickets: event.ticketCount,
      vendidos: totalVendidos,
      disponibles,
    });
  } catch (err) {
    res
      .status(500)
      .json({ error: "Error al obtener disponibilidad", details: err.message });
  }
};
