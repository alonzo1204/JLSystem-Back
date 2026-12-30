const { DataTypes } = require("sequelize");
const sequelize = require("../db/connection");

// Último cierre de una revisión. El historial completo está en la auditoría.
module.exports = sequelize.define(
  "SubscriptionBenefitReviewResolution",
  {
    reviewId: {
      type: DataTypes.INTEGER,
      primaryKey: true,
      autoIncrement: false,
    },
    status: { type: DataTypes.STRING(20), allowNull: false },
    adminId: { type: DataTypes.INTEGER, allowNull: true },
    note: { type: DataTypes.STRING(500), allowNull: false },
    resolvedAt: { type: DataTypes.DATE, allowNull: false },
    // Ocurrencias al cerrar: si después hay más, el caso reapareció
    occurrencesAtClosure: { type: DataTypes.INTEGER, allowNull: false },
  },
  { tableName: "SubscriptionBenefitReviewResolutions", timestamps: false }
);
