const User = require("../models/user");
const RaffleNumber = require("../models/RaffleNumber");
const Event = require("../models/event");

const { Op } = require("sequelize");
const ExcelJS = require("exceljs");
const crypto = require("crypto");


/* =====================================================
   HELPERS
===================================================== */

// A-Z + Ñ = 27 letras
const letters = "ABCDEFGHIJKLMNÑOPQRSTUVWXYZ";

// 27 simples + 25 dobles = 52
const MAX_PREFIXES = 52;

/*
 * =====================================================
 * CONFIGURACIÓN DEL POOL INCREMENTAL
 * =====================================================
 *
 * Cada bloque contiene vueltas completas
 * de los 52 prefijos.
 *
 * 52 × 192 vueltas = 9.984 tickets máximos
 */

/*
 * =====================================================
 * CONFIGURACIÓN DEL POOL INCREMENTAL
 * =====================================================
 *
 * 52 prefijos por ciclo.
 *
 * Primer bloque:
 * 76 ciclos × 52 = 3952 tickets.
 *
 * Después:
 * expansiones dinámicas en ciclos completos de 52.
 *
 * Máximo:
 * 192 ciclos × 52 = 9984 tickets.
 */

const INITIAL_POOL_ROUNDS = 76;

const INITIAL_POOL_SIZE =
  INITIAL_POOL_ROUNDS *
  MAX_PREFIXES; // 3952


const RAFFLE_MAX_ROUNDS =
  192;


const RAFFLE_MAX_CAPACITY =
  RAFFLE_MAX_ROUNDS *
  MAX_PREFIXES; // 9984


/**
 * Calcula cuántos ciclos completos
 * necesitamos para cubrir cierta cantidad.
 *
 * Ejemplos:
 *
 * 1   -> 1 ciclo  -> 52
 * 44  -> 1 ciclo  -> 52
 * 52  -> 1 ciclo  -> 52
 * 53  -> 2 ciclos -> 104
 * 300 -> 6 ciclos -> 312
 */
function calculateExpansion(
  requiredTickets
) {
  const required =
    Number(
      requiredTickets
    );


  if (
    !Number.isInteger(required) ||
    required <= 0
  ) {
    throw new Error(
      "requiredTickets debe ser un entero mayor que cero."
    );
  }


  const rounds =
    Math.ceil(
      required /
      MAX_PREFIXES
    );


  const size =
    rounds *
    MAX_PREFIXES;


  return {
    requiredTickets:
      required,

    rounds,

    size,

    extraCapacity:
      size -
      required,
  };
}

function getLetterPrefix(index) {

  if (
    !Number.isInteger(index) ||
    index < 0 ||
    index >= MAX_PREFIXES
  ) {
    throw new Error(
      `Índice de prefijo inválido: ${index}`
    );
  }

  // A-Z + Ñ
  if (index < letters.length) {
    return letters[index];
  }

  // AA-BB-CC ... XX
  const duplicatedIndex =
    index - letters.length;

  const letter =
    letters[duplicatedIndex];

  return `${letter}${letter}`;
}


/**
 * Convierte una secuencia global
 * en un número de rifa.
 *
 * 1  -> A1
 * 2  -> B1
 * ...
 * 52 -> XX1
 * 53 -> A2
 */
function buildRaffleNumber(sequence) {

  if (
    !Number.isInteger(sequence) ||
    sequence <= 0
  ) {
    throw new Error(
      "La secuencia debe ser un número entero mayor que cero"
    );
  }

  const zeroBased =
    sequence - 1;

  const prefixIndex =
    zeroBased % MAX_PREFIXES;

  const suffix =
    Math.floor(
      zeroBased / MAX_PREFIXES
    ) + 1;

  const prefix =
    getLetterPrefix(
      prefixIndex
    );

  return {
    number:
      `${prefix}${suffix}`,

    prefix,

    prefixIndex,

    suffix,
  };
}


/**
 * Fisher-Yates.
 * Se mantiene para el sistema LEGACY.
 */
function shuffleArray(arr) {

  for (
    let i = arr.length - 1;
    i > 0;
    i--
  ) {

    const j =
      Math.floor(
        Math.random() *
        (i + 1)
      );

    [
      arr[i],
      arr[j]
    ] = [
        arr[j],
        arr[i]
      ];
  }
}


/* =====================================================
   INCREMENTAL_POOL
   GENERAR NUEVO BLOQUE
===================================================== */

// ======================================================
// INCREMENTAL_POOL
// GENERAR NUEVO BLOQUE
// ======================================================

// ======================================================
// INCREMENTAL_POOL
// GENERAR BLOQUE / EXPANSIÓN DINÁMICA
// ======================================================

