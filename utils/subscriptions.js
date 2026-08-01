// utils/subscriptions.js
const Plan = require("../models/plan");

// utils/subscriptions.js

const { Op } = require("sequelize");

const { addInterval } = require("./subscriptionDate");

const Subscription = require("../models/subscription");

/**
 * Cancela inmediatamente otras suscripciones vigentes
 * cuando se activa una nueva.
 *
 * La suscripción indicada por keepSubId se conserva.
 */
async function cancelOverlappingActives(
  clientId,
  keepSubId,
  transaction = null
) {
  const now = new Date();

  if (!clientId) {
    throw new Error(
      "clientId es obligatorio para cancelar suscripciones solapadas"
    );
  }

  if (!keepSubId) {
    throw new Error(
      "keepSubId es obligatorio para conservar la suscripción actual"
    );
  }

  const [affectedRows] = await Subscription.update(
    {
      status: "canceled_expired",
      autoRenew: false,
      canceledAt: now,
    },
    {
      where: {
        clientId,

        id: {
          [Op.ne]: keepSubId,
        },

        status: {
          [Op.in]: [
            "active",
            "past_due",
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
    }
  );

  return affectedRows;
}

/**
 * Calcula la ventana temporal según el plan.
 */
function computePeriod(start, plan) {
  if (!plan) {
    throw new Error("El plan es obligatorio");
  }

  const parsedStart = new Date(start);

  if (Number.isNaN(parsedStart.getTime())) {
    throw new Error("La fecha de inicio es inválida");
  }

  if (!plan.interval) {
    throw new Error("El plan no tiene interval definido");
  }

  const intervalCount = Number(plan.intervalCount);

  if (
    !Number.isInteger(intervalCount) ||
    intervalCount <= 0
  ) {
    throw new Error(
      "El intervalCount del plan debe ser un entero positivo"
    );
  }

  const end = addInterval(
    parsedStart,
    plan.interval,
    intervalCount
  );

  return {
    start: parsedStart,
    end,
  };
}

module.exports = {
  cancelOverlappingActives,
  computePeriod,
};