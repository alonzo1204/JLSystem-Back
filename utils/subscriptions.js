// utils/subscriptions.js
const { Op } = require("sequelize");
const { addInterval } = require("./subscriptionDate");
const Subscription = require("../models/subscription");
const Plan = require("../models/plan");

// Cancela otras activas/gracia al activar una nueva
async function cancelOverlappingActives(clientId, keepSubId) {
  const now = new Date();
  await Subscription.update(
    { status: "canceled", autoRenew: false, canceledAt: now },
    {
      where: {
        clientId,
        id: { [Op.ne]: keepSubId },
        status: { [Op.in]: ["active", "trial", "past_due"] },
        endAt: { [Op.gte]: now },
      },
    }
  );
}

function computePeriod(start, plan) {
  const end = addInterval(start, plan.interval, plan.intervalCount);
  return { start, end };
}

module.exports = { cancelOverlappingActives, computePeriod };
