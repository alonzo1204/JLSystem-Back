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

const { BENEFIT_STATUSES } = require("../utils/subscriptionEligibility");
const {
  SOURCES,
  applySubscriptionBenefit,
  assignTicketsIfNecessary,
  lockClientByDni,
} = require("../services/subscriptionDuplication.service");

const {
  findVerifiedEmail,
  planDeliveries,
} = require("../services/ticketRecipients.service");


/**
 * ¿La compra ya tiene números de sorteo? En LEGACY se guardan agrupados por
 * código, no por compra: basta con que el lote del evento se haya generado.
 */
async function getIssuedNumbers(user, transaction) {
  const event = await Event.findByPk(user.eventId, {
    attributes: ["raffleMode", "ticketsGenerated"],
    transaction,
  });

  if (event?.raffleMode === "LEGACY") {
    return event.ticketsGenerated === true && user.status === true
      ? "LEGACY"
      : null;
  }

  const assigned = await RaffleNumber.count({
    where: { userId: user.id },
    transaction,
  });
  return assigned > 0 ? "POOL" : null;
}

/**
 * Motivo por el que no se puede cambiar el titular, el evento o la cantidad
 * de una compra, o null.
 */
async function getIdentityLock(user, changed, transaction) {
  const hasBonus =
    user.isSubscriptionBonus === true ||
    (await User.count({
      where: { subscriptionBonusOfUserId: user.id },
      transaction,
    })) > 0;

  if (hasBonus) {
    return [
      "PURCHASE_HAS_BONUS",
      "No se puede cambiar el evento, el DNI ni la cantidad de tickets: la compra tiene un bonus de suscripción.",
    ];
  }

  // Sin validar no hay números ni beneficios: corregirla es legítimo
  if (user.status !== true) return null;

  if (await getIssuedNumbers(user, transaction)) {
    return [
      "PURCHASE_HAS_ASSIGNED_NUMBERS",
      "No se puede cambiar el evento, el DNI ni la cantidad de tickets: la compra ya tiene números de sorteo.",
    ];
  }

  if (
    changed.includes("dni") &&
    (user.hadActiveSubscriptionAtPurchase === true ||
      (await Client.count({
        where: { dni: String(user.dni).trim() },
        transaction,
      })) > 0)
  ) {
    return [
      "PURCHASE_IDENTITY_LOCKED",
      "No se puede cambiar el DNI de una compra validada que pertenece a un cliente registrado.",
    ];
  }

  return null;
}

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
      // 0.1 BLOQUEAR AL CLIENTE TITULAR
      // ==================================================
      //
      // Va antes que cualquier otro bloqueo. Serializa esta
      // validación con la activación de su suscripción.
      //
      // ==================================================

      const preview =
        await User.findByPk(
          userId,
          {
            attributes: [
              "id",
              "dni",
            ],

            transaction,
          }
        );


      await lockClientByDni(
        req.body.dni ??
        preview?.dni,
        transaction
      );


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


      if (
        user.dni !== preview?.dni
      ) {

        throw new Error(
          "La compra cambió de titular durante la operación. Vuelve a intentarlo."
        );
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
      // 4.1 PROTEGER TITULAR, EVENTO Y CANTIDAD
      // ==================================================
      //
      // Definen el bonus, los números y el historial. El panel
      // reenvía todos los campos: solo cuenta un cambio real.
      //
      // ==================================================

      const changedIdentity =
        ["eventId", "ticketsBought", "dni"].filter(
          field =>
            updatePayload[field] !== undefined &&
            String(updatePayload[field]).trim() !==
            String(user[field]).trim()
        );


      const identityLock =
        changedIdentity.length > 0
          ? await getIdentityLock(
            user,
            changedIdentity,
            transaction
          )
          : null;


      if (identityLock) {

        const [code, error] =
          identityLock;


        await transaction.rollback();


        return res
          .status(409)
          .json({
            error,
            code,
          });
      }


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


      let benefit =
        null;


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

        raffleAssignment =
          await assignTicketsIfNecessary({
            event,
            targetUser:
              user,
            quantity:
              Number(
                user.ticketsBought ||
                0
              ),
            transaction,
          });
      }


      // ==================================================
      // 8. BONUS POR SUSCRIPCIÓN
      // ==================================================
      //
      // Las reglas viven en subscriptionDuplication.service.
      // La compra original se valida aunque no haya bonus.
      //
      // ==================================================

      if (
        isValidationTransition
      ) {

        benefit =
          await applySubscriptionBenefit({
            purchaseId:
              user.id,
            source:
              SOURCES.PURCHASE_VALIDATION,
            expectedEventId:
              event.id,
            transaction,
          });


        if (
          benefit.evaluated &&
          (benefit.reason || benefit.requiresReview)
        ) {

          console.warn(
            `[BONUS] Compra #${user.id}: ` +
            (benefit.reason || benefit.review.reason)
          );
        }
      }


      const subscriptionBonusAssignment =
        benefit?.assignment ??
        null;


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
          // 11.1 DESTINATARIOS AUTORIZADOS
          // ==============================================
          //
          // El titular verificado recibe todo; el correo escrito
          // en la compra, solo los números de esa compra. Cada
          // dirección recibe su propio mensaje.
          //
          // ==============================================

          const { deliveries, withheld } =
            planDeliveries(
              [
                ...originalTickets.map(
                  number => ({
                    number,
                    email:
                      user.email,
                    isBonus:
                      user.isSubscriptionBonus ===
                      true,
                  })
                ),
                ...subscriptionTickets.map(
                  number => ({
                    number,
                    isBonus:
                      true,
                  })
                ),
              ],
              await findVerifiedEmail(
                user.dni
              )
            );


          raffleEmail.recipients =
            deliveries.map(
              delivery =>
                delivery.email
            );


          // Números sin destinatario verificado: los del bonus
          // quedan además como aviso en revisión
          raffleEmail.withheldTickets =
            withheld.length;


          // ==============================================
          // 11.2 SIN EMAIL
          // ==============================================

          if (
            deliveries.length ===
            0
          ) {

            raffleEmail.error =
              "No hay un correo autorizado para recibir los números.";

          } else {

            const fullName =
              `${user.firstName || ""} ${user.lastName || ""}`
                .trim();


            // ============================================
            // 11.3 UN ENVÍO POR DIRECCIÓN
            // ============================================

            let failed =
              0;


            for (
              const { email, tickets } of deliveries
            ) {

              const sent =
                await sendRaffleTicketsEmail({

                  emails: [
                    email,
                  ],

                  fullName,

                  dni:
                    user.dni,

                  eventName:
                    event.name,

                  tickets,
                });


              if (
                sent !== true
              ) {

                failed +=
                  1;
              }
            }


            raffleEmail.sent =
              failed === 0;


            if (
              failed > 0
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
            Boolean(benefit?.bonusUserId),


          // Motivo cuando se evaluó el beneficio y no se concedió
          reason:
            benefit?.reason ??
            null,


          // true: un administrador debe revisar el caso
          requiresReview:
            benefit?.requiresReview ??
            false,


          // Suscripción otorgante; en una compra anterior a la
          // suscripción difiere de la que tenía al comprar
          subscriptionId:
            benefit?.subscriptionId ??
            user
              .subscriptionIdAtPurchase ??
            null,


          // ORDINARY, HISTORICAL, RETROACTIVE o RECOGNIZED
          eligibility:
            benefit?.eligibility ??
            null,


          sourceUserId:
            benefit?.bonusUserId
              ? user.id
              : null,


          bonusUserId:
            benefit?.bonusUserId ??
            null,


          originalTickets:
            Number(
              user.ticketsBought ||
              0
            ),


          bonusTickets:
            benefit?.bonusTickets ??
            0,


          totalTickets:
            Number(
              user.ticketsBought ||
              0
            ) +
            (
              benefit?.bonusTickets ??
              0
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
// 1. Una compra SIN bonus se elimina y libera sus números.
//
// 2. Una compra CON bonus, o el propio bonus, no se elimina:
//    el historial de la suscripción quedaría citando filas
//    inexistentes y el uso consumido sin explicación (409).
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
      // 3. PROTEGER BONUS DE SUSCRIPCIÓN
      // ==================================================

      const bonusId =
        user.isSubscriptionBonus === true
          ? user.id
          : (
            await User.findOne({

              where: {
                subscriptionBonusOfUserId:
                  user.id,
              },

              attributes: [
                "id",
              ],

              transaction,
            })
          )?.id;


      if (bonusId) {

        await transaction.rollback();


        return res
          .status(409)
          .json({
            error:
              "No se puede eliminar: hay un bonus de suscripción concedido. Eliminarlo dejaría inconsistente el historial de la suscripción.",

            code:
              user.isSubscriptionBonus === true
                ? "SUBSCRIPTION_BONUS_PROTECTED"
                : "PURCHASE_HAS_BONUS",

            bonusUserId:
              bonusId,
          });
      }


      // Los números LEGACY no vuelven a ningún pool
      if (
        await getIssuedNumbers(user, transaction) ===
        "LEGACY"
      ) {

        await transaction.rollback();


        return res
          .status(409)
          .json({
            error:
              "No se puede eliminar: el sorteo ya generó los números de este evento.",

            code:
              "PURCHASE_HAS_ASSIGNED_NUMBERS",
          });
      }


      // ==================================================
      // 4. LIBERAR NÚMEROS DE RIFA
      // ==================================================
      //
      // Cualquier número asignado a la compra vuelve
      // al pool como AVAILABLE.
      //
      // ==================================================

      const assignedNumbers =
        await RaffleNumber.findAll({

          where: {

            userId:
              user.id,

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
      // 5. ELIMINAR USER SOLICITADO
      // ==================================================

      await user.destroy({
        transaction,
      });


      // ==================================================
      // 6. COMMIT
      // ==================================================

      await transaction.commit();


      transactionCommitted =
        true;


      // ==================================================
      // 7. RESPUESTA
      // ==================================================

      return res.json({

        msg:
          "Deleted",

        deletedUserId:
          userId,

        deletedUserWasBonus:
          false,

        subscriptionBonusDeleted:
          false,

        deletedBonusUserId:
          null,

        releasedRaffleNumbers:
          releasedNumbers,

        deletedUsers:
          1,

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


