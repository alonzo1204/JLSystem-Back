const { Op } = require("sequelize");
const Event = require("../models/event");
const User = require("../models/user");
const ExcelJS = require("exceljs");
const {
  autoEnrollSubscribersForEvent,
} = require("../services/autoEnroll.service");

function shouldAutoEnroll(ev) {
  return ["subs_only", "subs_and_public"].includes(ev.accessType);
}

exports.create = async (req, res) => {
  try {
    const created = await Event.create(req.body);

    // Solo si el evento admite suscriptores
    if (shouldAutoEnroll(created)) {
      setImmediate(() => autoEnrollSubscribersForEvent(created.id));
    }

    // Devuelve el evento creado
    return res.json(created);
  } catch (err) {
    console.error("createEvent:", err);
    return res.status(500).json({ message: "Error al crear evento" });
  }
};

exports.findAll = async (_, res) => {
  const events = await Event.findAll({ order: [["id", "DESC"]] });
  return res.json(events);
};

exports.findOne = async (req, res) => {
  const event = await Event.findByPk(req.params.id);
  if (!event) return res.status(404).json({ msg: "Not found" });
  return res.json(event);
};

exports.update = async (req, res) => {
  try {
    const id = Number(req.params.id);
    const event = await Event.findByPk(id);
    if (!event) return res.status(404).json({ msg: "Not found" });

    // Guarda valores “antes” por si quieres condicionar por cambios
    const prev = {
      accessType: event.accessType,
      startDate: event.startDate,
      price: event.price,
      ticketsPerSlot: event.ticketsPerSlot,
      autoEnrollAnchor: event.autoEnrollAnchor,
    };

    await event.update(req.body);

    // Regla: si el evento admite suscriptores, auto-enrolamos.
    // (Con tu índice único (eventId,dni) + ignoreDuplicates no duplicará.)
    if (shouldAutoEnroll(event)) {
      setImmediate(() => autoEnrollSubscribersForEvent(event.id));
    }

    return res.json({ msg: "Updated", event });
  } catch (error) {
    console.error("Error al actualizar el evento:", error);
    return res.status(500).json({ error: "Error interno al actualizar" });
  }
};

exports.remove = async (req, res) => {
  try {
    const rows = await Event.destroy({ where: { id: req.params.id } });
    if (rows) return res.json({ msg: "Deleted" });
    return res.status(404).json({ msg: "Event not found" });
  } catch (error) {
    if (error.name === "SequelizeForeignKeyConstraintError") {
      return res.status(409).json({
        error:
          "No se puede eliminar el evento porque tiene usuarios registrados.",
      });
    }
    console.error("Error al eliminar el evento:", error);
    return res
      .status(500)
      .json({
        error: "Error interno al eliminar el evento. Intenta nuevamente.",
      });
  }
};

exports.findPublicList = async (_, res) => {
  try {
    const events = await Event.findAll({
      where: { status: true },
      order: [["id", "DESC"]],
      attributes: ["id", "name", "eventCode", "imageUrl", "accessType"],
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
        "description",
        "ticketsPerSlot",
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
      ticketsPerSlot: event.ticketsPerSlot,
      description: event.description,
      vendidos: totalVendidos,
      disponibles,
    });
  } catch (err) {
    res
      .status(500)
      .json({ error: "Error al obtener disponibilidad", details: err.message });
  }
};

