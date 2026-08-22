// services/autoEnroll.service.js

const { Op } = require("sequelize");

const Client = require("../models/client");
const User = require("../models/user");
const Event = require("../models/event");
const Plan = require("../models/plan");
const Subscription = require("../models/subscription");

const genCode = () =>
  Math.random().toString(36).slice(2, 8).toUpperCase();

/**
 * Helpers
 */
function pickLocation(c = {}) {
  const candidates = [
    c.address,
    c.location,
    c.address1,
    c.addressLine1,
    [c.street, c.city, c.district]
      .filter(Boolean)
      .join(", "),
  ]
    .map((v) =>
      typeof v === "string"
        ? v.trim()
        : ""
    )
    .filter(Boolean);

  return candidates[0] || "";
}

function eventUnitPrice(ev = {}) {
  const priceLike =
    ev.price ??
    ev.ticketPrice ??
    ev.amount ??
    ev.cost ??
    ev.basePrice ??
    0;

  const n = Number(priceLike);

  return Number.isFinite(n)
    ? n
    : 0;
}

/**
 * =========================================================
 * Enrola a TODOS los suscriptores vigentes en un evento dado
 * =========================================================
 */
async function autoEnrollSubscribersForEvent(eventId) {
  try {
    const event =
      await Event.findByPk(eventId);

    if (!event) {
      console.log(
        `[AUTO-ENROLL] Evento ${eventId} no encontrado`
      );

      return;
    }

    if (
      ![
        "subs_only",
        "subs_and_public",
      ].includes(event.accessType)
    ) {
      return;
    }

    const anchor =
      (event.autoEnrollAnchor ||
        "event_start") === "now"
        ? new Date()
        : new Date(event.startDate);

    if (
      Number.isNaN(anchor.getTime())
    ) {
      console.error(
        `[AUTO-ENROLL] Evento ${eventId} tiene una fecha inválida`
      );

      return;
    }

    /**
     * IMPORTANTE:
     * Las asociaciones Subscription -> Client
     * y Subscription -> Plan usan alias.
     */
    const subs =
      await Subscription.findAll({
        where: {
          startAt: {
            [Op.lte]: anchor,
          },

          endAt: {
            [Op.gt]: anchor,
          },

          status: {
            [Op.in]: [
              "active",
              "canceled_grace",
            ],
          },

          paymentValidated: true,
        },

        include: [
          {
            model: Client,
            as: "client",
            required: true,
          },

          {
            model: Plan,
            as: "plan",
            required: false,
          },
        ],
      });

    if (!subs.length) {
      console.log(
        `[AUTO-ENROLL] No hay suscriptores vigentes para evento ${eventId}`
      );

      return;
    }

    const now =
      new Date();

    const nowIso =
      now.toISOString();

    const ticketsForSub =
      Math.max(
        1,
        Number(
          event.ticketsPerSlot || 1
        )
      );

    const unit =
      eventUnitPrice(event);

    const totalPerUser =
      unit * ticketsForSub;

    const rows = subs
      .map((subscription) => {
        /**
         * CORREGIDO:
         * antes: subscription.Client
         * ahora: subscription.client
         */
        const client =
          subscription.client;

        if (
          !client ||
          !client.dni
        ) {
          return null;
        }

        const plan =
          subscription.plan;

        return {
          firstName:
            client.firstName || "",

          lastName:
            client.lastName || "",

          dni:
            String(client.dni),

          phone:
            client.phone || "",

          location:
            pickLocation(client),

          amountPaid:
            totalPerUser,

          partialAmountPaid:
            0,

          paymentImage:
            null,

          /**
           * Conservamos tu lógica actual:
           * si el evento tiene precio > 0,
           * el beneficio se registra como pagado.
           */
          hasPaid:
            unit > 0,

          status:
            true,

          ticketsBought:
            ticketsForSub,

          code:
            genCode(),

          eventId:
            event.id,

          isSubscriber:
            true,

          isFromSubscription:
            true,

          subsUpdatedAt:
            now,

          subIdSnapshot:
            subscription.id,

          autoNote:
            `Auto-inscrito por suscripción (plan: ${plan?.code ||
            plan?.name ||
            "—"
            }) el ${nowIso}. Evento: ${event.eventCode ||
            event.id
            }. Precio: ${unit}`,

          createdAt:
            now,

          updatedAt:
            now,
        };
      })
      .filter(Boolean);

    if (!rows.length) {
      return;
    }

    /**
     * Requiere índice UNIQUE(eventId, dni)
     * para que ignoreDuplicates funcione
     * correctamente como protección real.
     */
    await User.bulkCreate(
      rows,
      {
        ignoreDuplicates: true,
      }
    );

    console.log(
      `[AUTO-ENROLL] Evento ${eventId}: procesados ${rows.length} suscriptores`
    );
  } catch (error) {
    console.error(
      `[AUTO-ENROLL] Error auto-enrolando suscriptores para evento ${eventId}:`,
      error
    );

    throw error;
  }
}

/**
 * =========================================================
 * Enrola a UN cliente en todos los eventos elegibles
 * =========================================================
 */
