const { DataTypes } = require("sequelize");
const sequelize = require("../db/connection");

// Casos que un administrador debe revisar. Los fallos técnicos quedan en
// SubscriptionBenefitJobs.
module.exports = sequelize.define(
  "SubscriptionBenefitReview",
  {
    purchaseId: { type: DataTypes.INTEGER, allowNull: false },
    reason: { type: DataTypes.STRING(60), allowNull: false },
    source: { type: DataTypes.STRING(40), allowNull: false },
    subscriptionId: { type: DataTypes.INTEGER, allowNull: true },
    eventId: { type: DataTypes.INTEGER, allowNull: true },
    status: {
      type: DataTypes.STRING(20),
      allowNull: false,
      defaultValue: "OPEN",
    },
    occurrences: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 1 },
  },
  {
    tableName: "SubscriptionBenefitReviews",
    indexes: [
      {
        name: "ux_benefit_reviews_purchase_reason",
        unique: true,
        fields: ["purchaseId", "reason"],
      },
      { name: "ix_benefit_reviews_status", fields: ["status"] },
    ],
  }
);