async function generateRaffleBlockForEvent(
  eventId,
  externalTransaction = null,
  requiredTickets = null
) {
  const parsedEventId =
    Number(
      eventId
    );


  if (
    !Number.isInteger(
      parsedEventId
    ) ||
    parsedEventId <= 0
  ) {
    throw new Error(
      "eventId inválido"
    );
  }


  /*
   * requiredTickets:
   *
   * null:
   *   - Si no existe pool → genera bloque inicial 3952.
   *   - Si ya existe → expansión manual mínima de 52.
   *
   * > 0:
   *   - genera exactamente los ciclos necesarios
   *     para cubrir esa cantidad.
   */


  if (
    requiredTickets !== null &&
    requiredTickets !== undefined
  ) {
    const parsedRequired =
      Number(
        requiredTickets
      );


    if (
      !Number.isInteger(
        parsedRequired
      ) ||
      parsedRequired <= 0
    ) {
      throw new Error(
        "requiredTickets debe ser un entero mayor que cero."
      );
    }


    requiredTickets =
      parsedRequired;
  }


  // ==================================================
  // TRANSACTION
  // ==================================================

  const transaction =
    externalTransaction ||
    await RaffleNumber
      .sequelize
      .transaction();


  const ownsTransaction =
    !externalTransaction;


  try {

    // ==================================================
    // 1. BLOQUEAR EVENTO
    // ==================================================

    const event =
      await Event.findByPk(
        parsedEventId,
        {
          transaction,

          lock:
            transaction.LOCK.UPDATE,
        }
      );


    if (!event) {
      throw new Error(
        "Evento no encontrado."
      );
    }


    // ==================================================
    // 2. VALIDAR MODO
    // ==================================================

    if (
      event.raffleMode !==
      "INCREMENTAL_POOL"
    ) {
      throw new Error(
        "El evento no utiliza el sistema automático de tickets."
      );
    }


    // ==================================================
    // 3. VALIDAR ESTADO
    // ==================================================

    if (
      event.raffleStatus ===
      "FINALIZED" ||
      event.raffleStatus ===
      "DRAWN"
    ) {
      throw new Error(
        "No se pueden generar más tickets para este evento."
      );
    }


    // ==================================================
    // 4. CAPACIDAD REAL EN BD
    // ==================================================

    const maxSequence =
      await RaffleNumber.max(
        "sequence",
        {
          where: {
            eventId:
              parsedEventId,

            sequence: {
              [Op.not]:
                null,
            },
          },

          transaction,
        }
      );


    const databaseCapacity =
      Number(
        maxSequence ||
        0
      );


    const eventCapacity =
      Number(
        event.raffleCurrentCapacity ||
        0
      );


    // ==================================================
    // 5. CONSISTENCIA
    // ==================================================

    if (
      databaseCapacity !==
      eventCapacity
    ) {
      throw new Error(
        `Capacidad desincronizada. Evento: ${eventCapacity}, RaffleNumbers: ${databaseCapacity}.`
      );
    }


    // ==================================================
    // 6. EVITAR MEZCLAR LEGACY CON POOL
    // ==================================================

    if (
      databaseCapacity ===
      0
    ) {
      const legacyCount =
        await RaffleNumber.count({
          where: {
            eventId:
              parsedEventId,

            sequence:
              null,
          },

          transaction,
        });


      if (
        legacyCount > 0
      ) {
        throw new Error(
          `El evento contiene ${legacyCount} tickets legacy y no puede iniciar el pool incremental.`
        );
      }
    }


    // ==================================================
    // 7. CAPACIDAD MÁXIMA
    // ==================================================

    if (
      databaseCapacity >=
      RAFFLE_MAX_CAPACITY
    ) {
      throw new Error(
        `Se alcanzó la capacidad máxima del pool (${RAFFLE_MAX_CAPACITY} tickets).`
      );
    }


    const remainingCapacity =
      RAFFLE_MAX_CAPACITY -
      databaseCapacity;


    // ==================================================
    // 8. SIGUIENTE BLOCK NUMBER
    // ==================================================

    const maxBlockNumber =
      await RaffleNumber.max(
        "blockNumber",
        {
          where: {
            eventId:
              parsedEventId,

            blockNumber: {
              [Op.not]:
                null,
            },
          },

          transaction,
        }
      );


    const blockNumber =
      Number(
        maxBlockNumber ||
        0
      ) + 1;


    // ==================================================
    // 9. CALCULAR TAMAÑO A GENERAR
    // ==================================================

    let rounds;
    let blockSize;
    let requestedForExpansion;


    // ================================================
    // PRIMER BLOQUE
    // ================================================

    if (
      databaseCapacity ===
      0
    ) {
      rounds =
        INITIAL_POOL_ROUNDS;


      blockSize =
        INITIAL_POOL_SIZE;


      requestedForExpansion =
        INITIAL_POOL_SIZE;
    }


    // ================================================
    // EXPANSIÓN DINÁMICA
    // ================================================

    else {
      /*
       * Si es una expansión automática:
       *
       * requiredTickets = remaining
       *
       * Si es manual y no enviaron cantidad:
       *
       * generamos 1 ciclo = 52.
       */

      requestedForExpansion =
        requiredTickets ||
        MAX_PREFIXES;


      if (
        requestedForExpansion >
        remainingCapacity
      ) {
        throw new Error(
          `No existe suficiente capacidad en el pool. Solicitados: ${requestedForExpansion}. Capacidad restante: ${remainingCapacity}.`
        );
      }


      const expansion =
        calculateExpansion(
          requestedForExpansion
        );


      rounds =
        expansion.rounds;


      blockSize =
        expansion.size;


      /*
       * Protección adicional.
       *
       * Como nuestro máximo también es
       * múltiplo exacto de 52, normalmente
       * blockSize nunca superará el restante.
       */
      if (
        blockSize >
        remainingCapacity
      ) {
        throw new Error(
          `La expansión de ${blockSize} tickets excedería la capacidad restante de ${remainingCapacity}.`
        );
      }
    }


    // ==================================================
    // 10. CALCULAR SEQUENCES
    // ==================================================

    const startSequence =
      databaseCapacity +
      1;


    const endSequence =
      databaseCapacity +
      blockSize;


    if (
      endSequence >
      RAFFLE_MAX_CAPACITY
    ) {
      throw new Error(
        `El bloque excedería la capacidad máxima de ${RAFFLE_MAX_CAPACITY} tickets.`
      );
    }


    // ==================================================
    // 11. CREAR TICKETS
    // ==================================================

    const now =
      new Date();


    const raffleNumbers =
      [];


    for (
      let sequence =
        startSequence;

      sequence <=
      endSequence;

      sequence++
    ) {
      const generated =
        buildRaffleNumber(
          sequence
        );


      raffleNumbers.push({
        number:
          generated.number,

        sequence,

        prefixIndex:
          generated.prefixIndex,

        suffix:
          generated.suffix,

        blockNumber,

        status:
          "AVAILABLE",

        code:
          null,

        dni:
          null,

        name:
          null,

        email:
          null,

        ticketIndex:
          null,

        userId:
          null,

        eventId:
          parsedEventId,

        assignedAt:
          null,

        voidedAt:
          null,

        voidReason:
          null,

        assignmentId:
          null,

        createdAt:
          now,

        updatedAt:
          now,
      });
    }


    // ==================================================
    // 12. INSERTAR
    // ==================================================

    await RaffleNumber.bulkCreate(
      raffleNumbers,
      {
        transaction,

        validate:
          true,
      }
    );


    // ==================================================
    // 13. ACTUALIZAR EVENT
    // ==================================================

    await event.update(
      {
        raffleCurrentCapacity:
          endSequence,

        raffleStatus:
          "ACTIVE",
      },
      {
        transaction,
      }
    );


    // ==================================================
    // 14. COMMIT
    // ==================================================

    if (
      ownsTransaction
    ) {
      await transaction.commit();
    }


    // ==================================================
    // 15. INFORMACIÓN DE RANGO
    // ==================================================

    const firstTicket =
      buildRaffleNumber(
        startSequence
      );


    const lastTicket =
      buildRaffleNumber(
        endSequence
      );


    // ==================================================
    // 16. RESPUESTA
    // ==================================================

    return {
      eventId:
        parsedEventId,

      eventName:
        event.name,

      blockNumber,

      initialBlock:
        databaseCapacity ===
        0,

      requestedTickets:
        requestedForExpansion,

      rounds,

      blockSize,

      generatedCount:
        raffleNumbers.length,

      extraCapacity:
        databaseCapacity === 0
          ? 0
          : blockSize -
          requestedForExpansion,

      previousCapacity:
        databaseCapacity,

      currentCapacity:
        endSequence,

      remainingCapacity:
        RAFFLE_MAX_CAPACITY -
        endSequence,

      maxCapacity:
        RAFFLE_MAX_CAPACITY,

      startSequence,

      endSequence,

      firstNumber:
        firstTicket.number,

      lastNumber:
        lastTicket.number,

      firstPrefix:
        firstTicket.prefix,

      firstSuffix:
        firstTicket.suffix,

      lastPrefix:
        lastTicket.prefix,

      lastSuffix:
        lastTicket.suffix,
    };

  } catch (error) {

    if (
      ownsTransaction &&
      !transaction.finished
    ) {
      await transaction.rollback();
    }


    throw error;
  }
}


exports.generateRaffleBlockForEvent =
  generateRaffleBlockForEvent;


/* =====================================================
 INCREMENTAL_POOL
 ASIGNAR TICKETS A USUARIO
===================================================== */

// ======================================================
// INCREMENTAL_POOL
// ASIGNAR TICKETS A USUARIO
// ======================================================

// ======================================================
// INCREMENTAL_POOL
// ASIGNAR TICKETS ALEATORIOS POR BLOQUE
// ======================================================

// ======================================================
// INCREMENTAL_POOL
// ASIGNAR TICKETS ALEATORIOS POR BLOQUE
// ======================================================