async function autoEnrollSubscriberIntoEligibleEvents(
  clientId
) {
  try {
    const parsedClientId =
      Number(clientId);

    if (
      !Number.isInteger(
        parsedClientId
      ) ||
      parsedClientId <= 0
    ) {
      console.error(
        "[AUTO-ENROLL] clientId inválido:",
        clientId
      );

      return;
    }

    const client =
      await Client.findByPk(
        parsedClientId
      );

    if (
      !client ||
      !client.dni
    ) {
      console.log(
        `[AUTO-ENROLL] Cliente ${parsedClientId} no encontrado o sin DNI`
      );

      return;
    }

    const now =
      new Date();

    /**
     * Buscar SOLO una suscripción
     * realmente vigente en este momento.
     *
     * IMPORTANTE:
     * Una renovación futura puede tener
     * status active después de validar pago,
     * pero NO debe otorgar beneficios todavía.
     *
     * Por eso usamos:
     *
     * startAt <= now
     * endAt   > now
     */
    const sub =
      await Subscription.findOne({
        where: {
          clientId:
            parsedClientId,

          paymentValidated:
            true,

          startAt: {
            [Op.lte]:
              now,
          },

          endAt: {
            [Op.gt]:
              now,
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
            as: "plan",
            required: false,
          },
        ],

        order: [
          ["endAt", "DESC"],
          ["createdAt", "DESC"],
          ["id", "DESC"],
        ],
      });

    if (!sub) {
      console.log(
        `[AUTO-ENROLL] Cliente ${parsedClientId} no tiene suscripción vigente`
      );

      return;
    }

    /**
     * CORREGIDO:
     * ahora la relación es sub.plan
     */
    const plan =
      sub.plan;

    /**
     * Eventos a los que los suscriptores
     * pueden acceder.
     */
    const events =
      await Event.findAll({
        where: {
          accessType: {
            [Op.in]: [
              "subs_only",
              "subs_and_public",
            ],
          },
        },
      });

    if (!events.length) {
      console.log(
        "[AUTO-ENROLL] No existen eventos elegibles"
      );

      return;
    }

    const nowIso =
      now.toISOString();

    const rows = [];

    const subscriptionStart =
      new Date(sub.startAt);

    const subscriptionEnd =
      new Date(sub.endAt);

    if (
      Number.isNaN(
        subscriptionStart.getTime()
      ) ||
      Number.isNaN(
        subscriptionEnd.getTime()
      )
    ) {
      console.error(
        `[AUTO-ENROLL] Suscripción ${sub.id} tiene fechas inválidas`
      );

      return;
    }

    for (const ev of events) {
      const anchor =
        (ev.autoEnrollAnchor ||
          "event_start") ===
          "now"
          ? now
          : new Date(
            ev.startDate
          );

      if (
        Number.isNaN(
          anchor.getTime()
        )
      ) {
        console.warn(
          `[AUTO-ENROLL] Evento ${ev.id} ignorado por startDate inválido`
        );

        continue;
      }

      /**
       * El beneficio aplica solamente si
       * el evento cae dentro de la vigencia
       * de la suscripción.
       *
       * Usamos:
       *
       * start <= anchor < end
       *
       * para evitar que dos suscripciones
       * consecutivas sean consideradas vigentes
       * exactamente en el mismo endAt/startAt.
       */
      const subscriptionCoversEvent =
        subscriptionStart <=
        anchor &&
        anchor <
        subscriptionEnd;

      if (
        !subscriptionCoversEvent
      ) {
        continue;
      }

      const ticketsForSub =
        Math.max(
          1,
          Number(
            ev.ticketsPerSlot ||
            1
          )
        );

      const unit =
        eventUnitPrice(ev);

      const totalPerUser =
        unit *
        ticketsForSub;

      rows.push({
        firstName:
          client.firstName ||
          "",

        lastName:
          client.lastName ||
          "",

        dni:
          String(
            client.dni
          ),

        phone:
          client.phone ||
          "",

        location:
          pickLocation(
            client
          ),

        amountPaid:
          totalPerUser,

        partialAmountPaid:
          0,

        paymentImage:
          null,

        hasPaid:
          unit > 0,

        status:
          true,

        ticketsBought:
          ticketsForSub,

        code:
          genCode(),

        eventId:
          ev.id,

        isSubscriber:
          true,

        isFromSubscription:
          true,

        subsUpdatedAt:
          now,

        subIdSnapshot:
          sub.id,

        autoNote:
          `Auto-inscrito por suscripción (plan: ${plan?.code ||
          plan?.name ||
          "—"
          }) el ${nowIso}. Evento: ${ev.eventCode ||
          ev.id
          }. Precio: ${unit}`,

        createdAt:
          now,

        updatedAt:
          now,
      });
    }

    if (!rows.length) {
      console.log(
        `[AUTO-ENROLL] Cliente ${parsedClientId}: ningún evento cae dentro de su vigencia`
      );

      return;
    }

    /**
     * No genera duplicados si ya existe
     * el mismo DNI dentro del evento.
     */
    await User.bulkCreate(
      rows,
      {
        ignoreDuplicates:
          true,
      }
    );

    console.log(
      `[AUTO-ENROLL] Cliente ${parsedClientId}: procesados ${rows.length} eventos`
    );
  } catch (error) {
    console.error(
      `[AUTO-ENROLL] Error auto-enrolando cliente ${clientId}:`,
      error
    );

    throw error;
  }
}

module.exports = {
  autoEnrollSubscribersForEvent,
  autoEnrollSubscriberIntoEligibleEvents,
};