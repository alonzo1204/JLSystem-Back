const User = require("../models/user");
const RaffleNumber = require("../models/RaffleNumber");
const Event = require("../models/event");
const { Op } = require("sequelize");
const ExcelJS = require("exceljs");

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
    const event = await Event.findByPk(eventId, {
      attributes: ["id", "name", "ticketsGenerated"],
    });

    if (!event) return res.status(404).json({ error: "Evento no encontrado" });

    if (event.ticketsGenerated)
      return res.status(400).json({
        error: "Los números de sorteo ya fueron generados para este evento",
      });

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

    const grouped = {};
    let totalCupos = 0;

    for (const u of users) {
      if (!grouped[u.code]) {
        grouped[u.code] = {
          dni: u.dni,
          email: u.email,
          name: `${u.firstName} ${u.lastName}`,
          userId: u.id,
          ticketsUser: 0,
        };
      }

      grouped[u.code].ticketsUser += u.ticketsBought;
      totalCupos += u.ticketsBought;
    }

    const totalNumbers = totalCupos * numbersPerTicket;
    const raffleNumbers = [];
    let finalCodes = [];

    const MIN_CODES_FOR_RAFFLE = 260;

    if (totalNumbers < MIN_CODES_FOR_RAFFLE) {
      // 🔢 Algoritmo alternativo con números aleatorios simples con formato de 3 dígitos
      const pad = (num) => num.toString().padStart(3, "0");

      const availableNumbers = Array.from({ length: totalNumbers }, (_, i) =>
        pad(i + 1)
      );

      shuffleArray(availableNumbers);
      shuffleArray(availableNumbers);

      let idx = 0;

      for (const code of Object.keys(grouped)) {
        const { ticketsUser, dni, email, name, userId } = grouped[code];
        const cantidad = ticketsUser * numbersPerTicket;

        for (let i = 0; i < cantidad; i++) {
          raffleNumbers.push({
            number: availableNumbers[idx++],
            code,
            dni,
            email,
            name,
            userId,
            eventId,
          });
        }
      }
    } else {
      // 🔠 Algoritmo con prefijos hasta "XX"
      const base = Math.floor(totalNumbers / MAX_PREFIXES);
      const remainder = totalNumbers % MAX_PREFIXES;

      const allCodes = [];

      for (
        let prefixIndex = 0;
        prefixIndex < MAX_PREFIXES;
        prefixIndex++
      ) {
        const prefix = getLetterPrefix(prefixIndex);
        const count = prefixIndex < remainder ? base + 1 : base;

        for (let i = 1; i <= count; i++) {
          allCodes.push(`${prefix}${i}`);
        }
      }

      finalCodes = allCodes.slice(0, totalNumbers);
      shuffleArray(finalCodes);

      let idx = 0;

      for (const code of Object.keys(grouped)) {
        const { ticketsUser, dni, email, name, userId } = grouped[code];
        const cantidad = ticketsUser * numbersPerTicket;

        for (let i = 0; i < cantidad; i++) {
          raffleNumbers.push({
            number: finalCodes[idx++],
            code,
            dni,
            email,
            name,
            userId,
            eventId,
          });
        }
      }
    }

    const transaction = await RaffleNumber.sequelize.transaction();

    try {
      await RaffleNumber.bulkCreate(raffleNumbers, { transaction });
      await event.update({ ticketsGenerated: true }, { transaction });

      await transaction.commit();
    } catch (error) {
      await transaction.rollback();
      throw error;
    }

    res.json({
      message: "Números generados correctamente",
      perTicket: numbersPerTicket,
      totalUsers: Object.keys(grouped).length,
      totalNumbers,
      lastCode: raffleNumbers.at(-1)?.number || null,
      preview: raffleNumbers.slice(0, 10),
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({
      error: "Error generando números aleatorios",
    });
  }
};

