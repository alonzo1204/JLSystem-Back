// Las tablas de MP04 y MP05 las crea sync() al arrancar o su migración. Hasta
// que existan, el resto del sistema debe funcionar como antes.
const sequelize = require("../db/connection");

require("../models/retroactiveBenefitSetting");
require("../models/subscriptionBenefitJob");
require("../models/subscriptionBenefitReview");
require("../models/eventModality");
require("../models/subscriptionBenefitAudit");
require("../models/subscriptionBenefitTaskState");
require("../models/subscriptionBenefitReviewResolution");
require("../models/subscriptionBenefitNotification");

const BENEFIT_TABLES = [
  "RetroactiveBenefitSettings",
  "SubscriptionBenefitJobs",
  "SubscriptionBenefitReviews",
  "EventModalities",
];
const ADMIN_TABLES = [
  ...BENEFIT_TABLES,
  "SubscriptionBenefitAudits",
  "SubscriptionBenefitTaskStates",
  "SubscriptionBenefitReviewResolutions",
  "SubscriptionBenefitNotifications",
];

function createCheck(tables) {
  let ready = false;

  // to_regclass devuelve NULL sin error: no aborta la transacción en curso
  const condition = tables
    .map((table) => `to_regclass('"${table}"') IS NOT NULL`)
    .join(" AND ");

  return async (transaction) => {
    if (ready) return true;

    try {
      const [rows] = await sequelize.query(`SELECT ${condition} AS ready`, {
        transaction,
      });
      ready = rows[0].ready === true;
    } catch (error) {
      ready = false;
    }

    return ready;
  };
}

module.exports = {
  // Retroactividad (MP04)
  isBenefitSchemaReady: createCheck(BENEFIT_TABLES),
  // Administración, auditoría y avisos (MP05)
  isBenefitAdminSchemaReady: createCheck(ADMIN_TABLES),
};