async function assignAvailableTicketsToUser(
  user,
  quantity,
  externalTransaction = null
) {
  // ==================================================
  // 1. VALIDAR USER
  // ==================================================

  if (
    !user ||
    !user.id
  ) {
    throw new Error(
      "Usuario inválido para asignación de tickets."
    );
  }

  const eventId =
    Number(
      user.eventId
    );

  const ticketQuantity =
    Number(
      quantity
    );

  if (
    !Number.isInteger(eventId) ||
    eventId <= 0
  ) {
    throw new Error(
      "eventId inválido para asignación."
    );
  }

  if (
    !Number.isInteger(
      ticketQuantity
    ) ||
    ticketQuantity <= 0
  ) {
    throw new Error(
      "La cantidad de tickets a asignar debe ser mayor que cero."
    );
  }

  // ==================================================
  // 2. TRANSACTION
  // ==================================================

  const transaction =
    externalTransaction ||
    await RaffleNumber
      .sequelize
      .transaction();

  const ownsTransaction =
    !externalTransaction;

  try {
    // ==================================================
    // 3. BLOQUEAR EVENTO
    // ==================================================

    const event =
      await Event.findByPk(
        eventId,
        {
          transaction,

          lock:
            transaction.LOCK.UPDATE,
        }
      );

    if (!event) {
      throw new Error(
        "Evento no encontrado durante la asignación."
      );
    }

    // ==================================================
    // 4. SOLO POOL
    // ==================================================

    if (
      event.raffleMode !==
      "INCREMENTAL_POOL"
    ) {
      if (
        ownsTransaction
      ) {
        await transaction.commit();
      }

      return {
        skipped:
          true,

        reason:
          "LEGACY",

        assignedCount:
          0,

        tickets:
          [],
      };
    }

    // ==================================================
    // 5. AUTO ASSIGNMENT
    // ==================================================

    if (
      event.autoTicketAssignment ===
      false
    ) {
      if (
        ownsTransaction
      ) {
        await transaction.commit();
      }

      return {
        skipped:
          true,

        reason:
          "AUTO_ASSIGNMENT_DISABLED",

        assignedCount:
          0,

        tickets:
          [],
      };
    }

    // ==================================================
    // 6. ESTADO DEL SORTEO
    // ==================================================

    if (
      event.raffleStatus ===
      "FINALIZED" ||
      event.raffleStatus ===
      "DRAWN"
    ) {
      throw new Error(
        "El sorteo está cerrado y ya no permite asignar tickets."
      );
    }

    // ==================================================
    // 7. PROTECCIÓN IDEMPOTENTE
    // ==================================================

    const alreadyAssignedTickets =
      await RaffleNumber.findAll({
        where: {
          eventId,

          userId:
            user.id,

          status:
            "ASSIGNED",
        },

        attributes: [
          "number",
          "sequence",
          "assignmentId",
        ],

        order: [
          [
            "sequence",
            "ASC",
          ],
        ],

        transaction,

        lock:
          transaction.LOCK.UPDATE,
      });

    if (
      alreadyAssignedTickets.length >
      0
    ) {
      if (
        ownsTransaction
      ) {
        await transaction.commit();
      }

      return {
        skipped:
          true,

        reason:
          "ALREADY_ASSIGNED",

        assignmentId:
          alreadyAssignedTickets[0]
            .assignmentId,

        assignedCount:
          alreadyAssignedTickets.length,

        tickets:
          alreadyAssignedTickets.map(
            ticket =>
              ticket.number
          ),
      };
    }

    // ==================================================
    // 8. DATOS DE ESTA ASIGNACIÓN
    // ==================================================

    const assignmentId =
      crypto.randomUUID();

    const assignedAt =
      new Date();

    const fullName =
      `${user.firstName || ""}`
        .trim();

    let remaining =
      ticketQuantity;

    let ticketIndex =
      1;

    const selectedTickets =
      [];

    // ==================================================
    // 9. CONSUMIR BLOQUES EN ORDEN
    // ==================================================

    while (
      remaining > 0
    ) {
      // ================================================
      // 9.1 BLOQUE MÁS ANTIGUO CON AVAILABLE
      // ================================================

      const firstAvailableTicket =
        await RaffleNumber.findOne({
          where: {
            eventId,

            status:
              "AVAILABLE",

            userId:
              null,
          },

          attributes: [
            "id",
            "blockNumber",
          ],

          order: [
            [
              "blockNumber",
              "ASC",
            ],

            [
              "sequence",
              "ASC",
            ],
          ],

          transaction,

          lock:
            transaction.LOCK.UPDATE,
        });

      // ================================================
      // 9.2 NO HAY AVAILABLE
      // ================================================

      if (
        !firstAvailableTicket
      ) {
        /*
         * Ya no generamos un bloque fijo.
         *
         * Informamos exactamente cuántos
         * tickets todavía necesitamos.
         *
         * Ejemplo:
         *
         * remaining = 300
         *
         * 300 / 52 = 5.76
         *
         * genera:
         *
         * 6 ciclos
         * 312 tickets.
         */

        await generateRaffleBlockForEvent(
          eventId,
          transaction,
          remaining
        );

        continue;
      }

      const currentBlockNumber =
        Number(
          firstAvailableTicket
            .blockNumber
        );

      if (
        !Number.isInteger(
          currentBlockNumber
        ) ||
        currentBlockNumber <= 0
      ) {
        throw new Error(
          "Se encontró un ticket AVAILABLE sin blockNumber válido."
        );
      }

      // ================================================
      // 9.3 AVAILABLE DEL BLOQUE ACTUAL
      // ================================================

      const availableInBlock =
        await RaffleNumber.count({
          where: {
            eventId,

            blockNumber:
              currentBlockNumber,

            status:
              "AVAILABLE",

            userId:
              null,
          },

          transaction,
        });

      if (
        availableInBlock <= 0
      ) {
        continue;
      }

      // ================================================
      // 9.4 CUÁNTOS NECESITAMOS DE ESTE BLOQUE
      // ================================================

      const take =
        Math.min(
          remaining,
          availableInBlock
        );

      // ================================================
      // 9.5 RANDOM DENTRO DEL BLOQUE
      // ================================================

      const ticketsFromBlock =
        await RaffleNumber.findAll({
          where: {
            eventId,

            blockNumber:
              currentBlockNumber,

            status:
              "AVAILABLE",

            userId:
              null,
          },

          order:
            RaffleNumber
              .sequelize
              .random(),

          limit:
            take,

          transaction,

          lock:
            transaction.LOCK.UPDATE,
        });

      if (
        ticketsFromBlock.length !==
        take
      ) {
        throw new Error(
          `No fue posible reservar tickets del bloque ${currentBlockNumber}. Solicitados: ${take}, obtenidos: ${ticketsFromBlock.length}.`
        );
      }

      // ================================================
      // 9.6 AVAILABLE -> ASSIGNED INMEDIATAMENTE
      // ================================================

      for (
        const ticket of
        ticketsFromBlock
      ) {
        await ticket.update(
          {
            status:
              "ASSIGNED",

            userId:
              user.id,

            dni:
              user.dni ||
              null,

            name:
              fullName ||
              null,

            email:
              user.email ||
              null,

            code:
              user.code ||
              null,

            ticketIndex,

            assignmentId,

            assignedAt,

            voidedAt:
              null,

            voidReason:
              null,
          },
          {
            transaction,
          }
        );

        selectedTickets.push(
          ticket
        );

        ticketIndex++;
      }

      // ================================================
      // 9.7 REDUCIR RESTANTE
      // ================================================

      remaining -=
        ticketsFromBlock.length;
    }

    // ==================================================
    // 10. VERIFICACIÓN FINAL
    // ==================================================

    if (
      selectedTickets.length !==
      ticketQuantity
    ) {
      throw new Error(
        `Asignación incompleta. Solicitados: ${ticketQuantity}, asignados: ${selectedTickets.length}.`
      );
    }

    // ==================================================
    // 11. COMMIT
    // ==================================================

    if (
      ownsTransaction
    ) {
      await transaction.commit();
    }

    // ==================================================
    // 12. RESPUESTA
    // ==================================================

    return {
      skipped:
        false,

      assignmentId,

      userId:
        user.id,

      eventId,

      requested:
        ticketQuantity,

      assignedCount:
        selectedTickets.length,

      tickets:
        selectedTickets.map(
          ticket =>
            ticket.number
        ),
    };

  } catch (error) {
    if (
      ownsTransaction &&
      !transaction.finished
    ) {
      await transaction.rollback();
    }

    throw error;
  }
}


