// controllers/subscription.controller.js
const { Op } = require("sequelize");

const Plan = require("../models/plan");
const Client = require("../models/client");
const Subscription = require("../models/subscription");

const { addInterval } = require("../utils/subscriptionDate");
const { getDuplicationLimitByPlan } = require("../utils/subscriptionEligibility");
const { cancelOverlappingActives } = require("../utils/subscriptions");
const {
  activationState,
  onSubscriptionSaved,
} = require("../services/subscriptionBenefitQueue.service");
const { ACTIONS, recordAudit } = require("../services/benefitAudit.service");
const {
  countRegisteredUsages,
} = require("../services/subscriptionDuplication.service");

const {
  activateFromValidation,
  normalizeByTime,
  cancelNow,
} = require("../utils/subscriptionStates");

const {
  autoEnrollSubscribersForEvent, // disponible si lo usas en otros flujos
  autoEnrollSubscriberIntoEligibleEvents, // 👉 se usa aquí (clientId)
} = require("../services/autoEnroll.service");
const {
  sendSubscriptionEmail,
  sendCancellationEmail,
} = require("../utils/emailHelper");

const SUBSCRIPTION_RENEWAL_WINDOW_DAYS = 10;
const MS_PER_DAY = 24 * 60 * 60 * 1000;

// ======================================================
// AUTORIZACIÓN Y PROPIEDAD
// req.user lo define middleware/auth a partir del JWT.
// ======================================================

// Únicos campos que un cliente puede cambiar con PUT
const CLIENT_UPDATABLE_FIELDS = [
  "receiptImageUrl",
  "paymentImageUrl",
  "imgUrl",
];

function isAdmin(req) {
  return req.user?.role === "admin";
}

function isOwner(req, clientId) {
  const userId = Number(req.user?.id);

  return (
    req.user?.role === "client" &&
    Number.isInteger(userId) &&
    userId > 0 &&
    userId === Number(clientId)
  );
}

function canAccessClient(req, clientId) {
  return isAdmin(req) || isOwner(req, clientId);
}

function forbidden(res) {
  return res.status(403).json({
    message: "No autorizado para esta operación",
    code: "FORBIDDEN",
  });
}

// Actualización por el propio cliente: solo el comprobante
// de una solicitud todavía pendiente.
async function updateOwnReceipt(req, res, subscriptionId) {
  const sub = await Subscription.findByPk(subscriptionId);

  // Mismo 404 para inexistente y ajena: no revela su existencia
  if (!sub || !isOwner(req, sub.clientId)) {
    return res.status(404).json({
      message: "Suscripción no encontrada",
    });
  }

  const body = req.body || {};
  const fields = Object.keys(body);

  const rejected = fields.filter(
    (field) => !CLIENT_UPDATABLE_FIELDS.includes(field)
  );

  if (rejected.length > 0) {
    return res.status(403).json({
      message: "Solo un administrador puede modificar esos campos",
      code: "FIELDS_NOT_ALLOWED",
      fields: rejected,
    });
  }

  if (fields.length === 0) {
    return res.status(400).json({
      message: "No hay campos para actualizar",
    });
  }

  if (
    sub.status !== "pending_validation" ||
    sub.paymentValidated === true
  ) {
    return res.status(409).json({
      message:
        "Solo se puede cambiar el comprobante de una suscripción pendiente",
      code: "SUBSCRIPTION_NOT_PENDING",
    });
  }

  const receipt =
    body.receiptImageUrl ?? body.paymentImageUrl ?? body.imgUrl ?? null;

  if (receipt !== null && typeof receipt !== "string") {
    return res.status(400).json({
      message: "Comprobante inválido",
    });
  }

  sub.receiptImageUrl = receipt || null;

  await sub.save({ fields: ["receiptImageUrl"] });

  const limit = Number(sub.duplicationLimit || 0);
  const used = Number(sub.duplicationUsed || 0);

  return res.json({
    message: "Suscripción actualizada",
    subscription: sub,
    duplication: {
      limit,
      used,
      remaining: Math.max(0, limit - used),
    },
  });
}

/**
 * Crear suscripción:
 * queda pendiente de validación.
 */
