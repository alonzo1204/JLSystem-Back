// Las tablas de MP04 las crea sync() al arrancar o la migración. Hasta que
// existan, el resto del sistema debe funcionar como antes.
const sequelize = require("../db/connection");

require("../models/retroactiveBenefitSetting");
require("../models/subscriptionBenefitJob");
require("../models/subscriptionBenefitReview");
require("../models/eventModality");

let ready = false;

// to_regclass devuelve NULL sin error: no aborta la transacción en curso
async function isBenefitSchemaReady(transaction) {
  if (ready) return true;

  try {
    const [rows] = await sequelize.query(
      `SELECT to_regclass('"RetroactiveBenefitSettings"') IS NOT NULL
          AND to_regclass('"SubscriptionBenefitJobs"') IS NOT NULL
          AND to_regclass('"SubscriptionBenefitReviews"') IS NOT NULL
          AND to_regclass('"EventModalities"') IS NOT NULL AS ready`,
      { transaction }
    );
    ready = rows[0].ready === true;
  } catch (error) {
    ready = false;
  }

  return ready;
}

module.exports = { isBenefitSchemaReady };
