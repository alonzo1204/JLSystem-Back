const { DataTypes, Model } = require("sequelize");
const sequelize = require("../db/connection");
const Event = require("../models/event"); // 🔥 IMPORTANTE

class EntryPass extends Model {}

EntryPass.init(
  {
    eventId: {
      type: DataTypes.INTEGER,
      allowNull: false,
      field: "eventId",
    },

    userId: { type: DataTypes.INTEGER, allowNull: true, field: "userId" },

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
      allowNull: false,
      unique: true,
      field: "code",
    },

    status: {
      type: DataTypes.STRING(10),
      allowNull: false,
      defaultValue: "UNUSED",
      field: "status",
      // Valores esperados: UNUSED | USED | VOID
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
    underscored: false,
    timestamps: true,
  }
);

// 🔥🔥 REGISTRAMOS LA RELACIÓN AQUÍ (SIN static associate)
EntryPass.belongsTo(Event, {
  foreignKey: "eventId",
  as: "event",
});

Event.hasMany(EntryPass, {
  foreignKey: "eventId",
  as: "passes",
});


// ---- HOOK defensivo (lo mantienes igual) ----
EntryPass.beforeCreate((inst) => {
  if (!inst.userId && inst.userDni && /^[0-9]+$/.test(String(inst.userDni))) {
    inst.userId = Number(inst.userDni);
  }

  if (!inst.userDni && inst.userId != null) {
    inst.userDni = String(inst.userId);
  }
});

module.exports = EntryPass;
