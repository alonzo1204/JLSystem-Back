const User = require("../models/user");
const Event = require("../models/event");
const {
  sendEntryQrEmail,
} = require("../utils/emailHelper");

// controllers/user.controller.js
exports.create = async (req, res) => {
  try {
    const {
      eventId,
      amountPaid = 0,
      partialAmountPaid = 0,
      dni,
    } = req.body;

    const event = await Event.findByPk(eventId, {
      attributes: ["eventCode", "price", "ticketCount", "status"],
    });

    if (!event) {
      return res.status(404).json({ error: "Evento no encontrado" });
    }

    if (!event.status) {
      return res.status(400).json({
        error: "El evento ha culminado y ya no permite nuevos registros.",
      });
    }

    const ticketPrice = Number(event.price);
    const eventCapacity = Number(event.ticketCount);

    let ticketsBought = 0;
    let hasPaid = false;
    let finalAmountPaid = amountPaid;

    if (amountPaid > 0) {
      // Pago completo
      ticketsBought = Math.floor(amountPaid / ticketPrice);
      hasPaid = true;
    } else if (partialAmountPaid > 0 && dni) {
      // Pago parcial por ciclos
      const totalBefore =
        (await User.sum("partialAmountPaid", {
          where: { dni, eventId },
        })) || 0;

      const totalAfter = totalBefore + partialAmountPaid;

      const isNewCycle = totalBefore % ticketPrice === 0;
      const hasCompletedCycle = totalAfter % ticketPrice === 0;

      if (isNewCycle) {
        ticketsBought = 1; // ticket provisional al iniciar un nuevo ciclo
      }

      if (hasCompletedCycle) {
        hasPaid = true;              // se completó el ciclo
        finalAmountPaid = ticketPrice; // solo este registro refleja el monto total del ciclo
      } else {
        hasPaid = false;
        finalAmountPaid = 0; // aún no se completó el ciclo
      }
    }

    const sold =
      (await User.sum("ticketsBought", { where: { eventId } })) || 0;

    if (ticketsBought > 0 && sold + ticketsBought > eventCapacity) {
      const remaining = eventCapacity - sold;
      return res.status(400).json({
        error: `Solo quedan ${remaining} ticket(s) disponibles`,
      });
    }

    let code;

    if (dni) {
      const firstTx = await User.findOne({
        where: { dni },
        order: [["createdAt", "ASC"]],
        attributes: ["code"],
      });
      code = firstTx?.code || generateCode();
    } else {
      code = generateCode();
    }

    const user = await User.create({
      ...req.body,
      amountPaid: finalAmountPaid,
      code,
      ticketsBought,
      hasPaid,
    });

    const plainUser = user.toJSON();
    plainUser.eventCode = event.eventCode;
    delete plainUser.eventId;

    res.status(201).json(plainUser);
  } catch (err) {
    res.status(400).json({
      error: "Error al registrar usuario",
      details: err.message,
    });
  }
};


/*-------------------------------------
Utilidad para generar un código único
--------------------------------------*/
function generateCode() {
  return Math.random().toString(36).slice(2, 8).toUpperCase();
}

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

// ========================================
// Enviar QR acceso
// ========================================

// ========================================
// Enviar entradas QR
// ========================================

exports.sendQrAccessEmail =
  async (req, res) => {

    try {

      const {
        email,
        fullName,
        eventName,
        customMessage,
        tickets = [],
      } = req.body;

      if (
        !email ||
        !eventName
      ) {
        return res.status(400).json({
          error:
            "Datos incompletos"
        });
      }

      if (!tickets.length) {

        return res.status(400).json({
          error:
            "No hay tickets para enviar"
        });
      }

      const sent =
        await sendEntryQrEmail({

          email,

          fullName,

          eventName,

          customMessage,

          tickets,
        });

      if (!sent) {

        return res.status(500).json({
          error:
            "No se pudo enviar el correo"
        });
      }

      return res.json({

        message:
          "Correo enviado correctamente"
      });

    } catch (error) {

      console.error(error);

      return res.status(500).json({

        error:
          "Error enviando correo"
      });
    }
  };