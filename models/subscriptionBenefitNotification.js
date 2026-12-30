const { DataTypes } = require("sequelize");
const sequelize = require("../db/connection");

// Bandeja de salida: un aviso por bonus, guardado en la misma transacción que
// lo concede. PENDING -> SENDING -> SENT, FAILED, SKIPPED o UNCERTAIN.
module.exports = sequelize.define(
  "SubscriptionBenefitNotification",
  {
    bonusUserId: { type: DataTypes.INTEGER, allowNull: false },
    purchaseId: { type: DataTypes.INTEGER, allowNull: false },
    eventId: { type: DataTypes.INTEGER, allowNull: false },
    clientId: { type: DataTypes.INTEGER, allowNull: false },
    status: {
      type: DataTypes.STRING(20),
      allowNull: false,
      defaultValue: "PENDING",
    },
    runAt: { type: DataTypes.DATE, allowNull: false },
    attempts: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
    leaseToken: { type: DataTypes.UUID, allowNull: true },
    leaseUntil: { type: DataTypes.DATE, allowNull: true },
    lastError: { type: DataTypes.STRING(500), allowNull: true },
    sentAt: { type: DataTypes.DATE, allowNull: true },
  },
  {
    tableName: "SubscriptionBenefitNotifications",
    indexes: [
      {
        name: "ux_benefit_notifications_bonus",
        unique: true,
        fields: ["bonusUserId"],
      },
      {
        name: "ix_benefit_notifications_status_runAt",
        fields: ["status", "runAt"],
      },
    ],
  }
);