exports.assignAvailableTicketsToUser =
  assignAvailableTicketsToUser;




/* =====================================================
 ENDPOINT
 GENERAR BLOQUE MANUALMENTE
===================================================== */

// ======================================================
// ENDPOINT
// GENERAR EXPANSIÓN MANUAL
// ======================================================

exports.generateRaffleBlock =
  async (req, res) => {

    const eventId =
      Number(
        req.params.eventId ||
        req.body.eventId
      );


    /*
     * Opcional.
     *
     * Si no se envía y ya existe pool:
     * genera solamente 52 tickets.
     *
     * Si el pool no existe:
     * genera los 3952 iniciales.
     */
    const requiredTickets =
      req.body.requiredTickets !==
        undefined
        ? Number(
          req.body.requiredTickets
        )
        : null;


    if (
      !Number.isInteger(
        eventId
      ) ||
      eventId <= 0
    ) {
      return res
        .status(400)
        .json({
          error:
            "eventId inválido",
        });
    }


    if (
      requiredTickets !== null &&
      (
        !Number.isInteger(
          requiredTickets
        ) ||
        requiredTickets <= 0
      )
    ) {
      return res
        .status(400)
        .json({
          error:
            "requiredTickets debe ser un entero mayor que cero.",
        });
    }


    try {

      const result =
        await generateRaffleBlockForEvent(
          eventId,
          null,
          requiredTickets
        );


      return res
        .status(201)
        .json({

          message:
            result.initialBlock
              ? "Pool inicial generado correctamente."
              : "Expansión generada correctamente.",

          eventId:
            result.eventId,

          eventName:
            result.eventName,

          blockNumber:
            result.blockNumber,

          initialBlock:
            result.initialBlock,

          requestedTickets:
            result.requestedTickets,

          rounds:
            result.rounds,

          generated:
            result.generatedCount,

          extraCapacity:
            result.extraCapacity,

          previousCapacity:
            result.previousCapacity,

          currentCapacity:
            result.currentCapacity,

          remainingCapacity:
            result.remainingCapacity,

          maxCapacity:
            result.maxCapacity,

          raffleStatus:
            "ACTIVE",

          range: {

            startSequence:
              result.startSequence,

            endSequence:
              result.endSequence,

            firstNumber:
              result.firstNumber,

            lastNumber:
              result.lastNumber,

            firstPrefix:
              result.firstPrefix,

            firstSuffix:
              result.firstSuffix,

            lastPrefix:
              result.lastPrefix,

            lastSuffix:
              result.lastSuffix,
          },
        });

    } catch (error) {

      console.error(
        "Error generateRaffleBlock:",
        error
      );


      const message =
        String(
          error.message ||
          ""
        );


      const status =

        message.includes(
          "Evento no encontrado"
        )
          ? 404

          : message.includes(
            "no utiliza"
          ) ||
            message.includes(
              "inválido"
            ) ||
            message.includes(
              "requiredTickets"
            )
            ? 400

            : message.includes(
              "desincronizada"
            ) ||
              message.includes(
                "tickets legacy"
              ) ||
              message.includes(
                "No se pueden generar"
              ) ||
              message.includes(
                "capacidad"
              )
              ? 409

              : 500;


      return res
        .status(status)
        .json({

          error:
            "Error generando tickets",

          details:
            message,
        });
    }
  };

/* =====================================================
   RESUMEN DEL POOL
===================================================== */

// ======================================================
// RESUMEN DEL POOL
// ======================================================

// ======================================================
// RESUMEN DEL POOL
// ======================================================

