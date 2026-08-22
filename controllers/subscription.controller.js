// controllers/subscription.controller.js
const { Op } = require("sequelize");

const Plan = require("../models/plan");
const Client = require("../models/client");
const Subscription = require("../models/subscription");

const { addInterval } = require("../utils/subscriptionDate");
const { cancelOverlappingActives } = require("../utils/subscriptions");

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

/**
 * Crear suscripción: queda pendiente de validación
 */
exports.create = async (req, res) => {
  const transaction = await Subscription.sequelize.transaction();

  try {
    const {
      clientId,
      planId,
      planCode,
    } = req.body;

    const parsedClientId = Number(clientId);

    if (
      !Number.isInteger(parsedClientId) ||
      parsedClientId <= 0
    ) {
      await transaction.rollback();

      return res.status(400).json({
        message: "clientId es obligatorio y debe ser válido",
        code: "INVALID_CLIENT_ID",
      });
    }

    if (!planId && !planCode) {
      await transaction.rollback();

      return res.status(400).json({
        message: "Debe enviar planId o planCode",
        code: "PLAN_REQUIRED",
      });
    }

    const receiptUrl =
      req.body?.receiptImageUrl ??
      req.body?.paymentImageUrl ??
      req.body?.imgUrl ??
      null;

    /*
     * IMPORTANTE:
     * Bloqueamos la fila del cliente.
     *
     * Esto evita que dos requests simultáneos
     * creen dos intenciones al mismo tiempo.
     */
    const client = await Client.findByPk(
      parsedClientId,
      {
        transaction,
        lock: transaction.LOCK.UPDATE,
      }
    );

    if (!client) {
      await transaction.rollback();

      return res.status(404).json({
        message: "Cliente no encontrado",
        code: "CLIENT_NOT_FOUND",
      });
    }

    const isVerified =
      client.isVerified === true ||
      client.verified === true ||
      client.emailVerified === true ||
      client.accountVerified === true ||
      Boolean(client.verifiedAt);

    if (!isVerified) {
      await transaction.rollback();

      return res.status(403).json({
        message:
          "La cuenta del cliente no está verificada. Por favor verifique su cuenta para continuar.",
        code: "CLIENT_NOT_VERIFIED",
      });
    }

    /*
     * Resolver plan.
     */
    const plan = planId
      ? await Plan.findOne({
        where: {
          id: planId,
          isActive: true,
        },
        transaction,
      })
      : await Plan.findOne({
        where: {
          code: planCode,
          isActive: true,
        },
        transaction,
      });

    if (!plan) {
      await transaction.rollback();

      return res.status(404).json({
        message: "Plan no encontrado o inactivo",
        code: "PLAN_NOT_FOUND",
      });
    }

    const now = new Date();

    /*
     * =====================================================
     * 1. NORMALIZAR SUSCRIPCIONES VENCIDAS
     * =====================================================
     */
    await Subscription.update(
      {
        status: "canceled_expired",
        canceledAt: now,
        autoRenew: false,
      },
      {
        where: {
          clientId: parsedClientId,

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

        transaction,
      }
    );

    /*
     * =====================================================
     * 2. NO PERMITIR OTRA INTENCIÓN PENDIENTE
     * =====================================================
     */
    const pendingSubscription =
      await Subscription.findOne({
        where: {
          clientId: parsedClientId,
          status: "pending_validation",

          endAt: {
            [Op.gt]: now,
          },
        },

        transaction,
        lock: transaction.LOCK.UPDATE,

        order: [
          ["createdAt", "DESC"],
          ["id", "DESC"],
        ],
      });

    if (pendingSubscription) {
      await transaction.rollback();

      return res.status(409).json({
        message:
          "Ya tienes una solicitud de suscripción pendiente de validación.",
        code: "SUBSCRIPTION_ALREADY_PENDING",

        subscriptionId:
          pendingSubscription.id,
      });
    }

    /*
     * =====================================================
     * 3. BUSCAR RENOVACIÓN FUTURA YA VALIDADA
     * =====================================================
     *
     * Ejemplo:
     *
     * actual:
     * 01/08 -------- 31/08
     *
     * futura:
     *                31/08 -------- 30/09
     *
     * Aunque la futura ya esté pagada,
     * todavía no empezó.
     *
     * No permitimos crear una tercera.
     */
    const futureSubscription =
      await Subscription.findOne({
        where: {
          clientId: parsedClientId,

          status: "active",

          startAt: {
            [Op.gt]: now,
          },

          endAt: {
            [Op.gt]: now,
          },
        },

        transaction,
        lock: transaction.LOCK.UPDATE,

        order: [
          ["startAt", "DESC"],
          ["id", "DESC"],
        ],
      });

    if (futureSubscription) {
      await transaction.rollback();

      return res.status(409).json({
        message:
          "Ya tienes una renovación programada para iniciar cuando termine tu suscripción actual.",
        code: "FUTURE_SUBSCRIPTION_ALREADY_EXISTS",

        subscriptionId:
          futureSubscription.id,

        startAt:
          futureSubscription.startAt,

        endAt:
          futureSubscription.endAt,
      });
    }

    /*
     * =====================================================
     * 4. BUSCAR SUSCRIPCIÓN ACTUALMENTE VIGENTE
     * =====================================================
     */
    const currentSubscription =
      await Subscription.findOne({
        where: {
          clientId: parsedClientId,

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

        transaction,
        lock: transaction.LOCK.UPDATE,

        order: [
          ["endAt", "DESC"],
          ["createdAt", "DESC"],
        ],
      });

    let resolvedStartAt = now;

    /*
     * =====================================================
     * 5. APLICAR REGLAS DE NEGOCIO
     * =====================================================
     */
    if (currentSubscription) {
      const currentEndAt =
        new Date(currentSubscription.endAt);

      if (
        Number.isNaN(
          currentEndAt.getTime()
        )
      ) {
        await transaction.rollback();

        return res.status(400).json({
          message:
            "La suscripción actual tiene una fecha de vencimiento inválida.",
          code: "INVALID_CURRENT_SUBSCRIPTION_DATE",
        });
      }

      /*
       * ---------------------------------------------
       * CASO A:
       * Cancelación voluntaria.
       * ---------------------------------------------
       *
       * Permitimos inmediatamente crear otra.
       */
      if (
        currentSubscription.status ===
        "canceled_grace"
      ) {
        resolvedStartAt = now;
      }

      /*
       * ---------------------------------------------
       * CASO B:
       * Suscripción activa.
       * ---------------------------------------------
       */
      else if (
        currentSubscription.status ===
        "active"
      ) {
        const remainingMs =
          currentEndAt.getTime() -
          now.getTime();

        const remainingDays =
          remainingMs / MS_PER_DAY;

        /*
         * Más de 10 días:
         * todavía NO puede renovar.
         */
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

          return res.status(409).json({
            message:
              `Ya tienes una suscripción activa. Podrás generar una renovación cuando falten ${SUBSCRIPTION_RENEWAL_WINDOW_DAYS} días o menos para su vencimiento.`,

            code:
              "ACTIVE_SUBSCRIPTION_RENEWAL_NOT_ALLOWED_YET",

            remainingDays:
              Math.ceil(remainingDays),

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

        /*
         * ---------------------------------------------
         * Quedan <= 10 días.
         * ---------------------------------------------
         *
         * Permitimos renovar.
         *
         * MUY IMPORTANTE:
         * la nueva empieza exactamente cuando termina
         * la actual.
         *
         * No existen periodos superpuestos.
         */
        resolvedStartAt =
          currentEndAt;
      }
    }

    /*
     * =====================================================
     * 6. CALCULAR FECHA FINAL
     * =====================================================
     */
    const endAt = addInterval(
      resolvedStartAt,
      plan.interval,
      plan.intervalCount
    );

    if (
      !(endAt instanceof Date) ||
      Number.isNaN(endAt.getTime())
    ) {
      await transaction.rollback();

      return res.status(500).json({
        message:
          "No se pudo calcular la fecha final de la suscripción",
        code: "INVALID_SUBSCRIPTION_END_DATE",
      });
    }

    if (
      endAt <= resolvedStartAt
    ) {
      await transaction.rollback();

      return res.status(400).json({
        message:
          "La fecha final debe ser posterior a la fecha inicial",
      });
    }

    /*
     * =====================================================
     * 7. CREAR INTENCIÓN
     * =====================================================
     */
    const sub =
      await Subscription.create(
        {
          clientId: client.id,
          planId: plan.id,

          startAt:
            resolvedStartAt,

          endAt,

          status:
            "pending_validation",

          paymentValidated:
            false,

          autoRenew:
            false,

          canceledAt:
            null,

          receiptImageUrl:
            receiptUrl,
        },
        {
          transaction,
        }
      );

    await transaction.commit();

    /*
     * Correo fuera de la transacción.
     */
    try {
      await sendSubscriptionEmail(
        client,
        plan,
        sub
      );
    } catch (mailErr) {
      console.error(
        "La suscripción se creó, pero falló el correo:",
        mailErr
      );
    }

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

    return res.status(201).json({
      message,
      subscription: sub,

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

  } catch (err) {
    if (!transaction.finished) {
      await transaction.rollback();
    }

    console.error(
      "create subscription error:",
      err
    );

    return res.status(500).json({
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

    const now = new Date();

    /*
     * Corrige únicamente las suscripciones del cliente
     * que ya vencieron, pero todavía no tienen estado expirado.
     */
    await Subscription.update(
      {
        status: "canceled_expired",
        paymentValidated: false,
        canceledAt: now,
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

    if (!sub) {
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
      Number(req.params.id);

    if (
      !Number.isInteger(
        subscriptionId
      ) ||
      subscriptionId <= 0
    ) {
      await transaction.rollback();

      return res.status(400).json({
        message:
          "ID de suscripción inválido",
      });
    }

    /*
     * Obtener suscripción original.
     */
    const originalSubscription =
      await Subscription.findByPk(
        subscriptionId,
        {
          include: [
            {
              model: Plan,
              as: "plan",
              required: true,
            },
            {
              model: Client,
              as: "client",
              required: true,
            },
          ],

          transaction,
        }
      );

    if (!originalSubscription) {
      await transaction.rollback();

      return res.status(404).json({
        message:
          "Suscripción no encontrada",
      });
    }

    /*
     * Bloquear cliente.
     */
    await Client.findByPk(
      originalSubscription.clientId,
      {
        transaction,
        lock:
          transaction.LOCK.UPDATE,
      }
    );

    const now = new Date();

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

      return res.status(400).json({
        message:
          "La suscripción tiene una fecha endAt inválida",
      });
    }

    /*
     * No renovar plan inactivo.
     */
    if (
      !originalSubscription.plan ||
      !originalSubscription.plan
        .isActive
    ) {
      await transaction.rollback();

      return res.status(400).json({
        message:
          "No se puede renovar porque el plan está inactivo",
      });
    }

    /*
     * =====================================================
     * NO PERMITIR OTRA INTENCIÓN PENDIENTE
     * =====================================================
     */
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

    if (existingPending) {
      await transaction.rollback();

      return res.status(409).json({
        message:
          "Ya existe una renovación o suscripción pendiente de validación.",

        code:
          "SUBSCRIPTION_ALREADY_PENDING",

        subscriptionId:
          existingPending.id,
      });
    }

    /*
     * =====================================================
     * NO PERMITIR OTRA RENOVACIÓN FUTURA
     * =====================================================
     */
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

    if (existingFuture) {
      await transaction.rollback();

      return res.status(409).json({
        message:
          "Ya existe una renovación programada.",

        code:
          "FUTURE_SUBSCRIPTION_ALREADY_EXISTS",

        subscriptionId:
          existingFuture.id,
      });
    }

    /*
     * =====================================================
     * REGLA 10 DÍAS
     * =====================================================
     */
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

        return res.status(409).json({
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

    /*
     * canceled_grace:
     * puede comenzar inmediatamente.
     *
     * active:
     * comienza cuando termina.
     *
     * vencida:
     * comienza ahora.
     */
    let baseStart;

    if (
      originalSubscription.status ===
      "canceled_grace"
    ) {
      baseStart = now;
    } else if (
      currentEndAt > now
    ) {
      baseStart =
        currentEndAt;
    } else {
      baseStart =
        now;
    }

    const newEnd =
      addInterval(
        baseStart,

        originalSubscription.plan
          .interval,

        originalSubscription.plan
          .intervalCount
      );

    if (
      !(newEnd instanceof Date) ||
      Number.isNaN(
        newEnd.getTime()
      )
    ) {
      await transaction.rollback();

      return res.status(500).json({
        message:
          "No se pudo calcular la fecha final de la renovación",
      });
    }

    const newReceiptUrl =
      req.body?.receiptImageUrl ??
      req.body?.paymentImageUrl ??
      req.body?.imgUrl ??
      null;

    /*
     * IMPORTANTE:
     *
     * Creamos UNA NUEVA FILA.
     *
     * No modificamos la suscripción
     * histórica original.
     *
     * Esto es mucho más correcto
     * para auditoría.
     */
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
        },
        {
          transaction,
        }
      );

    await transaction.commit();

    return res.status(201).json({
      message:
        originalSubscription.status ===
          "canceled_grace"
          ? "Nueva suscripción creada después de la cancelación. Pendiente de validación."
          : "Renovación creada correctamente. Pendiente de validación.",

      subscription:
        renewedSubscription,

      previousSubscription: {
        id:
          originalSubscription.id,

        status:
          originalSubscription.status,

        startAt:
          originalSubscription.startAt,

        endAt:
          originalSubscription.endAt,
      },
    });

  } catch (err) {
    if (!transaction.finished) {
      await transaction.rollback();
    }

    console.error(
      "renew error:",
      err
    );

    return res.status(500).json({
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
    const safeOrder =
      String(req.query.order).toUpperCase() === "DESC"
        ? "DESC"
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
    const subscriptionId = Number(req.params.id);

    if (!Number.isInteger(subscriptionId) || subscriptionId <= 0) {
      return res.status(400).json({
        message: "ID de suscripción inválido",
      });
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

    const sub = await Subscription.findByPk(subscriptionId, {
      include: [
        {
          model: Plan,
          as: "plan",
          required: false,
        },
        {
          model: Client,
          as: "client",
          required: false,
        },
      ],
    });

    if (!sub) {
      return res.status(404).json({
        message: "Suscripción no encontrada",
      });
    }

    const now = new Date();
    let resolvedPlan = sub.plan;

    /*
     * Cambio de plan.
     */
    if (planId || planCode) {
      resolvedPlan = planId
        ? await Plan.findOne({
          where: {
            id: planId,
            isActive: true,
          },
        })
        : await Plan.findOne({
          where: {
            code: planCode,
            isActive: true,
          },
        });

      if (!resolvedPlan) {
        return res.status(400).json({
          message: "Plan no encontrado o inactivo",
        });
      }

      sub.planId = resolvedPlan.id;
    }

    /*
     * Cambio de fecha inicial.
     */
    if (typeof startAt !== "undefined") {
      const parsedStartAt = new Date(startAt);

      if (Number.isNaN(parsedStartAt.getTime())) {
        return res.status(400).json({
          message: "La fecha startAt no es válida",
        });
      }

      sub.startAt = parsedStartAt;
    }

    /*
     * Recalcular endAt cuando cambia el plan,
     * startAt o se solicita explícitamente.
     */
    if (
      recalcEnd === true ||
      planId ||
      planCode ||
      typeof startAt !== "undefined"
    ) {
      resolvedPlan =
        resolvedPlan ||
        (await Plan.findByPk(sub.planId));

      if (!resolvedPlan) {
        return res.status(400).json({
          message:
            "No se pudo resolver el plan para recalcular endAt",
        });
      }

      const baseStart = new Date(sub.startAt);

      if (Number.isNaN(baseStart.getTime())) {
        return res.status(400).json({
          message: "La fecha inicial de la suscripción no es válida",
        });
      }

      const calculatedEndAt = addInterval(
        baseStart,
        resolvedPlan.interval,
        resolvedPlan.intervalCount
      );

      if (
        !(calculatedEndAt instanceof Date) ||
        Number.isNaN(calculatedEndAt.getTime())
      ) {
        return res.status(500).json({
          message:
            "No se pudo calcular la fecha final de la suscripción",
        });
      }

      if (calculatedEndAt <= baseStart) {
        return res.status(400).json({
          message:
            "La fecha final debe ser posterior a la fecha inicial",
        });
      }

      sub.endAt = calculatedEndAt;
    }

    /*
     * Auto-renovación.
     */
    if (typeof autoRenew === "boolean") {
      sub.autoRenew = false;
    }

    /*
     * Comprobante.
     */
    const incomingReceipt =
      typeof receiptImageUrl !== "undefined"
        ? receiptImageUrl
        : typeof paymentImageUrl !== "undefined"
          ? paymentImageUrl
          : typeof imgUrl !== "undefined"
            ? imgUrl
            : undefined;

    if (typeof incomingReceipt !== "undefined") {
      sub.receiptImageUrl = incomingReceipt || null;
    }

    /*
     * Validar las fechas finales antes de cambiar el estado.
     */
    const finalStartAt = new Date(sub.startAt);
    const finalEndAt = new Date(sub.endAt);

    if (
      Number.isNaN(finalStartAt.getTime()) ||
      Number.isNaN(finalEndAt.getTime())
    ) {
      return res.status(400).json({
        message: "La suscripción tiene fechas inválidas",
      });
    }

    /*
     * Aplicar el estado solicitado.
     */
    if (status) {
      if (!allowedStatuses.includes(status)) {
        return res.status(400).json({
          message: "Estado de suscripción no permitido",
        });
      }

      /*
       * Nunca permitir que una suscripción vencida
       * quede active o canceled_grace.
       */
      if (
        finalEndAt <= now &&
        ["active", "canceled_grace"].includes(status)
      ) {
        sub.status = "canceled_expired";
        sub.canceledAt = sub.canceledAt || now;
        sub.autoRenew = false;
      } else {
        sub.status = status;

        switch (status) {
          case "active":
            sub.paymentValidated = true;
            sub.canceledAt = null;
            break;

          case "pending_validation":
            sub.paymentValidated = false;
            sub.canceledAt = null;
            break;

          case "past_due":
            /*
             * No borramos paymentValidated.
             * El pago anterior pudo haber sido validado.
             */
            break;

          case "canceled_grace":
            sub.canceledAt = sub.canceledAt || now;
            sub.autoRenew = false;
            break;

          case "canceled_expired":
            sub.canceledAt = sub.canceledAt || now;
            sub.autoRenew = false;
            break;
        }
      }
    } else if (
      finalEndAt <= now &&
      ["active", "past_due", "canceled_grace"].includes(sub.status)
    ) {
      /*
       * Aunque el request no envíe status,
       * si las fechas actualizadas ya vencieron,
       * se persiste la expiración.
       */
      sub.status = "canceled_expired";
      sub.canceledAt = sub.canceledAt || now;
      sub.autoRenew = false;
    }

    /*
     * =========================================================
     * PROTECCIÓN CONTRA PERIODOS SUPERPUESTOS
     * =========================================================
     *
     * Si la suscripción va a quedar activa,
     * comprobamos que no exista otra activa
     * cuyo periodo se cruce.
     */
    if (sub.status === "active") {
      const checkStartAt =
        new Date(sub.startAt);

      const checkEndAt =
        new Date(sub.endAt);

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
                checkEndAt,
            },

            endAt: {
              [Op.gt]:
                checkStartAt,
            },
          },
        });

      if (overlappingSubscription) {
        return res.status(409).json({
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

    /*
     * Regla global:
     * nunca manejamos auto-renovación.
     */
    sub.autoRenew = false;

    await sub.save();

    await sub.reload({
      include: [
        {
          model: Plan,
          as: "plan",
        },
        {
          model: Client,
          as: "client",
        },
      ],
    });

    /*
     * Solo ejecutar estas acciones si realmente quedó activa.
     */
    if (sub.status === "active") {
      await cancelOverlappingActives(
        sub.clientId,
        sub.id
      );

      if (
        typeof autoEnrollSubscriberIntoEligibleEvents ===
        "function"
      ) {
        setImmediate(() => {
          autoEnrollSubscriberIntoEligibleEvents(
            sub.clientId
          ).catch((autoEnrollError) => {
            console.error(
              "Error auto-enrolando suscriptor:",
              autoEnrollError
            );
          });
        });
      }
    }

    return res.json({
      message: "Suscripción actualizada",
      subscription: sub,
    });
  } catch (err) {
    console.error("update error:", err);

    return res.status(500).json({
      message: "Error al actualizar suscripción",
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
exports.validatePayment = async (req, res) => {
  const transaction =
    await Subscription.sequelize.transaction();

  try {
    const subscriptionId =
      Number(req.params.id);

    if (
      !Number.isInteger(subscriptionId) ||
      subscriptionId <= 0
    ) {
      await transaction.rollback();

      return res.status(400).json({
        message:
          "ID de suscripción inválido",
      });
    }

    /*
     * Buscamos primero la suscripción.
     */
    let sub =
      await Subscription.findByPk(
        subscriptionId,
        {
          include: [
            {
              model: Plan,
              as: "plan",
              required: true,
            },
            {
              model: Client,
              as: "client",
              required: true,
            },
          ],

          transaction,
        }
      );

    if (!sub) {
      await transaction.rollback();

      return res.status(404).json({
        message:
          "Suscripción no encontrada",
      });
    }

    /*
     * Bloqueamos al cliente.
     *
     * Así create / validatePayment
     * no pueden ejecutarse simultáneamente
     * para el mismo cliente.
     */
    await Client.findByPk(
      sub.clientId,
      {
        transaction,
        lock: transaction.LOCK.UPDATE,
      }
    );

    /*
     * Volvemos a bloquear la suscripción
     * sin include.
     */
    sub =
      await Subscription.findByPk(
        subscriptionId,
        {
          transaction,
          lock: transaction.LOCK.UPDATE,
        }
      );

    if (!sub) {
      await transaction.rollback();

      return res.status(404).json({
        message:
          "Suscripción no encontrada",
      });
    }

    const now = new Date();

    const startAt =
      new Date(sub.startAt);

    const endAt =
      new Date(sub.endAt);

    if (
      Number.isNaN(startAt.getTime()) ||
      Number.isNaN(endAt.getTime())
    ) {
      await transaction.rollback();

      return res.status(400).json({
        message:
          "La suscripción tiene fechas inválidas",
      });
    }

    /*
     * =====================================================
     * 1. NO VALIDAR UNA SUSCRIPCIÓN YA VENCIDA
     * =====================================================
     */
    if (endAt <= now) {
      sub.status =
        "canceled_expired";

      sub.paymentValidated =
        false;

      sub.canceledAt =
        sub.canceledAt || now;

      sub.autoRenew =
        false;

      await sub.save({
        transaction,
      });

      await transaction.commit();

      return res.status(400).json({
        message:
          "No se puede validar el pago porque la suscripción ya venció",

        subscription: sub,
      });
    }

    /*
     * =====================================================
     * 2. SUSCRIPCIÓN EXPIRADA
     * =====================================================
     */
    if (
      sub.status ===
      "canceled_expired"
    ) {
      await transaction.rollback();

      return res.status(400).json({
        message:
          "No se puede validar una suscripción expirada",
      });
    }

    /*
     * =====================================================
     * 3. EVITAR DOBLE VALIDACIÓN
     * =====================================================
     */
    if (
      sub.status === "active" &&
      sub.paymentValidated === true
    ) {
      await transaction.rollback();

      return res.status(200).json({
        message:
          "El pago ya estaba validado y la suscripción ya está habilitada",

        subscription: sub,
      });
    }

    /*
     * =====================================================
     * 4. SOLO VALIDAR UNA INTENCIÓN VÁLIDA
     * =====================================================
     */
    if (
      sub.status !==
      "pending_validation" &&
      sub.paymentValidated !== false
    ) {
      await transaction.rollback();

      return res.status(409).json({
        message:
          "Esta suscripción no se encuentra pendiente de validación.",

        code:
          "SUBSCRIPTION_NOT_PENDING",
      });
    }

    /*
     * =====================================================
     * 5. SI VIENE DE CANCELACIÓN VOLUNTARIA
     * =====================================================
     *
     * Si la nueva empieza ahora y existe una
     * canceled_grace todavía vigente, terminamos
     * la anterior.
     *
     * IMPORTANTE:
     * Esto sucede SOLO cuando el nuevo pago
     * realmente fue validado.
     */
    if (startAt <= now) {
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
            ["endAt", "DESC"],
            ["id", "DESC"],
          ],
        });

      if (previousCanceled) {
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

    /*
     * =====================================================
     * 6. PROTECCIÓN CONTRA SOLAPAMIENTOS
     * =====================================================
     *
     * Un periodo se cruza con otro cuando:
     *
     * other.startAt < nueva.endAt
     * AND
     * other.endAt > nueva.startAt
     *
     * Esto permite:
     *
     * ACTUAL
     * -----31/08
     *
     * NUEVA
     *      31/08-----
     *
     * porque no hay overlap real.
     */
    const overlappingSubscription =
      await Subscription.findOne({
        where: {
          clientId:
            sub.clientId,

          id: {
            [Op.ne]:
              sub.id,
          },

          status: "active",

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
          ["startAt", "DESC"],
          ["id", "DESC"],
        ],
      });

    /*
     * Si existe una activa que se cruza
     * y la nueva es inmediata, NO vamos
     * a tener dos activas.
     *
     * La activa anterior termina ahora.
     */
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

    /*
     * Si la nueva es FUTURA y existe una activa
     * cuyo periodo realmente se cruza,
     * entonces es un error de consistencia.
     *
     * No activamos.
     */
    if (
      overlappingSubscription &&
      startAt > now
    ) {
      await transaction.rollback();

      return res.status(409).json({
        message:
          "La suscripción se cruza con otra suscripción activa.",

        code:
          "SUBSCRIPTION_DATE_OVERLAP",

        overlappingSubscriptionId:
          overlappingSubscription.id,
      });
    }

    /*
     * =====================================================
     * 7. VALIDAR PAGO
     * =====================================================
     *
     * Conservamos tu helper.
     */
    activateFromValidation(sub);

    sub.paymentValidated =
      true;

    sub.canceledAt =
      null;

    sub.autoRenew =
      false;

    await sub.save({
      transaction,
    });

    /*
     * =====================================================
     * 8. VERIFICACIÓN FINAL
     * =====================================================
     *
     * No debe existir otra suscripción activa
     * con fechas superpuestas.
     */
    const invalidOverlap =
      await Subscription.findOne({
        where: {
          clientId:
            sub.clientId,

          id: {
            [Op.ne]:
              sub.id,
          },

          status: "active",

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
          ["startAt", "DESC"],
          ["id", "DESC"],
        ],
      });

    if (invalidOverlap) {
      await transaction.rollback();

      return res.status(409).json({
        message:
          "No se puede activar la suscripción porque se superpone con otra.",

        code:
          "SUBSCRIPTION_OVERLAP_DETECTED",
      });
    }

    await transaction.commit();

    /*
     * =====================================================
     * 9. RECARGAR RELACIONES
     * =====================================================
     */
    sub =
      await Subscription.findByPk(
        subscriptionId,
        {
          include: [
            {
              model: Plan,
              as: "plan",
            },
            {
              model: Client,
              as: "client",
            },
          ],
        }
      );

    /*
     * =====================================================
     * 10. AUTO-ENROLAMIENTO
     * =====================================================
     *
     * SOLO si la suscripción YA comenzó.
     *
     * Si es una renovación futura,
     * todavía no debe otorgar beneficios.
     */
    const finalStartAt =
      new Date(sub.startAt);

    const finalEndAt =
      new Date(sub.endAt);

    const isCurrentlyEffective =
      sub.status === "active" &&
      sub.paymentValidated === true &&
      finalStartAt <= now &&
      finalEndAt > now;

    if (
      isCurrentlyEffective &&
      typeof autoEnrollSubscriberIntoEligibleEvents ===
      "function"
    ) {
      setImmediate(() => {
        autoEnrollSubscriberIntoEligibleEvents(
          sub.clientId
        ).catch(
          (autoEnrollError) => {
            console.error(
              "Error auto-enrolando suscriptor:",
              autoEnrollError
            );
          }
        );
      });
    }

    return res.status(200).json({
      message:
        finalStartAt > now
          ? "Pago validado. La renovación quedó programada para iniciar cuando termine la suscripción actual."
          : "Pago validado y suscripción activada",

      subscription: sub,

      isCurrentlyEffective,

      scheduled:
        finalStartAt > now,
    });

  } catch (err) {
    if (!transaction.finished) {
      await transaction.rollback();
    }

    console.error(
      "validatePayment error:",
      err
    );

    return res.status(500).json({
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