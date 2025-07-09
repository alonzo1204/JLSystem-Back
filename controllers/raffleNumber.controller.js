const User = require("../models/user");
const RaffleNumber = require("../models/RaffleNumber");
const Event = require("../models/event");
const { Op } = require("sequelize");

/* ======== Helpers ======== */

// Letras A-Z + Ñ  → 27
const letters = "ABCDEFGHIJKLMNÑOPQRSTUVWXYZ"; // 27 letras

// Número máximo de prefijos: 52  (27 simples + 25 dobles)
const MAX_PREFIXES = 52;

/**
 * Devuelve el prefijo según el índice:
 *  0‥26  →  A…Z, Ñ
 *  27‥51 →  AA, BB, …, ÑÑ, OO, …, XX  (25 duplicados)
 */
function getLetterPrefix(index) {
  if (index < letters.length) return letters[index];
  const dup = index - letters.length;
  if (dup >= 26) throw new Error("Límite de prefijos alcanzado (hasta XX)");
  const letter = letters[dup];
  return letter + letter;
}

/* Fisher-Yates */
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
    const users = await User.findAll({
      where: { eventId, status: true, ticketsBought: { [Op.gt]: 0 } },
      order: [["code", "ASC"]],
    });

    if (!users.length)
      return res.status(404).json({ msg: "Sin usuarios para el evento" });

    const grouped = {};
    let totalCupos = 0;

    for (const u of users) {
      if (!grouped[u.code]) {
        grouped[u.code] = {
          dni: u.dni,
          name: `${u.firstName} ${u.lastName}`,
          userId: u.id,
          ticketsUser: 0,
        };
      }
      grouped[u.code].ticketsUser += u.ticketsBought;
      totalCupos += u.ticketsBought;
    }

    const totalTickets = totalCupos * numbersPerTicket;
    const suffixLimit = Math.ceil(totalTickets / 52); // Límite por prefijo

    const allCodes = [];

    for (let prefixIndex = 0; ; prefixIndex++) {
      const prefix = getLetterPrefix(prefixIndex);

      for (let i = 1; i <= suffixLimit; i++) {
        allCodes.push(`${prefix}${i}`);
        if (allCodes.length === totalTickets) break;
      }

      if (allCodes.length === totalTickets) break;
    }

    shuffleArray(allCodes);

    const raffleNumbers = [];
    let idx = 0;

    for (const code of Object.keys(grouped)) {
      const { ticketsUser, dni, name, userId } = grouped[code];
      const cantidad = ticketsUser * numbersPerTicket;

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

    await RaffleNumber.destroy({ where: { eventId } });
    await RaffleNumber.bulkCreate(raffleNumbers);

    res.json({
      message: "Números generados correctamente",
      perTicket: numbersPerTicket,
      totalUsers: Object.keys(grouped).length,
      totalNumbers: raffleNumbers.length,
      suffixLimit,
      lastCode: raffleNumbers.at(-1)?.number || null,
      preview: raffleNumbers.slice(0, 10),
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Error generando números aleatorios" });
  }
};

// Consultar los tickets generados de todos los usuarios ingresando el ID de Evento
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

// Consultar los tickets generados de todos los usuarios ingresando el ID de Evento 
// (solo muestra nombre y la lista de tickets)
exports.getRaffleReport = async (req, res) => {
  const eventId = +req.params.eventId;

  try {
    const users = await User.findAll({
      where: { eventId, status: true, ticketsBought: { [Op.gt]: 0 } },
      attributes: ["id", "dni", "firstName", "lastName", "ticketsBought"],
      include: [
        {
          model: RaffleNumber,
          as: "raffleNumbers",
          attributes: ["number"],
          where: { eventId },
          required: false,
        },
      ],
      order: [["firstName", "ASC"]],
    });

    let totalNumerosGenerados = 0;

    const report = users.map((u) => {
      const numbers = u.raffleNumbers.map((r) => r.number);
      totalNumerosGenerados += numbers.length;

      return {
        dni: u.dni,
        name: `${u.firstName} ${u.lastName}`,
        ticketsComprados: u.ticketsBought,
        totalNumerosGenerados: numbers.length,
        numbers,
      };
    });

    res.json({
      eventId,
      totalUsuarios: report.length,
      totalNumerosGenerados, // 🎯 agregado aquí
      data: report,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({
      error: "Error generando el reporte de números de rifa",
    });
  }
};
