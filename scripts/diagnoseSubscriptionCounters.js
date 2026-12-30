// Diagnóstico de SOLO LECTURA: suscripciones vigentes cuyo contador, historial
// y bonus reales no coinciden. No modifica nada.
//
//   node scripts/diagnoseSubscriptionCounters.js
require("dotenv").config();
const { Op } = require("sequelize");

const Subscription = require("../models/subscription");
const User = require("../models/user");
const {
  inspectSubscriptionUsage,
} = require("../services/subscriptionDuplication.service");

async function main() {
  const sequelize = Subscription.sequelize;

  try {
    const report = await sequelize.transaction(async (transaction) => {
      // PostgreSQL rechaza cualquier escritura dentro de esta transacción
      await sequelize.query("SET TRANSACTION READ ONLY", { transaction });

      const subscriptions = await Subscription.findAll({
        where: { paymentValidated: true, endAt: { [Op.gt]: new Date() } },
        order: [["id", "ASC"]],
        transaction,
      });

      const rows = [];

      for (const subscription of subscriptions) {
        const bonuses = await User.findAll({
          where: {
            isSubscriptionBonus: true,
            subscriptionIdAtPurchase: subscription.id,
          },
          attributes: ["id", "eventId"],
          transaction,
        });

        const usage = inspectSubscriptionUsage(subscription, bonuses);
        if (!usage.reasons.length) continue;

        rows.push({
          subscriptionId: Number(subscription.id),
          reasons: usage.reasons,
          duplicationLimit: subscription.duplicationLimit,
          duplicationUsed: usage.storedUsed,
          loggedEventIds: usage.activeUsages.map((e) => Number(e.eventId)),
          unrecordedEventIds: usage.unrecordedEventIds,
        });
      }

      return { reviewed: subscriptions.length, toReview: rows };
    });

    console.log(JSON.stringify(report, null, 2));
  } finally {
    await sequelize.close();
  }
}

main().catch((error) => {
  console.error("Diagnóstico fallido:", error.message);
  process.exitCode = 1;
});