exports.create = async (req, res) => {

  const transaction =
    await Subscription.sequelize.transaction();


  try {

    const {
      clientId,
      planId,
      planCode,
    } = req.body;


    // ==================================================
    // 1. VALIDAR CLIENT ID
    // ==================================================

    const parsedClientId =
      Number(
        clientId
      );


    if (
      !Number.isInteger(
        parsedClientId
      ) ||
      parsedClientId <= 0
    ) {

      await transaction.rollback();


      return res
        .status(400)
        .json({
          message:
            "clientId es obligatorio y debe ser válido",

          code:
            "INVALID_CLIENT_ID",
        });
    }


    // Un cliente solo puede solicitar para sí mismo
    if (!canAccessClient(req, parsedClientId)) {
      await transaction.rollback();
      return forbidden(res);
    }


    // ==================================================
    // 2. VALIDAR PLAN
    // ==================================================

    if (
      !planId &&
      !planCode
    ) {

      await transaction.rollback();


      return res
        .status(400)
        .json({
          message:
            "Debe enviar planId o planCode",

          code:
            "PLAN_REQUIRED",
        });
    }


    // ==================================================
    // 3. COMPROBANTE
    // ==================================================

    const receiptUrl =
      req.body?.receiptImageUrl ??
      req.body?.paymentImageUrl ??
      req.body?.imgUrl ??
      null;


    // ==================================================
    // 4. BLOQUEAR CLIENTE
    // ==================================================
    //
    // Evita que dos requests simultáneos
    // creen dos suscripciones para el mismo cliente.
    //
    // ==================================================

    const client =
      await Client.findByPk(
        parsedClientId,
        {
          transaction,

          lock:
            transaction.LOCK.UPDATE,
        }
      );


    if (
      !client
    ) {

      await transaction.rollback();


      return res
        .status(404)
        .json({
          message:
            "Cliente no encontrado",

          code:
            "CLIENT_NOT_FOUND",
        });
    }


    // ==================================================
    // 5. VALIDAR CUENTA
    // ==================================================

    const isVerified =
      client.isVerified === true ||
      client.verified === true ||
      client.emailVerified === true ||
      client.accountVerified === true ||
      Boolean(
        client.verifiedAt
      );


    if (
      !isVerified
    ) {

      await transaction.rollback();


      return res
        .status(403)
        .json({
          message:
            "La cuenta del cliente no está verificada. Por favor verifique su cuenta para continuar.",

          code:
            "CLIENT_NOT_VERIFIED",
        });
    }


    // ==================================================
    // 6. RESOLVER PLAN
    // ==================================================

    const plan =
      planId

        ? await Plan.findOne({

          where: {
            id:
              planId,

            isActive:
              true,
          },

          transaction,
        })

        : await Plan.findOne({

          where: {
            code:
              planCode,

            isActive:
              true,
          },

          transaction,
        });


    if (
      !plan
    ) {

      await transaction.rollback();


      return res
        .status(404)
        .json({
          message:
            "Plan no encontrado o inactivo",

          code:
            "PLAN_NOT_FOUND",
        });
    }


    // ==================================================
    // 7. CALCULAR DUPLICATION LIMIT
    // ==================================================

    const duplicationLimit =
      getDuplicationLimitByPlan(
        plan
      );


    if (
      duplicationLimit <= 0
    ) {

      await transaction.rollback();


      return res
        .status(400)
        .json({
          message:
            `El intervalo del plan '${plan.interval}' no tiene una configuración válida de duplicación.`,

          code:
            "INVALID_DUPLICATION_LIMIT",

          plan: {
            id:
              plan.id,

            code:
              plan.code,

            interval:
              plan.interval,

            intervalCount:
              plan.intervalCount,
          },
        });
    }


    // ==================================================
    // 8. FECHA ACTUAL
    // ==================================================

    const now =
      new Date();


    // ==================================================
    // 9. NORMALIZAR SUSCRIPCIONES VENCIDAS
    // ==================================================

    await Subscription.update(
      {
        status:
          "canceled_expired",

        canceledAt:
          now,

        autoRenew:
          false,
      },
      {
        where: {

          clientId:
            parsedClientId,

          status: {
            [Op.in]: [
              "active",
              "past_due",
              "canceled_grace",
            ],
          },

          endAt: {
            [Op.lte]:
              now,
          },
        },

        transaction,
      }
    );


    // ==================================================
    // 10. NO PERMITIR OTRA PENDIENTE
    // ==================================================

    const pendingSubscription =
      await Subscription.findOne({

        where: {

          clientId:
            parsedClientId,

          status:
            "pending_validation",

          endAt: {
            [Op.gt]:
              now,
          },
        },

        transaction,

        lock:
          transaction.LOCK.UPDATE,

        order: [
          [
            "createdAt",
            "DESC",
          ],
          [
            "id",
            "DESC",
          ],
        ],
      });


    if (
      pendingSubscription
    ) {

      await transaction.rollback();


      return res
        .status(409)
        .json({
          message:
            "Ya tienes una solicitud de suscripción pendiente de validación.",

          code:
            "SUBSCRIPTION_ALREADY_PENDING",

          subscriptionId:
            pendingSubscription.id,
        });
    }


    // ==================================================
    // 11. BUSCAR RENOVACIÓN FUTURA
    // ==================================================

    const futureSubscription =
      await Subscription.findOne({

        where: {

          clientId:
            parsedClientId,

          status:
            "active",

          startAt: {
            [Op.gt]:
              now,
          },

          endAt: {
            [Op.gt]:
              now,
          },
        },

        transaction,

        lock:
          transaction.LOCK.UPDATE,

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


    if (
      futureSubscription
    ) {

      await transaction.rollback();


      return res
        .status(409)
        .json({
          message:
            "Ya tienes una renovación programada para iniciar cuando termine tu suscripción actual.",

          code:
            "FUTURE_SUBSCRIPTION_ALREADY_EXISTS",

          subscriptionId:
            futureSubscription.id,

          startAt:
            futureSubscription.startAt,

          endAt:
            futureSubscription.endAt,
        });
    }


    // ==================================================
    // 12. BUSCAR SUSCRIPCIÓN VIGENTE
    // ==================================================

    const currentSubscription =
      await Subscription.findOne({

        where: {

          clientId:
            parsedClientId,

          status: {
            [Op.in]: [
              "active",
              "canceled_grace",
            ],
          },

          startAt: {
            [Op.lte]:
              now,
          },

          endAt: {
            [Op.gt]:
              now,
          },
        },

        transaction,

        lock:
          transaction.LOCK.UPDATE,

        order: [
          [
            "endAt",
            "DESC",
          ],
          [
            "createdAt",
            "DESC",
          ],
        ],
      });


    // ==================================================
    // 13. CALCULAR FECHA DE INICIO
    // ==================================================

    let resolvedStartAt =
      now;


    if (
      currentSubscription
    ) {

      const currentEndAt =
        new Date(
          currentSubscription.endAt
        );


      if (
        Number.isNaN(
          currentEndAt.getTime()
        )
      ) {

        await transaction.rollback();


        return res
          .status(400)
          .json({
            message:
              "La suscripción actual tiene una fecha de vencimiento inválida.",

            code:
              "INVALID_CURRENT_SUBSCRIPTION_DATE",
          });
      }


      // ================================================
      // CANCELADA EN GRACIA
      // ================================================

      if (
        currentSubscription.status ===
        "canceled_grace"
      ) {

        resolvedStartAt =
          now;
      }


      // ================================================
      // ACTIVA
      // ================================================

      else if (
        currentSubscription.status ===
        "active"
      ) {

        const remainingMs =
          currentEndAt.getTime() -
          now.getTime();


        const remainingDays =
          remainingMs /
          MS_PER_DAY;


        // ==============================================
        // MÁS DE 10 DÍAS
        // ==============================================

        if (
          remainingDays >
          SUBSCRIPTION_RENEWAL_WINDOW_DAYS
        ) {

          const renewalAllowedFrom =
            new Date(
              currentEndAt.getTime() -
              SUBSCRIPTION_RENEWAL_WINDOW_DAYS *
              MS_PER_DAY
            );


          await transaction.rollback();


          return res
            .status(409)
            .json({
              message:
                `Ya tienes una suscripción activa. Podrás generar una renovación cuando falten ${SUBSCRIPTION_RENEWAL_WINDOW_DAYS} días o menos para su vencimiento.`,

              code:
                "ACTIVE_SUBSCRIPTION_RENEWAL_NOT_ALLOWED_YET",

              remainingDays:
                Math.ceil(
                  remainingDays
                ),

              renewalAllowedFrom,

              currentSubscription: {

                id:
                  currentSubscription.id,

                status:
                  currentSubscription.status,

                startAt:
                  currentSubscription.startAt,

                endAt:
                  currentSubscription.endAt,

                planId:
                  currentSubscription.planId,
              },
            });
        }


        // ==============================================
        // RENOVACIÓN:
        // EMPIEZA CUANDO TERMINA LA ACTUAL
        // ==============================================

        resolvedStartAt =
          currentEndAt;
      }
    }


    // ==================================================
    // 14. CALCULAR END AT
    // ==================================================

    const endAt =
      addInterval(
        resolvedStartAt,
        plan.interval,
        plan.intervalCount
      );


    if (
      !(endAt instanceof Date) ||
      Number.isNaN(
        endAt.getTime()
      )
    ) {

      await transaction.rollback();


      return res
        .status(500)
        .json({
          message:
            "No se pudo calcular la fecha final de la suscripción",

          code:
            "INVALID_SUBSCRIPTION_END_DATE",
        });
    }


    if (
      endAt <=
      resolvedStartAt
    ) {

      await transaction.rollback();


      return res
        .status(400)
        .json({
          message:
            "La fecha final debe ser posterior a la fecha inicial",
        });
    }


    // ==================================================
    // 15. CREAR SUSCRIPCIÓN
    // ==================================================
    //
    // AQUÍ ESTABA EL ERROR:
    //
    // Antes no estabas guardando explícitamente:
    //
    // duplicationLimit
    // duplicationUsed
    // duplicationLog
    // lastDuplicationAt
    //
    // ==================================================

    const sub =
      await Subscription.create(
        {

          clientId:
            client.id,

          planId:
            plan.id,


          // ==============================================
          // PERIODO
          // ==============================================

          startAt:
            resolvedStartAt,

          endAt,


          // ==============================================
          // ESTADO
          // ==============================================

          status:
            "pending_validation",

          paymentValidated:
            false,

          autoRenew:
            false,

          canceledAt:
            null,


          // ==============================================
          // COMPROBANTE
          // ==============================================

          receiptImageUrl:
            receiptUrl,


          // ==============================================
          // DUPLICACIÓN
          // ==============================================

          duplicationLimit,

          duplicationUsed:
            0,

          duplicationLog:
            [],

          lastDuplicationAt:
            null,
        },
        {
          transaction,
        }
      );


    // ==================================================
    // 16. COMMIT
    // ==================================================

    await transaction.commit();


    // ==================================================
    // 17. ENVIAR CORREO
    // ==================================================

    try {

      await sendSubscriptionEmail(
        client,
        plan,
        sub
      );

    } catch (
    mailErr
    ) {

      console.error(
        "La suscripción se creó, pero falló el correo:",
        mailErr
      );
    }


    // ==================================================
    // 18. MENSAJE
    // ==================================================

    let message =
      "Suscripción creada (pendiente de validación)";


    if (
      currentSubscription?.status ===
      "active"
    ) {

      message =
        "Renovación creada correctamente. Iniciará cuando termine la suscripción actual.";
    }


    if (
      currentSubscription?.status ===
      "canceled_grace"
    ) {

      message =
        "Nueva solicitud creada correctamente después de la cancelación.";
    }


    // ==================================================
    // 19. RESPUESTA
    // ==================================================

    return res
      .status(201)
      .json({

        message,

        subscription:
          sub,


        // ==============================================
        // INFO DEL PLAN
        // ==============================================

        plan: {

          id:
            plan.id,

          code:
            plan.code,

          name:
            plan.name,

          interval:
            plan.interval,

          intervalCount:
            plan.intervalCount,
        },


        // ==============================================
        // INFO DE DUPLICACIÓN
        // ==============================================

        duplication: {

          limit:
            duplicationLimit,

          used:
            0,

          remaining:
            duplicationLimit,
        },


        renewal:
          currentSubscription?.status ===
          "active",


        previousSubscription:
          currentSubscription

            ? {

              id:
                currentSubscription.id,

              status:
                currentSubscription.status,

              startAt:
                currentSubscription.startAt,

              endAt:
                currentSubscription.endAt,
            }

            : null,
      });


  } catch (
  err
  ) {

    if (
      !transaction.finished
    ) {

      await transaction.rollback();
    }


    console.error(
      "create subscription error:",
      err
    );


    return res
      .status(500)
      .json({

        message:
          "Error al crear suscripción",

        error:
          process.env.NODE_ENV ===
            "development"

            ? err.message

            : undefined,
      });
  }
};

/**
 * Listar suscripciones de un cliente (histórico)
 */
/**
 * Listar suscripciones de un cliente (histórico)
 */
exports.listByClient = async (req, res) => {
  try {
    const clientId = Number(req.params.id);

    if (!Number.isInteger(clientId) || clientId <= 0) {
      return res.status(400).json({
        message: "ID de cliente inválido",
      });
    }

    if (!canAccessClient(req, clientId)) {
      return forbidden(res);
    }

    const now = new Date();

    /*
     * Corrige únicamente las suscripciones del cliente
     * que ya vencieron, pero todavía no tienen estado expirado.
     */
    await Subscription.update(
      {
        status:
          "canceled_expired",

        canceledAt:
          now,

        autoRenew:
          false,
      },
      {
        where: {
          clientId,

          status: {
            [Op.in]: [
              "active",
              "past_due",
              "canceled_grace",
            ],
          },

          endAt: {
            [Op.lte]:
              now,
          },
        },
      }
    );

    const subs = await Subscription.findAll({
      where: {
        clientId,
      },
      include: [
        {
          model: Plan,
          as: "plan",
          required: false,
        },
      ],
      order: [
        ["startAt", "DESC"],
        ["createdAt", "DESC"],
      ],
    });

    return res.json(subs);
  } catch (err) {
    console.error("listByClient error:", err);

    return res.status(500).json({
      message: "Error al listar suscripciones",
    });
  }
};
/**
 * Obtener la suscripción vigente de un cliente (activa o en gracia)
 */
/**
 * Obtener la suscripción vigente de un cliente
 * Puede ser activa o cancelada con periodo de gracia todavía vigente.
 */
exports.getActiveByClient = async (
  req,
  res
) => {
  try {
    const clientId =
      Number(req.params.id);

    if (
      !Number.isInteger(clientId) ||
      clientId <= 0
    ) {
      return res.status(400).json({
        message:
          "ID de cliente inválido",
      });
    }

    if (!canAccessClient(req, clientId)) {
      return forbidden(res);
    }

    const now = new Date();

    /*
     * Normalizar vencidas.
     */
    await Subscription.update(
      {
        status:
          "canceled_expired",

        canceledAt:
          now,

        autoRenew:
          false,
      },
      {
        where: {
          clientId,

          status: {
            [Op.in]: [
              "active",
              "past_due",
              "canceled_grace",
            ],
          },

          endAt: {
            [Op.lte]: now,
          },
        },
      }
    );

    /*
     * IMPORTANTE:
     *
     * No basta status = active.
     *
     * Tiene que estar dentro de su
     * ventana temporal.
     */
    const sub =
      await Subscription.findOne({
        where: {
          clientId,

          status: {
            [Op.in]: [
              "active",
              "canceled_grace",
            ],
          },

          startAt: {
            [Op.lte]: now,
          },

          endAt: {
            [Op.gt]: now,
          },
        },

        include: [
          {
            model: Plan,
            as: "plan",
            required: true,
          },
        ],

        order: [
          ["endAt", "DESC"],
          ["createdAt", "DESC"],
        ],
      });

    if (!sub) {
      return res.status(404).json({
        message:
          "Sin suscripción vigente",

        code:
          "NO_ACTIVE_SUBSCRIPTION",
      });
    }

    const endAt =
      new Date(sub.endAt);

    const remainingMs =
      endAt.getTime() -
      now.getTime();

    const remainingDays =
      Math.max(
        0,
        Math.ceil(
          remainingMs /
          MS_PER_DAY
        )
      );

    const canRenew =
      sub.status ===
      "canceled_grace" ||
      remainingDays <=
      SUBSCRIPTION_RENEWAL_WINDOW_DAYS;

    return res.status(200).json({
      ...sub.toJSON(),

      subscriptionMeta: {
        remainingDays,

        canRenew,

        renewalWindowDays:
          SUBSCRIPTION_RENEWAL_WINDOW_DAYS,

        voluntarilyCanceled:
          sub.status ===
          "canceled_grace",
      },
    });

  } catch (err) {
    console.error(
      "getActiveByClient error:",
      err
    );

    return res.status(500).json({
      message:
        "Error al obtener suscripción",

      error:
        process.env.NODE_ENV ===
          "development"
          ? err.message
          : undefined,
    });
  }
};

/**
 * Cancelar (decide gracia vs expirada según endAt)
 */
/**
 * Cancelar suscripción.
 *
 * Si aún no llegó a endAt:
 *   canceled_grace
 *
 * Si endAt ya pasó:
 *   canceled_expired
 */
exports.cancel = async (req, res) => {
  try {
    const subscriptionId = Number(req.params.id);

    if (!Number.isInteger(subscriptionId) || subscriptionId <= 0) {
      return res.status(400).json({
        message: "ID de suscripción inválido",
      });
    }

    const sub = await Subscription.findByPk(subscriptionId, {
      include: [
        {
          model: Client,
          as: "client",
          required: false,
        },
        {
          model: Plan,
          as: "plan",
          required: false,
        },
      ],
    });

    if (!sub || !canAccessClient(req, sub.clientId)) {
      return res.status(404).json({
        message: "Suscripción no encontrada",
      });
    }

    const now = new Date();
    const endAt = new Date(sub.endAt);

    if (Number.isNaN(endAt.getTime())) {
      return res.status(400).json({
        message: "La suscripción tiene una fecha endAt inválida",
      });
    }

    /*
     * Evita volver a cancelar una suscripción que ya está expirada.
     * También evita enviar correos duplicados.
     */
    if (sub.status === "canceled_expired") {
      return res.json({
        message: "La suscripción ya se encuentra expirada",
        subscription: sub,
      });
    }

    const rawReason = String(req.body?.reason ?? "").trim();
    const reason = rawReason.slice(0, 500);

    if (reason) {
      const previousNotes = sub.notes
        ? `\n${sub.notes}`
        : "";

      sub.notes = `[Cancelación] ${reason}${previousNotes}`;
    }

    /*
     * Si todavía quedan días contratados, entra en gracia.
     * Si la fecha final ya llegó, queda completamente expirada.
     */
    if (endAt > now) {
      sub.status = "canceled_grace";
    } else {
      sub.status = "canceled_expired";
    }

    sub.canceledAt = now;
    sub.autoRenew = false;

    /*
     * No cambiamos paymentValidated.
     * Un pago validado históricamente continúa siendo un pago validado.
     */
    await sub.save();

    await sub.reload({
      include: [
        {
          model: Client,
          as: "client",
        },
        {
          model: Plan,
          as: "plan",
        },
      ],
    });

    if (sub.client?.email) {
      try {
        await sendCancellationEmail(
          sub.client,
          sub.plan,
          sub
        );
      } catch (mailErr) {
        console.error(
          "Suscripción cancelada, pero falló el correo:",
          mailErr
        );
      }
    }

    return res.json({
      message:
        sub.status === "canceled_grace"
          ? "Suscripción cancelada con periodo de gracia"
          : "Suscripción cancelada y expirada",
      subscription: sub,
    });
  } catch (err) {
    console.error("cancel error:", err);

    return res.status(500).json({
      message: "Error al cancelar la suscripción",
    });
  }
};
/**
 * Renovar: genera siguiente ventana y vuelve a pending_validation
 */
exports.renew = async (req, res) => {

  const transaction =
    await Subscription.sequelize.transaction();


  try {

    const subscriptionId =
      Number(
        req.params.id
      );


    // ==================================================
    // 1. VALIDAR ID
    // ==================================================

    if (
      !Number.isInteger(
        subscriptionId
      ) ||
      subscriptionId <= 0
    ) {

      await transaction.rollback();


      return res
        .status(400)
        .json({
          message:
            "ID de suscripción inválido",
        });
    }


    // ==================================================
    // 2. OBTENER SUSCRIPCIÓN ORIGINAL
    // ==================================================

    const originalSubscription =
      await Subscription.findByPk(
        subscriptionId,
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

            {
              model:
                Client,

              as:
                "client",

              required:
                true,
            },
          ],

          transaction,
        }
      );


    if (
      !originalSubscription ||
      !canAccessClient(req, originalSubscription.clientId)
    ) {

      await transaction.rollback();


      return res
        .status(404)
        .json({
          message:
            "Suscripción no encontrada",
        });
    }


    // ==================================================
    // 3. BLOQUEAR CLIENTE
    // ==================================================

    await Client.findByPk(
      originalSubscription.clientId,
      {
        transaction,

        lock:
          transaction.LOCK.UPDATE,
      }
    );


    const now =
      new Date();


    const currentEndAt =
      new Date(
        originalSubscription.endAt
      );


    if (
      Number.isNaN(
        currentEndAt.getTime()
      )
    ) {

      await transaction.rollback();


      return res
        .status(400)
        .json({
          message:
            "La suscripción tiene una fecha endAt inválida",
        });
    }


    // ==================================================
    // 4. VALIDAR PLAN
    // ==================================================

    if (
      !originalSubscription.plan ||
      !originalSubscription.plan.isActive
    ) {

      await transaction.rollback();


      return res
        .status(400)
        .json({
          message:
            "No se puede renovar porque el plan está inactivo",
        });
    }


    // ==================================================
    // 5. CALCULAR NUEVO DUPLICATION LIMIT
    // ==================================================

    const duplicationLimit =
      getDuplicationLimitByPlan(
        originalSubscription.plan
      );


    if (
      duplicationLimit <= 0
    ) {

      await transaction.rollback();


      return res
        .status(400)
        .json({
          message:
            "El plan no tiene una configuración válida de duplicación.",

          code:
            "INVALID_DUPLICATION_LIMIT",

          plan: {
            id:
              originalSubscription.plan.id,

            code:
              originalSubscription.plan.code,

            interval:
              originalSubscription.plan.interval,
          },
        });
    }


    // ==================================================
    // 6. NO PERMITIR OTRA PENDIENTE
    // ==================================================

    const existingPending =
      await Subscription.findOne({

        where: {

          clientId:
            originalSubscription.clientId,

          id: {
            [Op.ne]:
              originalSubscription.id,
          },

          status:
            "pending_validation",

          endAt: {
            [Op.gt]:
              now,
          },
        },

        transaction,

        lock:
          transaction.LOCK.UPDATE,
      });


    if (
      existingPending
    ) {

      await transaction.rollback();


      return res
        .status(409)
        .json({
          message:
            "Ya existe una renovación o suscripción pendiente de validación.",

          code:
            "SUBSCRIPTION_ALREADY_PENDING",

          subscriptionId:
            existingPending.id,
        });
    }


    // ==================================================
    // 7. NO PERMITIR RENOVACIÓN FUTURA DUPLICADA
    // ==================================================

    const existingFuture =
      await Subscription.findOne({

        where: {

          clientId:
            originalSubscription.clientId,

          id: {
            [Op.ne]:
              originalSubscription.id,
          },

          status:
            "active",

          startAt: {
            [Op.gt]:
              now,
          },

          endAt: {
            [Op.gt]:
              now,
          },
        },

        transaction,

        lock:
          transaction.LOCK.UPDATE,
      });


    if (
      existingFuture
    ) {

      await transaction.rollback();


      return res
        .status(409)
        .json({
          message:
            "Ya existe una renovación programada.",

          code:
            "FUTURE_SUBSCRIPTION_ALREADY_EXISTS",

          subscriptionId:
            existingFuture.id,
        });
    }


    // ==================================================
    // 8. REGLA DE RENOVACIÓN 10 DÍAS
    // ==================================================

    if (
      originalSubscription.status ===
      "active"
    ) {

      const remainingMs =
        currentEndAt.getTime() -
        now.getTime();


      const remainingDays =
        remainingMs /
        MS_PER_DAY;


      if (
        remainingDays >
        SUBSCRIPTION_RENEWAL_WINDOW_DAYS
      ) {

        const renewalAllowedFrom =
          new Date(
            currentEndAt.getTime() -
            SUBSCRIPTION_RENEWAL_WINDOW_DAYS *
            MS_PER_DAY
          );


        await transaction.rollback();


        return res
          .status(409)
          .json({
            message:
              `Todavía no puedes renovar. Podrás hacerlo cuando falten ${SUBSCRIPTION_RENEWAL_WINDOW_DAYS} días o menos.`,

            code:
              "RENEWAL_NOT_ALLOWED_YET",

            remainingDays:
              Math.ceil(
                remainingDays
              ),

            renewalAllowedFrom,
          });
      }
    }


    // ==================================================
    // 9. FECHA INICIO DE NUEVA SUSCRIPCIÓN
    // ==================================================

    let baseStart;


    if (
      originalSubscription.status ===
      "canceled_grace"
    ) {

      baseStart =
        now;

    } else if (
      currentEndAt > now
    ) {

      baseStart =
        currentEndAt;

    } else {

      baseStart =
        now;
    }


    // ==================================================
    // 10. FECHA FIN
    // ==================================================

    const newEnd =
      addInterval(
        baseStart,
        originalSubscription.plan.interval,
        originalSubscription.plan.intervalCount
      );


    if (
      !(newEnd instanceof Date) ||
      Number.isNaN(
        newEnd.getTime()
      )
    ) {

      await transaction.rollback();


      return res
        .status(500)
        .json({
          message:
            "No se pudo calcular la fecha final de la renovación",
        });
    }


    if (
      newEnd <=
      baseStart
    ) {

      await transaction.rollback();


      return res
        .status(400)
        .json({
          message:
            "La fecha final debe ser posterior a la fecha inicial",
        });
    }


    // ==================================================
    // 11. COMPROBANTE
    // ==================================================

    const newReceiptUrl =
      req.body?.receiptImageUrl ??
      req.body?.paymentImageUrl ??
      req.body?.imgUrl ??
      null;


    // ==================================================
    // 12. CREAR NUEVA SUSCRIPCIÓN
    // ==================================================

    const renewedSubscription =
      await Subscription.create(
        {

          clientId:
            originalSubscription.clientId,

          planId:
            originalSubscription.planId,


          startAt:
            baseStart,

          endAt:
            newEnd,


          status:
            "pending_validation",

          paymentValidated:
            false,

          autoRenew:
            false,

          canceledAt:
            null,

          receiptImageUrl:
            newReceiptUrl,


          // ==============================================
          // NUEVO CICLO DE DUPLICACIÓN
          // ==============================================

          duplicationLimit,

          duplicationUsed:
            0,

          duplicationLog:
            [],

          lastDuplicationAt:
            null,
        },
        {
          transaction,
        }
      );


    // ==================================================
    // 13. COMMIT
    // ==================================================

    await transaction.commit();


    // ==================================================
    // 14. RESPUESTA
    // ==================================================

    return res
      .status(201)
      .json({

        message:
          originalSubscription.status ===
            "canceled_grace"

            ? "Nueva suscripción creada después de la cancelación. Pendiente de validación."

            : "Renovación creada correctamente. Pendiente de validación.",


        subscription:
          renewedSubscription,


        duplication: {

          limit:
            duplicationLimit,

          used:
            0,

          remaining:
            duplicationLimit,
        },


        previousSubscription: {

          id:
            originalSubscription.id,

          status:
            originalSubscription.status,

          startAt:
            originalSubscription.startAt,

          endAt:
            originalSubscription.endAt,

          duplicationLimit:
            originalSubscription.duplicationLimit,

          duplicationUsed:
            originalSubscription.duplicationUsed,
        },
      });


  } catch (
  err
  ) {

    if (
      !transaction.finished
    ) {

      await transaction.rollback();
    }


    console.error(
      "renew error:",
      err
    );


    return res
      .status(500)
      .json({

        message:
          "Error al renovar suscripción",

        error:
          process.env.NODE_ENV ===
            "development"

            ? err.message

            : undefined,
      });
  }
};
/**
 * Listado general con filtros (admin)
 */
