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
       2. CONSULTAR TICKETS
    ===================================================== */

    const where = {
      eventId,
    };

    if (code) {
      where.code = String(code)
        .trim()
        .toUpperCase();
    }

    /*
     * No filtramos por estado porque necesitamos:
     *
     * ASSIGNED
     * AVAILABLE
     * VOID
     * otros estados para auditoría
     */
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

      if (Number.isNaN(date.getTime())) {
        return "";
      }

      return date;
    };

    /*
     * Ejemplos:
     *
     * A1   => prefix A, suffix 1
     * Ñ20  => prefix Ñ, suffix 20
     * AA5  => prefix AA, suffix 5
     * 001  => sin prefijo, suffix 1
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

    const comparePrefixes = (
      prefixA,
      prefixB
    ) => {
      const a = normalizeText(prefixA)
        .toUpperCase();

      const b = normalizeText(prefixB)
        .toUpperCase();

      if (a.length !== b.length) {
        return a.length - b.length;
      }

      return a.localeCompare(
        b,
        "es",
        {
          sensitivity: "base",
        }
      );
    };

    const compareTicketNumbers = (
      ticketA,
      ticketB
    ) => {
      /*
       * En INCREMENTAL_POOL la secuencia
       * representa el orden real de creación.
       */
      if (
        event.raffleMode ===
        "INCREMENTAL_POOL"
      ) {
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
      }

      const partsA = getNumberParts(
        ticketA.number
      );

      const partsB = getNumberParts(
        ticketB.number
      );

      if (
        partsA.valid &&
        partsB.valid
      ) {
        const prefixComparison =
          comparePrefixes(
            partsA.prefix,
            partsB.prefix
          );

        if (prefixComparison !== 0) {
          return prefixComparison;
        }

        return (
          partsA.suffix -
          partsB.suffix
        );
      }

      return normalizeText(
        ticketA.number
      ).localeCompare(
        normalizeText(ticketB.number),
        "es",
        {
          numeric: true,
          sensitivity: "base",
        }
      );
    };

    const sortRaffleNumbers = (items) => {
      return [...items].sort(
        compareTicketNumbers
      );
    };

    const getLastTicketBySequence = (
      items
    ) => {
      if (!items.length) {
        return null;
      }

      return [...items].sort(
        (ticketA, ticketB) => {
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
            return sequenceB - sequenceA;
          }

          return compareTicketNumbers(
            ticketB,
            ticketA
          );
        }
      )[0];
    };

    const styleWorksheet = (
      worksheet,
      options = {}
    ) => {
      const {
        freezeRows = 1,
        autoFilter = true,
        headerRow = 1,
      } = options;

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

          if (
            rowNumber > headerRow
          ) {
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
       4. CLASIFICAR TICKETS
    ===================================================== */

    const assignedTickets =
      sortRaffleNumbers(
        numbers.filter(
          (ticket) =>
            normalizeStatus(
              ticket.status
            ) === "ASSIGNED"
        )
      );

    const availableTickets =
      sortRaffleNumbers(
        numbers.filter(
          (ticket) =>
            normalizeStatus(
              ticket.status
            ) === "AVAILABLE"
        )
      );

    const voidTickets =
      sortRaffleNumbers(
        numbers.filter(
          (ticket) =>
            normalizeStatus(
              ticket.status
            ) === "VOID"
        )
      );

    const otherStatusTickets =
      sortRaffleNumbers(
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
      sortRaffleNumbers([
        ...availableTickets,
        ...voidTickets,
        ...otherStatusTickets,
      ]);

    /* =====================================================
       5. ANALIZAR LOOPS
    ===================================================== */

    /*
     * REGLA:
     *
     * Cada sufijo es un loop.
     *
     * Si el loop tiene 0 ASSIGNED:
     *   No amplía el rango del sorteo.
     *
     * Si el loop tiene al menos 1 ASSIGNED:
     *   Todo el loop queda habilitado dentro del rango.
     *
     * Sin embargo, solamente un ticket ASSIGNED
     * puede ser declarado ganador.
     */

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
      createdLoops.length
        ? createdLoops[0]
        : null;

    const lastCreatedLoop =
      createdLoops.length
        ? createdLoops[
        createdLoops.length - 1
        ]
        : null;

    const firstEnabledLoop =
      enabledLoops.length
        ? enabledLoops[0]
        : null;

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
            id: ticket.id,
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
        "Reporte completo de tickets, loops, exclusiones y auditoría",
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
          ? "El análisis de loops es parcial porque se exportó un solo código. No utilizar este límite como límite global."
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
        "Únicos tickets que pueden ser ganadores.",
      ],
      [
        "Tickets disponibles",
        totalAvailable,
        "No tienen propietario.",
      ],
      [
        "Tickets anulados",
        totalVoid,
        "No participan.",
      ],
      [
        "Otros estados",
        totalOtherStatus,
        "Estados diferentes de ASSIGNED, AVAILABLE y VOID.",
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
        "Último sufijo generado, aunque podría no tener asignaciones.",
      ],
      [
        "Primer loop habilitado",
        firstEnabledLoop?.suffix ??
        "N/A",
        "Primer sufijo con al menos un ASSIGNED.",
      ],
      [
        "Último loop habilitado",
        lastEnabledLoop?.suffix ??
        "N/A",
        "Límite máximo recomendado del sorteo.",
      ],
      [
        "Loops creados",
        createdLoops.length,
        "Cantidad total de sufijos encontrados.",
      ],
      [
        "Loops habilitados",
        enabledLoops.length,
        "Loops con al menos un ASSIGNED.",
      ],
      [
        "Loops completamente asignados",
        fullyAssignedLoops.length,
        "Todos los tickets del loop están ASSIGNED.",
      ],
      [
        "Loops parcialmente asignados",
        partiallyAssignedLoops.length,
        "Tienen ASSIGNED y también tickets no asignados o anulados.",
      ],
      [
        "Loops sin asignaciones",
        unassignedLoops.length,
        "No amplían el rango del sorteo.",
      ],
      [
        "Último ticket creado",
        lastCreatedTicket?.number ||
        "N/A",
        "Último ticket según sequence.",
      ],
      [
        "Último prefijo creado",
        lastCreatedParts
          ? lastCreatedParts.prefix ||
          "SIN PREFIJO"
          : "N/A",
        "Prefijo del último ticket creado.",
      ],
      [
        "Último sufijo creado",
        lastCreatedParts?.suffix ??
        "N/A",
        "Sufijo del último ticket creado.",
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
        "Prefijo del último ticket asignado.",
      ],
      [
        "Último sufijo asignado",
        lastAssignedParts?.suffix ??
        "N/A",
        "Sufijo del último ticket asignado.",
      ],
      [
        "Tickets dentro de loops habilitados",
        ticketsInsideEnabledLoops.length,
        "Todos los estados dentro de loops con al menos un ASSIGNED.",
      ],
      [
        "Asignados dentro de loops habilitados",
        assignedInsideEnabledLoops.length,
        "Tickets que pueden ser ganadores.",
      ],
      [
        "Disponibles dentro de loops habilitados",
        availableInsideEnabledLoops.length,
        "Si uno sale, no tiene dueño y debe repetirse el sorteo.",
      ],
      [
        "Anulados dentro de loops habilitados",
        voidInsideEnabledLoops.length,
        "Si uno sale, no puede ganar.",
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
        "Códigos diferentes con tickets ASSIGNED.",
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
        "Debe ser 0.",
      ],
      [
        "Números con formato inválido",
        invalidNumberFormatTickets.length,
        "No pudieron separarse en prefijo y sufijo.",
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
      }
    );

    summaryInformation.forEach(
      (item, index) => {
        const rowNumber =
          index + 3;

        if (
          item[0] ===
          "Fecha de generación"
        ) {
          summarySheet.getCell(
            rowNumber,
            2
          ).numFmt =
            "dd/mm/yyyy hh:mm:ss";
        }

        if (
          [
            "% asignado",
            "% disponible",
          ].includes(item[0])
        ) {
          summarySheet.getCell(
            rowNumber,
            2
          ).numFmt = "0.00%";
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

    summarySheet.eachRow(
      (row) => {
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
      }
    );

    summarySheet.views = [
      {
        state: "frozen",
        ySplit: 1,
      },
    ];

    /* =====================================================
       HOJA 2: CONFIGURACIÓN DEL SORTEO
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

    const drawConfiguration = [
      {
        parameter:
          "Regla de habilitación",
        value:
          "Mínimo 1 ASSIGNED",
        description:
          "Un loop completo se incluye cuando contiene al menos un ticket ASSIGNED.",
      },
      {
        parameter:
          "Primer loop habilitado",
        value:
          firstEnabledLoop?.suffix ??
          "N/A",
        description:
          "Primer sufijo con al menos un ticket asignado.",
      },
      {
        parameter:
          "Último loop habilitado",
        value:
          lastEnabledLoop?.suffix ??
          "N/A",
        description:
          "Límite máximo recomendado del sorteo.",
      },
      {
        parameter:
          "Último loop creado",
        value:
          lastCreatedLoop?.suffix ??
          "N/A",
        description:
          "Puede ser mayor al límite operativo si los últimos loops no tienen asignaciones.",
      },
      {
        parameter:
          "Último ticket creado",
        value:
          lastCreatedTicket?.number ||
          "N/A",
        description:
          "Último número creado según sequence.",
      },
      {
        parameter:
          "Último prefijo creado",
        value:
          lastCreatedParts
            ? lastCreatedParts
              .prefix ||
            "SIN PREFIJO"
            : "N/A",
        description:
          "Prefijo del último ticket creado.",
      },
      {
        parameter:
          "Último sufijo creado",
        value:
          lastCreatedParts?.suffix ??
          "N/A",
        description:
          "Sufijo del último ticket creado.",
      },
      {
        parameter:
          "Último ticket asignado",
        value:
          lastAssignedTicket?.number ||
          "N/A",
        description:
          "Último número ASSIGNED según sequence.",
      },
      {
        parameter:
          "Último prefijo asignado",
        value:
          lastAssignedParts
            ? lastAssignedParts
              .prefix ||
            "SIN PREFIJO"
            : "N/A",
        description:
          "Prefijo del último ticket asignado.",
      },
      {
        parameter:
          "Último sufijo asignado",
        value:
          lastAssignedParts?.suffix ??
          "N/A",
        description:
          "Sufijo del último ticket asignado.",
      },
      {
        parameter:
          "Loops habilitados",
        value:
          enabledLoops.length,
        description:
          "Loops con uno o más ASSIGNED.",
      },
      {
        parameter:
          "Tickets que pueden ganar",
        value:
          assignedInsideEnabledLoops.length,
        description:
          "Solo tickets ASSIGNED.",
      },
      {
        parameter:
          "Disponibles dentro del rango",
        value:
          availableInsideEnabledLoops.length,
        description:
          "Si uno sale, debe repetirse el sorteo.",
      },
      {
        parameter:
          "Anulados dentro del rango",
        value:
          voidInsideEnabledLoops.length,
        description:
          "Si uno sale, debe repetirse el sorteo.",
      },
    ];

    drawConfiguration.forEach(
      (item) => {
        drawConfigSheet.addRow(
          item
        );
      }
    );

    styleWorksheet(
      drawConfigSheet
    );

    /* =====================================================
       HOJA 3: ANÁLISIS DE LOOPS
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

    for (
      const loop of
      createdLoops
    ) {
      const prefixes = [
        ...loop.prefixes,
      ].sort((prefixA, prefixB) => {
        const a =
          prefixA ===
            "SIN PREFIJO"
            ? ""
            : prefixA;

        const b =
          prefixB ===
            "SIN PREFIJO"
            ? ""
            : prefixB;

        return comparePrefixes(
          a,
          b
        );
      });

      let loopStatus =
        "SIN ASIGNACIONES";

      let observation =
        "No tiene tickets ASSIGNED y no debe ampliar el rango.";

      if (
        loop.total > 0 &&
        loop.assigned ===
        loop.total
      ) {
        loopStatus =
          "COMPLETAMENTE ASIGNADO";

        observation =
          "Todos los tickets del loop están ASSIGNED.";
      } else if (
        loop.assigned > 0
      ) {
        loopStatus =
          "PARCIALMENTE ASIGNADO";

        observation =
          "El loop queda habilitado. Los tickets AVAILABLE o VOID no pueden ganar.";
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
            loop.firstSequence ??
            "",
          lastSequence:
            loop.lastSequence ??
            "",
          observation,
        });

      row.getCell(
        "assignedPercentage"
      ).numFmt = "0.00%";

      const statusCell =
        row.getCell(
          "loopStatus"
        );

      const enabledCell =
        row.getCell(
          "enabled"
        );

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
       HOJA 4: VÁLIDOS PARA SORTEO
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

    assignedSheet
      .getColumn("participa")
      .eachCell(
        {
          includeEmpty: false,
        },
        (
          cell,
          rowNumber
        ) => {
          if (rowNumber > 1) {
            cell.fill = {
              type: "pattern",
              pattern: "solid",
              fgColor: {
                argb: "FFC6EFCE",
              },
            };
          }
        }
      );

    /* =====================================================
       HOJA 5: EXCLUIDOS DEL SORTEO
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

    for (
      const ticket of
      excludedTickets
    ) {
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
            ? "AVAILABLE dentro de un loop habilitado. Está dentro del rango, pero no tiene propietario; si sale, debe repetirse."
            : "AVAILABLE dentro de un loop sin asignaciones. No amplía el rango.";
      } else if (
        status === "VOID"
      ) {
        exclusionReason =
          normalizeText(
            ticket.voidReason
          ) ||
          "Ticket VOID. No puede ganar.";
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
          argb: "FF9C0006",
        },
      };

      row.getCell(
        "participa"
      ).fill = {
        type: "pattern",
        pattern: "solid",
        fgColor: {
          argb: "FFFFC7CE",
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

    styleWorksheet(
      excludedSheet
    );

    /* =====================================================
       HOJA 6: RESUMEN POR DNI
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
        header:
          "Cantidad de tickets",
        key:
          "quantity",
        width:
          22,
      },
      {
        header:
          "Cantidad de códigos",
        key:
          "codeQuantity",
        width:
          22,
      },
      {
        header:
          "Códigos de compra",
        key:
          "codes",
        width:
          45,
      },
      {
        header:
          "Tickets válidos",
        key:
          "tickets",
        width:
          100,
      },
      {
        header:
          "Primer ticket",
        key:
          "firstTicket",
        width:
          18,
      },
      {
        header:
          "Último ticket",
        key:
          "lastTicket",
        width:
          18,
      },
      {
        header:
          "Primer loop",
        key:
          "firstLoop",
        width:
          15,
      },
      {
        header:
          "Último loop",
        key:
          "lastLoop",
        width:
          15,
      },
    ];

    const dniMap =
      new Map();

    for (
      const ticket of
      assignedTickets
    ) {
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
          suffixes: [],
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
        normalizeText(
          ticket.number
        )
      );

      const parts =
        getNumberParts(
          ticket.number
        );

      if (parts.valid) {
        participant.suffixes.push(
          parts.suffix
        );
      }
    }

    const dniSummaries = [
      ...dniMap.values(),
    ].sort(
      (
        participantA,
        participantB
      ) => {
        if (
          participantB
            .tickets.length !==
          participantA
            .tickets.length
        ) {
          return (
            participantB
              .tickets.length -
            participantA
              .tickets.length
          );
        }

        return participantA
          .dni
          .localeCompare(
            participantB.dni
          );
      }
    );

    for (
      const participant of
      dniSummaries
    ) {
      const suffixes = [
        ...participant.suffixes,
      ].sort(
        (a, b) => a - b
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
          participant.tickets
            .length,
        codeQuantity:
          participant.codes.size,
        codes:
          [
            ...participant.codes,
          ].join(", "),
        tickets:
          participant.tickets
            .join(", "),
        firstTicket:
          participant.tickets[0] ||
          "",
        lastTicket:
          participant.tickets[
          participant.tickets
            .length - 1
          ] || "",
        firstLoop:
          suffixes[0] ?? "",
        lastLoop:
          suffixes[
          suffixes.length - 1
          ] ?? "",
      });
    }

    styleWorksheet(
      dniSummarySheet
    );

    /* =====================================================
       HOJA 7: RESUMEN POR CÓDIGO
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
        header:
          "Tickets asignados",
        key:
          "assignedQuantity",
        width:
          22,
      },
      {
        header:
          "Tickets válidos",
        key:
          "tickets",
        width:
          100,
      },
      {
        header:
          "Primer loop",
        key:
          "firstLoop",
        width:
          15,
      },
      {
        header:
          "Último loop",
        key:
          "lastLoop",
        width:
          15,
      },
      {
        header:
          "Assignment IDs",
        key:
          "assignmentIds",
        width:
          60,
      },
    ];

    const codeMap =
      new Map();

    for (
      const ticket of
      assignedTickets
    ) {
      const ticketCode =
        normalizeText(
          ticket.code
        ).toUpperCase() ||
        "SIN_CODIGO";

      if (
        !codeMap.has(
          ticketCode
        )
      ) {
        codeMap.set(
          ticketCode,
          {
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
            suffixes: [],
          }
        );
      }

      const group =
        codeMap.get(
          ticketCode
        );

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
        normalizeText(
          ticket.number
        )
      );

      const parts =
        getNumberParts(
          ticket.number
        );

      if (parts.valid) {
        group.suffixes.push(
          parts.suffix
        );
      }
    }

    const codeSummaries = [
      ...codeMap.values(),
    ].sort(
      (groupA, groupB) => {
        if (
          groupB.tickets.length !==
          groupA.tickets.length
        ) {
          return (
            groupB.tickets.length -
            groupA.tickets.length
          );
        }

        return groupA.code
          .localeCompare(
            groupB.code
          );
      }
    );

    for (
      const group of
      codeSummaries
    ) {
      const suffixes = [
        ...group.suffixes,
      ].sort(
        (a, b) => a - b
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
        assignedQuantity:
          group.tickets.length,
        tickets:
          group.tickets.join(
            ", "
          ),
        firstLoop:
          suffixes[0] ?? "",
        lastLoop:
          suffixes[
          suffixes.length - 1
          ] ?? "",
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
       HOJA 8: AUDITORÍA
    ===================================================== */

    const auditSheet =
      workbook.addWorksheet(
        "Auditoría"
      );

    auditSheet.columns = [
      {
        header:
          "Tipo de validación",
        key:
          "validation",
        width:
          42,
      },
      {
        header:
          "Cantidad",
        key:
          "quantity",
        width:
          15,
      },
      {
        header:
          "Resultado",
        key:
          "result",
        width:
          18,
      },
      {
        header:
          "Detalle",
        key:
          "detail",
        width:
          100,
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
          duplicatedNumbers.length ===
            0
            ? "CORRECTO"
            : "REVISAR",
        detail:
          duplicatedNumbers.length ===
            0
            ? "No existen números repetidos."
            : duplicatedNumbers
              .map(
                (item) =>
                  `${item.number} (${item.quantity} veces)`
              )
              .join(", "),
      },
      {
        validation:
          "Números con formato inválido",
        quantity:
          invalidNumberFormatTickets.length,
        result:
          invalidNumberFormatTickets.length ===
            0
            ? "CORRECTO"
            : "REVISAR",
        detail:
          invalidNumberFormatTickets.length ===
            0
            ? "Todos los números tienen prefijo y sufijo válidos."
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
          unassignedLoops.length ===
            0
            ? "Todos los loops tienen al menos un ASSIGNED."
            : `No amplían el rango: ${unassignedLoops
              .map(
                (loop) =>
                  loop.suffix
              )
              .join(", ")}`,
      },
      {
        validation:
          "Disponibles dentro de loops habilitados",
        quantity:
          availableInsideEnabledLoops.length,
        result:
          availableInsideEnabledLoops.length ===
            0
            ? "CORRECTO"
            : "INFORMATIVO",
        detail:
          availableInsideEnabledLoops.length ===
            0
            ? "No existen AVAILABLE dentro del rango."
            : "Si uno de estos números sale, debe repetirse el sorteo.",
      },
      {
        validation:
          "Asignados sin DNI",
        quantity:
          assignedWithoutDni.length,
        result:
          assignedWithoutDni.length ===
            0
            ? "CORRECTO"
            : "REVISAR",
        detail:
          assignedWithoutDni.length ===
            0
            ? "Todos los ASSIGNED tienen DNI."
            : assignedWithoutDni
              .map(
                (item) =>
                  item.number
              )
              .join(", "),
      },
      {
        validation:
          "Asignados sin código",
        quantity:
          assignedWithoutCode.length,
        result:
          assignedWithoutCode.length ===
            0
            ? "CORRECTO"
            : "REVISAR",
        detail:
          assignedWithoutCode.length ===
            0
            ? "Todos los ASSIGNED tienen código."
            : assignedWithoutCode
              .map(
                (item) =>
                  item.number
              )
              .join(", "),
      },
      {
        validation:
          "Asignados sin assignmentId",
        quantity:
          assignedWithoutAssignmentId.length,
        result:
          assignedWithoutAssignmentId.length ===
            0
            ? "CORRECTO"
            : "REVISAR",
        detail:
          assignedWithoutAssignmentId.length ===
            0
            ? "Todos los ASSIGNED tienen trazabilidad."
            : assignedWithoutAssignmentId
              .map(
                (item) =>
                  item.number
              )
              .join(", "),
      },
      {
        validation:
          "Asignados sin userId",
        quantity:
          assignedWithoutUserId.length,
        result:
          assignedWithoutUserId.length ===
            0
            ? "CORRECTO"
            : "REVISAR",
        detail:
          assignedWithoutUserId.length ===
            0
            ? "Todos los ASSIGNED tienen userId."
            : assignedWithoutUserId
              .map(
                (item) =>
                  item.number
              )
              .join(", "),
      },
      {
        validation:
          "Asignados sin assignedAt",
        quantity:
          assignedWithoutAssignedAt.length,
        result:
          assignedWithoutAssignedAt.length ===
            0
            ? "CORRECTO"
            : "REVISAR",
        detail:
          assignedWithoutAssignedAt.length ===
            0
            ? "Todos los ASSIGNED tienen fecha."
            : assignedWithoutAssignedAt
              .map(
                (item) =>
                  item.number
              )
              .join(", "),
      },
      {
        validation:
          "Disponibles con datos de propietario",
        quantity:
          availableWithOwnerData.length,
        result:
          availableWithOwnerData.length ===
            0
            ? "CORRECTO"
            : "REVISAR",
        detail:
          availableWithOwnerData.length ===
            0
            ? "Los AVAILABLE no tienen datos de propietario."
            : availableWithOwnerData
              .map(
                (item) =>
                  `${item.number} - DNI: ${item.dni || "vacío"} - Código: ${item.code || "vacío"}`
              )
              .join(" | "),
      },
      {
        validation:
          "Coincidencia de total",
        quantity:
          totalClassified,
        result:
          totalClassified ===
            totalTickets
            ? "CORRECTO"
            : "REVISAR",
        detail:
          `Total BD: ${totalTickets}. Total clasificado: ${totalClassified}.`,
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
            ? `Configurar el sorteo hasta el sufijo/loop ${lastEnabledLoop.suffix}.`
            : "No existe ningún loop con ASSIGNED.",
      },
    ];

    for (
      const audit of
      auditRows
    ) {
      const row =
        auditSheet.addRow(
          audit
        );

      const resultCell =
        row.getCell(
          "result"
        );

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

      sheet.headerFooter
        .oddFooter =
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

    summarySheet.headerFooter
      .oddFooter =
      "Página &P de &N - Generado por JLSystem";

    /* =====================================================
       9. ENVIAR EXCEL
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