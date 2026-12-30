const { Op } = require("sequelize");

const User = require("../models/user");
const Event = require("../models/event");
const RaffleNumber = require("../models/RaffleNumber");
const Client = require("../models/client");
const Subscription = require("../models/subscription");
const Plan = require("../models/plan");

const {
  sendEntryQrEmail,
  sendRaffleTicketsEmail,
} = require("../utils/emailHelper");


const ENABLE_SUBSCRIPTION_BONUS = true;

const {
  BENEFIT_STATUSES,
  evaluateBenefitEligibility,
  getEventBlockReason,
  requiresReview,
} = require("../utils/subscriptionEligibility");

// ======================================================
// OBTENER SNAPSHOT DE SUSCRIPCIÓN VIGENTE
// ======================================================
async function getSubscriptionSnapshotByDni(
  dni,
  checkedAt
) {

  if (!dni) {
    return null;
  }


  // ==================================================
  // 1. BUSCAR CLIENTE
  // ==================================================

  const client =
    await Client.findOne({
      where: {
        dni,
      },
      attributes: [
        "id",
        "dni",
      ],
    });


  if (!client) {
    return null;
  }


  // ==================================================
  // 2. BUSCAR SUSCRIPCIÓN VIGENTE
  // ==================================================

  const subscription =
    await Subscription.findOne({

      where: {

        clientId:
          client.id,

        // Solo suscripciones pagadas y no desactivadas
        paymentValidated:
          true,

        status: {
          [Op.in]:
            BENEFIT_STATUSES,
        },

        startAt: {
          [Op.lte]:
            checkedAt,
        },

        endAt: {
          [Op.gt]:
            checkedAt,
        },
      },

      include: [
        {
          model:
            Plan,

          as:
            "plan",

          required:
            false,

          attributes: [
            "id",
            "name",
            "code",
            "price",
            "currency",
            "interval",
            "intervalCount",
            "isActive",
          ],
        },
      ],

      order: [
        [
          "startAt",
          "DESC",
        ],
        [
          "id",
          "DESC",
        ],
      ],
    });


  if (!subscription) {
    return null;
  }


  const data =
    subscription.toJSON();


  const duplicationLimit =
    Number(
      data.duplicationLimit ??
      0
    );


  const duplicationUsed =
    Number(
      data.duplicationUsed ??
      0
    );


  const duplicationRemaining =
    Math.max(
      0,
      duplicationLimit -
      duplicationUsed
    );


  const duplicationLog =
    Array.isArray(
      data.duplicationLog
    )
      ? data.duplicationLog
      : [];


  // ==================================================
  // 3. SNAPSHOT
  // ==================================================

  return {

    id:
      data.id,

    clientId:
      data.clientId,

    planId:
      data.planId,

    status:
      data.status,

    startAt:
      data.startAt,

    endAt:
      data.endAt,

    autoRenew:
      data.autoRenew,

    paymentValidated:
      data.paymentValidated,


    // ==============================================
    // PLAN
    // ==============================================

    planName:
      data.plan?.name ??
      null,

    planCode:
      data.plan?.code ??
      null,

    planPrice:
      data.plan?.price ??
      null,

    planCurrency:
      data.plan?.currency ??
      null,

    planInterval:
      data.plan?.interval ??
      null,

    planIntervalCount:
      data.plan?.intervalCount ??
      null,


    // ==============================================
    // DUPLICACIÓN
    // ==============================================

    duplicationLimit,

    duplicationUsed,

    duplicationRemaining,

    duplicationLog,

    lastDuplicationAt:
      data.lastDuplicationAt ??
      null,


    // ==============================================
    // AUDITORÍA DEL SNAPSHOT
    // ==============================================

    snapshotAt:
      checkedAt,
  };
}

// ======================================================
// CREAR USUARIO / TRANSACCIÓN
// ======================================================
//
// LEGACY:
// - Crea la transacción normalmente.
// - NO asigna números aquí.
// - Los números se generan posteriormente mediante
//   generateRaffleNumbers().
//
// INCREMENTAL_POOL:
// - Crea la transacción normalmente.
// - NO asigna tickets todavía.
// - La asignación ocurre únicamente cuando:
//
//      status: false -> true
//
//   dentro de exports.update.
//
// ======================================================