// Consultar los números generados x DNI y Evento
exports.getTicketsByDni = async (req, res) => {
  const { dni, eventId } = req.query;

  if (!dni) {
    return res.status(400).json({ error: "DNI requerido" });
  }

  try {
    // 1. Verificar si el usuario existe
    const user = await User.findOne({
      where: {
        dni,
        ...(eventId && { eventId }),
      },
    });

    if (!user) {
      return res
        .status(404)
        .json({ error: "Usuario no registrado en este evento." });
    }

    // 2. Si el usuario aún no ha sido validado
    if (user.status === false) {
      return res.status(200).json({
        total: 0,
        dni,
        eventId: eventId || null,
        message: "Gracias por registrarte, tu pago está siendo validado.",
        tickets: [],
      });
    }

    // 3. Usuario validado, buscamos sus tickets
    const tickets = await RaffleNumber.findAll({
      where: {
        dni,
        ...(eventId && { eventId }),
      },
      attributes: ["number"],
      order: [["number", "ASC"]],
    });

    if (tickets.length === 0) {
      return res.status(200).json({
        total: 0,
        dni,
        eventId: eventId || null,
        message: "Tu pago fue validado. La generación de tus Tickets se realizará el mismo día del sorteo.",
        tickets: [],
      });
    }

    // 4. Usuario validado con tickets
    res.json({
      total: tickets.length,
      dni,
      eventId: eventId || null,
      tickets: tickets.map((t) => t.number),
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
      where: {
        eventId,
        status: true,
        ticketsBought: { [Op.gt]: 0 },
      },
      attributes: [
        "id",
        "dni",
        "firstName",
        "lastName",
        "ticketsBought",
        "email",
      ],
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
        email: u.email,
        name: `${u.firstName} ${u.lastName}`,
        ticketsComprados: u.ticketsBought,
        totalNumerosGenerados: numbers.length,
        numbers,
      };
    });

    res.json({
      eventId,
      totalUsuarios: report.length,
      totalNumerosGenerados,
      data: report,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({
      error: "Error generando el reporte de números de rifa",
    });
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

    if (code) {
      where.code = code.toUpperCase();
    }

    // Tickets generados
    const numbers = await RaffleNumber.findAll({
      where,
      order: [["code", "ASC"]],
      attributes: [
        "number",
        "code",
        "dni",
        "name",
      ],
    });

    // Usuarios del evento
    const users = await User.findAll({
      where: { eventId },
      attributes: ["dni", "email"],
    });

    // Agrupar correos por DNI
    const emailMap = {};

    for (const user of users) {

      if (!emailMap[user.dni]) {
        emailMap[user.dni] = [];
      }

      if (
        user.email &&
        !emailMap[user.dni].includes(user.email)
      ) {
        emailMap[user.dni].push(user.email);
      }

    }

    // Agregar los correos a cada ticket
    const response = numbers.map(ticket => ({
      ...ticket.toJSON(),
      emails: emailMap[ticket.dni] || []
    }));

    res.json({
      count: response.length,
      numbers: response,
    });

  } catch (error) {
    console.error("Error al obtener números:", error);
    res.status(500).json({
      error: "Error interno al obtener los números",
    });
  }
};
// ============================================
// Obtener tickets agrupados por DNI
// ============================================

exports.getTicketsByDniGrouped = async (
  req,
  res
) => {

  try {

    const dni = String(
      req.params.dni || ""
    ).trim();

    if (!dni) {
      return res.status(400).json({
        error: "DNI requerido"
      });
    }

    // Buscar tickets
    const raffleNumbers =
      await RaffleNumber.findAll({

        where: { dni },

        include: [
          {
            model: Event,
            as: "event",

            attributes: [
              "id",
              "eventCode",
              "name",
              "imageUrl",
              "startDate",
              "endDate"
            ]
          }
        ],

        order: [
          ["eventId", "DESC"],
          ["number", "ASC"]
        ]
      });

    // Agrupar
    const grouped = {};

    for (const ticket of raffleNumbers) {

      const event = ticket.event;

      if (!event) continue;

      // Crear grupo
      if (!grouped[event.id]) {

        grouped[event.id] = {

          event: {
            id: event.id,
            eventCode: event.eventCode,
            name: event.name,
            imageUrl: event.imageUrl,
            startDate: event.startDate,
            endDate: event.endDate,
          },

          totalTickets: 0,

          tickets: []
        };
      }

      // Agregar ticket
      grouped[event.id].tickets.push({

        id: ticket.id,

        // ESTE ES EL TICKET REAL
        number: ticket.number,

        code: ticket.code,

        email: ticket.email,

        createdAt: ticket.createdAt,
      });

      grouped[event.id].totalTickets++;
    }

    return res.json({

      totalEvents:
        Object.keys(grouped).length,

      events:
        Object.values(grouped)
    });

  } catch (error) {

    console.error(
      "Error getTicketsByDniGrouped:",
      error
    );

    return res.status(500).json({
      error:
        "Error obteniendo tickets"
    });
  }
};

exports.exportSortedRaffleNumbersExcel = async (req, res) => {
  const { eventId, code } = req.query;

  if (!eventId) {
    return res.status(400).json({ error: "Se requiere el eventId" });
  }

  try {
    const where = { eventId };

    if (code) {
      where.code = code.toUpperCase();
    }

    const numbers = await RaffleNumber.findAll({
      where,
      order: [["code", "ASC"]],
      attributes: [
        "number",
        "code",
        "dni",
        "email",
        "name",
      ],
    });

    // 🧠 Ordenar: A-Z, luego AA-XX, cada uno con sufijo ascendente
    const sortedNumbers = numbers.sort((a, b) => {
      const getParts = (str) => {
        const match = str.match(/^([A-ZÑ]+)?(\d+)$/i);

        if (!match) return ["", 0];

        const prefix = match[1] || "";
        const suffix = parseInt(match[2], 10);

        return [prefix, suffix];
      };

      const [prefixA, suffixA] = getParts(a.number);
      const [prefixB, suffixB] = getParts(b.number);

      if (prefixA.length !== prefixB.length) {
        return prefixA.length - prefixB.length;
      }

      const prefixCompare = prefixA.localeCompare(prefixB);

      if (prefixCompare !== 0) {
        return prefixCompare;
      }

      return suffixA - suffixB;
    });

    // 📘 Crear Excel
    const workbook = new ExcelJS.Workbook();

    // ============================
    // Hoja 1 - Tickets Ordenados
    // ============================
    const worksheet = workbook.addWorksheet("Tickets Ordenados");

    worksheet.columns = [
      { header: "Número", key: "number", width: 12 },
      { header: "Código", key: "code", width: 12 },
      { header: "DNI", key: "dni", width: 15 },
      { header: "Email", key: "email", width: 35 },
      { header: "Nombre", key: "name", width: 30 },
    ];

    sortedNumbers.forEach((ticket) => {
      worksheet.addRow({
        number: ticket.number,
        code: ticket.code,
        dni: ticket.dni,
        email: ticket.email,
        name: ticket.name,
      });
    });

    // ============================
    // Hoja 2 - Resumen por DNI
    // ============================
    const resumenHoja = workbook.addWorksheet("Resumen por DNI");

    resumenHoja.columns = [
      { header: "DNI", key: "dni", width: 15 },
      { header: "Email", key: "email", width: 35 },
      { header: "Nombre", key: "name", width: 30 },
      { header: "Cantidad de Códigos", key: "cantidad", width: 20 },
      { header: "Códigos", key: "codigos", width: 100 },
    ];

    // Agrupar por DNI
    const resumenMap = new Map();

    for (const ticket of numbers) {
      const dni = ticket.dni;

      if (!resumenMap.has(dni)) {
        resumenMap.set(dni, {
          dni,
          email: ticket.email,
          name: ticket.name,
          codigos: [ticket.number],
        });
      } else {
        resumenMap.get(dni).codigos.push(ticket.number);
      }
    }

    for (const resumen of resumenMap.values()) {
      resumenHoja.addRow({
        dni: resumen.dni,
        email: resumen.email,
        name: resumen.name,
        cantidad: resumen.codigos.length,
        codigos: resumen.codigos.join(", "),
      });
    }

    // 📤 Enviar Excel como descarga
    res.setHeader(
      "Content-Type",
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    );

    res.setHeader(
      "Content-Disposition",
      `attachment; filename="reporte_tickets_evento_${eventId}.xlsx"`
    );

    await workbook.xlsx.write(res);

    res.end();

  } catch (error) {
    console.error("Error al exportar Excel:", error);

    res.status(500).json({
      error: "Error interno al exportar Excel",
    });
  }
};
