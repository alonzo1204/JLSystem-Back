const User = require("../models/user");
const RaffleNumber = require("../models/RaffleNumber");
const Event = require("../models/event");
const { Op } = require("sequelize");

/* ---------- Helpers ---------- */

// Genera A-Z, luego AA, BB… XX (máx. 50 prefijos)
function getLetterPrefix(index) {
  const letters = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";

  if (index < 26) return letters[index]; // A … Z

  const dupIndex = index - 26; // 0 = AA, 1 = BB …
  if (dupIndex >= 24) {
    // AA … XX (24 duplicados)
    throw new Error("Se excedió el límite de prefijos (hasta XX)");
  }
  const letter = letters[dupIndex];
  return letter + letter;
}

// Mezcla in-place (Fisher–Yates)
function shuffleArray(arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
}

/* ---------- Servicio principal ---------- */

exports.generateRaffleNumbers = async (req, res) => {
  const { eventId, numbersPerTicket = 10 } = req.body;

  try {
    /* 1. Usuarios válidos del evento */
    const users = await User.findAll({
      where: {
        eventId,
        status: true,
        ticketsBought: { [Op.gt]: 0 },
      },
      order: [["code", "ASC"]],
    });

    if (!users.length)
      return res.status(404).json({ msg: "Sin usuarios para el evento" });

    /* 2. Agrupar por código único */
    const grouped = {};
    let totalCupos = 0;

    for (const u of users) {
      if (!grouped[u.code]) {
        grouped[u.code] = {
          dni: u.dni,
          name: `${u.firstName} ${u.lastName}`,
          userId: u.id,
          totalTickets: 0,
        };
      }
      grouped[u.code].totalTickets += u.ticketsBought;
      totalCupos += u.ticketsBought;
    }

    /* 3. Cálculos de tickets y sufijo */
    const totalTickets = totalCupos * numbersPerTicket;
    const suffixLimit = Math.ceil(totalTickets / 52); // ✅ regla solicitada

    /* 4. Generar todos los códigos posibles */
    const allCodes = [];
    for (let i = 0; i < totalTickets; i++) {
      const prefixIdx = Math.floor(i / suffixLimit);
      const prefix = getLetterPrefix(prefixIdx); // A … Z → AA … XX
      const number = (i % suffixLimit) + 1; // 1 … suffixLimit
      allCodes.push(`${prefix}${number}`);
    }
    shuffleArray(allCodes); // aleatoriedad global

    /* 5. Asignar a cada usuario */
    const raffleNumbers = [];
    let idx = 0;

    for (const code of Object.keys(grouped)) {
      const { totalTickets, dni, name, userId } = grouped[code];
      const cantidad = totalTickets * numbersPerTicket;

      for (let i = 0; i < cantidad; i++) {
        raffleNumbers.push({
          number: allCodes[idx++],
          code,
          dni,
          name,
          userId,
          eventId,
        });
      }
    }

    /* 6. Persistencia */
    await RaffleNumber.destroy({ where: { eventId } });
    await RaffleNumber.bulkCreate(raffleNumbers);

    res.json({
      message: "Números generados correctamente",
      perTicket: numbersPerTicket,
      totalUsers: Object.keys(grouped).length,
      totalNumbers: raffleNumbers.length,
      suffixLimit,
      preview: raffleNumbers.slice(0, 10), // muestra 10 primeros
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Error generando números aleatorios" });
  }
};
/* ------------------------------------------------------------------ */
/*  GET /api/raffle-numbers?eventId=1&code=ABC123 (opcional code)      */
/* ------------------------------------------------------------------ */
exports.getRaffleNumbers = async (req, res) => {
  const { eventId, code } = req.query;

  if (!eventId) {
    return res.status(400).json({ error: "Se requiere el eventId" });
  }

  try {
    const where = { eventId };
    if (code) where.code = code.toUpperCase();

    const numbers = await RaffleNumber.findAll({
      where,
      order: [["code", "ASC"]],
      attributes: ["number", "code", "dni", "name"],
    });

    res.json({ count: numbers.length, numbers });
  } catch (error) {
    console.error("Error al obtener números:", error);
    res.status(500).json({ error: "Error interno al obtener los números" });
  }
};

// Consultar los números generados x DNI y Evento
exports.getTicketsByDni = async (req, res) => {
  const { dni, eventId } = req.query;

  if (!dni) {
    return res.status(400).json({ error: "DNI requerido" });
  }

  try {
    const where = { dni };
    if (eventId) {
      where.eventId = eventId;
    }

    const tickets = await RaffleNumber.findAll({
      where,
      attributes: ["number"], // ✅ Solo traemos el campo "number"
      order: [["number", "ASC"]],
    });

    res.json({
      total: tickets.length,
      dni,
      eventId: eventId || null,
      tickets: tickets.map((t) => t.number), // ✅ Solo mostramos la lista de números
    });
  } catch (error) {
    console.error("Error al obtener tickets:", error);
    res.status(500).json({ error: "Error interno al obtener tickets" });
  }
};
