const { DataTypes } = require("sequelize");
const sequelize = require("../db/connection");

// Registro de solo inserción de las decisiones administrativas. Sin datos
// personales: identifica compras, suscripciones y tareas por su id.
module.exports = sequelize.define(
  "SubscriptionBenefitAudit",
  {
    action: { type: DataTypes.STRING(40), allowNull: false },
    // null: lo registró el sistema
    adminId: { type: DataTypes.INTEGER, allowNull: true },
    eventId: { type: DataTypes.INTEGER, allowNull: true },
    targetType: { type: DataTypes.STRING(20), allowNull: false },
    targetId: { type: DataTypes.INTEGER, allowNull: true },
    reason: { type: DataTypes.STRING(500), allowNull: true },
    details: { type: DataTypes.JSONB, allowNull: false, defaultValue: {} },
  },
  {
    tableName: "SubscriptionBenefitAudits",
    indexes: [
      {
        name: "ix_benefit_audits_target",
        fields: ["targetType", "targetId"],
      },
      { name: "ix_benefit_audits_event", fields: ["eventId"] },
    ],
  }
);
