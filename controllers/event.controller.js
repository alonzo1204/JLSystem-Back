const { Op } = require("sequelize");
const { isImageUrl } = require("../validators/homeContent.validator");
const Event = require("../models/event");
const User = require("../models/user");
const ExcelJS = require("exceljs");

const sequelize = require("../db/connection");

const {
  generateRaffleBlockForEvent,
} = require("./raffleNumber.controller");


const {
  autoEnrollSubscribersForEvent,
} = require("../services/autoEnroll.service");

const {
  isQrOnly,
  setQrOnly,
} = require("../services/eventModality.service");

const RaffleNumber = require("../models/RaffleNumber");

// El modo decide cómo se numeran las compras: no cambia con números o bonus
async function isRaffleModeLocked(event, transaction) {
  if (event.ticketsGenerated) return true;

  const where = { eventId: event.id };
  return (
    (await RaffleNumber.count({ where, transaction })) > 0 ||
    (await User.count({
      where: { ...where, isSubscriptionBonus: true },
      transaction,
    })) > 0
  );
}

const EDIT_ERRORS = {
  EVENT_HAS_RAFFLE_NUMBERS: [
    409,
    "El evento ya tiene números de sorteo asignados y no puede ser exclusivamente QR.",
  ],
  RAFFLE_MODE_LOCKED: [
    409,
    "No se puede cambiar el modo del sorteo: el evento ya tiene números o bonus.",
  ],
  SCHEMA_NOT_READY: [
    503,
    "La modalidad exclusivamente QR aún no está disponible.",
  ],
};

function shouldAutoEnroll(event) {
  return [
    "subs_only",
    "subs_and_public",
  ].includes(event.accessType);
}

// Conserva tus imports actuales para auto-enrolamiento
// const {
//   shouldAutoEnroll,
//   autoEnrollSubscribersForEvent,
// } = require("../...");

/**
 * POST /api/events
 * Crea un evento.
 *
 * INCREMENTAL_POOL:
 * - genera automáticamente el primer bloque;
 * - Bloque 1 = 3952 tickets;
 * - deja todos los tickets como AVAILABLE;
 * - raffleStatus = ACTIVE;
 * - raffleCurrentCapacity = 3952.
 *
 * LEGACY:
 * - crea solamente el evento;
 * - no genera números;
 * - los números se generan posteriormente
 *   mediante generateRaffleNumbers().
 */
