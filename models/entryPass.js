const { DataTypes, Model } = require("sequelize");
const sequelize = require("../db/connection");

class EntryPass extends Model { }

EntryPass.init(
  {
    eventId: { type: DataTypes.INTEGER, allowNull: false },
    userId: { type: DataTypes.INTEGER, allowNull: true },
    userDni: { type: DataTypes.STRING(12), allowNull: true },
    purchaseId: { type: DataTypes.INTEGER, allowNull: true },
    code: { type: DataTypes.STRING(80), unique: true, allowNull: false },
    status: { type: DataTypes.STRING(10), defaultValue: "UNUSED" },
    usedAt: { type: DataTypes.DATE, allowNull: true },
    usedBy: { type: DataTypes.INTEGER, allowNull: true },
    deviceInfo: { type: DataTypes.JSONB, allowNull: true },
    notes: { type: DataTypes.TEXT, allowNull: true },
    qrUrl: { type: DataTypes.TEXT, allowNull: true },
  },
  {
    sequelize,
    modelName: "EntryPass",
    tableName: "EntryPasses",
    timestamps: true,
  }
);

// Hook defensivo
EntryPass.beforeCreate((inst) => {
  if (!inst.userId && /^[0-9]+$/.test(inst.userDni || "")) {
    inst.userId = Number(inst.userDni);
  }
  if (!inst.userDni && inst.userId != null) {
    inst.userDni = String(inst.userId);
  }
});

module.exports = EntryPass;
