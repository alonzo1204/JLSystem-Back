const { DataTypes } = require("sequelize");
const sequelize = require("../db/connection");

// Una tarea por suscripción: evaluar las compras del evento actual cuando la
// suscripción se vuelve efectiva. PENDING -> RUNNING -> estado final.
module.exports = sequelize.define(
  "SubscriptionBenefitJob",
  {
    subscriptionId: { type: DataTypes.INTEGER, allowNull: false },
    source: { type: DataTypes.STRING(40), allowNull: false },
    // PENDING, RUNNING, DONE, REVIEW, SKIPPED, FAILED
    status: {
      type: DataTypes.STRING(20),
      allowNull: false,
      defaultValue: "PENDING",
    },
    runAt: { type: DataTypes.DATE, allowNull: false },
    // Inicio efectivo que originó la tarea; los reintentos no lo cambian
    effectiveAt: { type: DataTypes.DATE, allowNull: false },
    attempts: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
    leaseToken: { type: DataTypes.UUID, allowNull: true },
    leaseUntil: { type: DataTypes.DATE, allowNull: true },
    eventId: { type: DataTypes.INTEGER, allowNull: true },
    outcome: { type: DataTypes.STRING(60), allowNull: true },
    results: { type: DataTypes.JSONB, allowNull: false, defaultValue: [] },
    lastError: { type: DataTypes.TEXT, allowNull: true },
    finishedAt: { type: DataTypes.DATE, allowNull: true },
  },
  {
    tableName: "SubscriptionBenefitJobs",
    indexes: [
      {
        name: "ux_benefit_jobs_subscription",
        unique: true,
        fields: ["subscriptionId"],
      },
      { name: "ix_benefit_jobs_status_runAt", fields: ["status", "runAt"] },
    ],
  }
);