/**
 * Listado general con filtros para administración.
 *
 * Mantiene la respuesta original:
 * {
 *   count,
 *   rows
 * }
 */
exports.listAll = async (req, res) => {
  try {
    const {
      status,
      q,
      paymentValidated,
    } = req.query;

    const now = new Date();

    /*
     * Antes de listar, actualizamos cualquier suscripción
     * que ya venció pero todavía conserva un estado vigente.
     */
    await Subscription.update(
      {
        status: "canceled_expired",
        canceledAt: now,
        autoRenew: false,
      },
      {
        where: {
          status: {
            [Op.in]: [
              "active",
              "past_due",
              "canceled_grace",
              "pending_validation",
            ],
          },
          endAt: {
            [Op.lte]: now,
          },
        },
      }
    );

    /*
     * Limitamos la paginación a valores seguros.
     */
    const parsedLimit = Number.parseInt(req.query.limit, 10);
    const parsedOffset = Number.parseInt(req.query.offset, 10);

    const safeLimit =
      Number.isInteger(parsedLimit) && parsedLimit > 0
        ? Math.min(parsedLimit, 200)
        : 50;

    const safeOffset =
      Number.isInteger(parsedOffset) && parsedOffset >= 0
        ? parsedOffset
        : 0;

    /*
     * Solo permitimos ASC o DESC.
     */
    const requestedOrder =
      String(
        req.query.order || "DESC"
      ).toUpperCase();

    const safeOrder =
      requestedOrder === "ASC"
        ? "ASC"
        : "DESC";

    const where = {};

    const allowedStatuses = [
      "pending_validation",
      "active",
      "past_due",
      "canceled_grace",
      "canceled_expired",
    ];

    if (allowedStatuses.includes(status)) {
      where.status = status;
    } else if (status === "expired") {
      /*
       * Conservamos compatibilidad con el filtro "expired",
       * pero ahora apunta al estado normalizado.
       */
      where.status = "canceled_expired";
    }

    if (paymentValidated === "true") {
      where.paymentValidated = true;
    }

    if (paymentValidated === "false") {
      where.paymentValidated = false;
    }

    const searchText =
      typeof q === "string"
        ? q.trim()
        : "";

    const clientWhere = searchText
      ? {
        [Op.or]: [
          {
            firstName: {
              [Op.iLike]: `%${searchText}%`,
            },
          },
          {
            lastName: {
              [Op.iLike]: `%${searchText}%`,
            },
          },
          {
            email: {
              [Op.iLike]: `%${searchText}%`,
            },
          },
          {
            dni: {
              [Op.iLike]: `%${searchText}%`,
            },
          },
          {
            phone: {
              [Op.iLike]: `%${searchText}%`,
            },
          },
        ],
      }
      : undefined;

    const result = await Subscription.findAndCountAll({
      where,

      include: [
        {
          model: Client,
          as: "client",
          attributes: [
            "id",
            "firstName",
            "lastName",
            "email",
            "dni",
            "phone",
          ],
          where: clientWhere,
          required: true,
        },
        {
          model: Plan,
          as: "plan",
          attributes: [
            "id",
            "name",
            "code",
            "interval",
            "intervalCount",
          ],
          required: false,
        },
      ],

      order: [
        ["startAt", safeOrder],
        ["id", safeOrder],
      ],

      limit: safeLimit,
      offset: safeOffset,

      /*
       * Evita conteos duplicados producidos por los JOIN.
       */
      distinct: true,
    });

    return res.json(result);
  } catch (err) {
    console.error("listAll error:", err);

    return res.status(500).json({
      message: "Error al listar suscripciones",
    });
  }
};

