const { DataTypes, Model } = require("sequelize");
const sequelize = require("../db/connection");
const Event = require("./event"); // 👈 necesario para asociar

class EntryPass extends Model {}

EntryPass.init(
  {
    eventId: {
      type: DataTypes.INTEGER,
      allowNull: false,
      field: "eventId",
    },

    userId: {
      type: DataTypes.INTEGER,
      allowNull: true,
      field: "userId",
    },

    userDni: {
      type: DataTypes.STRING(12),
      allowNull: true,
      field: "userDni",
    },

    purchaseId: {
      type: DataTypes.INTEGER,
      allowNull: true,
      field: "purchaseId",
    },

    code: {
      type: DataTypes.STRING(80),
      unique: true,
      allowNull: false,
      field: "code",
    },

    status: {
      type: DataTypes.STRING(10),
      allowNull: false,
      defaultValue: "UNUSED",
      field: "status",
    },

    usedAt: { type: DataTypes.DATE, allowNull: true, field: "usedAt" },
    usedBy: { type: DataTypes.INTEGER, allowNull: true, field: "usedBy" },

    deviceInfo: { type: DataTypes.JSONB, allowNull: true, field: "deviceInfo" },

    notes: { type: DataTypes.TEXT, allowNull: true, field: "notes" },

    qrUrl: { type: DataTypes.TEXT, allowNull: true, field: "qrUrl" },

    createdAt: { type: DataTypes.DATE, allowNull: false, field: "createdAt" },
    updatedAt: { type: DataTypes.DATE, allowNull: false, field: "updatedAt" },
  },
  {
    sequelize,
    modelName: "EntryPass",
    tableName: "EntryPasses",
    timestamps: true,
    underscored: false,
  }
);

// 🔥 ASOCIACIÓN CORRECTA (esta era CLAVE)
EntryPass.belongsTo(Event, {
  as: "event",
  foreignKey: "eventId",
  targetKey: "id",
});

// Hook defensivo
EntryPass.beforeCreate((inst) => {
  if (!inst.userId && inst.userDni && /^[0-9]+$/.test(String(inst.userDni))) {
    inst.userId = Number(inst.userDni);
  }
  if (!inst.userDni && inst.userId != null) {
    inst.userDni = String(inst.userId);
  }
});

module.exports = EntryPass;