exports.getUserTicketSummary = async (req, res) => {
  const eventId = req.params.id;

  if (!eventId) {
    return res.status(400).json({ error: "Se requiere el ID del evento" });
  }

  try {
    const event = await Event.findByPk(eventId, {
      attributes: ["id", "name", "ticketsPerSlot"],
    });

    if (!event) {
      return res.status(404).json({ error: "Evento no encontrado" });
    }

    if (!event.ticketsPerSlot || isNaN(event.ticketsPerSlot)) {
      return res.status(400).json({
        error: "El evento no tiene definido 'ticketsPerSlot' correctamente",
        event: event,
      });
    }

    const users = await User.findAll({
      where: {
        eventId,
        status: true,
        ticketsBought: { [Op.gt]: 0 },
      },
      attributes: ["code", "dni", "firstName", "lastName", "ticketsBought"],
      order: [["code", "ASC"]],
      raw: true,
    });

    if (!users.length) {
      return res.status(200).json({
        message: "No hay usuarios con cupos para este evento.",
        count: 0,
        data: [],
      });
    }

    // Agrupar por DNI
    const groupedByDni = new Map();

    for (const u of users) {
      const existing = groupedByDni.get(u.dni);

      if (existing) {
        existing.ticketsBought += u.ticketsBought;
        existing.totalCodes += u.ticketsBought * event.ticketsPerSlot;
      } else {
        groupedByDni.set(u.dni, {
          code: u.code, // puedes dejar solo el último code si hay duplicados
          dni: u.dni,
          name: `${u.firstName} ${u.lastName}`,
          ticketsBought: u.ticketsBought,
          totalCodes: u.ticketsBought * event.ticketsPerSlot,
        });
      }
    }

    const result = Array.from(groupedByDni.values());
    const totalTicketsSold = result.reduce(
      (sum, u) => sum + u.ticketsBought,
      0
    );
    const totalCodesToGenerate = result.reduce(
      (sum, u) => sum + u.totalCodes,
      0
    );
    res.json({
      count: result.length,
      eventName: event.name,
      ticketsPerSlot: event.ticketsPerSlot,
      totalTicketsSold,
      totalCodesToGenerate,
      data: result,
    });
  } catch (err) {
    console.error("Error en getUserTicketSummary:", err);
    res.status(500).json({
      error: "Error al generar resumen de tickets",
      details: err.message,
    });
  }
};

exports.exportUserTicketSummary = async (req, res) => {
  const eventId = req.params.id;

  if (!eventId) {
    return res.status(400).json({ error: "Se requiere el ID del evento" });
  }

  try {
    const event = await Event.findByPk(eventId, {
      attributes: ["id", "name", "ticketsPerSlot"],
    });

    if (!event) {
      return res.status(404).json({ error: "Evento no encontrado" });
    }

    const users = await User.findAll({
      where: {
        eventId,
        status: true,
        ticketsBought: { [Op.gt]: 0 },
      },
      attributes: ["code", "dni", "firstName", "lastName", "phone", "ticketsBought"],
      order: [["code", "ASC"]],
      raw: true,
    });

    // Agrupar por DNI
    const summary = {};
    for (const u of users) {
      if (!summary[u.dni]) {
        summary[u.dni] = {
          code: u.code,
          dni: u.dni,
          name: `${u.firstName} ${u.lastName}`,
          phone: u.phone,
          ticketsBought: 0,
        };
      }
      summary[u.dni].ticketsBought += u.ticketsBought;
    }

    const workbook = new ExcelJS.Workbook();
    const worksheet = workbook.addWorksheet("Resumen de Tickets");

    // Cabecera
    worksheet.columns = [
      { header: "Código", key: "code", width: 15 },
      { header: "DNI", key: "dni", width: 15 },
      { header: "Nombre", key: "name", width: 30 },
      { header: "Telefono", key: "phone", width: 30 },
      { header: "Cupos comprados", key: "ticketsBought", width: 20 },
      { header: "Total de Códigos", key: "totalCodes", width: 20 },
    ];

    // Cuerpo
    for (const u of Object.values(summary)) {
      worksheet.addRow({
        ...u,
        totalCodes: u.ticketsBought * event.ticketsPerSlot,
      });
    }

    // Cabecera del archivo
    res.setHeader(
      "Content-Disposition",
      `attachment; filename=Resumen_Evento_${event.name}.xlsx`
    );
    res.setHeader(
      "Content-Type",
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    );

    await workbook.xlsx.write(res);
    res.end();
  } catch (err) {
    console.error("Error exportando Excel:", err);
    res.status(500).json({ error: "Error exportando resumen a Excel" });
  }
};