/**
 * Activas (para tu card "Suscripciones Activas")
 * Si quieres incluir en gracia, cambia a: status: { [Op.in]: ['active','canceled_grace'] }
 */
exports.listClientsWithSubscriptions =
  async (req, res) => {
    try {
      const now = new Date();

      /*
       * Primero normalizamos vencidas.
       */
      await Subscription.update(
        {
          status:
            "canceled_expired",

          canceledAt:
            now,

          autoRenew:
            false,
        },
        {
          where: {
            status: {
              [Op.in]: [
                "active",
                "past_due",
                "canceled_grace",
              ],
            },

            endAt: {
              [Op.lte]: now,
            },
          },
        }
      );

      /*
       * SOLO suscripciones realmente
       * vigentes en este momento.
       */
      const activeSubs =
        await Subscription.findAll({
          where: {
            status:
              "active",

            startAt: {
              [Op.lte]:
                now,
            },

            endAt: {
              [Op.gt]:
                now,
            },
          },

          include: [
            {
              model: Plan,
              as: "plan",
              required: false,

              attributes: [
                "id",
                "code",
                "name",
                "interval",
                "intervalCount",
                "price",
                "currency",
                "isActive",
                "createdAt",
                "updatedAt",
              ],
            },

            {
              model: Client,
              as: "client",
              required: false,

              attributes: [
                "id",
                "firstName",
                "lastName",
                "email",
                "dni",
                "phone",
              ],
            },
          ],

          order: [
            ["updatedAt", "DESC"],
            ["id", "DESC"],
          ],
        });

      /*
       * Agregamos información útil
       * para administración.
       */
      const response =
        activeSubs.map(
          (subscription) => {
            const data =
              subscription.toJSON();

            const endAt =
              new Date(
                subscription.endAt
              );

            const remainingMs =
              endAt.getTime() -
              now.getTime();

            const remainingDays =
              Math.max(
                0,
                Math.ceil(
                  remainingMs /
                  MS_PER_DAY
                )
              );

            return {
              ...data,

              subscriptionMeta: {
                remainingDays,

                canRenew:
                  remainingDays <=
                  SUBSCRIPTION_RENEWAL_WINDOW_DAYS,

                renewalWindowDays:
                  SUBSCRIPTION_RENEWAL_WINDOW_DAYS,
              },
            };
          }
        );

      console.log(
        "Total suscripciones vigentes:",
        response.length
      );

      return res
        .status(200)
        .json(response);

    } catch (err) {
      console.error(
        "listClientsWithSubscriptions error:",
        err
      );

      return res.status(500).json({
        message:
          "Error al listar suscripciones activas",

        error:
          process.env.NODE_ENV ===
            "development"
            ? err.message
            : undefined,
      });
    }
  };
