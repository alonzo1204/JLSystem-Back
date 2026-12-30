// utils/subscriptions.js
const Plan = require("../models/plan");

// utils/subscriptions.js


const { addInterval } = require("./subscriptionDate");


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
  computePeriod,
};