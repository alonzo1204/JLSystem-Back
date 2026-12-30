const User = require("../models/user");
const RaffleNumber = require("../models/RaffleNumber");
const Event = require("../models/event");
const { isQrOnly } = require("../services/eventModality.service");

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

// Cada expansión mínima tendrá 10 vueltas completas.
const EXPANSION_ROUNDS = 15;

// 10 vueltas × 52 prefijos = 520 tickets.
const MIN_EXPANSION_SIZE =
  EXPANSION_ROUNDS *
  MAX_PREFIXES;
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
  250;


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

  const requiredRounds =
    Math.ceil(
      required /
      MAX_PREFIXES
    );

  const rounds =
    Math.ceil(
      requiredRounds /
      EXPANSION_ROUNDS
    ) *
    EXPANSION_ROUNDS;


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


    if (
      await isQrOnly(
        event.id,
        transaction
      )
    ) {
      throw new Error(
        "El evento es exclusivamente QR y no genera números de sorteo."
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
        MIN_EXPANSION_SIZE;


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

    if (
      await isQrOnly(
        event.id,
        transaction
      )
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
          "QR_ONLY_EVENT",

        assignedCount:
          0,

        tickets:
          [],
      };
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
    // 9. ASIGNAR ALEATORIAMENTE DESDE TODO EL POOL
    // ==================================================

    while (
      remaining > 0
    ) {
      // ================================================
      // 9.1 CONTAR TODOS LOS AVAILABLE DEL EVENTO
      // ================================================

      const availableCount =
        await RaffleNumber.count({
          where: {
            eventId,

            status:
              "AVAILABLE",

            userId:
              null,
          },

          transaction,
        });


      // ================================================
      // 9.2 SI NO ALCANZAN, GENERAR UNA EXPANSIÓN
      // ================================================

      if (
        availableCount <
        remaining
      ) {
        const missingTickets =
          remaining -
          availableCount;

        /*
         * Tu generateRaffleBlockForEvent ya redondea
         * la expansión a grupos de 10 vueltas:
         *
         * 10 × 52 = 520 tickets.
         */
        await generateRaffleBlockForEvent(
          eventId,
          transaction,
          missingTickets
        );

        continue;
      }


      // ================================================
      // 9.3 SELECCIONAR DESDE TODO EL POOL
      // ================================================

      const ticketsToAssign =
        await RaffleNumber.findAll({
          where: {
            eventId,

            status:
              "AVAILABLE",

            userId:
              null,
          },

          /*
           * IMPORTANTE:
           *
           * Ya no filtramos por blockNumber.
           * PostgreSQL seleccionará aleatoriamente
           * desde todos los AVAILABLE del evento.
           */
          order:
            RaffleNumber
              .sequelize
              .random(),

          limit:
            remaining,

          transaction,

          lock:
            transaction.LOCK.UPDATE,

          /*
           * Evita conflictos si se validan
           * varios pagos simultáneamente.
           */
          skipLocked:
            true,
        });


      // ================================================
      // 9.4 VALIDAR RESERVA
      // ================================================

      if (
        ticketsToAssign.length ===
        0
      ) {
        /*
         * Puede ocurrir si otro proceso bloqueó
         * temporalmente los tickets disponibles.
         */
        throw new Error(
          "No fue posible reservar tickets disponibles. Intente nuevamente."
        );
      }


      // ================================================
      // 9.5 AVAILABLE -> ASSIGNED
      // ================================================

      for (
        const ticket of
        ticketsToAssign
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
        remaining--;
      }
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

exports.RAFFLE_MAX_CAPACITY =
  RAFFLE_MAX_CAPACITY;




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


      if (
        await isQrOnly(
          event.id
        )
      ) {

        return res.status(400).json({

          error:
            "El evento es exclusivamente QR y no genera números de sorteo.",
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

        // Bloquear el evento serializa la generación con las validaciones
        // de compra, que también lo bloquean antes de crear un bonus
        const lockedEvent =
          await Event.findByPk(
            eventId,
            {
              attributes: [
                "id",
                "ticketsGenerated",
              ],
              transaction,
              lock:
                transaction.LOCK.UPDATE,
            }
          );


        const currentCupos =
          Number(
            await User.sum(
              "ticketsBought",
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
                transaction,
              }
            )
          );


        if (
          lockedEvent.ticketsGenerated ||
          currentCupos !== totalCupos
        ) {

          await transaction.rollback();


          return res.status(409).json({
            error:
              "Las compras del evento cambiaron durante la generación. Vuelve a intentarlo.",
          });
        }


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

exports.exportSortedRaffleNumbersExcel = async (req, res) => {
  const { eventId, code } = req.query;

  if (!eventId) {
    return res.status(400).json({
      error: "Se requiere el eventId",
    });
  }

  try {
    /* =====================================================
       1. BUSCAR EVENTO
    ===================================================== */

    const event = await Event.findByPk(eventId, {
      attributes: [
        "id",
        "name",
        "raffleMode",
        "raffleCurrentCapacity",
        "raffleBlockSize",
      ],
      raw: true,
    });

    if (!event) {
      return res.status(404).json({
        error: "Evento no encontrado",
      });
    }

    /* =====================================================
       2. CONSULTAR TODOS LOS TICKETS
    ===================================================== */

    const where = {
      eventId,
    };

    if (code) {
      where.code = String(code)
        .trim()
        .toUpperCase();
    }

    const numbers = await RaffleNumber.findAll({
      where,

      attributes: [
        "id",
        "number",
        "code",
        "dni",
        "email",
        "name",
        "sequence",
        "status",
        "assignmentId",
        "ticketIndex",
        "blockNumber",
        "assignedAt",
        "voidedAt",
        "voidReason",
        "userId",
      ],

      raw: true,
    });

    /* =====================================================
       3. FUNCIONES AUXILIARES
    ===================================================== */

    const normalizeText = (value) => {
      if (value === null || value === undefined) {
        return "";
      }

      return String(value).trim();
    };

    const normalizeStatus = (status) => {
      return String(status || "SIN_ESTADO")
        .trim()
        .toUpperCase();
    };

    const formatDate = (value) => {
      if (!value) {
        return "";
      }

      const date = new Date(value);

      return Number.isNaN(date.getTime())
        ? ""
        : date;
    };

    /*
     * Ejemplos:
     *
     * A1   → prefijo A, sufijo 1
     * Ñ20  → prefijo Ñ, sufijo 20
     * AA5  → prefijo AA, sufijo 5
     * 001  → sin prefijo, sufijo 1
     */
    const getNumberParts = (value) => {
      const original = normalizeText(value)
        .toUpperCase();

      const match = original.match(
        /^([A-ZÑ]+)?(\d+)$/i
      );

      if (!match) {
        return {
          original,
          prefix: "",
          suffix: null,
          valid: false,
        };
      }

      return {
        original,
        prefix: match[1] || "",
        suffix: Number.parseInt(
          match[2],
          10
        ),
        valid: true,
      };
    };

    /*
     * Convierte letras en un índice lógico.
     *
     * A, B, C... Z, Ñ, AA, AB...
     *
     * Esto evita depender completamente de localeCompare.
     */
    const alphabet = [
      "A",
      "B",
      "C",
      "D",
      "E",
      "F",
      "G",
      "H",
      "I",
      "J",
      "K",
      "L",
      "M",
      "N",
      "O",
      "P",
      "Q",
      "R",
      "S",
      "T",
      "U",
      "V",
      "W",
      "X",
      "Y",
      "Z",
      "Ñ",
    ];

    const alphabetIndex = new Map(
      alphabet.map((letter, index) => [
        letter,
        index + 1,
      ])
    );

    const getPrefixOrder = (prefix) => {
      const normalized = normalizeText(prefix)
        .toUpperCase();

      if (!normalized) {
        return 0;
      }

      let result = 0;

      for (const character of normalized) {
        const position =
          alphabetIndex.get(character);

        /*
         * Letras no reconocidas se mandan al final.
         */
        if (!position) {
          return Number.MAX_SAFE_INTEGER;
        }

        result =
          result * alphabet.length +
          position;
      }

      return result;
    };

    /*
     * Orden exclusivo:
     *
     * A1, A2, A3...
     * B1, B2, B3...
     * ...
     * Ñ1, Ñ2...
     * AA1, AA2...
     */
    const compareByPrefixAndSuffix = (
      ticketA,
      ticketB
    ) => {
      const partsA = getNumberParts(
        ticketA.number
      );

      const partsB = getNumberParts(
        ticketB.number
      );

      if (
        partsA.valid &&
        !partsB.valid
      ) {
        return -1;
      }

      if (
        !partsA.valid &&
        partsB.valid
      ) {
        return 1;
      }

      if (
        !partsA.valid &&
        !partsB.valid
      ) {
        return normalizeText(
          ticketA.number
        ).localeCompare(
          normalizeText(
            ticketB.number
          ),
          "es",
          {
            numeric: true,
            sensitivity: "base",
          }
        );
      }

      const prefixOrderA =
        getPrefixOrder(partsA.prefix);

      const prefixOrderB =
        getPrefixOrder(partsB.prefix);

      if (
        prefixOrderA !==
        prefixOrderB
      ) {
        return (
          prefixOrderA -
          prefixOrderB
        );
      }

      if (
        partsA.suffix !==
        partsB.suffix
      ) {
        return (
          partsA.suffix -
          partsB.suffix
        );
      }

      return (
        Number(ticketA.id || 0) -
        Number(ticketB.id || 0)
      );
    };

    /*
     * Orden por secuencia real de creación.
     */
    const compareBySequence = (
      ticketA,
      ticketB
    ) => {
      const sequenceA = Number(
        ticketA.sequence
      );

      const sequenceB = Number(
        ticketB.sequence
      );

      if (
        Number.isFinite(sequenceA) &&
        Number.isFinite(sequenceB) &&
        sequenceA !== sequenceB
      ) {
        return sequenceA - sequenceB;
      }

      return compareByPrefixAndSuffix(
        ticketA,
        ticketB
      );
    };

    const sortByCreationOrder = (items) => {
      return [...items].sort(
        compareBySequence
      );
    };

    const sortByPrefixAndSuffix = (items) => {
      return [...items].sort(
        compareByPrefixAndSuffix
      );
    };

    const getLastTicketBySequence = (
      items
    ) => {
      if (!items.length) {
        return null;
      }

      return [...items].sort(
        (ticketA, ticketB) =>
          compareBySequence(
            ticketB,
            ticketA
          )
      )[0];
    };

    /* =====================================================
       ESTILOS DE EXCEL
    ===================================================== */

    const styleWorksheet = (
      worksheet,
      {
        freezeRows = 1,
        autoFilter = true,
        headerRow = 1,
      } = {}
    ) => {
      worksheet.views = [
        {
          state: "frozen",
          ySplit: freezeRows,
        },
      ];

      const header =
        worksheet.getRow(headerRow);

      header.font = {
        bold: true,
        color: {
          argb: "FFFFFFFF",
        },
      };

      header.fill = {
        type: "pattern",
        pattern: "solid",
        fgColor: {
          argb: "FF1F4E78",
        },
      };

      header.alignment = {
        vertical: "middle",
        horizontal: "center",
        wrapText: true,
      };

      header.height = 28;

      if (
        autoFilter &&
        worksheet.columnCount > 0
      ) {
        worksheet.autoFilter = {
          from: {
            row: headerRow,
            column: 1,
          },
          to: {
            row: headerRow,
            column:
              worksheet.columnCount,
          },
        };
      }

      worksheet.eachRow(
        (row, rowNumber) => {
          row.alignment = {
            vertical: "middle",
          };

          if (rowNumber <= headerRow) {
            return;
          }

          row.eachCell((cell) => {
            cell.border = {
              top: {
                style: "thin",
                color: {
                  argb: "FFD9E2F3",
                },
              },
              left: {
                style: "thin",
                color: {
                  argb: "FFD9E2F3",
                },
              },
              bottom: {
                style: "thin",
                color: {
                  argb: "FFD9E2F3",
                },
              },
              right: {
                style: "thin",
                color: {
                  argb: "FFD9E2F3",
                },
              },
            };
          });
        }
      );
    };

    const styleStatusCell = (
      cell,
      status
    ) => {
      const normalizedStatus =
        normalizeStatus(status);

      cell.font = {
        bold: true,
      };

      if (
        normalizedStatus ===
        "ASSIGNED"
      ) {
        cell.fill = {
          type: "pattern",
          pattern: "solid",
          fgColor: {
            argb: "FFC6EFCE",
          },
        };

        cell.font.color = {
          argb: "FF006100",
        };

        return;
      }

      if (
        normalizedStatus ===
        "AVAILABLE"
      ) {
        cell.fill = {
          type: "pattern",
          pattern: "solid",
          fgColor: {
            argb: "FFFFEB9C",
          },
        };

        cell.font.color = {
          argb: "FF9C6500",
        };

        return;
      }

      cell.fill = {
        type: "pattern",
        pattern: "solid",
        fgColor: {
          argb: "FFFFC7CE",
        },
      };

      cell.font.color = {
        argb: "FF9C0006",
      };
    };

    const createTicketColumns = () => [
      {
        header: "ID",
        key: "id",
        width: 10,
      },
      {
        header: "Número",
        key: "number",
        width: 15,
      },
      {
        header: "Prefijo",
        key: "prefix",
        width: 14,
      },
      {
        header: "Sufijo / Loop",
        key: "suffix",
        width: 16,
      },
      {
        header: "Loop habilitado",
        key: "loopEnabled",
        width: 18,
      },
      {
        header: "Código",
        key: "code",
        width: 16,
      },
      {
        header: "DNI",
        key: "dni",
        width: 16,
      },
      {
        header: "Email",
        key: "email",
        width: 35,
      },
      {
        header: "Nombre",
        key: "name",
        width: 35,
      },
      {
        header: "Estado",
        key: "status",
        width: 16,
      },
      {
        header: "Secuencia",
        key: "sequence",
        width: 14,
      },
      {
        header: "Bloque",
        key: "blockNumber",
        width: 12,
      },
      {
        header: "Índice ticket",
        key: "ticketIndex",
        width: 15,
      },
      {
        header: "Usuario ID",
        key: "userId",
        width: 13,
      },
      {
        header: "Asignación ID",
        key: "assignmentId",
        width: 38,
      },
      {
        header: "Fecha asignación",
        key: "assignedAt",
        width: 22,
      },
      {
        header: "Fecha anulación",
        key: "voidedAt",
        width: 22,
      },
      {
        header: "Motivo anulación",
        key: "voidReason",
        width: 40,
      },
      {
        header: "Puede ser ganador",
        key: "participa",
        width: 20,
      },
    ];

    /* =====================================================
       4. CLASIFICAR LOS TICKETS
    ===================================================== */

    const assignedTickets =
      sortByCreationOrder(
        numbers.filter(
          (ticket) =>
            normalizeStatus(
              ticket.status
            ) === "ASSIGNED"
        )
      );

    /*
     * Lista específica para la segunda pestaña.
     *
     * Contiene todos los ASSIGNED y se ordena:
     * A1, A2... B1, B2...
     */
    const assignedTicketsAlphabetical =
      sortByPrefixAndSuffix(
        assignedTickets
      );

    const availableTickets =
      sortByCreationOrder(
        numbers.filter(
          (ticket) =>
            normalizeStatus(
              ticket.status
            ) === "AVAILABLE"
        )
      );

    const voidTickets =
      sortByCreationOrder(
        numbers.filter(
          (ticket) =>
            normalizeStatus(
              ticket.status
            ) === "VOID"
        )
      );

    const otherStatusTickets =
      sortByCreationOrder(
        numbers.filter((ticket) => {
          const status =
            normalizeStatus(
              ticket.status
            );

          return ![
            "ASSIGNED",
            "AVAILABLE",
            "VOID",
          ].includes(status);
        })
      );

    const excludedTickets =
      sortByCreationOrder([
        ...availableTickets,
        ...voidTickets,
        ...otherStatusTickets,
      ]);

    /* =====================================================
       5. ANÁLISIS DE LOOPS
    ===================================================== */

    const parsedTickets =
      numbers.map((ticket) => {
        const parts = getNumberParts(
          ticket.number
        );

        return {
          ...ticket,
          parsedPrefix:
            parts.prefix,
          parsedSuffix:
            parts.suffix,
          parsedValid:
            parts.valid,
        };
      });

    const validParsedTickets =
      parsedTickets.filter(
        (ticket) =>
          ticket.parsedValid &&
          Number.isInteger(
            ticket.parsedSuffix
          )
      );

    const invalidNumberFormatTickets =
      parsedTickets.filter(
        (ticket) =>
          !ticket.parsedValid
      );

    const loopMap = new Map();

    for (
      const ticket of
      validParsedTickets
    ) {
      const suffix =
        ticket.parsedSuffix;

      const status =
        normalizeStatus(
          ticket.status
        );

      if (!loopMap.has(suffix)) {
        loopMap.set(suffix, {
          suffix,
          tickets: [],
          prefixes: new Set(),
          total: 0,
          assigned: 0,
          available: 0,
          void: 0,
          other: 0,
          firstSequence: null,
          lastSequence: null,
        });
      }

      const loop =
        loopMap.get(suffix);

      loop.tickets.push(ticket);

      loop.prefixes.add(
        ticket.parsedPrefix ||
        "SIN PREFIJO"
      );

      loop.total += 1;

      if (status === "ASSIGNED") {
        loop.assigned += 1;
      } else if (
        status === "AVAILABLE"
      ) {
        loop.available += 1;
      } else if (
        status === "VOID"
      ) {
        loop.void += 1;
      } else {
        loop.other += 1;
      }

      const sequence = Number(
        ticket.sequence
      );

      if (
        Number.isFinite(sequence)
      ) {
        if (
          loop.firstSequence === null ||
          sequence <
          loop.firstSequence
        ) {
          loop.firstSequence =
            sequence;
        }

        if (
          loop.lastSequence === null ||
          sequence >
          loop.lastSequence
        ) {
          loop.lastSequence =
            sequence;
        }
      }
    }

    const createdLoops = [
      ...loopMap.values(),
    ].sort(
      (loopA, loopB) =>
        loopA.suffix -
        loopB.suffix
    );

    const enabledLoops =
      createdLoops.filter(
        (loop) =>
          loop.assigned > 0
      );

    const fullyAssignedLoops =
      createdLoops.filter(
        (loop) =>
          loop.total > 0 &&
          loop.assigned ===
          loop.total
      );

    const partiallyAssignedLoops =
      createdLoops.filter(
        (loop) =>
          loop.assigned > 0 &&
          loop.assigned <
          loop.total
      );

    const unassignedLoops =
      createdLoops.filter(
        (loop) =>
          loop.assigned === 0
      );

    const enabledSuffixSet =
      new Set(
        enabledLoops.map(
          (loop) =>
            loop.suffix
        )
      );

    const ticketsInsideEnabledLoops =
      validParsedTickets.filter(
        (ticket) =>
          enabledSuffixSet.has(
            ticket.parsedSuffix
          )
      );

    const assignedInsideEnabledLoops =
      ticketsInsideEnabledLoops.filter(
        (ticket) =>
          normalizeStatus(
            ticket.status
          ) === "ASSIGNED"
      );

    const availableInsideEnabledLoops =
      ticketsInsideEnabledLoops.filter(
        (ticket) =>
          normalizeStatus(
            ticket.status
          ) === "AVAILABLE"
      );

    const voidInsideEnabledLoops =
      ticketsInsideEnabledLoops.filter(
        (ticket) =>
          normalizeStatus(
            ticket.status
          ) === "VOID"
      );

    const firstCreatedLoop =
      createdLoops[0] || null;

    const lastCreatedLoop =
      createdLoops.length
        ? createdLoops[
        createdLoops.length - 1
        ]
        : null;

    const firstEnabledLoop =
      enabledLoops[0] || null;

    const lastEnabledLoop =
      enabledLoops.length
        ? enabledLoops[
        enabledLoops.length - 1
        ]
        : null;

    const lastCreatedTicket =
      getLastTicketBySequence(
        validParsedTickets
      );

    const lastAssignedTicket =
      getLastTicketBySequence(
        validParsedTickets.filter(
          (ticket) =>
            normalizeStatus(
              ticket.status
            ) === "ASSIGNED"
        )
      );

    const lastCreatedParts =
      lastCreatedTicket
        ? getNumberParts(
          lastCreatedTicket.number
        )
        : null;

    const lastAssignedParts =
      lastAssignedTicket
        ? getNumberParts(
          lastAssignedTicket.number
        )
        : null;

    const addTicketRows = (
      worksheet,
      tickets,
      canBeWinner
    ) => {
      for (const ticket of tickets) {
        const parts =
          getNumberParts(
            ticket.number
          );

        const loopEnabled =
          parts.valid &&
          enabledSuffixSet.has(
            parts.suffix
          );

        const row =
          worksheet.addRow({
            id:
              ticket.id,

            number:
              normalizeText(
                ticket.number
              ),

            prefix:
              parts.valid
                ? parts.prefix ||
                "SIN PREFIJO"
                : "FORMATO INVÁLIDO",

            suffix:
              parts.valid
                ? parts.suffix
                : "",

            loopEnabled:
              loopEnabled
                ? "SÍ"
                : "NO",

            code:
              normalizeText(
                ticket.code
              ),

            dni:
              normalizeText(
                ticket.dni
              ),

            email:
              normalizeText(
                ticket.email
              ),

            name:
              normalizeText(
                ticket.name
              ),

            status:
              normalizeStatus(
                ticket.status
              ),

            sequence:
              ticket.sequence ?? "",

            blockNumber:
              ticket.blockNumber ?? "",

            ticketIndex:
              ticket.ticketIndex ?? "",

            userId:
              ticket.userId ?? "",

            assignmentId:
              normalizeText(
                ticket.assignmentId
              ),

            assignedAt:
              formatDate(
                ticket.assignedAt
              ),

            voidedAt:
              formatDate(
                ticket.voidedAt
              ),

            voidReason:
              normalizeText(
                ticket.voidReason
              ),

            participa:
              canBeWinner
                ? "SÍ"
                : "NO",
          });

        styleStatusCell(
          row.getCell("status"),
          ticket.status
        );

        row.getCell(
          "loopEnabled"
        ).font = {
          bold: true,
          color: {
            argb:
              loopEnabled
                ? "FF006100"
                : "FF9C0006",
          },
        };

        row.getCell(
          "participa"
        ).font = {
          bold: true,
          color: {
            argb:
              canBeWinner
                ? "FF006100"
                : "FF9C0006",
          },
        };

        if (ticket.assignedAt) {
          row.getCell(
            "assignedAt"
          ).numFmt =
            "dd/mm/yyyy hh:mm:ss";
        }

        if (ticket.voidedAt) {
          row.getCell(
            "voidedAt"
          ).numFmt =
            "dd/mm/yyyy hh:mm:ss";
        }
      }
    };

    /* =====================================================
       6. MÉTRICAS Y VALIDACIONES
    ===================================================== */

    const totalTickets =
      numbers.length;

    const totalAssigned =
      assignedTickets.length;

    const totalAvailable =
      availableTickets.length;

    const totalVoid =
      voidTickets.length;

    const totalOtherStatus =
      otherStatusTickets.length;

    const assignedPercentage =
      totalTickets > 0
        ? totalAssigned /
        totalTickets
        : 0;

    const availablePercentage =
      totalTickets > 0
        ? totalAvailable /
        totalTickets
        : 0;

    const uniqueAssignedNumbers =
      new Set(
        assignedTickets.map(
          (ticket) =>
            normalizeText(
              ticket.number
            ).toUpperCase()
        )
      );

    const uniqueDnis =
      new Set(
        assignedTickets
          .map((ticket) =>
            normalizeText(
              ticket.dni
            )
          )
          .filter(Boolean)
      );

    const uniqueCodes =
      new Set(
        assignedTickets
          .map((ticket) =>
            normalizeText(
              ticket.code
            ).toUpperCase()
          )
          .filter(Boolean)
      );

    const numberCounter =
      new Map();

    for (const ticket of numbers) {
      const number =
        normalizeText(
          ticket.number
        ).toUpperCase();

      if (!number) {
        continue;
      }

      numberCounter.set(
        number,
        (
          numberCounter.get(
            number
          ) || 0
        ) + 1
      );
    }

    const duplicatedNumbers = [
      ...numberCounter.entries(),
    ]
      .filter(
        ([, quantity]) =>
          quantity > 1
      )
      .map(
        ([number, quantity]) => ({
          number,
          quantity,
        })
      );

    const assignedWithoutDni =
      assignedTickets.filter(
        (ticket) =>
          !normalizeText(
            ticket.dni
          )
      );

    const assignedWithoutCode =
      assignedTickets.filter(
        (ticket) =>
          !normalizeText(
            ticket.code
          )
      );

    const assignedWithoutName =
      assignedTickets.filter(
        (ticket) =>
          !normalizeText(
            ticket.name
          )
      );

    const assignedWithoutAssignmentId =
      assignedTickets.filter(
        (ticket) =>
          !normalizeText(
            ticket.assignmentId
          )
      );

    const assignedWithoutUserId =
      assignedTickets.filter(
        (ticket) =>
          !ticket.userId
      );

    const assignedWithoutAssignedAt =
      assignedTickets.filter(
        (ticket) =>
          !ticket.assignedAt
      );

    const availableWithOwnerData =
      availableTickets.filter(
        (ticket) =>
          normalizeText(
            ticket.dni
          ) ||
          normalizeText(
            ticket.code
          ) ||
          normalizeText(
            ticket.name
          ) ||
          ticket.userId ||
          normalizeText(
            ticket.assignmentId
          )
      );

    const invalidAssignedTickets =
      assignedTickets.filter(
        (ticket) =>
          !normalizeText(
            ticket.number
          ) ||
          !normalizeText(
            ticket.dni
          ) ||
          !normalizeText(
            ticket.code
          )
      );

    /* =====================================================
       7. CREAR WORKBOOK
    ===================================================== */

    const workbook =
      new ExcelJS.Workbook();

    workbook.creator =
      "JLSystem";

    workbook.lastModifiedBy =
      "JLSystem";

    workbook.created =
      new Date();

    workbook.modified =
      new Date();

    workbook.properties = {
      title:
        `Reporte de tickets - ${event.name}`,

      subject:
        `Evento ${event.id}`,

      description:
        "Reporte completo de tickets, orden alfabético, loops y auditoría",

      company:
        "JLSystem",
    };

    workbook.calcProperties
      .fullCalcOnLoad = true;

    /* =====================================================
       HOJA 1: RESUMEN GENERAL
    ===================================================== */

    const summarySheet =
      workbook.addWorksheet(
        "Resumen General"
      );

    summarySheet.columns = [
      {
        key: "concept",
        width: 43,
      },
      {
        key: "value",
        width: 25,
      },
      {
        key: "detail",
        width: 75,
      },
    ];

    summarySheet.mergeCells(
      "A1:C1"
    );

    const summaryTitle =
      summarySheet.getCell("A1");

    summaryTitle.value =
      "REPORTE GENERAL DEL SORTEO";

    summaryTitle.font = {
      bold: true,
      size: 18,
      color: {
        argb: "FFFFFFFF",
      },
    };

    summaryTitle.alignment = {
      horizontal: "center",
      vertical: "middle",
    };

    summaryTitle.fill = {
      type: "pattern",
      pattern: "solid",
      fgColor: {
        argb: "FF17365D",
      },
    };

    summarySheet.getRow(1)
      .height = 32;

    const summaryInformation = [
      [
        "Evento",
        event.name,
        `ID: ${event.id}`,
      ],
      [
        "Modo de sorteo",
        event.raffleMode || "",
        "",
      ],
      [
        "Filtro aplicado",
        code
          ? `Código: ${String(
            code
          ).toUpperCase()}`
          : "Ninguno",
        code
          ? "El análisis es parcial porque se filtró por código."
          : "El reporte contempla todo el evento.",
      ],
      [
        "Fecha de generación",
        new Date(),
        "Fecha y hora de creación del archivo.",
      ],
      ["", "", ""],
      [
        "Total de tickets creados",
        totalTickets,
        "Total de registros encontrados.",
      ],
      [
        "Tickets asignados",
        totalAssigned,
        "Tickets con estado ASSIGNED.",
      ],
      [
        "Tickets disponibles",
        totalAvailable,
        "Tickets sin propietario.",
      ],
      [
        "Tickets anulados",
        totalVoid,
        "Tickets que no participan.",
      ],
      [
        "Otros estados",
        totalOtherStatus,
        "Estados diferentes de los estados principales.",
      ],
      [
        "Total excluidos como ganadores",
        excludedTickets.length,
        "Todos los registros cuyo estado no es ASSIGNED.",
      ],
      [
        "% asignado",
        assignedPercentage,
        "Porcentaje asignado del pool.",
      ],
      [
        "% disponible",
        availablePercentage,
        "Porcentaje aún disponible.",
      ],
      ["", "", ""],
      [
        "Primer loop creado",
        firstCreatedLoop?.suffix ??
        "N/A",
        "Primer sufijo encontrado.",
      ],
      [
        "Último loop creado",
        lastCreatedLoop?.suffix ??
        "N/A",
        "Último sufijo generado.",
      ],
      [
        "Primer loop habilitado",
        firstEnabledLoop?.suffix ??
        "N/A",
        "Primer loop con al menos un ASSIGNED.",
      ],
      [
        "Último loop habilitado",
        lastEnabledLoop?.suffix ??
        "N/A",
        "Límite máximo recomendado.",
      ],
      [
        "Loops creados",
        createdLoops.length,
        "Cantidad total de loops.",
      ],
      [
        "Loops habilitados",
        enabledLoops.length,
        "Loops con al menos un ASSIGNED.",
      ],
      [
        "Loops completamente asignados",
        fullyAssignedLoops.length,
        "Todos sus tickets están asignados.",
      ],
      [
        "Loops parcialmente asignados",
        partiallyAssignedLoops.length,
        "Tienen tickets asignados y no asignados.",
      ],
      [
        "Loops sin asignaciones",
        unassignedLoops.length,
        "No amplían el rango.",
      ],
      [
        "Último ticket creado",
        lastCreatedTicket?.number ||
        "N/A",
        "Último según sequence.",
      ],
      [
        "Último prefijo creado",
        lastCreatedParts
          ? lastCreatedParts.prefix ||
          "SIN PREFIJO"
          : "N/A",
        "Prefijo del último creado.",
      ],
      [
        "Último sufijo creado",
        lastCreatedParts?.suffix ??
        "N/A",
        "Sufijo del último creado.",
      ],
      [
        "Último ticket asignado",
        lastAssignedTicket?.number ||
        "N/A",
        "Último ASSIGNED según sequence.",
      ],
      [
        "Último prefijo asignado",
        lastAssignedParts
          ? lastAssignedParts.prefix ||
          "SIN PREFIJO"
          : "N/A",
        "Prefijo del último asignado.",
      ],
      [
        "Último sufijo asignado",
        lastAssignedParts?.suffix ??
        "N/A",
        "Sufijo del último asignado.",
      ],
      [
        "Asignados dentro de loops habilitados",
        assignedInsideEnabledLoops.length,
        "Tickets que pueden ganar.",
      ],
      [
        "Disponibles dentro de loops habilitados",
        availableInsideEnabledLoops.length,
        "Si sale uno, debe repetirse el sorteo.",
      ],
      [
        "Anulados dentro de loops habilitados",
        voidInsideEnabledLoops.length,
        "No pueden ganar.",
      ],
      ["", "", ""],
      [
        "Participantes únicos por DNI",
        uniqueDnis.size,
        "DNI diferentes con tickets ASSIGNED.",
      ],
      [
        "Códigos de compra únicos",
        uniqueCodes.size,
        "Códigos diferentes.",
      ],
      [
        "Números asignados únicos",
        uniqueAssignedNumbers.size,
        "Debe coincidir con el total ASSIGNED.",
      ],
      ["", "", ""],
      [
        "Números duplicados",
        duplicatedNumbers.length,
        "Debe ser cero.",
      ],
      [
        "Números con formato inválido",
        invalidNumberFormatTickets.length,
        "No se separaron en prefijo y sufijo.",
      ],
      [
        "Asignados sin DNI",
        assignedWithoutDni.length,
        "ASSIGNED sin DNI.",
      ],
      [
        "Asignados sin código",
        assignedWithoutCode.length,
        "ASSIGNED sin código.",
      ],
      [
        "Asignados sin nombre",
        assignedWithoutName.length,
        "ASSIGNED sin nombre.",
      ],
      [
        "Asignados sin assignmentId",
        assignedWithoutAssignmentId.length,
        "ASSIGNED sin trazabilidad.",
      ],
      [
        "Asignados sin userId",
        assignedWithoutUserId.length,
        "ASSIGNED sin relación con Users.",
      ],
      [
        "Asignados sin fecha",
        assignedWithoutAssignedAt.length,
        "ASSIGNED sin assignedAt.",
      ],
      [
        "Disponibles con datos de propietario",
        availableWithOwnerData.length,
        "Posible inconsistencia.",
      ],
      [
        "Asignados con datos críticos faltantes",
        invalidAssignedTickets.length,
        "ASSIGNED sin número, DNI o código.",
      ],
    ];

    summaryInformation.forEach(
      (item, index) => {
        const rowNumber =
          index + 3;

        const row =
          summarySheet.getRow(
            rowNumber
          );

        row.getCell(1).value =
          item[0];

        row.getCell(2).value =
          item[1];

        row.getCell(3).value =
          item[2];

        if (item[0] === "") {
          row.height = 8;
          return;
        }

        row.getCell(1).font = {
          bold: true,
        };

        row.eachCell((cell) => {
          cell.border = {
            top: {
              style: "thin",
              color: {
                argb: "FFD9E2F3",
              },
            },
            left: {
              style: "thin",
              color: {
                argb: "FFD9E2F3",
              },
            },
            bottom: {
              style: "thin",
              color: {
                argb: "FFD9E2F3",
              },
            },
            right: {
              style: "thin",
              color: {
                argb: "FFD9E2F3",
              },
            },
          };

          cell.alignment = {
            vertical: "middle",
            wrapText: true,
          };
        });

        if (
          item[0] ===
          "Fecha de generación"
        ) {
          row.getCell(2).numFmt =
            "dd/mm/yyyy hh:mm:ss";
        }

        if (
          [
            "% asignado",
            "% disponible",
          ].includes(item[0])
        ) {
          row.getCell(2).numFmt =
            "0.00%";
        }
      }
    );

    const warningConcepts =
      new Set([
        "Números duplicados",
        "Números con formato inválido",
        "Asignados sin DNI",
        "Asignados sin código",
        "Asignados sin nombre",
        "Asignados sin assignmentId",
        "Asignados sin userId",
        "Asignados sin fecha",
        "Disponibles con datos de propietario",
        "Asignados con datos críticos faltantes",
      ]);

    summarySheet.eachRow((row) => {
      const concept =
        normalizeText(
          row.getCell(1).value
        );

      const value =
        Number(
          row.getCell(2).value ||
          0
        );

      if (
        warningConcepts.has(
          concept
        ) &&
        value > 0
      ) {
        row.getCell(2).fill = {
          type: "pattern",
          pattern: "solid",
          fgColor: {
            argb: "FFFFC7CE",
          },
        };

        row.getCell(2).font = {
          bold: true,
          color: {
            argb: "FF9C0006",
          },
        };
      }
    });

    summarySheet.views = [
      {
        state: "frozen",
        ySplit: 1,
      },
    ];

    /* =====================================================
       HOJA 2: TICKETS ASIGNADOS A-Z
    ===================================================== */

    const assignedAlphabeticalSheet =
      workbook.addWorksheet(
        "Tickets Asignados A-Z"
      );

    assignedAlphabeticalSheet.columns = [
      {
        header: "Orden",
        key: "order",
        width: 12,
      },
      {
        header: "Número",
        key: "number",
        width: 16,
      },
      {
        header: "Prefijo",
        key: "prefix",
        width: 14,
      },
      {
        header: "Sufijo",
        key: "suffix",
        width: 14,
      },
      {
        header: "DNI",
        key: "dni",
        width: 16,
      },
      {
        header: "Nombre",
        key: "name",
        width: 35,
      },
      {
        header: "Email",
        key: "email",
        width: 35,
      },
      {
        header: "Código",
        key: "code",
        width: 18,
      },
      {
        header: "Usuario ID",
        key: "userId",
        width: 14,
      },
      {
        header: "Assignment ID",
        key: "assignmentId",
        width: 38,
      },
      {
        header: "Estado",
        key: "status",
        width: 16,
      },
      {
        header: "Fecha asignación",
        key: "assignedAt",
        width: 22,
      },
      {
        header: "Loop habilitado",
        key: "loopEnabled",
        width: 18,
      },
      {
        header: "Puede ser ganador",
        key: "canWin",
        width: 20,
      },
    ];

    assignedTicketsAlphabetical.forEach(
      (ticket, index) => {
        const parts =
          getNumberParts(
            ticket.number
          );

        const loopEnabled =
          parts.valid &&
          enabledSuffixSet.has(
            parts.suffix
          );

        const row =
          assignedAlphabeticalSheet.addRow({
            order:
              index + 1,

            number:
              normalizeText(
                ticket.number
              ),

            prefix:
              parts.valid
                ? parts.prefix ||
                "SIN PREFIJO"
                : "FORMATO INVÁLIDO",

            suffix:
              parts.valid
                ? parts.suffix
                : "",

            dni:
              normalizeText(
                ticket.dni
              ),

            name:
              normalizeText(
                ticket.name
              ),

            email:
              normalizeText(
                ticket.email
              ),

            code:
              normalizeText(
                ticket.code
              ),

            userId:
              ticket.userId ?? "",

            assignmentId:
              normalizeText(
                ticket.assignmentId
              ),

            status:
              normalizeStatus(
                ticket.status
              ),

            assignedAt:
              formatDate(
                ticket.assignedAt
              ),

            loopEnabled:
              loopEnabled
                ? "SÍ"
                : "NO",

            canWin:
              "SÍ",
          });

        styleStatusCell(
          row.getCell("status"),
          ticket.status
        );

        row.getCell(
          "loopEnabled"
        ).font = {
          bold: true,
          color: {
            argb:
              loopEnabled
                ? "FF006100"
                : "FF9C0006",
          },
        };

        row.getCell("canWin").font = {
          bold: true,
          color: {
            argb: "FF006100",
          },
        };

        row.getCell("canWin").fill = {
          type: "pattern",
          pattern: "solid",
          fgColor: {
            argb: "FFC6EFCE",
          },
        };

        if (ticket.assignedAt) {
          row.getCell(
            "assignedAt"
          ).numFmt =
            "dd/mm/yyyy hh:mm:ss";
        }
      }
    );

    styleWorksheet(
      assignedAlphabeticalSheet
    );

    /* =====================================================
       HOJA 3: CONFIGURACIÓN DEL SORTEO
    ===================================================== */

    const drawConfigSheet =
      workbook.addWorksheet(
        "Configuración Sorteo"
      );

    drawConfigSheet.columns = [
      {
        header: "Parámetro",
        key: "parameter",
        width: 45,
      },
      {
        header: "Valor",
        key: "value",
        width: 28,
      },
      {
        header: "Explicación",
        key: "description",
        width: 85,
      },
    ];

    [
      {
        parameter:
          "Regla de habilitación",
        value:
          "Mínimo 1 ASSIGNED",
        description:
          "Un loop se habilita si tiene al menos un ticket ASSIGNED.",
      },
      {
        parameter:
          "Primer loop habilitado",
        value:
          firstEnabledLoop?.suffix ??
          "N/A",
        description:
          "Primer sufijo con tickets asignados.",
      },
      {
        parameter:
          "Último loop habilitado",
        value:
          lastEnabledLoop?.suffix ??
          "N/A",
        description:
          "Límite máximo recomendado.",
      },
      {
        parameter:
          "Último loop creado",
        value:
          lastCreatedLoop?.suffix ??
          "N/A",
        description:
          "Último loop generado.",
      },
      {
        parameter:
          "Último ticket creado",
        value:
          lastCreatedTicket?.number ||
          "N/A",
        description:
          "Último número según sequence.",
      },
      {
        parameter:
          "Último ticket asignado",
        value:
          lastAssignedTicket?.number ||
          "N/A",
        description:
          "Último ASSIGNED según sequence.",
      },
      {
        parameter:
          "Tickets que pueden ganar",
        value:
          assignedInsideEnabledLoops.length,
        description:
          "Solo registros ASSIGNED.",
      },
      {
        parameter:
          "Disponibles dentro del rango",
        value:
          availableInsideEnabledLoops.length,
        description:
          "Si sale uno, debe repetirse.",
      },
      {
        parameter:
          "Anulados dentro del rango",
        value:
          voidInsideEnabledLoops.length,
        description:
          "No pueden ganar.",
      },
    ].forEach((item) => {
      drawConfigSheet.addRow(item);
    });

    styleWorksheet(
      drawConfigSheet
    );

    /* =====================================================
       HOJA 4: ANÁLISIS DE LOOPS
    ===================================================== */

    const loopSheet =
      workbook.addWorksheet(
        "Análisis de Loops"
      );

    loopSheet.columns = [
      {
        header: "Loop / Sufijo",
        key: "suffix",
        width: 18,
      },
      {
        header: "Estado del loop",
        key: "loopStatus",
        width: 27,
      },
      {
        header: "¿Habilitado?",
        key: "enabled",
        width: 16,
      },
      {
        header: "Total creado",
        key: "total",
        width: 16,
      },
      {
        header: "Asignados",
        key: "assigned",
        width: 15,
      },
      {
        header: "Disponibles",
        key: "available",
        width: 15,
      },
      {
        header: "Anulados",
        key: "void",
        width: 15,
      },
      {
        header: "Otros estados",
        key: "other",
        width: 17,
      },
      {
        header: "% asignado",
        key: "assignedPercentage",
        width: 15,
      },
      {
        header: "Cantidad prefijos",
        key: "prefixCount",
        width: 20,
      },
      {
        header: "Primer prefijo",
        key: "firstPrefix",
        width: 18,
      },
      {
        header: "Último prefijo",
        key: "lastPrefix",
        width: 18,
      },
      {
        header: "Prefijos creados",
        key: "prefixes",
        width: 90,
      },
      {
        header: "Primera secuencia",
        key: "firstSequence",
        width: 20,
      },
      {
        header: "Última secuencia",
        key: "lastSequence",
        width: 20,
      },
      {
        header: "Observación",
        key: "observation",
        width: 80,
      },
    ];

    for (const loop of createdLoops) {
      const prefixes = [
        ...loop.prefixes,
      ].sort((prefixA, prefixB) => {
        const a =
          prefixA === "SIN PREFIJO"
            ? ""
            : prefixA;

        const b =
          prefixB === "SIN PREFIJO"
            ? ""
            : prefixB;

        return (
          getPrefixOrder(a) -
          getPrefixOrder(b)
        );
      });

      let loopStatus =
        "SIN ASIGNACIONES";

      let observation =
        "No tiene ASSIGNED y no amplía el rango.";

      if (
        loop.total > 0 &&
        loop.assigned ===
        loop.total
      ) {
        loopStatus =
          "COMPLETAMENTE ASIGNADO";

        observation =
          "Todos los tickets están ASSIGNED.";
      } else if (
        loop.assigned > 0
      ) {
        loopStatus =
          "PARCIALMENTE ASIGNADO";

        observation =
          "Loop habilitado. Los AVAILABLE y VOID no pueden ganar.";
      }

      const row =
        loopSheet.addRow({
          suffix:
            loop.suffix,

          loopStatus,

          enabled:
            loop.assigned > 0
              ? "SÍ"
              : "NO",

          total:
            loop.total,

          assigned:
            loop.assigned,

          available:
            loop.available,

          void:
            loop.void,

          other:
            loop.other,

          assignedPercentage:
            loop.total > 0
              ? loop.assigned /
              loop.total
              : 0,

          prefixCount:
            prefixes.length,

          firstPrefix:
            prefixes[0] || "",

          lastPrefix:
            prefixes[
            prefixes.length - 1
            ] || "",

          prefixes:
            prefixes.join(", "),

          firstSequence:
            loop.firstSequence ?? "",

          lastSequence:
            loop.lastSequence ?? "",

          observation,
        });

      row.getCell(
        "assignedPercentage"
      ).numFmt = "0.00%";

      const statusCell =
        row.getCell("loopStatus");

      const enabledCell =
        row.getCell("enabled");

      statusCell.font = {
        bold: true,
      };

      enabledCell.font = {
        bold: true,
      };

      if (loop.assigned === 0) {
        statusCell.fill = {
          type: "pattern",
          pattern: "solid",
          fgColor: {
            argb: "FFFFC7CE",
          },
        };

        statusCell.font.color = {
          argb: "FF9C0006",
        };

        enabledCell.fill = {
          ...statusCell.fill,
        };

        enabledCell.font.color = {
          argb: "FF9C0006",
        };
      } else if (
        loop.assigned ===
        loop.total
      ) {
        statusCell.fill = {
          type: "pattern",
          pattern: "solid",
          fgColor: {
            argb: "FFC6EFCE",
          },
        };

        statusCell.font.color = {
          argb: "FF006100",
        };

        enabledCell.fill = {
          ...statusCell.fill,
        };

        enabledCell.font.color = {
          argb: "FF006100",
        };
      } else {
        statusCell.fill = {
          type: "pattern",
          pattern: "solid",
          fgColor: {
            argb: "FFFFEB9C",
          },
        };

        statusCell.font.color = {
          argb: "FF9C6500",
        };

        enabledCell.fill = {
          type: "pattern",
          pattern: "solid",
          fgColor: {
            argb: "FFC6EFCE",
          },
        };

        enabledCell.font.color = {
          argb: "FF006100",
        };
      }
    }

    styleWorksheet(loopSheet);

    /* =====================================================
       HOJA 5: VÁLIDOS PARA SORTEO
    ===================================================== */

    const assignedSheet =
      workbook.addWorksheet(
        "Válidos para Sorteo"
      );

    assignedSheet.columns =
      createTicketColumns();

    addTicketRows(
      assignedSheet,
      assignedTickets,
      true
    );

    styleWorksheet(
      assignedSheet
    );

    /* =====================================================
       HOJA 6: EXCLUIDOS DEL SORTEO
    ===================================================== */

    const excludedSheet =
      workbook.addWorksheet(
        "Excluidos del Sorteo"
      );

    excludedSheet.columns = [
      ...createTicketColumns(),
      {
        header:
          "Razón de exclusión",
        key:
          "exclusionReason",
        width:
          65,
      },
    ];

    for (const ticket of excludedTickets) {
      const status =
        normalizeStatus(
          ticket.status
        );

      const parts =
        getNumberParts(
          ticket.number
        );

      const loopEnabled =
        parts.valid &&
        enabledSuffixSet.has(
          parts.suffix
        );

      let exclusionReason =
        "Estado no válido para ganar.";

      if (
        status === "AVAILABLE"
      ) {
        exclusionReason =
          loopEnabled
            ? "AVAILABLE dentro de un loop habilitado. Si sale, debe repetirse."
            : "AVAILABLE en un loop sin asignaciones.";
      } else if (
        status === "VOID"
      ) {
        exclusionReason =
          normalizeText(
            ticket.voidReason
          ) ||
          "Ticket anulado.";
      }

      const row =
        excludedSheet.addRow({
          id:
            ticket.id,

          number:
            normalizeText(
              ticket.number
            ),

          prefix:
            parts.valid
              ? parts.prefix ||
              "SIN PREFIJO"
              : "FORMATO INVÁLIDO",

          suffix:
            parts.valid
              ? parts.suffix
              : "",

          loopEnabled:
            loopEnabled
              ? "SÍ"
              : "NO",

          code:
            normalizeText(
              ticket.code
            ),

          dni:
            normalizeText(
              ticket.dni
            ),

          email:
            normalizeText(
              ticket.email
            ),

          name:
            normalizeText(
              ticket.name
            ),

          status,

          sequence:
            ticket.sequence ?? "",

          blockNumber:
            ticket.blockNumber ?? "",

          ticketIndex:
            ticket.ticketIndex ?? "",

          userId:
            ticket.userId ?? "",

          assignmentId:
            normalizeText(
              ticket.assignmentId
            ),

          assignedAt:
            formatDate(
              ticket.assignedAt
            ),

          voidedAt:
            formatDate(
              ticket.voidedAt
            ),

          voidReason:
            normalizeText(
              ticket.voidReason
            ),

          participa:
            "NO",

          exclusionReason,
        });

      styleStatusCell(
        row.getCell("status"),
        status
      );

      if (ticket.assignedAt) {
        row.getCell(
          "assignedAt"
        ).numFmt =
          "dd/mm/yyyy hh:mm:ss";
      }

      if (ticket.voidedAt) {
        row.getCell(
          "voidedAt"
        ).numFmt =
          "dd/mm/yyyy hh:mm:ss";
      }
    }

    styleWorksheet(
      excludedSheet
    );

    /* =====================================================
       HOJA 7: RESUMEN POR DNI
    ===================================================== */

    const dniSummarySheet =
      workbook.addWorksheet(
        "Resumen por DNI"
      );

    dniSummarySheet.columns = [
      {
        header: "DNI",
        key: "dni",
        width: 16,
      },
      {
        header: "Nombre",
        key: "name",
        width: 35,
      },
      {
        header: "Emails",
        key: "emails",
        width: 45,
      },
      {
        header: "Cantidad",
        key: "quantity",
        width: 18,
      },
      {
        header: "Códigos",
        key: "codes",
        width: 45,
      },
      {
        header: "Tickets",
        key: "tickets",
        width: 100,
      },
      {
        header: "Primer ticket",
        key: "firstTicket",
        width: 18,
      },
      {
        header: "Último ticket",
        key: "lastTicket",
        width: 18,
      },
    ];

    const dniMap =
      new Map();

    for (const ticket of assignedTickets) {
      const dni =
        normalizeText(
          ticket.dni
        ) || "SIN_DNI";

      if (!dniMap.has(dni)) {
        dniMap.set(dni, {
          dni,
          names: new Set(),
          emails: new Set(),
          codes: new Set(),
          tickets: [],
        });
      }

      const participant =
        dniMap.get(dni);

      if (
        normalizeText(
          ticket.name
        )
      ) {
        participant.names.add(
          normalizeText(
            ticket.name
          )
        );
      }

      if (
        normalizeText(
          ticket.email
        )
      ) {
        participant.emails.add(
          normalizeText(
            ticket.email
          )
        );
      }

      if (
        normalizeText(
          ticket.code
        )
      ) {
        participant.codes.add(
          normalizeText(
            ticket.code
          ).toUpperCase()
        );
      }

      participant.tickets.push(
        ticket
      );
    }

    const dniSummaries = [
      ...dniMap.values(),
    ].sort(
      (participantA, participantB) =>
        participantB.tickets.length -
        participantA.tickets.length
    );

    for (
      const participant of
      dniSummaries
    ) {
      const sortedTickets =
        sortByPrefixAndSuffix(
          participant.tickets
        );

      const ticketNumbers =
        sortedTickets.map(
          (ticket) =>
            normalizeText(
              ticket.number
            )
        );

      dniSummarySheet.addRow({
        dni:
          participant.dni,

        name:
          [
            ...participant.names,
          ].join(" / "),

        emails:
          [
            ...participant.emails,
          ].join(" / "),

        quantity:
          ticketNumbers.length,

        codes:
          [
            ...participant.codes,
          ].join(", "),

        tickets:
          ticketNumbers.join(", "),

        firstTicket:
          ticketNumbers[0] || "",

        lastTicket:
          ticketNumbers[
          ticketNumbers.length - 1
          ] || "",
      });
    }

    styleWorksheet(
      dniSummarySheet
    );

    /* =====================================================
       HOJA 8: RESUMEN POR CÓDIGO
    ===================================================== */

    const codeSummarySheet =
      workbook.addWorksheet(
        "Resumen por Código"
      );

    codeSummarySheet.columns = [
      {
        header: "Código",
        key: "code",
        width: 18,
      },
      {
        header: "DNI asociados",
        key: "dnis",
        width: 35,
      },
      {
        header: "Nombres",
        key: "names",
        width: 45,
      },
      {
        header: "Emails",
        key: "emails",
        width: 45,
      },
      {
        header: "Cantidad",
        key: "quantity",
        width: 18,
      },
      {
        header: "Tickets",
        key: "tickets",
        width: 100,
      },
      {
        header: "Assignment IDs",
        key: "assignmentIds",
        width: 60,
      },
    ];

    const codeMap =
      new Map();

    for (const ticket of assignedTickets) {
      const ticketCode =
        normalizeText(
          ticket.code
        ).toUpperCase() ||
        "SIN_CODIGO";

      if (!codeMap.has(ticketCode)) {
        codeMap.set(ticketCode, {
          code:
            ticketCode,

          dnis:
            new Set(),

          names:
            new Set(),

          emails:
            new Set(),

          assignmentIds:
            new Set(),

          tickets: [],
        });
      }

      const group =
        codeMap.get(ticketCode);

      if (
        normalizeText(
          ticket.dni
        )
      ) {
        group.dnis.add(
          normalizeText(
            ticket.dni
          )
        );
      }

      if (
        normalizeText(
          ticket.name
        )
      ) {
        group.names.add(
          normalizeText(
            ticket.name
          )
        );
      }

      if (
        normalizeText(
          ticket.email
        )
      ) {
        group.emails.add(
          normalizeText(
            ticket.email
          )
        );
      }

      if (
        normalizeText(
          ticket.assignmentId
        )
      ) {
        group.assignmentIds.add(
          normalizeText(
            ticket.assignmentId
          )
        );
      }

      group.tickets.push(
        ticket
      );
    }

    const codeSummaries = [
      ...codeMap.values(),
    ].sort(
      (groupA, groupB) =>
        groupB.tickets.length -
        groupA.tickets.length
    );

    for (const group of codeSummaries) {
      const sortedTickets =
        sortByPrefixAndSuffix(
          group.tickets
        );

      codeSummarySheet.addRow({
        code:
          group.code,

        dnis:
          [
            ...group.dnis,
          ].join(", "),

        names:
          [
            ...group.names,
          ].join(" / "),

        emails:
          [
            ...group.emails,
          ].join(" / "),

        quantity:
          sortedTickets.length,

        tickets:
          sortedTickets
            .map(
              (ticket) =>
                normalizeText(
                  ticket.number
                )
            )
            .join(", "),

        assignmentIds:
          [
            ...group.assignmentIds,
          ].join(", "),
      });
    }

    styleWorksheet(
      codeSummarySheet
    );

    /* =====================================================
       HOJA 9: AUDITORÍA
    ===================================================== */

    const auditSheet =
      workbook.addWorksheet(
        "Auditoría"
      );

    auditSheet.columns = [
      {
        header: "Validación",
        key: "validation",
        width: 42,
      },
      {
        header: "Cantidad",
        key: "quantity",
        width: 15,
      },
      {
        header: "Resultado",
        key: "result",
        width: 18,
      },
      {
        header: "Detalle",
        key: "detail",
        width: 100,
      },
    ];

    const totalClassified =
      totalAssigned +
      totalAvailable +
      totalVoid +
      totalOtherStatus;

    const auditRows = [
      {
        validation:
          "Números duplicados",

        quantity:
          duplicatedNumbers.length,

        result:
          duplicatedNumbers.length === 0
            ? "CORRECTO"
            : "REVISAR",

        detail:
          duplicatedNumbers.length === 0
            ? "No existen duplicados."
            : duplicatedNumbers
              .map(
                (item) =>
                  `${item.number} (${item.quantity})`
              )
              .join(", "),
      },
      {
        validation:
          "Formatos inválidos",

        quantity:
          invalidNumberFormatTickets.length,

        result:
          invalidNumberFormatTickets.length === 0
            ? "CORRECTO"
            : "REVISAR",

        detail:
          invalidNumberFormatTickets.length === 0
            ? "Todos los números tienen formato válido."
            : invalidNumberFormatTickets
              .map(
                (item) =>
                  item.number
              )
              .join(", "),
      },
      {
        validation:
          "Loops sin asignaciones",

        quantity:
          unassignedLoops.length,

        result:
          "INFORMATIVO",

        detail:
          unassignedLoops.length
            ? unassignedLoops
              .map(
                (loop) =>
                  loop.suffix
              )
              .join(", ")
            : "Ninguno.",
      },
      {
        validation:
          "Asignados sin DNI",

        quantity:
          assignedWithoutDni.length,

        result:
          assignedWithoutDni.length === 0
            ? "CORRECTO"
            : "REVISAR",

        detail:
          assignedWithoutDni.length
            ? assignedWithoutDni
              .map(
                (ticket) =>
                  ticket.number
              )
              .join(", ")
            : "Todos tienen DNI.",
      },
      {
        validation:
          "Asignados sin código",

        quantity:
          assignedWithoutCode.length,

        result:
          assignedWithoutCode.length === 0
            ? "CORRECTO"
            : "REVISAR",

        detail:
          assignedWithoutCode.length
            ? assignedWithoutCode
              .map(
                (ticket) =>
                  ticket.number
              )
              .join(", ")
            : "Todos tienen código.",
      },
      {
        validation:
          "Asignados sin userId",

        quantity:
          assignedWithoutUserId.length,

        result:
          assignedWithoutUserId.length === 0
            ? "CORRECTO"
            : "REVISAR",

        detail:
          assignedWithoutUserId.length
            ? assignedWithoutUserId
              .map(
                (ticket) =>
                  ticket.number
              )
              .join(", ")
            : "Todos tienen userId.",
      },
      {
        validation:
          "Disponibles con propietario",

        quantity:
          availableWithOwnerData.length,

        result:
          availableWithOwnerData.length === 0
            ? "CORRECTO"
            : "REVISAR",

        detail:
          availableWithOwnerData.length
            ? availableWithOwnerData
              .map(
                (ticket) =>
                  ticket.number
              )
              .join(", ")
            : "No existen inconsistencias.",
      },
      {
        validation:
          "Coincidencia de totales",

        quantity:
          totalClassified,

        result:
          totalClassified === totalTickets
            ? "CORRECTO"
            : "REVISAR",

        detail:
          `BD: ${totalTickets}. Clasificados: ${totalClassified}.`,
      },
      {
        validation:
          "Límite operativo",

        quantity:
          lastEnabledLoop?.suffix ??
          0,

        result:
          lastEnabledLoop
            ? "CORRECTO"
            : "REVISAR",

        detail:
          lastEnabledLoop
            ? `Configurar hasta el loop ${lastEnabledLoop.suffix}.`
            : "No existen loops asignados.",
      },
    ];

    for (const audit of auditRows) {
      const row =
        auditSheet.addRow(audit);

      const resultCell =
        row.getCell("result");

      resultCell.font = {
        bold: true,
      };

      if (
        audit.result ===
        "CORRECTO"
      ) {
        resultCell.fill = {
          type: "pattern",
          pattern: "solid",
          fgColor: {
            argb: "FFC6EFCE",
          },
        };

        resultCell.font.color = {
          argb: "FF006100",
        };
      } else if (
        audit.result ===
        "INFORMATIVO"
      ) {
        resultCell.fill = {
          type: "pattern",
          pattern: "solid",
          fgColor: {
            argb: "FFFFEB9C",
          },
        };

        resultCell.font.color = {
          argb: "FF9C6500",
        };
      } else {
        resultCell.fill = {
          type: "pattern",
          pattern: "solid",
          fgColor: {
            argb: "FFFFC7CE",
          },
        };

        resultCell.font.color = {
          argb: "FF9C0006",
        };
      }
    }

    styleWorksheet(
      auditSheet
    );

    /* =====================================================
       8. CONFIGURACIÓN DE IMPRESIÓN
    ===================================================== */

    [
      assignedAlphabeticalSheet,
      drawConfigSheet,
      loopSheet,
      assignedSheet,
      excludedSheet,
      dniSummarySheet,
      codeSummarySheet,
      auditSheet,
    ].forEach((sheet) => {
      sheet.pageSetup = {
        orientation:
          "landscape",

        fitToPage:
          true,

        fitToWidth:
          1,

        fitToHeight:
          0,

        paperSize:
          9,
      };

      sheet.headerFooter.oddFooter =
        "Página &P de &N - Generado por JLSystem";
    });

    summarySheet.pageSetup = {
      orientation:
        "portrait",

      fitToPage:
        true,

      fitToWidth:
        1,

      fitToHeight:
        0,

      paperSize:
        9,
    };

    summarySheet.headerFooter.oddFooter =
      "Página &P de &N - Generado por JLSystem";

    /* =====================================================
       9. ENVIAR ARCHIVO
    ===================================================== */

    const safeEventName =
      String(
        event.name || "evento"
      )
        .normalize("NFD")
        .replace(
          /[\u0300-\u036f]/g,
          ""
        )
        .replace(
          /[^a-zA-Z0-9_-]+/g,
          "_"
        )
        .replace(
          /^_+|_+$/g,
          ""
        );

    const filterSuffix =
      code
        ? `_codigo_${String(
          code
        )
          .trim()
          .toUpperCase()
          .replace(
            /[^A-Z0-9_-]/g,
            ""
          )}`
        : "";

    const filename =
      `reporte_completo_${safeEventName}` +
      `_evento_${eventId}` +
      `${filterSuffix}.xlsx`;

    res.setHeader(
      "Content-Type",
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    );

    res.setHeader(
      "Content-Disposition",
      `attachment; filename="${filename}"`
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

    if (!res.headersSent) {
      return res.status(500).json({
        error:
          "Error interno al exportar Excel",

        details:
          error.message,
      });
    }

    return res.end();
  }
};