/**
 * Pendientes (para tu card "Suscripciones Pendientes")
 */
/**
 * Listar suscripciones pendientes de validación.
 *
 * Mantiene la respuesta como arreglo directo.
 */
exports.listClientsWithPendingSubscriptions = async (req, res) => {
  try {
    const now = new Date();

    /*
     * Las solicitudes pendientes cuyo periodo ya terminó
     * dejan de ser validables y pasan a canceled_expired.
     */
    await Subscription.update(
      {
        status: "canceled_expired",
        canceledAt: now,
        autoRenew: false,
      },
      {
        where: {
          status: "pending_validation",
          paymentValidated: false,
          endAt: {
            [Op.lte]: now,
          },
        },
      }
    );

    const pendingSubs = await Subscription.findAll({
      where: {
        status: "pending_validation",
        paymentValidated: false,

        /*
         * Todavía existe tiempo para validar el periodo.
         */
        endAt: {
          [Op.gt]: now,
        },
      },

      include: [
        {
          model: Plan,
          as: "plan",
          required: true,
          attributes: [
            "id",
            "code",
            "name",
            "interval",
            "intervalCount",
            "price",
            "currency",
            "isActive",
            "createdAt",
            "updatedAt",
          ],
        },
        {
          model: Client,
          as: "client",
          required: true,
          attributes: [
            "id",
            "firstName",
            "lastName",
            "email",
            "dni",
            "phone",
          ],
        },
      ],

      order: [
        ["createdAt", "DESC"],
        ["startAt", "DESC"],
      ],
    });

    return res.json(pendingSubs);
  } catch (err) {
    console.error(
      "listClientsWithPendingSubscriptions error:",
      err
    );

    return res.status(500).json({
      message:
        "Error al listar suscripciones pendientes",
    });
  }
};

/**
 * Update genérico (cambio de plan/fechas/estado/autoRenew)
 * Si te llega status = 'canceled', convertimos a canceled_grace / canceled_expired.
 */
// controllers/subscription.controller.js (reemplaza update)
/**
 * Actualizar plan, fechas, estado, renovación y comprobante.
 */
