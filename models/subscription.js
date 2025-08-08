const { DataTypes } = require("sequelize");
const sequelize = require("../db/connection");
const Client = require("./client");
const Plan = require("./plan");

const Subscription = sequelize.define("Subscription", {
  status: {
    type: DataTypes.ENUM("active","past_due","canceled","expired","trial"),
    allowNull: false,
    defaultValue: "active"
  },
  startAt: { type: DataTypes.DATE, allowNull: false },
  endAt:   { type: DataTypes.DATE, allowNull: false },
  autoRenew: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
  canceledAt: { type: DataTypes.DATE, allowNull: true },
  notes: { type: DataTypes.TEXT, allowNull: true }
}, { timestamps: true });

// Asociaciones (usa guards si no tienes models/index.js)
Client.hasMany(Subscription, { foreignKey: "clientId" });
Subscription.belongsTo(Client, { foreignKey: "clientId" });

Plan.hasMany(Subscription, { foreignKey: "planId" });
Subscription.belongsTo(Plan, { foreignKey: "planId" });

module.exports = Subscription;