exports.create = async (req, res) => {
  try {

    // ==================================================
    // FECHA ÚNICA DE LA TRANSACCIÓN
    // ==================================================

    const purchaseCreatedAt =
      new Date();


    const {
      eventId,
      amountPaid = 0,
      partialAmountPaid = 0,
      dni,
    } = req.body;

    // ==================================================
    // 5.1 MODO DE BENEFICIO DE SUSCRIPCIÓN
    // ==================================================

    // Solo un administrador elige el modo; el público siempre es AUTO
    const rawSubscriptionBenefitMode =
      String(
        (req.user?.role === "admin" && req.body.subscriptionBenefitMode) ||
        "AUTO"
      )
        .trim()
        .toUpperCase();

    const allowedSubscriptionBenefitModes = [
      "AUTO",
      "NONE",
      "FORCE",
    ];

    const subscriptionBenefitMode =
      allowedSubscriptionBenefitModes.includes(
        rawSubscriptionBenefitMode
      )
        ? rawSubscriptionBenefitMode
        : "AUTO";

    // ==================================================
    // 1. OBTENER EVENTO
    // ==================================================

    const event =
      await Event.findByPk(
        eventId,
        {
          attributes: [
            "id",
            "eventCode",
            "price",
            "ticketCount",
            "status",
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


    if (!event.status) {

      return res
        .status(400)
        .json({
          error:
            "El evento ha culminado y ya no permite nuevos registros.",
        });
    }


    // ==================================================
    // 2. DATOS DEL EVENTO
    // ==================================================

    const ticketPrice =
      Number(
        event.price
      );


    const eventCapacity =
      Number(
        event.ticketCount
      );


    const fullPayment =
      Number(
        amountPaid || 0
      );


    const partialPayment =
      Number(
        partialAmountPaid || 0
      );


    if (
      !Number.isFinite(
        ticketPrice
      ) ||
      ticketPrice <= 0
    ) {

      return res
        .status(400)
        .json({
          error:
            "El precio del ticket del evento no es válido.",
        });
    }


    if (
      !Number.isFinite(
        fullPayment
      ) ||
      fullPayment < 0
    ) {

      return res
        .status(400)
        .json({
          error:
            "amountPaid inválido.",
        });
    }


    if (
      !Number.isFinite(
        partialPayment
      ) ||
      partialPayment < 0
    ) {

      return res
        .status(400)
        .json({
          error:
            "partialAmountPaid inválido.",
        });
    }


    // ==================================================
    // 3. CALCULAR TICKETS
    // ==================================================

    let ticketsBought = 0;

    let hasPaid = false;

    let finalAmountPaid =
      fullPayment;


    // ==================================================
    // PAGO COMPLETO
    // ==================================================

    if (
      fullPayment > 0
    ) {

      ticketsBought =
        Math.floor(
          fullPayment /
          ticketPrice
        );


      hasPaid =
        ticketsBought > 0;
    }


    // ==================================================
    // PAGO PARCIAL
    // ==================================================

    else if (
      partialPayment > 0 &&
      dni
    ) {

      const totalBefore =
        Number(
          (
            await User.sum(
              "partialAmountPaid",
              {
                where: {
                  dni,
                  eventId,
                },
              }
            )
          ) || 0
        );


      const totalAfter =
        totalBefore +
        partialPayment;


      // ================================================
      // LEGACY
      // ================================================

      if (
        event.raffleMode !==
        "INCREMENTAL_POOL"
      ) {

        const isNewCycle =
          totalBefore %
          ticketPrice ===
          0;


        const hasCompletedCycle =
          totalAfter %
          ticketPrice ===
          0;


        if (
          isNewCycle
        ) {

          ticketsBought = 1;
        }


        if (
          hasCompletedCycle
        ) {

          hasPaid = true;

          finalAmountPaid =
            ticketPrice;

        } else {

          hasPaid = false;

          finalAmountPaid = 0;
        }
      }


      // ================================================
      // INCREMENTAL_POOL
      // ================================================

      else {

        const completedBefore =
          Math.floor(
            totalBefore /
            ticketPrice
          );


        const completedAfter =
          Math.floor(
            totalAfter /
            ticketPrice
          );


        ticketsBought =
          completedAfter -
          completedBefore;


        hasPaid =
          ticketsBought > 0;


        if (
          hasPaid
        ) {

          finalAmountPaid =
            ticketsBought *
            ticketPrice;

        } else {

          finalAmountPaid = 0;
        }
      }
    }


    // ==================================================
    // 4. VALIDAR CAPACIDAD COMERCIAL
    // ==================================================

    const sold =
      Number(
        (
          await User.sum(
            "ticketsBought",
            {
              where: {

                eventId,

                isSubscriptionBonus:
                  false,
              },
            }
          )
        ) || 0
      );


    if (
      ticketsBought > 0 &&
      sold +
      ticketsBought >
      eventCapacity
    ) {

      const remaining =
        Math.max(
          eventCapacity -
          sold,
          0
        );


      return res
        .status(400)
        .json({
          error:
            `Solo quedan ${remaining} ticket(s) disponibles`,
        });
    }


    // ==================================================
    // 5. GENERAR / RECUPERAR CODE
    // ==================================================

    let code;


    if (
      dni
    ) {

      const firstTx =
        await User.findOne({

          where: {
            dni,
          },

          order: [
            [
              "createdAt",
              "ASC",
            ],
          ],

          attributes: [
            "code",
          ],
        });


      code =
        firstTx?.code ||
        generateCode();

    } else {

      code =
        generateCode();
    }


    // ==================================================
    // 6. DETECTAR SUSCRIPCIÓN AL MOMENTO DE LA COMPRA
    // ==================================================

    const subscriptionCheckedAt =
      purchaseCreatedAt;


    const subscriptionSnapshot =
      await getSubscriptionSnapshotByDni(
        dni,
        subscriptionCheckedAt
      );


    const hadActiveSubscriptionAtPurchase =
      Boolean(
        subscriptionSnapshot
      );


    const subscriptionIdAtPurchase =
      subscriptionSnapshot?.id ??
      null;

    // ==================================================
    // VALIDAR FORCE
    // ==================================================

    if (
      subscriptionBenefitMode === "FORCE" &&
      !subscriptionSnapshot
    ) {
      return res
        .status(409)
        .json({
          error:
            "No se puede aplicar el beneficio",

          details:
            "El DNI no tiene una suscripción activa o válida para aplicar duplicidad.",
        });
    }

    // ==================================================
    // 7. CREAR TRANSACCIÓN / USER
    // ==================================================
    //
    // IMPORTANTE:
    //
    // - Aquí NO se asignan raffle numbers.
    // - Aunque hasPaid = true,
    //   el registro entra pendiente.
    // - La validación posterior cambia status.
    //
    // ==================================================

    // El id lo asigna la base de datos
    const { id: ignoredId, ...publicFields } = req.body;

    const user =
      await User.create({

        // ==============================================
        // DATOS RECIBIDOS
        // ==============================================

        ...publicFields,


        // ==============================================
        // DATOS CONTROLADOS POR BACKEND
        // ==============================================

        eventId,

        dni,

        createdAt:
          purchaseCreatedAt,

        amountPaid:
          finalAmountPaid,

        partialAmountPaid:
          partialPayment,

        code,

        ticketsBought,

        hasPaid,


        // ==============================================
        // VALIDACIÓN
        // ==============================================

        status:
          false,

        validationStatus:
          "PENDING",


        // ==============================================
        // BONUS / DUPLICACIÓN
        // ==============================================

        isSubscriptionBonus:
          false,

        subscriptionBonusOfUserId:
          null,


        // ==============================================
        // AUTO ENROLL / LEGACY
        // ==============================================

        isFromSubscription:
          false,

        subIdSnapshot:
          null,

        autoNote:
          null,


        // ==============================================
        // SUSCRIPCIÓN AL MOMENTO DE COMPRA
        // ==============================================

        hadActiveSubscriptionAtPurchase,

        subscriptionIdAtPurchase,

        subscriptionCheckedAt,

        subscriptionSnapshot,

        subscriptionBenefitMode,
      });


    // ==================================================
    // 8. RESPUESTA
    // ==================================================

    const plainUser =
      user.toJSON();


    plainUser.eventCode =
      event.eventCode;


    plainUser.raffleMode =
      event.raffleMode;


    /*
     * Si quieres mantener el comportamiento anterior
     * y no devolver eventId al frontend, déjalo.
     *
     * Si tu frontend ahora necesita eventId,
     * elimina esta línea.
     */
    delete plainUser.eventId;

    // Ruta pública: no exponer los datos de la suscripción del DNI enviado.
    delete plainUser.subscriptionSnapshot;


    return res
      .status(201)
      .json(
        plainUser
      );

  } catch (err) {

    console.error(
      "Error create user:",
      err
    );


    return res
      .status(400)
      .json({
        error:
          "Error al registrar usuario",

        details:
          err.message,
      });
  }
};

// ======================================================
// UTILIDAD PARA GENERAR CODE
// ======================================================

function generateCode() {

  return Math.random()
    .toString(36)
    .slice(2, 8)
    .toUpperCase();
}


// ======================================================
// LISTAR TODOS
// ======================================================

exports.findAll =
  async (_, res) => {

    try {

      const users =
        await User.findAll({
          include: [
            "event",
          ],

          order: [
            [
              "id",
              "ASC",
            ],
          ],
        });


      return res.json(
        users
      );

    } catch (error) {

      console.error(
        "Error findAll users:",
        error
      );


      return res
        .status(500)
        .json({
          error:
            "Error obteniendo usuarios",

          details:
            error.message,
        });
    }
  };


// ======================================================
// BUSCAR UNO
// ======================================================

exports.findOne =
  async (req, res) => {

    try {

      const user =
        await User.findByPk(
          req.params.id,
          {
            include: [
              "event",
            ],
          }
        );


      if (!user) {

        return res
          .status(404)
          .json({
            msg:
              "Not found",
          });
      }


      return res.json(
        user
      );

    } catch (error) {

      console.error(
        "Error findOne user:",
        error
      );


      return res
        .status(500)
        .json({
          error:
            "Error obteniendo usuario",

          details:
            error.message,
        });
    }
  };


// ======================================================
// ACTUALIZAR / VALIDAR TRANSACCIÓN
// ======================================================
//
// ESTE ES EL PUNTO DE ASIGNACIÓN.
//
// Únicamente:
//
// status false -> true
//
// Si:
//
// raffleMode = INCREMENTAL_POOL
//
// entonces:
//
// 1. Actualiza User.
// 2. Asigna tickets.
// 3. COMMIT.
// 4. Envía correo.
//
// LEGACY:
// NO asigna tickets aquí.
//
// ======================================================

// ======================================================
// ACTUALIZAR / VALIDAR TRANSACCIÓN
// ======================================================
//
// FLUJO:
//
// 1. Detecta transición:
//      status false -> true
//
// 2. Actualiza la compra original.
//
// 3. Si es INCREMENTAL_POOL:
//      asigna tickets de la compra original.
//
// 4. Si la compra tenía suscripción vigente
//    CUANDO FUE REGISTRADA:
//      crea bonus por la misma cantidad.
//
// 5. Si es INCREMENTAL_POOL:
//      asigna tickets al bonus.
//
// 6. COMMIT.
//
// 7. Envía correo con TODOS los tickets:
//      originales + bonus.
//
// ======================================================

function getDuplicationLimitByPlan(plan) {
  const interval = String(
    plan?.interval || ""
  )
    .trim()
    .toLowerCase();

  switch (interval) {
    case "month":
      return 1;

    case "quarter":
      return 3;

    case "semester":
      return 6;

    case "year":
      return 12;

    default:
      return 0;
  }
}

async function validateSubscriptionDuplicationBenefit({
  subscriptionId,
  eventId,
  sourceUserId,
  purchase,
  transaction,
}) {
  const normalizedSubscriptionId =
    Number(subscriptionId);

  const normalizedEventId =
    Number(eventId);

  const normalizedSourceUserId =
    Number(sourceUserId);

  if (
    !Number.isInteger(
      normalizedSubscriptionId
    ) ||
    normalizedSubscriptionId <= 0
  ) {
    return {
      eligible: false,
      reason:
        "INVALID_SUBSCRIPTION_ID",
    };
  }

  /*
   * Bloqueamos Subscription para evitar
   * operaciones concurrentes sobre el log.
   */
  const subscription =
    await Subscription.findByPk(
      normalizedSubscriptionId,
      {
        include: [
          {
            model:
              Plan,

            as:
              "plan",

            required:
              true,
          },
        ],

        transaction,

        lock:
          transaction.LOCK.UPDATE,
      }
    );

  if (!subscription) {
    return {
      eligible: false,
      reason:
        "SUBSCRIPTION_NOT_FOUND",
    };
  }

  /* ======================================================
     ELEGIBILIDAD: ACTUAL O HISTÓRICA, Y MISMO TITULAR
  ====================================================== */

  let { reason: blockReason } =
    evaluateBenefitEligibility({ purchase, subscription });

  if (!blockReason) {
    const owner =
      await Client.findByPk(subscription.clientId, {
        attributes: ["dni"],
        transaction,
      });

    if (
      !owner ||
      String(owner.dni).trim() !== String(purchase.dni || "").trim()
    ) {
      blockReason = "SUBSCRIPTION_OWNER_MISMATCH";
    }
  }

  if (blockReason) {
    return {
      eligible: false,
      reason: blockReason,
    };
  }

  /* ======================================================
     LÍMITE
  ====================================================== */

  const storedLimit =
    Number(
      subscription
        .duplicationLimit ||
      0
    );

  const planLimit =
    getDuplicationLimitByPlan(
      subscription.plan
    );

  const duplicationLimit =
    storedLimit > 0
      ? storedLimit
      : planLimit;

  if (
    !Number.isInteger(
      duplicationLimit
    ) ||
    duplicationLimit <= 0
  ) {
    return {
      eligible: false,

      reason:
        "INVALID_DUPLICATION_LIMIT",

      subscription,
    };
  }

  /* ======================================================
     LOG
  ====================================================== */

  const duplicationLog =
    normalizeDuplicationLog(
      subscription
        .duplicationLog
    );

  const activeUsages =
    getActiveDuplicationUsages(
      duplicationLog
    );

  /*
   * Como ahora tenemos 1 entrada APPLIED
   * por EVENTO:
   *
   * duplicationUsed = número de eventos usados.
   */
  const duplicationUsed =
    activeUsages.length;

  // No se concede ni se sobrescribe el contador si no cuadra con el historial
  if (Number(subscription.duplicationUsed || 0) !== duplicationUsed) {
    return {
      eligible: false,
      reason: "DUPLICATION_COUNTER_MISMATCH",
    };
  }

  /* ======================================================
     BUSCAR USO DEL MISMO EVENTO
  ====================================================== */

  const eventAlreadyDuplicated =
    activeUsages.find(
      entry =>
        Number(
          entry.eventId
        ) ===
        normalizedEventId
    ) || null;

  /* ======================================================
     EVITAR DUPLICAR LA MISMA COMPRA DOS VECES
  ====================================================== */

  if (
    eventAlreadyDuplicated
  ) {
    const originalUserIds =
      Array.isArray(
        eventAlreadyDuplicated
          .originalUserIds
      )
        ? eventAlreadyDuplicated
          .originalUserIds
          .map(Number)
        : [];

    /*
     * Compatibilidad con registros que
     * tengan solamente originalUserId.
     */
    const firstOriginalUserId =
      Number(
        eventAlreadyDuplicated
          .originalUserId ||
        0
      );

    if (
      firstOriginalUserId > 0 &&
      !originalUserIds.includes(
        firstOriginalUserId
      )
    ) {
      originalUserIds.push(
        firstOriginalUserId
      );
    }

    const sourceAlreadyDuplicated =
      originalUserIds.includes(
        normalizedSourceUserId
      );

    if (
      sourceAlreadyDuplicated
    ) {
      return {
        eligible:
          false,

        reason:
          "SOURCE_USER_ALREADY_DUPLICATED",

        subscription,

        duplicationLog,
        activeUsages,

        existingUsage:
          eventAlreadyDuplicated,

        duplicationUsed,
        duplicationLimit,

        remaining:
          Math.max(
            duplicationLimit -
            duplicationUsed,
            0
          ),

        eventAlreadyDuplicated:
          true,
      };
    }

    /*
     * ====================================================
     * REGLA IMPORTANTE
     * ====================================================
     *
     * El evento YA consumió un uso.
     *
     * Pero esta compra específica todavía
     * NO tiene bonus.
     *
     * Entonces:
     *
     * SÍ puede generar su propio bonus.
     *
     * NO aumenta duplicationUsed.
     */
    return {
      eligible:
        true,

      reason:
        "EVENT_ALREADY_USED_NEW_PURCHASE",

      subscription,

      duplicationLog,
      activeUsages,

      existingUsage:
        eventAlreadyDuplicated,

      duplicationUsed,
      duplicationLimit,

      remaining:
        Math.max(
          duplicationLimit -
          duplicationUsed,
          0
        ),

      eventAlreadyDuplicated:
        true,

      consumesNewUsage:
        false,
    };
  }

  /* ======================================================
     EVENTO TODAVÍA NO UTILIZADO
  ====================================================== */

  /*
   * Solo aquí revisamos si queda un uso.
   *
   * IMPORTANTE:
   *
   * Si el evento YA estaba registrado,
   * nunca llegamos aquí.
   *
   * Por eso un mensual 1/1 usado en evento39
   * puede seguir recibiendo bonus por nuevas
   * compras del evento39.
   */
  if (
    duplicationUsed >=
    duplicationLimit
  ) {
    return {
      eligible:
        false,

      reason:
        "DUPLICATION_LIMIT_REACHED",

      subscription,

      duplicationLog,
      activeUsages,

      duplicationUsed,
      duplicationLimit,

      remaining:
        0,

      eventAlreadyDuplicated:
        false,

      consumesNewUsage:
        false,
    };
  }

  /* ======================================================
     PRIMERA COMPRA DEL EVENTO
  ====================================================== */

  return {
    eligible:
      true,

    reason:
      "DUPLICATION_AVAILABLE",

    subscription,

    duplicationLog,
    activeUsages,

    duplicationUsed,
    duplicationLimit,

    remaining:
      duplicationLimit -
      duplicationUsed,

    eventAlreadyDuplicated:
      false,

    consumesNewUsage:
      true,
  };
}

async function registerSubscriptionDuplicationUsage({
  subscription,
  duplicationLog,
  duplicationLimit,
  event,
  originalUser,
  bonusUser,
  bonusQuantity,
  assignment,
  transaction,
}) {
  const now =
    new Date();

  const normalizedEventId =
    Number(event.id);

  const normalizedOriginalUserId =
    Number(originalUser.id);

  const normalizedBonusUserId =
    Number(bonusUser.id);

  const normalizedBonusQuantity =
    Number(
      bonusQuantity ||
      0
    );

  const assignedTickets =
    Array.isArray(
      assignment?.tickets
    )
      ? assignment.tickets
      : [];

  const newAssignmentId =
    assignment?.assignmentId ||
    null;

  /*
   * Trabajamos siempre contra el
   * log más reciente que recibimos.
   */
  const currentLog =
    normalizeDuplicationLog(
      duplicationLog
    );

  /* ======================================================
     BUSCAR USO APPLIED DEL MISMO EVENTO
  ====================================================== */

  const existingUsageIndex =
    currentLog.findIndex(
      entry =>
      (
        entry.status ===
        DUPLICATION_STATUS.APPLIED &&

        Number(
          entry.eventId
        ) ===
        normalizedEventId
      )
    );

  /* ======================================================
     CASO A:
     EVENTO YA EXISTE
     
     Nueva compra → nuevo bonus
     pero NO nuevo uso.
  ====================================================== */

  if (
    existingUsageIndex >= 0
  ) {
    const existingUsage = {
      ...currentLog[
      existingUsageIndex
      ],
    };

    /* ----------------------------------------------------
       ORIGINAL USER IDS
    ---------------------------------------------------- */

    const originalUserIds =
      Array.isArray(
        existingUsage
          .originalUserIds
      )
        ? existingUsage
          .originalUserIds
          .map(Number)
        : [];

    /*
     * Compatibilidad con el
     * originalUserId principal.
     */
    const previousPrimaryOriginal =
      Number(
        existingUsage
          .originalUserId ||
        0
      );

    if (
      previousPrimaryOriginal > 0 &&
      !originalUserIds.includes(
        previousPrimaryOriginal
      )
    ) {
      originalUserIds.push(
        previousPrimaryOriginal
      );
    }

    /*
     * Seguridad extra.
     *
     * La validación anterior ya debería
     * haber evitado llegar aquí con la
     * misma compra dos veces.
     */
    if (
      originalUserIds.includes(
        normalizedOriginalUserId
      )
    ) {
      throw new Error(
        (
          `La compra #${normalizedOriginalUserId} ` +
          `ya está registrada en duplicationLog ` +
          `para el evento #${normalizedEventId}.`
        )
      );
    }

    originalUserIds.push(
      normalizedOriginalUserId
    );

    /* ----------------------------------------------------
       BONUS USER IDS
    ---------------------------------------------------- */

    const bonusUserIds =
      Array.isArray(
        existingUsage
          .bonusUserIds
      )
        ? existingUsage
          .bonusUserIds
          .map(Number)
        : [];

    const previousPrimaryBonus =
      Number(
        existingUsage
          .bonusUserId ||
        0
      );

    if (
      previousPrimaryBonus > 0 &&
      !bonusUserIds.includes(
        previousPrimaryBonus
      )
    ) {
      bonusUserIds.push(
        previousPrimaryBonus
      );
    }

    if (
      !bonusUserIds.includes(
        normalizedBonusUserId
      )
    ) {
      bonusUserIds.push(
        normalizedBonusUserId
      );
    }

    /* ----------------------------------------------------
       ASSIGNMENT IDS
    ---------------------------------------------------- */

    const assignmentIds =
      Array.isArray(
        existingUsage
          .assignmentIds
      )
        ? [
          ...existingUsage
            .assignmentIds,
        ]
        : [];

    const previousPrimaryAssignment =
      existingUsage
        .assignmentId ||
      null;

    if (
      previousPrimaryAssignment &&
      !assignmentIds.includes(
        previousPrimaryAssignment
      )
    ) {
      assignmentIds.push(
        previousPrimaryAssignment
      );
    }

    if (
      newAssignmentId &&
      !assignmentIds.includes(
        newAssignmentId
      )
    ) {
      assignmentIds.push(
        newAssignmentId
      );
    }

    /* ----------------------------------------------------
       TICKET NUMBERS
    ---------------------------------------------------- */

    const previousTicketNumbers =
      Array.isArray(
        existingUsage
          .assignedTicketNumbers
      )
        ? existingUsage
          .assignedTicketNumbers
        : [];

    const assignedTicketNumbers =
      [
        ...new Set([
          ...previousTicketNumbers,
          ...assignedTickets,
        ]),
      ];

    /* ----------------------------------------------------
       ACTUALIZAR EL MISMO USO
    ---------------------------------------------------- */

    const updatedUsage = {
      ...existingUsage,

      /*
       * Se conserva usageNumber,
       * eventId, appliedAt, etc.
       */

      eventId:
        normalizedEventId,

      eventName:
        event.name ||
        existingUsage
          .eventName ||
        null,

      eventCode:
        event.eventCode ||
        existingUsage
          .eventCode ||
        null,

      source:
        (
          existingUsage.source ||
          "SUBSCRIPTION_DUPLICATION"
        ),

      status:
        DUPLICATION_STATUS.APPLIED,

      /*
       * Primary ID por compatibilidad.
       */
      originalUserId:
        Number(
          existingUsage
            .originalUserId ||
          originalUserIds[0]
        ),

      originalUserIds,

      bonusUserId:
        Number(
          existingUsage
            .bonusUserId ||
          bonusUserIds[0]
        ),

      bonusUserIds,

      dni:
        existingUsage.dni ||
        originalUser.dni ||
        null,

      /*
       * ACUMULAR LOS TICKETS.
       */
      ticketsDuplicated:
        Number(
          existingUsage
            .ticketsDuplicated ||
          0
        ) +
        normalizedBonusQuantity,

      /*
       * Cantidad de compras que
       * recibieron bonus.
       */
      sourceTransactions:
        originalUserIds.length,

      assignedTicketNumbers,

      assignmentId:
        existingUsage
          .assignmentId ||
        newAssignmentId ||
        null,

      assignmentIds,

      /*
       * appliedAt se conserva.
       *
       * Esto registra cuándo se consumió
       * originalmente el evento.
       */
      appliedAt:
        existingUsage
          .appliedAt ||
        now.toISOString(),

      /*
       * Nueva marca de auditoría.
       */
      lastUpdatedAt:
        now.toISOString(),

      revertedAt:
        null,

      revertedReason:
        null,
    };

    /* ----------------------------------------------------
       REEMPLAZAR SOLO ESA ENTRADA
    ---------------------------------------------------- */

    const updatedLog = [
      ...currentLog,
    ];

    updatedLog[
      existingUsageIndex
    ] = updatedUsage;

    /*
     * Sigue habiendo el MISMO número
     * de eventos APPLIED.
     */
    const activeUsages =
      getActiveDuplicationUsages(
        updatedLog
      );

    await subscription.update(
      {
        duplicationLimit,

        /*
         * NO incrementa por compra.
         *
         * Sigue siendo cantidad
         * de eventos utilizados.
         */
        duplicationUsed:
          activeUsages.length,

        duplicationLog:
          updatedLog,

        lastDuplicationAt:
          now,
      },
      {
        transaction,
      }
    );

    return {
      usage:
        updatedUsage,

      duplicationUsed:
        activeUsages.length,

      duplicationLimit,

      remaining:
        Math.max(
          duplicationLimit -
          activeUsages.length,
          0
        ),

      exhausted:
        activeUsages.length >=
        duplicationLimit,

      /*
       * Informativo.
       */
      newEventUsage:
        false,

      appendedToExistingEvent:
        true,
    };
  }

  /* ======================================================
     CASO B:
     PRIMERA COMPRA BONUS DEL EVENTO
     
     Aquí SÍ se consume un uso nuevo.
  ====================================================== */

  const activeBefore =
    getActiveDuplicationUsages(
      currentLog
    );

  if (
    activeBefore.length >=
    duplicationLimit
  ) {
    throw new Error(
      (
        `Subscription #${subscription.id}: ` +
        `límite de duplicidad agotado. ` +
        `${activeBefore.length}/${duplicationLimit}`
      )
    );
  }

  /* ======================================================
     NUEVO usageNumber
  ====================================================== */

  const usageNumber =
    currentLog.reduce(
      (
        highest,
        entry
      ) => {
        const current =
          Number(
            entry
              .usageNumber ||
            0
          );

        return Math.max(
          highest,
          current
        );
      },
      0
    ) + 1;

  /* ======================================================
     CREAR USO CANÓNICO
  ====================================================== */

  const newUsage = {
    usageNumber,

    eventId:
      normalizedEventId,

    eventName:
      event.name ||
      null,

    eventCode:
      event.eventCode ||
      null,

    source:
      "SUBSCRIPTION_DUPLICATION",

    status:
      DUPLICATION_STATUS.APPLIED,

    /*
     * Primary fields por compatibilidad.
     */
    originalUserId:
      normalizedOriginalUserId,

    bonusUserId:
      normalizedBonusUserId,

    assignmentId:
      newAssignmentId,

    /*
     * Arrays canónicos.
     */
    originalUserIds: [
      normalizedOriginalUserId,
    ],

    bonusUserIds: [
      normalizedBonusUserId,
    ],

    assignmentIds:
      newAssignmentId
        ? [
          newAssignmentId,
        ]
        : [],

    dni:
      originalUser.dni ||
      null,

    ticketsDuplicated:
      normalizedBonusQuantity,

    /*
     * Primera compra del evento.
     */
    sourceTransactions:
      1,

    assignedTicketNumbers:
      assignedTickets,

    appliedAt:
      now.toISOString(),

    lastUpdatedAt:
      now.toISOString(),

    revertedAt:
      null,

    revertedReason:
      null,
  };

  const updatedLog = [
    ...currentLog,
    newUsage,
  ];

  const activeUsages =
    getActiveDuplicationUsages(
      updatedLog
    );

  await subscription.update(
    {
      duplicationLimit,

      /*
       * Aquí sí aumenta porque es
       * un EVENTO nuevo.
       */
      duplicationUsed:
        activeUsages.length,

      duplicationLog:
        updatedLog,

      lastDuplicationAt:
        now,
    },
    {
      transaction,
    }
  );

  return {
    usage:
      newUsage,

    duplicationUsed:
      activeUsages.length,

    duplicationLimit,

    remaining:
      Math.max(
        duplicationLimit -
        activeUsages.length,
        0
      ),

    exhausted:
      activeUsages.length >=
      duplicationLimit,

    newEventUsage:
      true,

    appendedToExistingEvent:
      false,
  };
}

const DUPLICATION_STATUS = {
  APPLIED: "APPLIED",
  REVERTED: "REVERTED",
};

function normalizeDuplicationLog(value) {
  return Array.isArray(value)
    ? value
    : [];
}

function getActiveDuplicationUsages(log) {
  return normalizeDuplicationLog(log).filter(
    entry =>
      entry.status ===
      DUPLICATION_STATUS.APPLIED
  );
}


exports.update =
  async (req, res) => {

    const transaction =
      await User
        .sequelize
        .transaction();


    let transactionCommitted =
      false;


    try {

      // ==================================================
      // 0. VALIDAR ID
      // ==================================================

      const userId =
        Number(
          req.params.id
        );


      if (
        !Number.isInteger(userId) ||
        userId <= 0
      ) {

        await transaction.rollback();


        return res
          .status(400)
          .json({
            error:
              "ID de usuario inválido",
          });
      }


      // ==================================================
      // 1. OBTENER Y BLOQUEAR USER
      // ==================================================

      const user =
        await User.findByPk(
          userId,
          {
            transaction,

            lock:
              transaction.LOCK.UPDATE,
          }
        );


      if (!user) {

        await transaction.rollback();


        return res
          .status(404)
          .json({
            msg:
              "Not found",
          });
      }


      // ==================================================
      // 2. ESTADO ANTERIOR
      // ==================================================

      const wasValidated =
        user.status === true;


      // ==================================================
      // 3. NORMALIZAR PAYLOAD
      // ==================================================

      const updatePayload = {
        ...req.body,
      };


      /*
       * Estos campos son controlados exclusivamente
       * por backend.
       *
       * No permitimos que Angular/Postman los modifique
       * desde este endpoint.
       */

      delete updatePayload.id;

      delete updatePayload.hadActiveSubscriptionAtPurchase;

      delete updatePayload.subscriptionIdAtPurchase;

      delete updatePayload.subscriptionCheckedAt;

      delete updatePayload.subscriptionSnapshot;

      delete updatePayload.isSubscriptionBonus;

      delete updatePayload.subscriptionBonusOfUserId;

      delete updatePayload.isFromSubscription;

      delete updatePayload.subIdSnapshot;

      delete updatePayload.subscriptionBenefitMode;


      // ==================================================
      // 3.1 NORMALIZAR STATUS
      // ==================================================

      const hasStatusField =
        Object.prototype
          .hasOwnProperty
          .call(
            req.body,
            "status"
          );


      if (
        hasStatusField
      ) {

        updatePayload.status =
          req.body.status === true ||
          req.body.status === "true" ||
          req.body.status === 1 ||
          req.body.status === "1";
      }


      // ==================================================
      // 4. DETECTAR VALIDACIÓN REAL
      // ==================================================

      const wantsValidation =
        hasStatusField &&
        updatePayload.status === true;

      const wantsUnvalidation =
        hasStatusField &&
        updatePayload.status === false;


      if (
        wasValidated &&
        wantsUnvalidation
      ) {

        await transaction.rollback();

        return res
          .status(409)
          .json({
            error:
              "No se puede desvalidar directamente una compra que ya tiene tickets asignados. Utiliza el flujo de eliminación/reversión.",
          });
      }

      const isValidationTransition =
        !wasValidated &&
        wantsValidation;


      // ==================================================
      // 5. OBTENER EVENTO
      // ==================================================

      const event =
        await Event.findByPk(
          user.eventId,
          {
            attributes: [
              "id",
              "name",
              "eventCode",

              "raffleMode",
              "raffleStatus",
              "status",
              "endDate",
              "ticketsGenerated",

              "raffleCurrentCapacity",

              "raffleMaxSuggested",

              "autoTicketAssignment",
            ],

            transaction,

            lock:
              transaction.LOCK.UPDATE,
          }
        );


      if (!event) {

        throw new Error(
          "Evento asociado no encontrado."
        );
      }


      // ==================================================
      // 6. ACTUALIZAR COMPRA ORIGINAL
      // ==================================================

      await user.update(
        updatePayload,
        {
          transaction,
        }
      );


      // ==================================================
      // VARIABLES DE RESULTADO
      // ==================================================

      let raffleAssignment =
        null;


      let subscriptionBonus =
        null;


      let subscriptionBonusAssignment =
        null;

      let subscriptionDuplicationValidation =
        null;

      let subscriptionDuplicationUsage =
        null;


      // ==================================================
      // HELPER INTERNO:
      // ASIGNAR TICKETS A USER EN POOL
      // ==================================================

      const assignTicketsIfNecessary =
        async (
          targetUser,
          quantity
        ) => {

          if (
            event.raffleMode !==
            "INCREMENTAL_POOL" ||
            event.autoTicketAssignment ===
            false
          ) {

            return null;
          }


          if (
            !Number.isInteger(quantity) ||
            quantity <= 0
          ) {

            return {

              skipped:
                true,

              reason:
                "NO_TICKETS_TO_ASSIGN",

              assignedCount:
                0,

              tickets:
                [],
            };
          }


          // ==============================================
          // VERIFICAR SI YA TIENE NÚMEROS
          // ==============================================

          const existingTickets =
            await RaffleNumber.findAll({

              where: {

                eventId:
                  targetUser.eventId,

                userId:
                  targetUser.id,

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
            });


          // ==============================================
          // YA TIENE ASIGNACIÓN
          // ==============================================

          if (
            existingTickets.length > 0
          ) {

            return {

              skipped:
                true,

              reason:
                "ALREADY_ASSIGNED",

              assignmentId:
                existingTickets[0]
                  ?.assignmentId ||
                null,

              assignedCount:
                existingTickets.length,

              tickets:
                existingTickets.map(
                  ticket =>
                    ticket.number
                ),
            };
          }


          // ==============================================
          // ASIGNAR DESDE POOL
          // ==============================================

          const {
            assignAvailableTicketsToUser,
          } =
            require(
              "./raffleNumber.controller"
            );


          if (
            typeof assignAvailableTicketsToUser !==
            "function"
          ) {

            throw new Error(
              "assignAvailableTicketsToUser no está disponible en raffleNumber.controller.js"
            );
          }


          return await assignAvailableTicketsToUser(
            targetUser,
            quantity,
            transaction
          );
        };


      // ==================================================
      // 7. ASIGNACIÓN DE TICKETS DE COMPRA ORIGINAL
      // ==================================================

      if (
        isValidationTransition &&
        event.raffleMode ===
        "INCREMENTAL_POOL" &&
        event.autoTicketAssignment !==
        false
      ) {

        const quantity =
          Number(
            user.ticketsBought ||
            0
          );


        raffleAssignment =
          await assignTicketsIfNecessary(
            user,
            quantity
          );
      }


      // ==================================================
      // 8. BONUS POR SUSCRIPCIÓN
      // ==================================================
      //
      // IMPORTANTE:
      //
      // AQUÍ NO SE CONSULTA LA TABLA Subscription.
      //
      // La decisión ya quedó congelada cuando
      // se registró la compra mediante:
      //
      // hadActiveSubscriptionAtPurchase
      //
      // ==================================================

      // ==================================================
      // 8. MODO DE BENEFICIO DE ESTA COMPRA
      // ==================================================

      const subscriptionBenefitMode =
        String(
          user.subscriptionBenefitMode ||
          "AUTO"
        )
          .trim()
          .toUpperCase();


      // ==================================================
      // 8. BONUS POR SUSCRIPCIÓN
      // ==================================================

      const qualifiesForSubscriptionBonus =
        ENABLE_SUBSCRIPTION_BONUS === true &&

        isValidationTransition &&

        // NONE bloquea completamente el beneficio
        subscriptionBenefitMode !== "NONE" &&

        // Debe haberse detectado una suscripción
        user.hadActiveSubscriptionAtPurchase === true &&

        user.subscriptionIdAtPurchase != null &&

        // Nunca duplicar un bonus
        user.isSubscriptionBonus !== true &&

        // Evitar flujo legacy
        user.isFromSubscription !== true;

      if (
        qualifiesForSubscriptionBonus
      ) {
        const bonusQuantity =
          Number(
            user.ticketsBought ||
            0
          );

        if (
          Number.isInteger(
            bonusQuantity
          ) &&
          bonusQuantity > 0
        ) {
          // ==============================================
          // 8.1 VALIDAR COMODÍN DISPONIBLE
          // ==============================================

          // Un evento cerrado o distinto no admite bonus; la compra
          // original se valida igualmente.
          const eventBlockReason =
            Number(user.eventId) !== Number(event.id)
              ? "PURCHASE_EVENT_CHANGED"
              : getEventBlockReason(event);

          subscriptionDuplicationValidation =
            eventBlockReason
              ? { eligible: false, reason: eventBlockReason }
              : await validateSubscriptionDuplicationBenefit({
                subscriptionId:
                  user.subscriptionIdAtPurchase,

                eventId:
                  user.eventId,

                sourceUserId:
                  user.id,

                purchase:
                  user,

                transaction,
              });

          if (subscriptionDuplicationValidation.eligible !== true) {
            console.warn(
              `[BONUS] Compra #${user.id} sin bonus: ` +
              subscriptionDuplicationValidation.reason
            );
          }

          // ==============================================
          // 8.2 SOLO CONTINUAR SI ESTÁ APTO
          // ==============================================

          if (
            subscriptionDuplicationValidation
              .eligible === true
          ) {
            let existingBonus =
              await User.findOne({
                where: {
                  subscriptionBonusOfUserId:
                    user.id,
                },

                transaction,

                lock:
                  transaction.LOCK.UPDATE,
              });

            if (!existingBonus) {
              subscriptionBonus =
                await User.create(
                  {
                    firstName:
                      user.firstName,

                    lastName:
                      user.lastName,

                    email:
                      user.email,

                    dni:
                      user.dni,

                    phone:
                      user.phone,

                    location:
                      user.location,

                    eventId:
                      user.eventId,

                    code:
                      user.code,

                    amountPaid:
                      0,

                    partialAmountPaid:
                      0,

                    paymentImage:
                      null,

                    hasPaid:
                      true,

                    status:
                      true,

                    ticketsBought:
                      bonusQuantity,

                    isSubscriptionBonus:
                      true,

                    subscriptionBonusOfUserId:
                      user.id,

                    hadActiveSubscriptionAtPurchase:
                      true,

                    subscriptionIdAtPurchase:
                      user.subscriptionIdAtPurchase,

                    subscriptionCheckedAt:
                      user.subscriptionCheckedAt,

                    subscriptionSnapshot:
                      user.subscriptionSnapshot,

                    subscriptionBenefitMode:
                      "NONE",

                    isFromSubscription:
                      false,

                    subIdSnapshot:
                      null,

                    imgQr:
                      "",

                    statusQr:
                      false,

                    ocrStatus:
                      "SKIPPED",

                    validationStatus:
                      "VALIDATED",

                    paymentNotificationId:
                      null,

                    ocrTransaction:
                      null,

                    ocrError:
                      null,

                    ocrAttempts:
                      0,

                    matchScore:
                      null,

                    ocrStartedAt:
                      null,

                    ocrFinishedAt:
                      null,

                    matchedAt:
                      new Date(),

                    autoNote:
                      (
                        `Uso ${subscriptionDuplicationValidation
                          .eventAlreadyDuplicated
                          ? subscriptionDuplicationValidation
                            .duplicationUsed
                          : subscriptionDuplicationValidation
                            .duplicationUsed + 1
                        } de ${subscriptionDuplicationValidation
                          .duplicationLimit
                        }. ` +
                        `Evento #${event.id}. ` +
                        `Compra origen #${user.id}. ` +
                        `Tickets duplicados: ${bonusQuantity}. ` +
                        `Suscripción #${user.subscriptionIdAtPurchase}.`
                      ),
                  },
                  {
                    transaction,
                  }
                );
            } else {
              subscriptionBonus =
                existingBonus;
            }

            // ==============================================
            // 8.3 ASIGNAR NÚMEROS AL BONUS
            // ==============================================

            if (
              subscriptionBonus &&
              event.raffleMode ===
              "INCREMENTAL_POOL" &&
              event.autoTicketAssignment !==
              false
            ) {
              subscriptionBonusAssignment =
                await assignTicketsIfNecessary(
                  subscriptionBonus,
                  Number(
                    subscriptionBonus
                      .ticketsBought ||
                    0
                  )
                );
            }

            // ==============================================
            // 8.4 REGISTRAR USO EN SUBSCRIPTION
            // ==============================================

            subscriptionDuplicationUsage =
              await registerSubscriptionDuplicationUsage({
                subscription:
                  subscriptionDuplicationValidation
                    .subscription,

                duplicationLog:
                  subscriptionDuplicationValidation
                    .duplicationLog,

                duplicationLimit:
                  subscriptionDuplicationValidation
                    .duplicationLimit,

                event,

                originalUser:
                  user,

                bonusUser:
                  subscriptionBonus,

                bonusQuantity,

                assignment:
                  subscriptionBonusAssignment,

                transaction,
              });
          }
        }
      }

      // ==================================================
      // 9. PREPARAR NÚMEROS PARA EMAIL
      // ==================================================

      const originalTickets =
        Array.isArray(
          raffleAssignment?.tickets
        )
          ? raffleAssignment.tickets
          : [];


      const subscriptionTickets =
        Array.isArray(
          subscriptionBonusAssignment?.tickets
        )
          ? subscriptionBonusAssignment.tickets
          : [];


      /*
       * Por seguridad eliminamos cualquier duplicado.
       */

      const allAssignedTickets =
        [
          ...new Set([
            ...originalTickets,
            ...subscriptionTickets,
          ]),
        ];


      // ==================================================
      // 10. COMMIT
      // ==================================================
      //
      // Hasta aquí:
      //
      // - compra validada;
      // - tickets originales asignados;
      // - bonus creado;
      // - tickets bonus asignados.
      //
      // TODO O NADA.
      //
      // ==================================================

      await transaction.commit();


      transactionCommitted =
        true;


      // ==================================================
      // 11. ENVÍO DE EMAIL
      // ==================================================
      //
      // IMPORTANTE:
      //
      // Se ejecuta DESPUÉS del commit.
      //
      // Si Gmail falla:
      //
      // - status sigue true;
      // - tickets permanecen asignados;
      // - bonus permanece creado.
      //
      // ==================================================

      let raffleEmail = {

        attempted:
          false,

        sent:
          false,

        recipients:
          [],

        error:
          null,
      };


      if (
        isValidationTransition &&
        event.raffleMode ===
        "INCREMENTAL_POOL" &&
        allAssignedTickets.length >
        0
      ) {

        raffleEmail.attempted =
          true;


        try {

          // ==============================================
          // 11.1 TODOS LOS EMAILS DEL DNI EN EVENTO
          // ==============================================

          const emailRows =
            await User.findAll({

              where: {

                eventId:
                  user.eventId,

                dni:
                  user.dni,
              },

              attributes: [
                "email",
              ],

              raw:
                true,
            });


          // ==============================================
          // 11.2 QUITAR DUPLICADOS
          // ==============================================

          const emails =
            [
              ...new Set(
                emailRows

                  .map(
                    row =>
                      row.email
                        ?.trim()
                  )

                  .filter(Boolean)
              ),
            ];


          raffleEmail.recipients =
            emails;


          // ==============================================
          // 11.3 SIN EMAIL
          // ==============================================

          if (
            emails.length ===
            0
          ) {

            raffleEmail.error =
              "El usuario no tiene correos registrados.";

          } else {

            // ============================================
            // 11.4 NOMBRE
            // ============================================

            const fullName =
              `${user.firstName || ""} ${user.lastName || ""}`
                .trim();


            // ============================================
            // 11.5 ENVIAR TODOS LOS NÚMEROS
            // ============================================

            const sent =
              await sendRaffleTicketsEmail({

                emails,

                fullName,

                dni:
                  user.dni,

                eventName:
                  event.name,

                tickets:
                  allAssignedTickets,
              });


            raffleEmail.sent =
              sent === true;


            if (
              !sent
            ) {

              raffleEmail.error =
                "No se pudo enviar el correo con los números de rifa.";
            }
          }

        } catch (
        emailError
        ) {

          console.error(
            "Error enviando correo de tickets:",
            emailError
          );


          raffleEmail.error =
            emailError.message;
        }
      }


      // ==================================================
      // 12. RESPUESTA
      // ==================================================

      const response = {

        msg:
          "Updated",

        user:
          user.toJSON(),

        raffleMode:
          event.raffleMode,


        // ================================================
        // BENEFICIO SUSCRIPCIÓN
        // ================================================

        subscriptionBenefit: {

          /*
           * Indica si esta compra TENÍA derecho
           * desde el momento del registro.
           */

          eligibleAtPurchase:
            user
              .hadActiveSubscriptionAtPurchase ===
            true,


          /*
           * Indica si en esta ejecución se encontró /
           * generó un bonus.
           */

          applied:
            !!subscriptionBonus,


          // Motivo cuando se evaluó el beneficio y no se concedió
          reason:
            subscriptionDuplicationValidation?.eligible === false
              ? subscriptionDuplicationValidation.reason
              : null,


          // true: un administrador debe revisar el caso
          requiresReview:
            subscriptionDuplicationValidation?.eligible === false &&
            requiresReview(subscriptionDuplicationValidation.reason),


          subscriptionId:
            user
              .subscriptionIdAtPurchase ||
            null,


          sourceUserId:
            subscriptionBonus
              ? user.id
              : null,


          bonusUserId:
            subscriptionBonus
              ?.id ||
            null,


          originalTickets:
            Number(
              user.ticketsBought ||
              0
            ),


          bonusTickets:
            subscriptionBonus
              ? Number(
                subscriptionBonus
                  .ticketsBought ||
                0
              )
              : 0,


          totalTickets:
            Number(
              user.ticketsBought ||
              0
            ) +
            (
              subscriptionBonus
                ? Number(
                  subscriptionBonus
                    .ticketsBought ||
                  0
                )
                : 0
            ),
        },
      };


      // ==================================================
      // 13. INFORMACIÓN POOL
      // ==================================================

      if (
        isValidationTransition &&
        event.raffleMode ===
        "INCREMENTAL_POOL"
      ) {

        response.raffleAssignment =
          raffleAssignment;


        response.subscriptionBonusAssignment =
          subscriptionBonusAssignment;


        response.raffleEmail =
          raffleEmail;
      }


      // ==================================================
      // 14. RESPUESTA FINAL
      // ==================================================

      return res.json(
        response
      );

    } catch (
    err
    ) {

      // ==================================================
      // ROLLBACK
      // ==================================================

      if (
        !transactionCommitted &&
        !transaction.finished
      ) {

        await transaction.rollback();
      }


      console.error(
        "Error update user:",
        err
      );


      return res
        .status(400)
        .json({

          error:
            "Error al actualizar usuario",

          details:
            err.message,
        });
    }
  };
// ======================================================
// ELIMINAR USER / TRANSACCIÓN
// ======================================================
//
// REGLAS:
//
// 1. Si se elimina una COMPRA NORMAL:
//      - busca su bonus de suscripción;
//      - libera los números de ambos;
//      - elimina bonus;
//      - elimina compra.
//
// 2. Si se elimina directamente un BONUS:
//      - libera únicamente sus números;
//      - elimina únicamente el bonus;
//      - NO elimina la compra original.
//
// 3. Todo ocurre dentro de una transacción.
//
// ======================================================

exports.remove =
  async (req, res) => {

    const transaction =
      await User
        .sequelize
        .transaction();


    let transactionCommitted =
      false;


    try {

      // ==================================================
      // 1. VALIDAR ID
      // ==================================================

      const userId =
        Number(
          req.params.id
        );


      if (
        !Number.isInteger(userId) ||
        userId <= 0
      ) {

        await transaction.rollback();


        return res
          .status(400)
          .json({
            error:
              "ID de usuario inválido",
          });
      }


      // ==================================================
      // 2. OBTENER USER Y BLOQUEARLO
      // ==================================================

      const user =
        await User.findByPk(
          userId,
          {
            transaction,

            lock:
              transaction.LOCK.UPDATE,
          }
        );


      if (!user) {

        await transaction.rollback();


        return res
          .status(404)
          .json({
            msg:
              "Not found",
          });
      }


      // ==================================================
      // 3. DETERMINAR QUÉ USERS DEBEN ELIMINARSE
      // ==================================================

      const userIdsToDelete =
        [
          user.id,
        ];


      let subscriptionBonus =
        null;


      // ==================================================
      // SI ES COMPRA ORIGINAL:
      // BUSCAR BONUS GENERADO POR ESTA COMPRA
      // ==================================================

      if (
        user.isSubscriptionBonus !==
        true
      ) {

        subscriptionBonus =
          await User.findOne({

            where: {
              subscriptionBonusOfUserId:
                user.id,
            },

            transaction,

            lock:
              transaction.LOCK.UPDATE,
          });


        if (
          subscriptionBonus
        ) {

          userIdsToDelete.push(
            subscriptionBonus.id
          );
        }
      }


      // ==================================================
      // 4. LIBERAR NÚMEROS DE RIFA
      // ==================================================
      //
      // Cualquier número asignado a:
      //
      // - compra original
      // - bonus
      //
      // vuelve al pool como AVAILABLE.
      //
      // ==================================================

      const assignedNumbers =
        await RaffleNumber.findAll({

          where: {

            userId: {
              [Op.in]:
                userIdsToDelete,
            },

            status:
              "ASSIGNED",
          },

          transaction,

          lock:
            transaction.LOCK.UPDATE,
        });


      let releasedNumbers =
        0;


      if (
        assignedNumbers.length >
        0
      ) {

        const raffleIds =
          assignedNumbers.map(
            raffle =>
              raffle.id
          );


        const [
          affectedRows,
        ] =
          await RaffleNumber.update(
            {
              status:
                "AVAILABLE",

              userId:
                null,

              dni:
                null,

              name:
                null,

              email:
                null,

              code:
                null,

              ticketIndex:
                null,

              assignmentId:
                null,

              assignedAt:
                null,

              voidedAt:
                null,

              voidReason:
                null,
            },
            {

              where: {

                id: {
                  [Op.in]:
                    raffleIds,
                },
              },

              transaction,
            }
          );


        releasedNumbers =
          affectedRows;
      }


      // ==================================================
      // 5. ELIMINAR BONUS PRIMERO
      // ==================================================
      //
      // Si estamos eliminando una compra original,
      // primero eliminamos el bonus relacionado.
      //
      // ==================================================

      let bonusDeleted =
        false;


      if (
        subscriptionBonus
      ) {

        await subscriptionBonus.destroy({
          transaction,
        });


        bonusDeleted =
          true;
      }


      // ==================================================
      // 6. ELIMINAR USER SOLICITADO
      // ==================================================

      await user.destroy({
        transaction,
      });


      // ==================================================
      // 7. COMMIT
      // ==================================================

      await transaction.commit();


      transactionCommitted =
        true;


      // ==================================================
      // 8. RESPUESTA
      // ==================================================

      return res.json({

        msg:
          "Deleted",

        deletedUserId:
          userId,

        deletedUserWasBonus:
          user.isSubscriptionBonus ===
          true,

        subscriptionBonusDeleted:
          bonusDeleted,

        deletedBonusUserId:
          subscriptionBonus?.id ??
          null,

        releasedRaffleNumbers:
          releasedNumbers,

        deletedUsers:
          userIdsToDelete.length,

      });

    } catch (
    error
    ) {

      // ==================================================
      // ROLLBACK
      // ==================================================

      if (
        !transactionCommitted &&
        !transaction.finished
      ) {

        await transaction.rollback();
      }


      console.error(
        "Error remove user:",
        error
      );


      return res
        .status(500)
        .json({

          error:
            "Error eliminando usuario",

          details:
            error.message,
        });
    }
  };
// ======================================================
// OBTENER CODE POR DNI
// ======================================================

exports.getCodeByDni =
  async (req, res) => {

    const {
      dni,
    } = req.params;


    try {

      const user =
        await User.findOne({
          where: {
            dni,
          },
        });


      if (!user) {

        return res
          .status(404)
          .json({
            msg:
              "Usuario no encontrado",
          });
      }


      if (!user.status) {

        return res
          .status(403)
          .json({
            msg:
              "Usuario aún no validado",
          });
      }


      return res.json({
        code:
          user.code,
      });

    } catch (err) {

      console.error(
        "Error getCodeByDni:",
        err
      );


      return res
        .status(500)
        .json({
          error:
            err.message,
        });
    }
  };


// ======================================================
// BUSCAR USERS POR EVENT CODE
// ======================================================

exports.findUsersByEventCode =
  async (req, res) => {

    const {
      code,
    } = req.params;


    try {

      const event =
        await Event.findOne({
          where: {
            eventCode:
              code,
          },
        });


      if (!event) {

        return res
          .status(404)
          .json({
            msg:
              "Event not found",
          });
      }


      // ==================================================
      // OBTENER USERS
      // ==================================================

      const users =
        await User.findAll({

          where: {
            eventId:
              event.id,
          },

          include: [
            {
              model:
                Event,

              attributes: [
                "eventCode",
              ],

              as:
                "event",
            },
          ],

          order: [
            [
              "id",
              "DESC",
            ],
          ],
        });


      // ==================================================
      // OBTENER DNIs ÚNICOS
      // ==================================================

      const uniqueDnis =
        [
          ...new Set(
            users
              .map(
                user =>
                  user.dni
              )
              .filter(Boolean)
          ),
        ];


      // ==================================================
      // OBTENER CLIENTES
      // ==================================================

      const clients =
        await Client.findAll({

          where: {
            dni: {
              [Op.in]:
                uniqueDnis,
            },
          },

          attributes: [
            "id",
            "dni",
          ],
        });


      const clientByDni =
        new Map();


      for (
        const client of clients
      ) {

        clientByDni.set(
          client.dni,
          client
        );
      }


      // ==================================================
      // IDS DE CLIENTES
      // ==================================================

      const clientIds =
        clients.map(
          client =>
            client.id
        );


      // ==================================================
      // OBTENER SUSCRIPCIONES + PLAN
      // ==================================================

      const subscriptions =
        clientIds.length > 0

          ? await Subscription.findAll({

            where: {
              clientId: {
                [Op.in]:
                  clientIds,
              },
            },

            include: [
              {
                model:
                  Plan,

                as:
                  "plan",

                required:
                  false,
              },
            ],

            order: [
              [
                "startAt",
                "DESC",
              ],

              [
                "id",
                "DESC",
              ],
            ],
          })

          : [];


      // ==================================================
      // AGRUPAR SUSCRIPCIONES POR CLIENTE
      // ==================================================

      const subscriptionsByClient =
        new Map();


      for (
        const subscription of subscriptions
      ) {

        const clientId =
          subscription.clientId;


        if (
          !subscriptionsByClient.has(
            clientId
          )
        ) {

          subscriptionsByClient.set(
            clientId,
            []
          );
        }


        subscriptionsByClient
          .get(clientId)
          .push(subscription);
      }


      // ==================================================
      // FUNCIÓN AUXILIAR:
      // OBTENER SUSCRIPCIÓN RELEVANTE
      // ==================================================

      const getRelevantSubscription =
        (user) => {

          const client =
            clientByDni.get(
              user.dni
            );


          if (
            !client
          ) {

            return null;
          }


          const clientSubscriptions =
            subscriptionsByClient.get(
              client.id
            ) || [];


          if (
            clientSubscriptions.length ===
            0
          ) {

            return null;
          }


          const userDate =
            new Date(
              user.createdAt
            );


          // ==============================================
          // 1. Primero buscamos la suscripción que estaba
          //    activa al momento de la compra.
          // ==============================================

          const activeAtPurchase =
            clientSubscriptions.find(
              subscription => {

                if (
                  !subscription.startAt ||
                  !subscription.endAt
                ) {

                  return false;
                }


                const startAt =
                  new Date(
                    subscription.startAt
                  );


                const endAt =
                  new Date(
                    subscription.endAt
                  );


                return (
                  userDate >= startAt &&
                  userDate < endAt
                );
              }
            );


          if (
            activeAtPurchase
          ) {

            return activeAtPurchase;
          }


          // ==============================================
          // 2. Si esa compra fue previa a la suscripción,
          //    buscamos una suscripción que tenga
          //    registrado ESTE evento en duplicationLog.
          //
          //    Esto es importante para tu evento 31,
          //    porque hubo compras previas que luego
          //    fueron incluidas en la duplicación.
          // ==============================================

          const subscriptionForCurrentEvent =
            clientSubscriptions.find(
              subscription => {

                const duplicationLog =
                  Array.isArray(
                    subscription.duplicationLog
                  )
                    ? subscription.duplicationLog
                    : [];


                return duplicationLog.some(
                  log =>
                    Number(
                      log?.eventId
                    ) ===
                    Number(
                      event.id
                    )
                );
              }
            );


          if (
            subscriptionForCurrentEvent
          ) {

            return subscriptionForCurrentEvent;
          }


          // ==============================================
          // 3. Finalmente, la suscripción más reciente.
          //
          //    Esto sirve para mostrar el estado actual
          //    del cliente aunque esa compra sea antigua.
          // ==============================================

          return (
            clientSubscriptions[0] ||
            null
          );
        };


      // ==================================================
      // AGRUPAR USERS POR DNI
      // ==================================================

      const groupMap =
        new Map();


      for (
        const user of users
      ) {

        const dni =
          user.dni;


        if (
          !groupMap.has(
            dni
          )
        ) {

          groupMap.set(
            dni,
            []
          );
        }


        groupMap
          .get(dni)
          .push(user);
      }


      // ==================================================
      // ORDENAR GRUPOS
      // ==================================================

      const sortedGroups =
        [
          ...groupMap.values(),
        ].sort(
          (a, b) => {

            const maxIdA =
              Math.max(
                ...a.map(
                  user =>
                    user.id
                )
              );


            const maxIdB =
              Math.max(
                ...b.map(
                  user =>
                    user.id
                )
              );


            return (
              maxIdB -
              maxIdA
            );
          }
        );


      // ==================================================
      // APLANAR
      // ==================================================

      const sortedUsers =
        sortedGroups.flat();


      // ==================================================
      // FORMATEAR RESULTADO
      // ==================================================

      const result =
        sortedUsers.map(
          user => {

            const {
              event:
              userEvent,
              ...rest
            } =
              user.toJSON();


            const subscription =
              getRelevantSubscription(
                user
              );


            // ==========================================
            // SIN SUSCRIPCIÓN
            // ==========================================

            if (
              !subscription
            ) {

              return {

                ...rest,

                eventCode:
                  userEvent
                    ?.eventCode ||
                  null,

                hadActiveSubscriptionAtPurchase:
                  false,

                subscriptionIdAtPurchase:
                  null,

                subscriptionSnapshot:
                  null,
              };
            }


            // ==========================================
            // DATOS DE SUSCRIPCIÓN
            // ==========================================

            const subscriptionJson =
              subscription.toJSON();


            const plan =
              subscriptionJson.plan ||
              null;


            const duplicationLimit =
              Number(
                subscriptionJson
                  .duplicationLimit ??
                0
              );


            const duplicationUsed =
              Number(
                subscriptionJson
                  .duplicationUsed ??
                0
              );


            const duplicationRemaining =
              Math.max(
                0,
                duplicationLimit -
                duplicationUsed
              );


            // ==========================================
            // DUPLICATION LOG
            // ==========================================

            const duplicationLog =
              Array.isArray(
                subscriptionJson
                  .duplicationLog
              )
                ? subscriptionJson
                  .duplicationLog
                : [];


            // ==========================================
            // ¿YA USÓ ESTE EVENTO?
            // ==========================================

            const usedInCurrentEvent =
              duplicationLog.some(
                log =>
                  Number(
                    log?.eventId
                  ) ===
                  Number(
                    event.id
                  )
              );


            // ==========================================
            // ¿PUEDE DUPLICAR?
            //
            // Si el evento ya está registrado:
            // puede seguir trabajando sobre ese evento.
            //
            // Si es otro evento:
            // necesita cupos disponibles.
            // ==========================================

            const canDuplicate =
              usedInCurrentEvent ||
              duplicationRemaining > 0;


            // ==========================================
            // SUSCRIPCIÓN ACTIVA EN FECHA DE COMPRA
            // ==========================================

            const purchaseDate =
              new Date(
                user.createdAt
              );


            const startAt =
              subscriptionJson
                .startAt
                ? new Date(
                  subscriptionJson
                    .startAt
                )
                : null;


            const endAt =
              subscriptionJson
                .endAt
                ? new Date(
                  subscriptionJson
                    .endAt
                )
                : null;


            const hadActiveSubscriptionAtPurchase =
              Boolean(
                startAt &&
                endAt &&
                purchaseDate >=
                startAt &&
                purchaseDate <
                endAt
              );


            return {

              ...rest,

              eventCode:
                userEvent
                  ?.eventCode ||
                null,

              hadActiveSubscriptionAtPurchase,

              subscriptionIdAtPurchase:
                hadActiveSubscriptionAtPurchase
                  ? subscriptionJson.id
                  : null,

              subscriptionCheckedAt:
                new Date()
                  .toISOString(),

              subscriptionSnapshot: {

                id:
                  subscriptionJson.id,

                clientId:
                  subscriptionJson.clientId,

                planId:
                  subscriptionJson.planId,

                status:
                  subscriptionJson.status,

                startAt:
                  subscriptionJson.startAt,

                endAt:
                  subscriptionJson.endAt,

                autoRenew:
                  subscriptionJson.autoRenew,

                paymentValidated:
                  subscriptionJson.paymentValidated,


                // =============================
                // PLAN
                // =============================

                planName:
                  plan?.name ||
                  null,

                planCode:
                  plan?.code ||
                  null,


                // =============================
                // DUPLICACIÓN
                // =============================

                duplicationLimit,

                duplicationUsed,

                duplicationRemaining,

                duplicationLog,

                lastDuplicationAt:
                  subscriptionJson
                    .lastDuplicationAt ||
                  null,

                usedInCurrentEvent,

                canDuplicate,
              },
            };
          }
        );


      return res.json(
        result
      );

    } catch (err) {

      console.error(
        "Error findUsersByEventCode:",
        err
      );


      return res
        .status(500)
        .json({
          error:
            err.message,
        });
    }
  };

// ======================================================
// ENVIAR ENTRADAS QR
// ======================================================
//
// Esta función continúa independiente del sistema
// de correos de números de rifa.
//
// ======================================================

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

        return res
          .status(400)
          .json({
            error:
              "Datos incompletos",
          });
      }


      if (
        !Array.isArray(
          tickets
        ) ||
        !tickets.length
      ) {

        return res
          .status(400)
          .json({
            error:
              "No hay tickets para enviar",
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

        return res
          .status(500)
          .json({
            error:
              "No se pudo enviar el correo",
          });
      }


      return res.json({

        message:
          "Correo enviado correctamente",
      });

    } catch (error) {

      console.error(
        "Error sendQrAccessEmail:",
        error
      );


      return res
        .status(500)
        .json({

          error:
            "Error enviando correo",

          details:
            error.message,
        });
    }
  };