exports.update = async (req, res) => {

  try {

    const subscriptionId =
      Number(
        req.params.id
      );


    // ==================================================
    // 1. VALIDAR ID
    // ==================================================

    if (
      !Number.isInteger(
        subscriptionId
      ) ||
      subscriptionId <= 0
    ) {

      return res
        .status(400)
        .json({
          message:
            "ID de suscripción inválido",
        });
    }


    // Todo lo que no sea administrador pasa por el camino restringido
    if (!isAdmin(req)) {
      return await updateOwnReceipt(req, res, subscriptionId);
    }


    const {

      planId,
      planCode,

      startAt,

      status,

      autoRenew,

      recalcEnd = false,

      receiptImageUrl,

      paymentImageUrl,

      imgUrl,

    } = req.body;


    const allowedStatuses = [

      "pending_validation",

      "active",

      "past_due",

      "canceled_grace",

      "canceled_expired",
    ];


    // ==================================================
    // 2. BUSCAR SUSCRIPCIÓN
    // ==================================================

    const sub =
      await Subscription.findByPk(
        subscriptionId,
        {
          include: [

            {
              model:
                Plan,

              as:
                "plan",

              required:
                false,
            },

            {
              model:
                Client,

              as:
                "client",

              required:
                false,
            },
          ],
        }
      );


    if (
      !sub
    ) {

      return res
        .status(404)
        .json({
          message:
            "Suscripción no encontrada",
        });
    }


    const now =
      new Date();


    let resolvedPlan =
      sub.plan;


    const beforeUpdate =
      activationState(
        sub
      );


    const previousDuplicationLimit =
      Number(
        sub.duplicationLimit || 0
      );


    const previousPlanLimit =
      getDuplicationLimitByPlan(
        sub.plan
      );


    // Usos ya consumidos: ningún cambio de plan puede quedar por debajo
    const registeredUsages =
      countRegisteredUsages(
        sub
      );


    let limitDecision =
      null;


    // El panel reenvía el plan actual en cada edición
    const previousPlanId =
      Number(
        sub.planId
      );


    // ==================================================
    // 3. CAMBIO DE PLAN
    // ==================================================

    if (
      planId ||
      planCode
    ) {

      resolvedPlan =
        planId

          ? await Plan.findOne({
            where: {
              id:
                planId,

              isActive:
                true,
            },
          })

          : await Plan.findOne({
            where: {
              code:
                planCode,

              isActive:
                true,
            },
          });


      if (
        !resolvedPlan
      ) {

        return res
          .status(400)
          .json({
            message:
              "Plan no encontrado o inactivo",
          });
      }


      // ================================================
      // CAMBIAR PLAN
      // ================================================

      sub.planId =
        resolvedPlan.id;


      // ================================================
      // RECALCULAR DUPLICATION LIMIT
      // ================================================

      const newDuplicationLimit =
        getDuplicationLimitByPlan(
          resolvedPlan
        );


      if (
        newDuplicationLimit <= 0
      ) {

        return res
          .status(400)
          .json({

            message:
              "El nuevo plan no tiene una configuración válida de duplicación.",

            code:
              "INVALID_DUPLICATION_LIMIT",
          });
      }


      // Solo un cambio real de plan repone el límite
      if (
        Number(resolvedPlan.id) !==
        previousPlanId
      ) {

        // Un límite mayor que el del plan anterior es una compensación:
        // no se elimina ni se traslada sin una decisión explícita
        const hasCompensation =
          previousPlanLimit > 0 &&
          previousDuplicationLimit > previousPlanLimit;

        // Tampoco se deja un límite inferior a lo ya consumido
        const minLimit =
          Math.max(
            newDuplicationLimit,
            registeredUsages
          );

        const needsDecision =
          hasCompensation ||
          registeredUsages > newDuplicationLimit;

        const confirmedLimit =
          req.body.confirmedDuplicationLimit;


        if (
          needsDecision &&
          !(
            Number.isInteger(confirmedLimit) &&
            confirmedLimit >= minLimit &&
            confirmedLimit <= 12
          )
        ) {

          return res
            .status(409)
            .json({

              message:
                "La suscripción tiene usos compensados o consumidos por encima del nuevo plan. Indica confirmedDuplicationLimit con el límite total que debe quedar.",

              code:
                "DUPLICATION_COMPENSATION_DECISION_REQUIRED",

              currentLimit:
                previousDuplicationLimit,

              previousPlanLimit,

              newPlanLimit:
                newDuplicationLimit,

              currentCompensation:
                hasCompensation
                  ? previousDuplicationLimit - previousPlanLimit
                  : 0,

              duplicationUsed:
                registeredUsages,

              minLimit,

              maxLimit:
                12,
            });
        }


        sub.duplicationLimit =
          needsDecision
            ? confirmedLimit
            : newDuplicationLimit;


        if (
          needsDecision
        ) {

          limitDecision = {
            previousPlanId,
            newPlanId:
              Number(resolvedPlan.id),
            previousLimit:
              previousDuplicationLimit,
            previousPlanLimit,
            newPlanLimit:
              newDuplicationLimit,
            duplicationUsed:
              registeredUsages,
            confirmedLimit,
          };
        }
      }


      /*
       * NO hacemos:
       *
       * duplicationUsed = 0
       * duplicationLog = []
       *
       * porque ya existe historial.
       */
    }


    // ==================================================
    // 4. CAMBIO START AT
    // ==================================================

    if (
      typeof startAt !==
      "undefined"
    ) {

      const parsedStartAt =
        new Date(
          startAt
        );


      if (
        Number.isNaN(
          parsedStartAt.getTime()
        )
      ) {

        return res
          .status(400)
          .json({
            message:
              "La fecha startAt no es válida",
          });
      }


      sub.startAt =
        parsedStartAt;
    }


    // ==================================================
    // 5. RECALCULAR END AT
    // ==================================================

    if (

      recalcEnd === true ||

      planId ||

      planCode ||

      typeof startAt !==
      "undefined"

    ) {

      resolvedPlan =
        resolvedPlan ||
        await Plan.findByPk(
          sub.planId
        );


      if (
        !resolvedPlan
      ) {

        return res
          .status(400)
          .json({
            message:
              "No se pudo resolver el plan para recalcular endAt",
          });
      }


      const baseStart =
        new Date(
          sub.startAt
        );


      if (
        Number.isNaN(
          baseStart.getTime()
        )
      ) {

        return res
          .status(400)
          .json({
            message:
              "La fecha inicial de la suscripción no es válida",
          });
      }


      const calculatedEndAt =
        addInterval(
          baseStart,
          resolvedPlan.interval,
          resolvedPlan.intervalCount
        );


      if (
        !(calculatedEndAt instanceof Date) ||
        Number.isNaN(
          calculatedEndAt.getTime()
        )
      ) {

        return res
          .status(500)
          .json({
            message:
              "No se pudo calcular la fecha final de la suscripción",
          });
      }


      if (
        calculatedEndAt <=
        baseStart
      ) {

        return res
          .status(400)
          .json({
            message:
              "La fecha final debe ser posterior a la fecha inicial",
          });
      }


      sub.endAt =
        calculatedEndAt;
    }


    // ==================================================
    // 6. PROTEGER DUPLICATION LIMIT AUN SIN CAMBIO PLAN
    // ==================================================
    //
    // Si hay datos históricos mal guardados,
    // aprovechamos update para normalizarlos.
    //
    // ==================================================

    if (
      resolvedPlan
    ) {

      const expectedLimit =
        getDuplicationLimitByPlan(
          resolvedPlan
        );


      // Un límite mayor es una compensación administrativa: se conserva
      if (
        Number(
          sub.duplicationLimit || 0
        ) < expectedLimit
      ) {

        sub.duplicationLimit =
          expectedLimit;
      }
    }


    // ==================================================
    // 7. AUTO RENEW
    // ==================================================

    if (
      typeof autoRenew ===
      "boolean"
    ) {

      sub.autoRenew =
        false;
    }


    // ==================================================
    // 8. COMPROBANTE
    // ==================================================

    const incomingReceipt =

      typeof receiptImageUrl !==
        "undefined"

        ? receiptImageUrl

        : typeof paymentImageUrl !==
          "undefined"

          ? paymentImageUrl

          : typeof imgUrl !==
            "undefined"

            ? imgUrl

            : undefined;


    if (
      typeof incomingReceipt !==
      "undefined"
    ) {

      sub.receiptImageUrl =
        incomingReceipt ||
        null;
    }


    // ==================================================
    // 9. VALIDAR FECHAS
    // ==================================================

    const finalStartAt =
      new Date(
        sub.startAt
      );


    const finalEndAt =
      new Date(
        sub.endAt
      );


    if (

      Number.isNaN(
        finalStartAt.getTime()
      ) ||

      Number.isNaN(
        finalEndAt.getTime()
      )

    ) {

      return res
        .status(400)
        .json({
          message:
            "La suscripción tiene fechas inválidas",
        });
    }


    // ==================================================
    // 10. ACTUALIZAR ESTADO
    // ==================================================

    if (
      status
    ) {

      if (
        !allowedStatuses.includes(
          status
        )
      ) {

        return res
          .status(400)
          .json({
            message:
              "Estado de suscripción no permitido",
          });
      }


      if (

        finalEndAt <= now &&

        [
          "active",
          "canceled_grace",
        ].includes(
          status
        )

      ) {

        sub.status =
          "canceled_expired";

        sub.canceledAt =
          sub.canceledAt ||
          now;

        sub.autoRenew =
          false;

      } else {

        sub.status =
          status;


        switch (
        status
        ) {

          case "active":

            sub.paymentValidated =
              true;

            sub.canceledAt =
              null;

            break;


          case "pending_validation":

            sub.paymentValidated =
              false;

            sub.canceledAt =
              null;

            break;


          case "past_due":

            break;


          case "canceled_grace":

            sub.canceledAt =
              sub.canceledAt ||
              now;

            sub.autoRenew =
              false;

            break;


          case "canceled_expired":

            sub.canceledAt =
              sub.canceledAt ||
              now;

            sub.autoRenew =
              false;

            break;
        }
      }

    } else if (

      finalEndAt <= now &&

      [
        "active",
        "past_due",
        "canceled_grace",
      ].includes(
        sub.status
      )

    ) {

      sub.status =
        "canceled_expired";

      sub.canceledAt =
        sub.canceledAt ||
        now;

      sub.autoRenew =
        false;
    }


    // ==================================================
    // 11. PROTECCIÓN SOLAPAMIENTO
    // ==================================================

    if (
      sub.status ===
      "active"
    ) {

      const overlappingSubscription =
        await Subscription.findOne({

          where: {

            clientId:
              sub.clientId,

            id: {
              [Op.ne]:
                sub.id,
            },

            status:
              "active",

            startAt: {
              [Op.lt]:
                finalEndAt,
            },

            endAt: {
              [Op.gt]:
                finalStartAt,
            },
          },
        });


      if (
        overlappingSubscription
      ) {

        return res
          .status(409)
          .json({

            message:
              "No se puede activar la suscripción porque su periodo se cruza con otra suscripción activa.",

            code:
              "SUBSCRIPTION_OVERLAP_DETECTED",

            overlappingSubscription: {

              id:
                overlappingSubscription.id,

              startAt:
                overlappingSubscription.startAt,

              endAt:
                overlappingSubscription.endAt,
            },
          });
      }
    }


    // ==================================================
    // 12. AUTO RENEW SIEMPRE FALSE
    // ==================================================

    sub.autoRenew =
      false;


    // ==================================================
    // 13. GARANTIZAR CAMPOS DE DUPLICACIÓN
    // ==================================================

    sub.duplicationUsed =
      Number(
        sub.duplicationUsed ??
        0
      );


    if (
      !Array.isArray(
        sub.duplicationLog
      )
    ) {

      sub.duplicationLog =
        [];
    }


    // ==================================================
    // 14. GUARDAR
    // ==================================================
    //
    // Mismo primer bloqueo que la validación de compras: una
    // activación y una validación del cliente no se cruzan.
    //
    // ==================================================

    await Subscription.sequelize.transaction(
      async (transaction) => {

        await Client.findByPk(
          sub.clientId,
          {
            transaction,
            lock:
              transaction.LOCK.UPDATE,
          }
        );


        // Pudo consumirse un uso desde que se leyó la suscripción
        const stored =
          await Subscription.findByPk(
            sub.id,
            {
              attributes: [
                "id",
                "duplicationUsed",
                "duplicationLog",
              ],
              transaction,
              lock:
                transaction.LOCK.UPDATE,
            }
          );


        if (
          sub.changed("duplicationLimit") &&
          stored &&
          countRegisteredUsages(stored) >
          sub.duplicationLimit
        ) {

          throw Object.assign(
            new Error("Límite inferior al consumo"),
            {
              code:
                "DUPLICATION_USAGE_CHANGED",
            }
          );
        }


        await sub.save({
          transaction,
        });


        if (
          limitDecision
        ) {

          await recordAudit(
            {
              action:
                ACTIONS.DUPLICATION_LIMIT_CONFIRMED,
              adminId:
                req.user.id,
              targetType:
                "SUBSCRIPTION",
              targetId:
                sub.id,
              details:
                limitDecision,
            },
            transaction
          );
        }


        await onSubscriptionSaved({
          before:
            beforeUpdate,
          subscription:
            sub,
          transaction,
        });
      }
    );


    // ==================================================
    // 15. RECARGAR
    // ==================================================

    await sub.reload({

      include: [

        {
          model:
            Plan,

          as:
            "plan",
        },

        {
          model:
            Client,

          as:
            "client",
        },
      ],
    });


    // ==================================================
    // 16. AUTO ENROLL SI QUEDA ACTIVA
    // ==================================================

    if (
      sub.status ===
      "active"
    ) {

      await cancelOverlappingActives(
        sub.clientId,
        sub.id
      );


      if (
        typeof autoEnrollSubscriberIntoEligibleEvents ===
        "function"
      ) {

        setImmediate(
          () => {

            autoEnrollSubscriberIntoEligibleEvents(
              sub.clientId
            )
              .catch(
                (
                  autoEnrollError
                ) => {

                  console.error(
                    "Error auto-enrolando suscriptor:",
                    autoEnrollError
                  );
                }
              );
          }
        );
      }
    }


    // ==================================================
    // 17. RESPUESTA
    // ==================================================

    const remaining =
      Math.max(
        0,

        Number(
          sub.duplicationLimit ||
          0
        ) -

        Number(
          sub.duplicationUsed ||
          0
        )
      );


    return res.json({

      message:
        "Suscripción actualizada",

      subscription:
        sub,

      duplication: {

        limit:
          Number(
            sub.duplicationLimit ||
            0
          ),

        used:
          Number(
            sub.duplicationUsed ||
            0
          ),

        remaining,
      },
    });


  } catch (
  err
  ) {

    if (
      err.code ===
      "DUPLICATION_USAGE_CHANGED"
    ) {

      return res
        .status(409)
        .json({
          message:
            "El consumo de la suscripción cambió durante la edición. Vuelve a intentarlo.",
          code:
            err.code,
        });
    }


    console.error(
      "update error:",
      err
    );


    return res
      .status(500)
      .json({

        message:
          "Error al actualizar suscripción",

        error:
          process.env.NODE_ENV ===
            "development"

            ? err.message

            : undefined,
      });
  }
};