exports.create = async (req, res) => {

  const transaction =
    await sequelize.transaction();

  try {

    // ==================================================
    // 1. VALIDAR MODO DE RIFA
    // ==================================================

    const allowedRaffleModes = [
      "LEGACY",
      "INCREMENTAL_POOL",
    ];


    const raffleMode =
      allowedRaffleModes.includes(
        req.body.raffleMode
      )
        ? req.body.raffleMode
        : "INCREMENTAL_POOL";


    // ==================================================
    // 2. CONFIGURACIÓN DEL POOL
    // ==================================================
    //
    // IMPORTANTE:
    //
    // raffleBlockSize se mantiene en Event
    // por compatibilidad con el modelo/frontend.
    //
    // La generación REAL de los bloques ahora
    // está definida en raffleNumber.controller:
    //
    // B1 = 3952
    // B2 = 1976
    // B3 = 1248
    // B4 = 936
    // B5 = 728
    // B6 = 520
    // B7 = 312
    // B8 = 208
    // B9 = 104
    //
    // Total = 9984.
    //
    // ==================================================

    const raffleBlockSize =
      3952;


    const raffleMaxSuggested =
      9984;


    // ==================================================
    // 3. CREAR EVENTO
    // ==================================================

    const created =
      await Event.create(
        {
          eventCode:
            req.body.eventCode,

          name:
            req.body.name,

          startDate:
            req.body.startDate,

          endDate:
            req.body.endDate,

          price:
            req.body.price,

          ticketCount:
            req.body.ticketCount,

          description:
            req.body.description ??
            "",

          ticketsPerSlot:
            req.body.ticketsPerSlot,

          imageUrl:
            req.body.imageUrl ??
            null,


          // ==============================================
          // ESTADO DEL EVENTO
          // ==============================================

          status:
            req.body.status !==
              undefined
              ? Boolean(
                req.body.status
              )
              : true,


          // ==============================================
          // ACCESO
          // ==============================================

          accessType:
            req.body.accessType ??
            "public",


          autoEnrollAnchor:
            req.body.autoEnrollAnchor ===
              "now"
              ? "now"
              : "event_start",


          qrEnabled:
            req.body.qrEnabled !==
              undefined
              ? Boolean(
                req.body.qrEnabled
              )
              : false,


          // ==============================================
          // CONFIGURACIÓN DE RIFA
          // ==============================================

          raffleMode,


          /*
           * Se crea como NOT_STARTED.
           *
           * generateRaffleBlockForEvent()
           * lo cambiará a ACTIVE al generar
           * correctamente el primer bloque.
           */
          raffleStatus:
            "NOT_STARTED",


          /*
           * Valor informativo / compatibilidad.
           *
           * Primer bloque del nuevo esquema:
           * 76 × 52 = 3952.
           */
          raffleBlockSize,


          /*
           * Antes de generar el primer bloque:
           * 0.
           *
           * Después:
           * 3952.
           */
          raffleCurrentCapacity:
            0,


          /*
           * Capacidad total del nuevo pool.
           */
          raffleMaxSuggested,


          /*
           * FALSE:
           *
           * Permite que el sistema genere
           * automáticamente el siguiente bloque
           * cuando una compra necesita atravesar
           * el límite del bloque actual.
           *
           * Ejemplo:
           *
           * quedan 50
           * compra 60
           *
           * → usa 50
           * → genera siguiente bloque
           * → usa otros 10.
           */
          raffleManualExpansion:
            false,


          /*
           * LEGACY:
           *
           * false hasta ejecutar
           * generateRaffleNumbers().
           *
           * POOL:
           *
           * no utilizamos este boolean para
           * controlar la existencia del pool.
           *
           * Usamos raffleStatus y
           * raffleCurrentCapacity.
           */
          ticketsGenerated:
            false,


          /*
           * Solamente el sistema POOL
           * asigna automáticamente tickets
           * después de validar el pago.
           */
          autoTicketAssignment:
            raffleMode ===
            "INCREMENTAL_POOL",
        },
        {
          transaction,
        }
      );


    // ==================================================
    // 3.1 MODALIDAD EXCLUSIVAMENTE QR
    // ==================================================

    const qrOnly =
      req.body.qrOnly === true;


    if (qrOnly) {

      const reason =
        await setQrOnly({
          eventId:
            created.id,
          qrOnly:
            true,
          adminId:
            req.user?.id,
          transaction,
        });


      if (reason) {

        await transaction.rollback();

        const [status, error] =
          EDIT_ERRORS[reason];

        return res
          .status(status)
          .json({ error, code: reason });
      }
    }


    // ==================================================
    // 4. GENERAR PRIMER BLOQUE
    // ==================================================

    let initialBlock =
      null;


    if (
      !qrOnly &&
      raffleMode ===
      "INCREMENTAL_POOL"
    ) {

      /*
       * MUY IMPORTANTE:
       *
       * La cantidad NO se pasa aquí.
       *
       * raffleNumber.controller determina
       * automáticamente:
       *
       * blockNumber = 1
       * rounds      = 76
       * blockSize   = 3952
       */
      initialBlock =
        await generateRaffleBlockForEvent(
          created.id,
          transaction
        );
    }


    // ==================================================
    // 5. COMMIT
    // ==================================================

    await transaction.commit();


    // ==================================================
    // 6. RECARGAR EVENTO
    // ==================================================
    //
    // POOL ahora debería tener:
    //
    // raffleStatus          ACTIVE
    // raffleCurrentCapacity 3952
    //
    // ==================================================

    const finalEvent =
      await Event.findByPk(
        created.id
      );


    // ==================================================
    // 7. AUTO-ENROLAMIENTO
    // ==================================================

    if (
      shouldAutoEnroll(
        finalEvent
      )
    ) {

      setImmediate(
        async () => {

          try {

            await autoEnrollSubscribersForEvent(
              finalEvent.id
            );

          } catch (error) {

            console.error(
              `Error en auto-enrolamiento del evento ${finalEvent.id}:`,
              error
            );
          }
        }
      );
    }


    // ==================================================
    // 8. RESPUESTA
    // ==================================================

    return res
      .status(201)
      .json({

        message:
          qrOnly

            ? "Evento exclusivamente QR creado sin números de sorteo."

            : raffleMode ===
            "INCREMENTAL_POOL"

            ? "Evento creado y primer bloque de tickets generado correctamente."

            : "Evento creado correctamente con el sistema convencional.",


        event:
          finalEvent,


        qrOnly,


        initialBlock:
          initialBlock

            ? {

              blockNumber:
                initialBlock
                  .blockNumber,

              rounds:
                initialBlock
                  .rounds,

              blockSize:
                initialBlock
                  .blockSize,

              generatedCount:
                initialBlock
                  .generatedCount,

              previousCapacity:
                initialBlock
                  .previousCapacity,

              currentCapacity:
                initialBlock
                  .currentCapacity,

              maxCapacity:
                initialBlock
                  .maxCapacity,

              startSequence:
                initialBlock
                  .startSequence,

              endSequence:
                initialBlock
                  .endSequence,

              firstNumber:
                initialBlock
                  .firstNumber,

              lastNumber:
                initialBlock
                  .lastNumber,
            }

            : null,
      });

  } catch (error) {

    // ==================================================
    // ROLLBACK
    // ==================================================

    if (
      !transaction.finished
    ) {

      await transaction.rollback();
    }


    console.error(
      "Error al crear el evento:",
      error
    );


    return res
      .status(500)
      .json({

        error:
          "Error al crear el evento",

        details:
          error.message,
      });
  }
};

