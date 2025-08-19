const { DataTypes } = require("sequelize");
const sequelize = require("../db/connection");
const Client = require("./client");
const Plan = require("./plan");

const Subscription = sequelize.define(
  "Subscription",
  {
    status: {
      // Nota: 'trial' eliminado del código. Si queda en la definición de la BD, no lo uses.
      type: DataTypes.ENUM(
        "pending_validation",
        "active",
        "past_due",
        "canceled_grace",
        "canceled_expired"
      ),
      allowNull: false,
      defaultValue: "pending_validation",
    },
    startAt: { type: DataTypes.DATE, allowNull: false },
    endAt: { type: DataTypes.DATE, allowNull: false },
    autoRenew: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: true,
    },
    canceledAt: { type: DataTypes.DATE, allowNull: true },
    notes: { type: DataTypes.TEXT, allowNull: true },
    paymentValidated: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: false,
    },
    receiptImageUrl: { type: DataTypes.STRING(2048), allowNull: true },
  },
  { timestamps: true }
);

// Asociaciones
Client.hasMany(Subscription, { foreignKey: "clientId" });
Subscription.belongsTo(Client, { foreignKey: "clientId" });

Plan.hasMany(Subscription, { foreignKey: "planId" });
Subscription.belongsTo(Plan, { foreignKey: "planId" });

module.exports = Subscription;