/**
 * Eliminar (hard delete)
 */
/**
 * Desactivar una suscripción sin eliminar su historial.
 */
exports.destroy = async (req, res) => {
  try {
    // El cliente dispone de cancelar; desactivar es solo de administrador
    if (!isAdmin(req)) {
      return forbidden(res);
    }

    const subscriptionId = Number(req.params.id);

    if (!Number.isInteger(subscriptionId) || subscriptionId <= 0) {
      return res.status(400).json({
        message: "ID de suscripción inválido",
      });
    }

    const sub = await Subscription.findByPk(subscriptionId);

    if (!sub) {
      return res.status(404).json({
        message: "Suscripción no encontrada",
      });
    }

    const now = new Date();

    if (sub.status === "canceled_expired") {
      return res.json({
        message: "La suscripción ya se encuentra desactivada",
        subscription: sub,
      });
    }

    sub.status = "canceled_expired";
    sub.canceledAt = sub.canceledAt || now;
    sub.autoRenew = false;

    const deletionNote = `[Eliminación lógica] Suscripción desactivada el ${now.toISOString()}`;

    sub.notes = sub.notes
      ? `${deletionNote}\n${sub.notes}`
      : deletionNote;

    await sub.save();

    return res.json({
      message: "Suscripción desactivada correctamente",
      subscription: sub,
    });
  } catch (err) {
    console.error("destroy error:", err);

    return res.status(500).json({
      message: "Error al desactivar la suscripción",
    });
  }
};
/**
 * Canceled list (ambas: en gracia y expirada)
 */
/**
 * Listar suscripciones canceladas:
 * - canceled_grace
 * - canceled_expired
 */
exports.listCanceled = async (req, res) => {
  try {
    const canceledSubs = await Subscription.findAll({
      where: {
        status: {
          [Op.in]: [
            "canceled",
            "canceled_grace",
            "canceled_expired",
          ],
        },
      },

      include: [
        {
          model: Plan,
          as: "plan",
          required: false,
          attributes: [
            "id",
            "code",
            "name",
            "interval",
            "intervalCount",
            "price",
            "currency",
            "isActive",
            "createdAt",
            "updatedAt",
          ],
        },
        {
          model: Client,
          as: "client",
          required: false,
          attributes: [
            "id",
            "firstName",
            "lastName",
            "email",
            "dni",
            "phone",
          ],
        },
      ],

      order: [["updatedAt", "DESC"]],
    });

    console.log(
      "Total suscripciones canceladas enviadas:",
      canceledSubs.length
    );

    return res.json(canceledSubs);
  } catch (error) {
    console.error("listCanceled error:", error);

    return res.status(500).json({
      message: "Error al listar suscripciones canceladas",
    });
  }
};

/**
 * Validar pago -> activar + auto-enrolar + cancelar solapadas
 */
// controllers/subscription.controller.js

/**
 * Validar pago, activar suscripción,
 * cancelar solapadas y auto-enrolar.
 */