exports.getRafflePoolSummary =
  async (req, res) => {

    const eventId =
      Number(
        req.params.eventId ||
        req.query.eventId
      );


    if (
      !Number.isInteger(
        eventId
      ) ||
      eventId <= 0
    ) {
      return res
        .status(400)
        .json({
          error:
            "eventId inválido",
        });
    }


    try {

      // ==================================================
      // EVENTO
      // ==================================================

      const event =
        await Event.findByPk(
          eventId,
          {
            attributes: [

              "id",
              "name",

              "raffleMode",
              "raffleStatus",

              "raffleCurrentCapacity",

              "raffleMaxSuggested",

              "raffleManualExpansion",

              "autoTicketAssignment",
            ],
          }
        );


      if (!event) {
        return res
          .status(404)
          .json({
            error:
              "Evento no encontrado",
          });
      }


      if (
        event.raffleMode !==
        "INCREMENTAL_POOL"
      ) {
        return res
          .status(400)
          .json({

            error:
              "Este evento utiliza el sistema LEGACY.",

            raffleMode:
              event.raffleMode,
          });
      }


      // ==================================================
      // TOTALES
      // ==================================================

      const [
        totalStored,
        available,
        assigned,
        voidCount,
        maxBlockNumber,
        maxSequence,
      ] =
        await Promise.all([

          RaffleNumber.count({
            where: {
              eventId,
            },
          }),

          RaffleNumber.count({
            where: {

              eventId,

              status:
                "AVAILABLE",
            },
          }),

          RaffleNumber.count({
            where: {

              eventId,

              status:
                "ASSIGNED",
            },
          }),

          RaffleNumber.count({
            where: {

              eventId,

              status:
                "VOID",
            },
          }),

          RaffleNumber.max(
            "blockNumber",
            {
              where: {

                eventId,

                blockNumber: {
                  [Op.not]:
                    null,
                },
              },
            }
          ),

          RaffleNumber.max(
            "sequence",
            {
              where: {

                eventId,

                sequence: {
                  [Op.not]:
                    null,
                },
              },
            }
          ),
        ]);


      const currentCapacity =
        Number(
          event.raffleCurrentCapacity ||
          0
        );


      const databaseCapacity =
        Number(
          maxSequence ||
          0
        );


      const currentBlockNumber =
        Number(
          maxBlockNumber ||
          0
        );


      // ==================================================
      // BLOQUES GENERADOS
      // ==================================================

      const generatedBlocks =
        [];


      for (
        let blockNumber = 1;

        blockNumber <=
        currentBlockNumber;

        blockNumber++
      ) {

        const [
          stored,
          blockAvailable,
          blockAssigned,
          blockVoid,
          minSequence,
          maxSequenceBlock,
        ] =
          await Promise.all([

            RaffleNumber.count({
              where: {
                eventId,
                blockNumber,
              },
            }),

            RaffleNumber.count({
              where: {

                eventId,

                blockNumber,

                status:
                  "AVAILABLE",
              },
            }),

            RaffleNumber.count({
              where: {

                eventId,

                blockNumber,

                status:
                  "ASSIGNED",
              },
            }),

            RaffleNumber.count({
              where: {

                eventId,

                blockNumber,

                status:
                  "VOID",
              },
            }),

            RaffleNumber.min(
              "sequence",
              {
                where: {
                  eventId,
                  blockNumber,
                },
              }
            ),

            RaffleNumber.max(
              "sequence",
              {
                where: {
                  eventId,
                  blockNumber,
                },
              }
            ),
          ]);


        /*
         * Como todo bloque se genera
         * en ciclos completos de 52:
         */
        const rounds =
          stored > 0
            ? stored /
            MAX_PREFIXES
            : 0;


        let firstNumber =
          null;


        let lastNumber =
          null;


        if (
          minSequence
        ) {
          firstNumber =
            buildRaffleNumber(
              Number(
                minSequence
              )
            ).number;
        }


        if (
          maxSequenceBlock
        ) {
          lastNumber =
            buildRaffleNumber(
              Number(
                maxSequenceBlock
              )
            ).number;
        }


        generatedBlocks.push({

          blockNumber,

          rounds,

          size:
            stored,

          assigned:
            blockAssigned,

          available:
            blockAvailable,

          void:
            blockVoid,

          startSequence:
            minSequence ||
            null,

          endSequence:
            maxSequenceBlock ||
            null,

          firstNumber,

          lastNumber,

          exhausted:
            blockAvailable ===
            0,
        });
      }


      // ==================================================
      // ÚLTIMO BLOQUE
      // ==================================================

      const currentBlock =
        generatedBlocks.length >
          0
          ? generatedBlocks[
          generatedBlocks.length -
          1
          ]
          : null;


      // ==================================================
      // CAPACIDAD
      // ==================================================

      const remainingCapacity =
        Math.max(
          RAFFLE_MAX_CAPACITY -
          currentCapacity,
          0
        );


      const remainingRounds =
        Math.floor(
          remainingCapacity /
          MAX_PREFIXES
        );


      // ==================================================
      // PORCENTAJES
      // ==================================================

      const assignedPercentage =
        currentCapacity >
          0
          ? Number(
            (
              (
                assigned /
                currentCapacity
              ) *
              100
            ).toFixed(2)
          )
          : 0;


      const availablePercentage =
        currentCapacity >
          0
          ? Number(
            (
              (
                available /
                currentCapacity
              ) *
              100
            ).toFixed(2)
          )
          : 0;


      // ==================================================
      // CONSISTENCIA
      // ==================================================

      const capacityMatchesDatabase =
        currentCapacity ===
        databaseCapacity;


      const totalsMatch =
        totalStored ===
        (
          available +
          assigned +
          voidCount
        );


      const overallConsistency =
        capacityMatchesDatabase &&
        totalsMatch;


      // ==================================================
      // RESPONSE
      // ==================================================

      return res
        .status(200)
        .json({

          eventId:
            event.id,

          eventName:
            event.name,

          raffleMode:
            event.raffleMode,

          raffleStatus:
            event.raffleStatus,


          // ==============================================
          // CONFIGURACIÓN
          // ==============================================

          poolConfiguration: {

            prefixes:
              MAX_PREFIXES,

            ticketsPerRound:
              MAX_PREFIXES,

            initialRounds:
              INITIAL_POOL_ROUNDS,

            initialBlockSize:
              INITIAL_POOL_SIZE,

            expansionMode:
              "DYNAMIC",

            expansionRule:
              "CEIL(requiredTickets / 52) * 52",

            minimumExpansion:
              MAX_PREFIXES,

            maximumRounds:
              RAFFLE_MAX_ROUNDS,

            maximumCapacity:
              RAFFLE_MAX_CAPACITY,
          },


          // ==============================================
          // CAPACIDAD
          // ==============================================

          capacity: {

            current:
              currentCapacity,

            database:
              databaseCapacity,

            maximum:
              RAFFLE_MAX_CAPACITY,

            remainingToMaximum:
              remainingCapacity,

            remainingRounds,

            percentageGenerated:
              Number(
                (
                  (
                    currentCapacity /
                    RAFFLE_MAX_CAPACITY
                  ) *
                  100
                ).toFixed(2)
              ),
          },


          // ==============================================
          // TOTALES
          // ==============================================

          totals: {

            stored:
              totalStored,

            assigned,

            available,

            void:
              voidCount,

            assignedPercentage,

            availablePercentage,
          },


          // ==============================================
          // BLOQUE ACTUAL
          // ==============================================

          currentBlock,


          // ==============================================
          // SIGUIENTE EXPANSIÓN
          // ==============================================

          nextExpansion: {

            dynamic:
              true,

            ticketsPerRound:
              MAX_PREFIXES,

            minimumTickets:
              remainingCapacity >
                0
                ? Math.min(
                  MAX_PREFIXES,
                  remainingCapacity
                )
                : 0,

            remainingCapacity,

            canGenerate:
              remainingCapacity >
              0,
          },


          // ==============================================
          // HISTORIAL DE BLOQUES
          // ==============================================

          blocks:
            generatedBlocks,


          // ==============================================
          // SETTINGS
          // ==============================================

          settings: {

            suggestedMaximum:
              event.raffleMaxSuggested,

            manualExpansion:
              event.raffleManualExpansion,

            autoTicketAssignment:
              event.autoTicketAssignment,
          },


          // ==============================================
          // CONSISTENCIA
          // ==============================================

          consistency: {

            valid:
              overallConsistency,

            capacityMatchesDatabase,

            totalsMatch,

            eventCapacity:
              currentCapacity,

            databaseCapacity,

            difference:
              currentCapacity -
              databaseCapacity,
          },
        });


    } catch (error) {

      console.error(
        "Error getRafflePoolSummary:",
        error
      );


      return res
        .status(500)
        .json({

          error:
            "Error obteniendo el resumen del pool",

          details:
            error.message,
        });
    }
  };
/* =====================================================
   LEGACY
   GENERACIÓN TRADICIONAL
===================================================== */

