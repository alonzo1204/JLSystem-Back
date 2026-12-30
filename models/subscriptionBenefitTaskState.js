const { DataTypes } = require("sequelize");
const sequelize = require("../db/connection");

// Avance y autorización de una tarea. Solo vale para el inicio efectivo
// (effectiveAt) con el que se creó: reactivar la suscripción lo invalida.
module.exports = sequelize.define(
  "SubscriptionBenefitTaskState",
  {
    jobId: {
      type: DataTypes.INTEGER,
      primaryKey: true,
      autoIncrement: false,
    },
    effectiveAt: { type: DataTypes.DATE, allowNull: false },
    eventId: { type: DataTypes.INTEGER, allowNull: false },
    // Última compra evaluada en la pasada actual; null al empezar
    lastPurchaseId: { type: DataTypes.INTEGER, allowNull: true },
    evaluated: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
    applied: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
    // Fallos técnicos de la pasada actual
    failed: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
    // Reintento autorizado por un administrador para eventId
    authorizedByAdminId: { type: DataTypes.INTEGER, allowNull: true },
    authorizedAt: { type: DataTypes.DATE, allowNull: true },
  },
  { tableName: "SubscriptionBenefitTaskStates" }
);