exports.validatePayment = async (
  req,
  res
) => {

  const transaction =
    await Subscription.sequelize.transaction();


  try {

    const subscriptionId =
      Number(
        req.params.id
      );


    // ==================================================
    // 1. VALIDAR ID
    // ==================================================

    if (

      !Number.isInteger(
        subscriptionId
      ) ||

      subscriptionId <= 0

    ) {

      await transaction.rollback();


      return res
        .status(400)
        .json({
          message:
            "ID de suscripción inválido",
        });
    }


    // ==================================================
    // 2. BUSCAR SUSCRIPCIÓN + PLAN + CLIENTE
    // ==================================================

    let sub =
      await Subscription.findByPk(
        subscriptionId,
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

            {
              model:
                Client,

              as:
                "client",

              required:
                true,
            },
          ],

          transaction,
        }
      );


    if (
      !sub
    ) {

      await transaction.rollback();


      return res
        .status(404)
        .json({
          message:
            "Suscripción no encontrada",
        });
    }


    const plan =
      sub.plan;


    if (
      !plan
    ) {

      await transaction.rollback();


      return res
        .status(400)
        .json({
          message:
            "La suscripción no tiene un plan válido.",
        });
    }


    // ==================================================
    // 3. CALCULAR LÍMITE CORRECTO DEL PLAN
    // ==================================================

    const expectedDuplicationLimit =
      getDuplicationLimitByPlan(
        plan
      );


    if (
      expectedDuplicationLimit <= 0
    ) {

      await transaction.rollback();


      return res
        .status(400)
        .json({

          message:
            "El plan no tiene una configuración válida de duplicación.",

          code:
            "INVALID_DUPLICATION_LIMIT",
        });
    }


    // ==================================================
    // 4. BLOQUEAR CLIENTE
    // ==================================================

    await Client.findByPk(
      sub.clientId,
      {

        transaction,

        lock:
          transaction.LOCK.UPDATE,
      }
    );


    // ==================================================
    // 5. BLOQUEAR SUSCRIPCIÓN
    // ==================================================

    sub =
      await Subscription.findByPk(
        subscriptionId,
        {

          transaction,

          lock:
            transaction.LOCK.UPDATE,
        }
      );


    if (
      !sub
    ) {

      await transaction.rollback();


      return res
        .status(404)
        .json({
          message:
            "Suscripción no encontrada",
        });
    }


    // ==================================================
    // 6. NORMALIZAR DUPLICACIÓN
    // ==================================================

    /*
     * Corrige una suscripción histórica
     * que haya sido creada con limit incorrecto.
     */

    // Se corrige un límite menor; uno mayor es una compensación
    sub.duplicationLimit =
      Math.max(
        Number(
          sub.duplicationLimit || 0
        ),
        expectedDuplicationLimit
      );


    sub.duplicationUsed =
      Number(
        sub.duplicationUsed ??
        0
      );


    if (
      !Array.isArray(
        sub.duplicationLog
      )
    ) {

      sub.duplicationLog =
        [];
    }


    /*
     * NO tocar:
     *
     * lastDuplicationAt
     *
     * si ya existe.
     */


    // ==================================================
    // 7. FECHAS
    // ==================================================

    const now =
      new Date();


    const startAt =
      new Date(
        sub.startAt
      );


    const endAt =
      new Date(
        sub.endAt
      );


    if (

      Number.isNaN(
        startAt.getTime()
      ) ||

      Number.isNaN(
        endAt.getTime()
      )

    ) {

      await transaction.rollback();


      return res
        .status(400)
        .json({
          message:
            "La suscripción tiene fechas inválidas",
        });
    }


    // ==================================================
    // 8. NO VALIDAR SI YA VENCIÓ
    // ==================================================

    if (
      endAt <= now
    ) {

      sub.status =
        "canceled_expired";


      sub.paymentValidated =
        false;


      sub.canceledAt =
        sub.canceledAt ||
        now;


      sub.autoRenew =
        false;


      await sub.save({
        transaction,
      });


      await transaction.commit();


      return res
        .status(400)
        .json({

          message:
            "No se puede validar el pago porque la suscripción ya venció",

          subscription:
            sub,
        });
    }


    // ==================================================
    // 9. SUSCRIPCIÓN EXPIRADA
    // ==================================================

    if (
      sub.status ===
      "canceled_expired"
    ) {

      await transaction.rollback();


      return res
        .status(400)
        .json({
          message:
            "No se puede validar una suscripción expirada",
        });
    }


    // ==================================================
    // 10. EVITAR DOBLE VALIDACIÓN
    // ==================================================

    if (

      sub.status ===
      "active" &&

      sub.paymentValidated ===
      true

    ) {

      /*
       * Guardamos igual el limit corregido,
       * por si era una fila histórica incorrecta.
       */

      await sub.save({
        transaction,
      });


      await transaction.commit();


      return res
        .status(200)
        .json({

          message:
            "El pago ya estaba validado y la suscripción ya está habilitada",

          subscription:
            sub,

          duplication: {

            limit:
              Number(
                sub.duplicationLimit ||
                0
              ),

            used:
              Number(
                sub.duplicationUsed ||
                0
              ),

            remaining:
              Math.max(
                0,

                Number(
                  sub.duplicationLimit ||
                  0
                ) -

                Number(
                  sub.duplicationUsed ||
                  0
                )
              ),
          },
        });
    }


    // ==================================================
    // 11. SOLO VALIDAR PENDIENTE
    // ==================================================

    if (
      sub.status !== "pending_validation" ||
      sub.paymentValidated !== false
    ) {

      await transaction.rollback();


      return res
        .status(409)
        .json({

          message:
            "Esta suscripción no se encuentra pendiente de validación.",

          code:
            "SUBSCRIPTION_NOT_PENDING",
        });
    }


    // ==================================================
    // 12. CANCELACIÓN VOLUNTARIA ANTERIOR
    // ==================================================

    if (
      startAt <= now
    ) {

      const previousCanceled =
        await Subscription.findOne({

          where: {

            clientId:
              sub.clientId,

            id: {
              [Op.ne]:
                sub.id,
            },

            status:
              "canceled_grace",

            startAt: {
              [Op.lte]:
                now,
            },

            endAt: {
              [Op.gt]:
                now,
            },
          },

          transaction,

          lock:
            transaction.LOCK.UPDATE,

          order: [

            [
              "endAt",
              "DESC",
            ],

            [
              "id",
              "DESC",
            ],
          ],
        });


      if (
        previousCanceled
      ) {

        previousCanceled.endAt =
          now;


        previousCanceled.status =
          "canceled_expired";


        previousCanceled.canceledAt =
          previousCanceled.canceledAt ||
          now;


        previousCanceled.autoRenew =
          false;


        await previousCanceled.save({
          transaction,
        });
      }
    }


    // ==================================================
    // 13. PROTECCIÓN CONTRA SOLAPAMIENTO
    // ==================================================

    const overlappingSubscription =
      await Subscription.findOne({

        where: {

          clientId:
            sub.clientId,

          id: {
            [Op.ne]:
              sub.id,
          },

          status:
            "active",

          startAt: {
            [Op.lt]:
              endAt,
          },

          endAt: {
            [Op.gt]:
              startAt,
          },
        },

        transaction,

        lock:
          transaction.LOCK.UPDATE,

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


    // ==================================================
    // 14. NUEVA INMEDIATA
    // ==================================================

    if (

      overlappingSubscription &&

      startAt <= now

    ) {

      overlappingSubscription.endAt =
        now;


      overlappingSubscription.status =
        "canceled_expired";


      overlappingSubscription.canceledAt =
        overlappingSubscription.canceledAt ||
        now;


      overlappingSubscription.autoRenew =
        false;


      await overlappingSubscription.save({
        transaction,
      });
    }


    // ==================================================
    // 15. NUEVA FUTURA CON OVERLAP
    // ==================================================

    if (

      overlappingSubscription &&

      startAt > now

    ) {

      await transaction.rollback();


      return res
        .status(409)
        .json({

          message:
            "La suscripción se cruza con otra suscripción activa.",

          code:
            "SUBSCRIPTION_DATE_OVERLAP",

          overlappingSubscriptionId:
            overlappingSubscription.id,
        });
    }


    // ==================================================
    // 16. ACTIVAR
    // ==================================================

    const beforeActivation =
      activationState(
        sub
      );


    activateFromValidation(
      sub
    );


    sub.paymentValidated =
      true;


    sub.canceledAt =
      null;


    sub.autoRenew =
      false;


    /*
     * El contador NO se toca aquí.
     *
     * Solo cambia cuando realmente
     * se usa una duplicación/evento.
     */


    await sub.save({
      transaction,
    });


    // ==================================================
    // 17. VERIFICACIÓN FINAL OVERLAP
    // ==================================================

    const invalidOverlap =
      await Subscription.findOne({

        where: {

          clientId:
            sub.clientId,

          id: {
            [Op.ne]:
              sub.id,
          },

          status:
            "active",

          startAt: {
            [Op.lt]:
              endAt,
          },

          endAt: {
            [Op.gt]:
              startAt,
          },
        },

        transaction,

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


    if (
      invalidOverlap
    ) {

      await transaction.rollback();


      return res
        .status(409)
        .json({

          message:
            "No se puede activar la suscripción porque se superpone con otra.",

          code:
            "SUBSCRIPTION_OVERLAP_DETECTED",
        });
    }


    // La evaluación retroactiva queda guardada con la activación
    await onSubscriptionSaved({
      before:
        beforeActivation,
      subscription:
        sub,
      transaction,
    });


    // ==================================================
    // 18. COMMIT
    // ==================================================

    await transaction.commit();


    // ==================================================
    // 19. RECARGAR RELACIONES
    // ==================================================

    sub =
      await Subscription.findByPk(
        subscriptionId,
        {

          include: [

            {
              model:
                Plan,

              as:
                "plan",
            },

            {
              model:
                Client,

              as:
                "client",
            },
          ],
        }
      );


    // ==================================================
    // 20. ESTADO EFECTIVO
    // ==================================================

    const finalStartAt =
      new Date(
        sub.startAt
      );


    const finalEndAt =
      new Date(
        sub.endAt
      );


    const isCurrentlyEffective =

      sub.status ===
      "active" &&

      sub.paymentValidated ===
      true &&

      finalStartAt <= now &&

      finalEndAt > now;


    // ==================================================
    // 21. AUTO ENROLL
    // ==================================================

    if (

      isCurrentlyEffective &&

      typeof autoEnrollSubscriberIntoEligibleEvents ===
      "function"

    ) {

      setImmediate(
        () => {

          autoEnrollSubscriberIntoEligibleEvents(
            sub.clientId
          )
            .catch(
              (
                autoEnrollError
              ) => {

                console.error(
                  "Error auto-enrolando suscriptor:",
                  autoEnrollError
                );
              }
            );
        }
      );
    }


    // ==================================================
    // 22. RESPUESTA
    // ==================================================

    return res
      .status(200)
      .json({

        message:
          finalStartAt > now

            ? "Pago validado. La renovación quedó programada para iniciar cuando termine la suscripción actual."

            : "Pago validado y suscripción activada",


        subscription:
          sub,


        duplication: {

          limit:
            Number(
              sub.duplicationLimit ||
              0
            ),

          used:
            Number(
              sub.duplicationUsed ||
              0
            ),

          remaining:
            Math.max(
              0,

              Number(
                sub.duplicationLimit ||
                0
              ) -

              Number(
                sub.duplicationUsed ||
                0
              )
            ),
        },


        isCurrentlyEffective,


        scheduled:
          finalStartAt > now,
      });


  } catch (
  err
  ) {

    if (
      !transaction.finished
    ) {

      await transaction.rollback();
    }


    console.error(
      "validatePayment error:",
      err
    );


    return res
      .status(500)
      .json({

        message:
          "Error al validar pago",

        error:
          process.env.NODE_ENV ===
            "development"

            ? err.message

            : undefined,
      });
  }
};