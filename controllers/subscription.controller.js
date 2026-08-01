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

/**
 * Crear suscripción: queda pendiente de validación
 */
exports.create = async (req, res) => {
  try {
    const {
      clientId,
      planId,
      planCode,
      startAt,
      autoRenew = true,
    } = req.body;

    if (!clientId) {
      return res.status(400).json({
        message: "clientId es obligatorio",
      });
    }

    if (!planId && !planCode) {
      return res.status(400).json({
        message: "Debe enviar planId o planCode",
      });
    }

    const receiptUrl =
      req.body?.receiptImageUrl ??
      req.body?.paymentImageUrl ??
      req.body?.imgUrl ??
      null;

    const client = await Client.findByPk(clientId);

    if (!client) {
      return res.status(404).json({
        message: "Cliente no encontrado",
      });
    }

    const isVerified =
      client.isVerified === true ||
      client.verified === true ||
      client.emailVerified === true ||
      client.accountVerified === true ||
      Boolean(client.verifiedAt);

    if (!isVerified) {
      return res.status(403).json({
        message:
          "La cuenta del cliente no está verificada. Por favor verifique su cuenta para continuar.",
        code: "CLIENT_NOT_VERIFIED",
      });
    }

    const plan = planId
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

    if (!plan) {
      return res.status(404).json({
        message: "Plan no encontrado o inactivo",
      });
    }

    const start = startAt ? new Date(startAt) : new Date();

    if (Number.isNaN(start.getTime())) {
      return res.status(400).json({
        message: "La fecha startAt no es válida",
      });
    }

    const end = addInterval(
      start,
      plan.interval,
      plan.intervalCount
    );

    if (!(end instanceof Date) || Number.isNaN(end.getTime())) {
      return res.status(500).json({
        message: "No se pudo calcular la fecha final de la suscripción",
      });
    }

    if (end <= start) {
      return res.status(400).json({
        message: "La fecha final debe ser posterior a la fecha de inicio",
      });
    }

    const sub = await Subscription.create({
      clientId: client.id,
      planId: plan.id,
      startAt: start,
      endAt: end,
      status: "pending_validation",
      paymentValidated: false,
      autoRenew: Boolean(autoRenew),
      canceledAt: null,
      receiptImageUrl: receiptUrl,
    });

    // El correo no debe deshacer ni invalidar una suscripción ya creada.
    try {
      await sendSubscriptionEmail(client, plan, sub);
    } catch (mailErr) {
      console.error(
        "La suscripción se creó, pero falló el correo:",
        mailErr
      );
    }

    return res.status(201).json({
      message: "Suscripción creada (pendiente de validación)",
      subscription: sub,
    });
  } catch (err) {
    console.error("create error:", err);

    return res.status(500).json({
      message: "Error al crear suscripción",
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
exports.getActiveByClient = async (req, res) => {
  try {
    const clientId = Number(req.params.id);

    if (!Number.isInteger(clientId) || clientId <= 0) {
      return res.status(400).json({
        message: "ID de cliente inválido",
      });
    }

    const now = new Date();

    /*
     * Primero persiste la expiración de cualquier suscripción
     * que ya haya alcanzado su endAt.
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

    const sub = await Subscription.findOne({
      where: {
        clientId,

        startAt: {
          [Op.lte]: now,
        },

        endAt: {
          [Op.gt]: now,
        },

        status: {
          [Op.in]: [
            "active",
            "canceled_grace",
          ],
        },
      },

      include: [
        {
          model: Plan,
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
        message: "Sin suscripción vigente",
      });
    }

    return res.json(sub);
  } catch (err) {
    console.error("getActiveByClient error:", err);

    return res.status(500).json({
      message: "Error al obtener suscripción",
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
          required: false,
        },
        {
          model: Plan,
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
      include: [Client, Plan],
    });

    if (sub.Client?.email) {
      try {
        await sendCancellationEmail(
          sub.Client,
          sub.Plan,
          sub
        );
      } catch (mailErr) {
        /*
         * El error del correo no debe revertir
         * una cancelación ya guardada.
         */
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
  try {
    const { id } = req.params;

    const subscriptionId = Number(id);

    if (!Number.isFinite(subscriptionId)) {
      return res.status(400).json({
        message: "ID de suscripción inválido",
      });
    }

    const newReceiptUrl =
      req.body?.receiptImageUrl ??
      req.body?.paymentImageUrl ??
      req.body?.imgUrl ??
      undefined;

    const sub = await Subscription.findByPk(subscriptionId, {
      include: [
        {
          model: Plan,
          required: true,
        },
      ],
    });

    if (!sub) {
      return res.status(404).json({
        message: "Suscripción no encontrada",
      });
    }

    if (!sub.Plan) {
      return res.status(400).json({
        message: "La suscripción no tiene un plan válido vinculado",
      });
    }

    if (!sub.Plan.isActive) {
      return res.status(400).json({
        message: "No se puede renovar porque el plan está inactivo",
      });
    }

    const now = new Date();
    const currentEndAt = new Date(sub.endAt);

    if (Number.isNaN(currentEndAt.getTime())) {
      return res.status(400).json({
        message: "La suscripción tiene una fecha endAt inválida",
      });
    }

    /*
     * Si la suscripción todavía está vigente:
     * la renovación empieza cuando termine.
     *
     * Si ya venció:
     * la renovación empieza ahora.
     */
    const baseStart =
      currentEndAt > now
        ? currentEndAt
        : now;

    const newEnd = addInterval(
      baseStart,
      sub.Plan.interval,
      sub.Plan.intervalCount
    );

    if (!(newEnd instanceof Date) || Number.isNaN(newEnd.getTime())) {
      return res.status(500).json({
        message: "No se pudo calcular la fecha final de la renovación",
      });
    }

    if (newEnd <= baseStart) {
      return res.status(400).json({
        message: "La nueva fecha final debe ser posterior a la fecha de inicio",
      });
    }

    sub.startAt = baseStart;
    sub.endAt = newEnd;
    sub.status = "pending_validation";
    sub.paymentValidated = false;
    sub.autoRenew = true;
    sub.canceledAt = null;

    if (typeof newReceiptUrl !== "undefined") {
      sub.receiptImageUrl = newReceiptUrl || null;
    }

    await sub.save();

    await sub.reload({
      include: [Plan, Client],
    });

    return res.json({
      message: "Renovación creada (pendiente de validación)",
      subscription: sub,
    });
  } catch (err) {
    console.error("renew error:", err);

    return res.status(500).json({
      message: "Error al renovar suscripción",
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
      String(req.query.order).toUpperCase() === "ASC"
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
exports.listClientsWithSubscriptions = async (req, res) => {
  try {
    const activeSubs = await Subscription.findAll({
      where: {
        status: "active",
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

      order: [["startAt", "DESC"]],
    });

    console.log("Total activas:", activeSubs.length);

    return res.status(200).json(activeSubs);
  } catch (err) {
    console.error("listClientsWithSubscriptions error:", err);

    return res.status(500).json({
      message: "Error al listar suscripciones activas",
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
        ["createdAt", "ASC"],
        ["startAt", "ASC"],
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
      include: [Plan, Client],
    });

    if (!sub) {
      return res.status(404).json({
        message: "Suscripción no encontrada",
      });
    }

    const now = new Date();
    let resolvedPlan = sub.Plan;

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
      sub.autoRenew = autoRenew;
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

    await sub.save();

    await sub.reload({
      include: [Plan, Client],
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
  try {
    const subscriptionId = Number(req.params.id);

    if (!Number.isInteger(subscriptionId) || subscriptionId <= 0) {
      return res.status(400).json({
        message: "ID de suscripción inválido",
      });
    }

    let sub = await Subscription.findByPk(subscriptionId, {
      include: [
        {
          model: Plan,
          required: true,
        },
        {
          model: Client,
          required: true,
        },
      ],
    });

    if (!sub) {
      return res.status(404).json({
        message: "Suscripción no encontrada",
      });
    }

    const now = new Date();
    const startAt = new Date(sub.startAt);
    const endAt = new Date(sub.endAt);

    if (
      Number.isNaN(startAt.getTime()) ||
      Number.isNaN(endAt.getTime())
    ) {
      return res.status(400).json({
        message:
          "La suscripción tiene fechas inválidas",
      });
    }

    /*
     * Si la fecha final ya pasó, primero persistimos
     * el estado correcto en la base de datos.
     */
    if (endAt <= now) {
      sub.status = "canceled_expired";
      sub.paymentValidated = false;
      sub.canceledAt = sub.canceledAt || now;
      sub.autoRenew = false;

      await sub.save();

      return res.status(400).json({
        message:
          "No se puede validar el pago porque la suscripción ya venció",
        subscription: sub,
      });
    }

    /*
     * Una suscripción cancelada y expirada
     * tampoco puede volver a activarse.
     */
    if (sub.status === "canceled_expired") {
      return res.status(400).json({
        message:
          "No se puede validar una suscripción expirada",
      });
    }

    /*
     * Evita validar dos veces el mismo pago.
     */
    if (
      sub.status === "active" &&
      sub.paymentValidated === true
    ) {
      return res.json({
        message:
          "El pago ya estaba validado y la suscripción ya está activa",
        subscription: sub,
      });
    }

    /*
     * Activa y marca el pago como validado.
     * Conservamos tu utilidad actual.
     */
    activateFromValidation(sub);

    sub.paymentValidated = true;
    sub.canceledAt = null;

    await sub.save();

    /*
     * Cancela otras suscripciones activas
     * que se crucen con esta.
     */
    await cancelOverlappingActives(
      sub.clientId,
      sub.id
    );

    await sub.reload({
      include: [Plan, Client],
    });

    /*
     * El auto-enrolamiento se ejecuta después
     * de guardar correctamente la suscripción.
     */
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

    return res.json({
      message:
        "Pago validado y suscripción activada",
      subscription: sub,
    });
  } catch (err) {
    console.error("validatePayment error:", err);

    return res.status(500).json({
      message: "Error al validar pago",
    });
  }
};