exports.findAll = async (_, res, next) => {
  try {
    const events = await Event.findAll({ order: [["id", "DESC"]] });
    return res.json(events);
  } catch (error) {
    return next(error);
  }
};

exports.findOne = async (req, res, next) => {
  try {
    const event = await Event.findByPk(req.params.id);
    if (!event) return res.status(404).json({ msg: "Not found" });
    return res.json({
      ...event.toJSON(),
      qrOnly: await isQrOnly(event.id),
    });
  } catch (error) {
    return next(error);
  }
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

    // Los controla la generación de números. Un panel desactualizado que los
    // reenviara dejaría el pool desincronizado y bloquearía las validaciones.
    const {
      id: ignoredId,
      ticketsGenerated,
      raffleCurrentCapacity,
      ...values
    } = req.body;

    // Todo o nada: si algo se rechaza, no se edita nada
    const reason = await sequelize.transaction(async (transaction) => {
      await event.reload({ transaction, lock: transaction.LOCK.UPDATE });

      if (
        values.raffleMode !== undefined &&
        values.raffleMode !== event.raffleMode &&
        (await isRaffleModeLocked(event, transaction))
      ) {
        return "RAFFLE_MODE_LOCKED";
      }

      if (typeof values.qrOnly === "boolean") {
        const rejected = await setQrOnly({
          eventId: id,
          qrOnly: values.qrOnly,
          adminId: req.user?.id,
          transaction,
        });
        if (rejected) return rejected;
      }

      await event.update(values, { transaction });
      return null;
    });

    if (reason) {
      const [status, error] = EDIT_ERRORS[reason];
      return res.status(status).json({ error, code: reason });
    }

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

// Solo cambia el flyer: a diferencia de update, no lanza la auto-inscripción
exports.updateImage = async (req, res) => {
  const id = Number(req.params.id);
  const { imageUrl } = req.body || {};

  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({ message: "Evento inválido" });
  }
  // La columna admite 255 caracteres
  if (!isImageUrl(imageUrl) || imageUrl.length > 255) {
    return res.status(400).json({ message: "El flyer no es una imagen válida" });
  }

  try {
    const [rows] = await Event.update({ imageUrl }, { where: { id } });
    if (!rows) return res.status(404).json({ message: "Evento no encontrado" });
    return res.json({ id, imageUrl });
  } catch (error) {
    console.error("Error al cambiar el flyer:", error);
    return res.status(500).json({ message: "Error al cambiar el flyer" });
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
    console.error("Error findPublicList:", err);
    res.status(500).json({ error: "Error al obtener los eventos" });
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
    console.error("Error getAvailableTickets:", err);
    res.status(500).json({ error: "Error al obtener disponibilidad" });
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
      { header: "Telefono", key: "phone", width: 15 },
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