exports.generateRaffleNumbers =
  async (req, res) => {

    const {
      eventId,
      numbersPerTicket = 10,
    } = req.body;


    try {

      const event =
        await Event.findByPk(
          eventId,
          {
            attributes: [

              "id",
              "name",

              "ticketsGenerated",

              "raffleMode",
            ],
          }
        );


      if (!event) {

        return res.status(404).json({
          error:
            "Evento no encontrado",
        });
      }


      /*
       * MUY IMPORTANTE:
       *
       * Nunca ejecutar LEGACY sobre POOL.
       */
      if (
        event.raffleMode ===
        "INCREMENTAL_POOL"
      ) {

        return res.status(400).json({

          error:
            "Este evento utiliza el sistema incremental. No se puede ejecutar la generación legacy.",
        });
      }


      if (
        event.ticketsGenerated
      ) {

        return res.status(400).json({

          error:
            "Los números de sorteo ya fueron generados para este evento",
        });
      }


      const users =
        await User.findAll(
          {
            where: {

              eventId,

              status:
                true,

              ticketsBought: {
                [Op.gt]:
                  0,
              },
            },

            order: [
              [
                "code",
                "ASC"
              ]
            ],
          }
        );


      if (
        !users.length
      ) {

        return res.status(404).json({

          msg:
            "Sin usuarios para el evento",
        });
      }


      const grouped =
        {};


      let totalCupos =
        0;


      for (
        const user of users
      ) {

        if (
          !grouped[
          user.code
          ]
        ) {

          grouped[
            user.code
          ] = {

            dni:
              user.dni,

            email:
              user.email,

            name:
              `${user.firstName}`,

            userId:
              user.id,

            ticketsUser:
              0,
          };
        }


        grouped[
          user.code
        ].ticketsUser +=
          user.ticketsBought;


        totalCupos +=
          user.ticketsBought;
      }


      const totalNumbers =
        totalCupos *
        numbersPerTicket;


      const raffleNumbers =
        [];


      let finalCodes =
        [];


      const MIN_CODES_FOR_RAFFLE =
        260;


      /*
       * ============================================
       * MENOS DE 260
       * ============================================
       */
      if (
        totalNumbers <
        MIN_CODES_FOR_RAFFLE
      ) {

        const pad =
          (num) =>
            num
              .toString()
              .padStart(
                3,
                "0"
              );


        const availableNumbers =
          Array.from(
            {
              length:
                totalNumbers,
            },
            (_, index) =>
              pad(
                index + 1
              )
          );


        shuffleArray(
          availableNumbers
        );

        shuffleArray(
          availableNumbers
        );


        let index =
          0;


        for (
          const code of
          Object.keys(grouped)
        ) {

          const {

            ticketsUser,

            dni,

            email,

            name,

            userId,

          } =
            grouped[code];


          const quantity =
            ticketsUser *
            numbersPerTicket;


          for (
            let i = 0;
            i < quantity;
            i++
          ) {

            raffleNumbers.push({

              number:
                availableNumbers[
                index++
                ],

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


      /*
       * ============================================
       * 260 O MÁS
       * ============================================
       */
      else {

        const base =
          Math.floor(
            totalNumbers /
            MAX_PREFIXES
          );


        const remainder =
          totalNumbers %
          MAX_PREFIXES;


        const allCodes =
          [];


        for (
          let prefixIndex =
            0;

          prefixIndex <
          MAX_PREFIXES;

          prefixIndex++
        ) {

          const prefix =
            getLetterPrefix(
              prefixIndex
            );


          const count =
            prefixIndex <
              remainder
              ? base + 1
              : base;


          for (
            let i = 1;
            i <= count;
            i++
          ) {

            allCodes.push(
              `${prefix}${i}`
            );
          }
        }


        finalCodes =
          allCodes.slice(
            0,
            totalNumbers
          );


        shuffleArray(
          finalCodes
        );


        let index =
          0;


        for (
          const code of
          Object.keys(grouped)
        ) {

          const {

            ticketsUser,

            dni,

            email,

            name,

            userId,

          } =
            grouped[code];


          const quantity =
            ticketsUser *
            numbersPerTicket;


          for (
            let i = 0;
            i < quantity;
            i++
          ) {

            raffleNumbers.push({

              number:
                finalCodes[
                index++
                ],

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


      const transaction =
        await RaffleNumber
          .sequelize
          .transaction();


      try {

        await RaffleNumber.bulkCreate(
          raffleNumbers,
          {
            transaction,
          }
        );


        await event.update(
          {
            ticketsGenerated:
              true,
          },
          {
            transaction,
          }
        );


        await transaction.commit();

      } catch (error) {

        if (
          !transaction.finished
        ) {

          await transaction.rollback();
        }


        throw error;
      }


      return res.json({

        message:
          "Números generados correctamente",

        raffleMode:
          "LEGACY",

        perTicket:
          numbersPerTicket,

        totalUsers:
          Object.keys(
            grouped
          ).length,

        totalNumbers,

        lastCode:
          raffleNumbers
            .at(-1)
            ?.number ||
          null,

        preview:
          raffleNumbers.slice(
            0,
            10
          ),
      });

    } catch (error) {

      console.error(
        "Error generateRaffleNumbers:",
        error
      );


      return res
        .status(500)
        .json({

          error:
            "Error generando números aleatorios",

          details:
            error.message,
        });
    }
  };

/* =====================================================
   CONSULTAR TICKETS POR DNI
===================================================== */

// ======================================================
// CONSULTAR TICKETS POR DNI
// ======================================================

exports.getTicketsByDni =
  async (req, res) => {
    const dni =
      String(
        req.query.dni ||
        ""
      ).trim();

    const eventId =
      req.query.eventId
        ? Number(
          req.query.eventId
        )
        : null;

    if (!dni) {
      return res
        .status(400)
        .json({
          error:
            "DNI requerido",
        });
    }

    if (
      req.query.eventId &&
      (
        !Number.isInteger(eventId) ||
        eventId <= 0
      )
    ) {
      return res
        .status(400)
        .json({
          error:
            "eventId inválido",
        });
    }

    try {
      // ==================================================
      // 1. BUSCAR REGISTRO MÁS RECIENTE
      // ==================================================

      const user =
        await User.findOne({
          where: {
            dni,

            ...(
              eventId
                ? {
                  eventId,
                }
                : {}
            ),
          },

          include: [
            {
              model:
                Event,

              as:
                "event",

              attributes: [
                "id",
                "name",
                "raffleMode",
                "raffleStatus",
              ],
            },
          ],

          order: [
            [
              "createdAt",
              "DESC",
            ],
          ],
        });

      if (!user) {
        return res
          .status(404)
          .json({
            error:
              "Usuario no registrado en este evento.",
          });
      }

      const resolvedEventId =
        user.eventId;

      const raffleMode =
        user.event
          ?.raffleMode ||
        "LEGACY";

      // ==================================================
      // 2. INCREMENTAL_POOL
      // ==================================================

      if (
        raffleMode ===
        "INCREMENTAL_POOL"
      ) {
        /*
         * Aquí NO buscamos por user.id.
         *
         * Buscamos:
         *
         * eventId + DNI + ASSIGNED
         *
         * porque un DNI puede tener varias
         * transacciones/User.
         */
        const tickets =
          await RaffleNumber.findAll({
            where: {
              eventId:
                resolvedEventId,

              dni,

              status:
                "ASSIGNED",
            },

            attributes: [
              "number",
              "sequence",
              "prefixIndex",
              "suffix",
              "assignmentId",
              "assignedAt",
              "userId",
            ],

            order: [
              [
                "sequence",
                "ASC",
              ],
            ],
          });

        /*
         * Ya tiene algún ticket validado.
         */
        if (
          tickets.length > 0
        ) {
          return res
            .status(200)
            .json({
              total:
                tickets.length,

              dni,

              eventId:
                resolvedEventId,

              raffleMode,

              tickets:
                tickets.map(
                  ticket =>
                    ticket.number
                ),
            });
        }

        /*
         * Todavía no tiene tickets.
         *
         * Revisamos si hay alguna
         * transacción validada.
         */
        const validatedUser =
          await User.findOne({
            where: {
              dni,

              eventId:
                resolvedEventId,

              status:
                true,
            },

            order: [
              [
                "createdAt",
                "DESC",
              ],
            ],
          });

        if (
          validatedUser
        ) {
          return res
            .status(200)
            .json({
              total:
                0,

              dni,

              eventId:
                resolvedEventId,

              raffleMode,

              message:
                "Tu pago fue validado, pero tus tickets aún no han sido asignados.",

              tickets:
                [],
            });
        }

        return res
          .status(200)
          .json({
            total:
              0,

            dni,

            eventId:
              resolvedEventId,

            raffleMode,

            message:
              "Gracias por registrarte, tu pago está siendo validado.",

            tickets:
              [],
          });
      }

      // ==================================================
      // 3. LEGACY
      // ==================================================

      /*
       * Conservamos el comportamiento tradicional.
       */
      if (
        user.status ===
        false
      ) {
        return res
          .status(200)
          .json({
            total:
              0,

            dni,

            eventId:
              resolvedEventId,

            raffleMode,

            message:
              "Gracias por registrarte, tu pago está siendo validado.",

            tickets:
              [],
          });
      }

      const tickets =
        await RaffleNumber.findAll({
          where: {
            eventId:
              resolvedEventId,

            [Op.or]: [
              {
                userId:
                  user.id,
              },

              {
                userId:
                  null,

                dni:
                  user.dni,
              },
            ],
          },

          attributes: [
            "number",
          ],

          order: [
            [
              "number",
              "ASC",
            ],
          ],
        });

      if (
        tickets.length ===
        0
      ) {
        return res
          .status(200)
          .json({
            total:
              0,

            dni,

            eventId:
              resolvedEventId,

            raffleMode,

            message:
              "Tu pago fue validado. La generación de tus tickets se realizará el mismo día del sorteo.",

            tickets:
              [],
          });
      }

      return res
        .status(200)
        .json({
          total:
            tickets.length,

          dni,

          eventId:
            resolvedEventId,

          raffleMode,

          tickets:
            tickets.map(
              ticket =>
                ticket.number
            ),
        });

    } catch (error) {
      console.error(
        "Error getTicketsByDni:",
        error
      );

      return res
        .status(500)
        .json({
          error:
            "Error interno al obtener tickets",

          details:
            error.message,
        });
    }
  };

/* =====================================================
   REPORTE GENERAL DEL EVENTO
===================================================== */

exports.getRaffleReport =
  async (req, res) => {

    const eventId =
      Number(
        req.params.eventId
      );


    if (
      !Number.isInteger(
        eventId
      ) ||
      eventId <= 0
    ) {

      return res
        .status(400)
        .json({
          error:
            "eventId inválido",
        });
    }


    try {

      const event =
        await Event.findByPk(
          eventId,
          {
            attributes: [

              "id",
              "name",

              "raffleMode",
            ],
          }
        );


      if (!event) {

        return res
          .status(404)
          .json({
            error:
              "Evento no encontrado",
          });
      }


      const users =
        await User.findAll(
          {
            where: {

              eventId,

              status:
                true,

              ticketsBought: {
                [Op.gt]:
                  0,
              },
            },

            attributes: [

              "id",
              "dni",

              "firstName",

              "ticketsBought",

              "email",
            ],

            order: [

              [
                "firstName",
                "ASC"
              ],

            ],
          }
        );


      const userIds =
        users.map(
          user =>
            user.id
        );


      const ticketWhere = {

        eventId,

        userId: {
          [Op.in]:
            userIds,
        },
      };


      /*
       * POOL:
       * no mostrar AVAILABLE.
       */
      if (
        event.raffleMode ===
        "INCREMENTAL_POOL"
      ) {

        ticketWhere.status =
          "ASSIGNED";
      }


      const raffleNumbers =
        userIds.length > 0

          ? await RaffleNumber.findAll(
            {
              where:
                ticketWhere,

              attributes: [

                "number",

                "userId",

                "sequence",
              ],

              order:
                event.raffleMode ===
                  "INCREMENTAL_POOL"

                  ? [
                    [
                      "sequence",
                      "ASC"
                    ]
                  ]

                  : [
                    [
                      "number",
                      "ASC"
                    ]
                  ],
            }
          )

          : [];


      const numbersByUser =
        new Map();


      for (
        const ticket of
        raffleNumbers
      ) {

        if (
          !numbersByUser.has(
            ticket.userId
          )
        ) {

          numbersByUser.set(
            ticket.userId,
            []
          );
        }


        numbersByUser
          .get(
            ticket.userId
          )
          .push(
            ticket.number
          );
      }


      let totalNumerosGenerados =
        0;


      const report =
        users.map(
          user => {

            const numbers =
              numbersByUser.get(
                user.id
              ) || [];


            totalNumerosGenerados +=
              numbers.length;


            return {

              userId:
                user.id,

              dni:
                user.dni,

              email:
                user.email,

              name:
                `${user.firstName}`
                  .trim(),

              ticketsComprados:
                user.ticketsBought,

              totalNumerosGenerados:
                numbers.length,

              numbers,
            };
          }
        );


      return res
        .status(200)
        .json({

          eventId,

          eventName:
            event.name,

          raffleMode:
            event.raffleMode,

          totalUsuarios:
            report.length,

          totalNumerosGenerados,

          data:
            report,
        });

    } catch (error) {

      console.error(
        "Error getRaffleReport:",
        error
      );


      return res
        .status(500)
        .json({

          error:
            "Error generando el reporte de números de rifa",

          details:
            error.message,
        });
    }
  };

/* =====================================================
   OBTENER NÚMEROS DEL EVENTO
===================================================== */

exports.getRaffleNumbers =
  async (req, res) => {

    const {
      eventId,
      code,
    } = req.query;


    if (!eventId) {

      return res
        .status(400)
        .json({
          error:
            "Se requiere el eventId",
        });
    }


    try {

      const event =
        await Event.findByPk(
          eventId,
          {
            attributes: [
              "id",
              "raffleMode",
            ],
          }
        );


      if (!event) {

        return res
          .status(404)
          .json({
            error:
              "Evento no encontrado",
          });
      }


      const where = {
        eventId,
      };


      /*
       * POOL:
       * solamente tickets vendidos/asignados.
       */
      if (
        event.raffleMode ===
        "INCREMENTAL_POOL"
      ) {

        where.status =
          "ASSIGNED";
      }


      if (code) {

        where.code =
          String(code)
            .toUpperCase();
      }


      const numbers =
        await RaffleNumber.findAll(
          {
            where,

            order:
              event.raffleMode ===
                "INCREMENTAL_POOL"

                ? [
                  [
                    "sequence",
                    "ASC"
                  ]
                ]

                : [
                  [
                    "code",
                    "ASC"
                  ]
                ],

            attributes: [

              "number",

              "code",

              "dni",

              "name",

              "userId",

              "status",

              "sequence",
            ],
          }
        );


      const users =
        await User.findAll(
          {
            where: {
              eventId,
            },

            attributes: [
              "dni",
              "email",
            ],
          }
        );


      const emailMap =
        {};


      for (
        const user of users
      ) {

        if (
          !emailMap[
          user.dni
          ]
        ) {

          emailMap[
            user.dni
          ] = [];
        }


        if (
          user.email &&
          !emailMap[
            user.dni
          ].includes(
            user.email
          )
        ) {

          emailMap[
            user.dni
          ].push(
            user.email
          );
        }
      }


      const response =
        numbers.map(
          ticket => ({

            ...ticket.toJSON(),

            emails:
              emailMap[
              ticket.dni
              ] || [],
          })
        );


      return res.json({

        raffleMode:
          event.raffleMode,

        count:
          response.length,

        numbers:
          response,
      });

    } catch (error) {

      console.error(
        "Error al obtener números:",
        error
      );


      return res
        .status(500)
        .json({

          error:
            "Error interno al obtener los números",
        });
    }
  };

/* =====================================================
   TICKETS AGRUPADOS POR DNI
===================================================== */

exports.getTicketsByDniGrouped =
  async (req, res) => {

    try {

      const dni =
        String(
          req.params.dni ||
          ""
        ).trim();


      if (!dni) {

        return res
          .status(400)
          .json({
            error:
              "DNI requerido",
          });
      }


      /*
       * Excluimos VOID.
       *
       * LEGACY antiguos pueden tener
       * status AVAILABLE por default,
       * así que NO podemos filtrar
       * solamente ASSIGNED aquí.
       */
      const raffleNumbers =
        await RaffleNumber.findAll(
          {
            where: {

              dni,

              status: {
                [Op.ne]:
                  "VOID",
              },
            },

            include: [
              {
                model:
                  Event,

                as:
                  "event",

                attributes: [

                  "id",

                  "eventCode",

                  "name",

                  "imageUrl",

                  "startDate",

                  "endDate",

                  "raffleMode",
                ],
              },
            ],

            order: [

              [
                "eventId",
                "DESC"
              ],

              [
                "sequence",
                "ASC"
              ],

              [
                "number",
                "ASC"
              ],
            ],
          }
        );


      const grouped =
        {};


      for (
        const ticket of
        raffleNumbers
      ) {

        const event =
          ticket.event;


        if (!event) {
          continue;
        }


        /*
         * En POOL solamente ASSIGNED.
         */
        if (
          event.raffleMode ===
          "INCREMENTAL_POOL" &&
          ticket.status !==
          "ASSIGNED"
        ) {

          continue;
        }


        if (
          !grouped[
          event.id
          ]
        ) {

          grouped[
            event.id
          ] = {

            event: {

              id:
                event.id,

              eventCode:
                event.eventCode,

              name:
                event.name,

              imageUrl:
                event.imageUrl,

              startDate:
                event.startDate,

              endDate:
                event.endDate,

              raffleMode:
                event.raffleMode,
            },

            totalTickets:
              0,

            tickets:
              [],
          };
        }


        grouped[
          event.id
        ].tickets.push(
          {

            id:
              ticket.id,

            number:
              ticket.number,

            code:
              ticket.code,

            email:
              ticket.email,

            status:
              ticket.status,

            assignmentId:
              ticket.assignmentId,

            assignedAt:
              ticket.assignedAt,

            createdAt:
              ticket.createdAt,
          }
        );


        grouped[
          event.id
        ].totalTickets++;
      }


      return res.json({

        totalEvents:
          Object.keys(
            grouped
          ).length,

        events:
          Object.values(
            grouped
          ),
      });

    } catch (error) {

      console.error(
        "Error getTicketsByDniGrouped:",
        error
      );


      return res
        .status(500)
        .json({

          error:
            "Error obteniendo tickets",
        });
    }
  };

/* =====================================================
   EXPORTAR EXCEL
===================================================== */

exports.exportSortedRaffleNumbersExcel =
  async (req, res) => {

    const {
      eventId,
      code,
    } = req.query;


    if (!eventId) {

      return res
        .status(400)
        .json({
          error:
            "Se requiere el eventId",
        });
    }


    try {

      const event =
        await Event.findByPk(
          eventId,
          {
            attributes: [

              "id",

              "name",

              "raffleMode",
            ],
          }
        );


      if (!event) {

        return res
          .status(404)
          .json({
            error:
              "Evento no encontrado",
          });
      }


      const where = {
        eventId,
      };


      /*
       * POOL:
       *
       * Excel solamente contiene
       * tickets realmente asignados.
       */
      if (
        event.raffleMode ===
        "INCREMENTAL_POOL"
      ) {

        where.status =
          "ASSIGNED";
      }


      if (code) {

        where.code =
          String(code)
            .toUpperCase();
      }


      const numbers =
        await RaffleNumber.findAll(
          {
            where,

            attributes: [

              "number",

              "code",

              "dni",

              "email",

              "name",

              "sequence",

              "status",

              "assignmentId",
            ],
          }
        );


      /*
       * Ordenar:
       *
       * A1
       * A2
       * B1
       * ...
       *
       * y soportar LEGACY 001, 002...
       */
      const sortedNumbers =
        [...numbers].sort(
          (a, b) => {

            /*
             * En POOL tenemos sequence,
             * que es el orden real.
             */
            if (
              event.raffleMode ===
              "INCREMENTAL_POOL"
            ) {

              return (
                Number(
                  a.sequence || 0
                ) -
                Number(
                  b.sequence || 0
                )
              );
            }


            const getParts =
              (str) => {

                const match =
                  String(str)
                    .match(
                      /^([A-ZÑ]+)?(\d+)$/i
                    );


                if (!match) {

                  return [
                    "",
                    0
                  ];
                }


                const prefix =
                  match[1] ||
                  "";


                const suffix =
                  parseInt(
                    match[2],
                    10
                  );


                return [
                  prefix,
                  suffix
                ];
              };


            const [
              prefixA,
              suffixA
            ] =
              getParts(
                a.number
              );


            const [
              prefixB,
              suffixB
            ] =
              getParts(
                b.number
              );


            if (
              prefixA.length !==
              prefixB.length
            ) {

              return (
                prefixA.length -
                prefixB.length
              );
            }


            const prefixCompare =
              prefixA.localeCompare(
                prefixB
              );


            if (
              prefixCompare !==
              0
            ) {

              return prefixCompare;
            }


            return (
              suffixA -
              suffixB
            );
          }
        );


      const workbook =
        new ExcelJS.Workbook();


      /* ===============================================
         HOJA 1
      =============================================== */

      const worksheet =
        workbook.addWorksheet(
          "Tickets Ordenados"
        );


      worksheet.columns = [

        {
          header:
            "Número",

          key:
            "number",

          width:
            12,
        },

        {
          header:
            "Código",

          key:
            "code",

          width:
            12,
        },

        {
          header:
            "DNI",

          key:
            "dni",

          width:
            15,
        },

        {
          header:
            "Email",

          key:
            "email",

          width:
            35,
        },

        {
          header:
            "Nombre",

          key:
            "name",

          width:
            30,
        },

        {
          header:
            "Estado",

          key:
            "status",

          width:
            15,
        },
      ];


      for (
        const ticket of
        sortedNumbers
      ) {

        worksheet.addRow({

          number:
            ticket.number,

          code:
            ticket.code,

          dni:
            ticket.dni,

          email:
            ticket.email,

          name:
            ticket.name,

          status:
            ticket.status,
        });
      }


      /* ===============================================
         HOJA 2
      =============================================== */

      const resumenHoja =
        workbook.addWorksheet(
          "Resumen por DNI"
        );


      resumenHoja.columns = [

        {
          header:
            "DNI",

          key:
            "dni",

          width:
            15,
        },

        {
          header:
            "Email",

          key:
            "email",

          width:
            35,
        },

        {
          header:
            "Nombre",

          key:
            "name",

          width:
            30,
        },

        {
          header:
            "Cantidad de Códigos",

          key:
            "cantidad",

          width:
            20,
        },

        {
          header:
            "Códigos",

          key:
            "codigos",

          width:
            100,
        },
      ];


      const resumenMap =
        new Map();


      for (
        const ticket of
        sortedNumbers
      ) {

        const dni =
          ticket.dni;


        if (!dni) {
          continue;
        }


        if (
          !resumenMap.has(
            dni
          )
        ) {

          resumenMap.set(
            dni,
            {

              dni,

              email:
                ticket.email,

              name:
                ticket.name,

              codigos: [
                ticket.number
              ],
            }
          );

        } else {

          resumenMap
            .get(dni)
            .codigos
            .push(
              ticket.number
            );
        }
      }


      for (
        const resumen of
        resumenMap.values()
      ) {

        resumenHoja.addRow({

          dni:
            resumen.dni,

          email:
            resumen.email,

          name:
            resumen.name,

          cantidad:
            resumen
              .codigos
              .length,

          codigos:
            resumen
              .codigos
              .join(", "),
        });
      }


      res.setHeader(
        "Content-Type",
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
      );


      res.setHeader(
        "Content-Disposition",
        `attachment; filename="reporte_tickets_evento_${eventId}.xlsx"`
      );


      await workbook.xlsx.write(
        res
      );


      return res.end();

    } catch (error) {

      console.error(
        "Error al exportar Excel:",
        error
      );


      if (
        !res.headersSent
      ) {

        return res
          .status(500)
          .json({

            error:
              "Error interno al exportar Excel",

            details:
              error.message,
          });
      }
    }
  };