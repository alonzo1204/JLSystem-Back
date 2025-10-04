const { DataTypes, Model } = require("sequelize");
const sequelize = require("../db/connection");

class EntryPass extends Model {
  static associate(models) {
    // Cada EntryPass pertenece a un Event
    EntryPass.belongsTo(models.Event, {
      as: "event",
      foreignKey: "eventId",
      targetKey: "id",
    });
  }
}

EntryPass.init(
  {
    eventId: { type: DataTypes.INTEGER, allowNull: false, field: "eventId" },

    // Guardaremos el DNI también aquí si es numérico (según tu controller)
    userId: { type: DataTypes.INTEGER, allowNull: true, field: "userId" },

    // 👇 clave para tu caso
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
    }, // UNUSED | USED | VOID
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
    tableName: "EntryPasses", // 👈 nombre real de la tabla
    underscored: false, // 👈 mantenemos camelCase (userDni)
    timestamps: true,
  }
);

// Hook defensivo: si viene uno de los dos, completa el otro
EntryPass.beforeCreate((inst) => {
  if (!inst.userId && inst.userDni && /^[0-9]+$/.test(String(inst.userDni))) {
    inst.userId = Number(inst.userDni);
  }
  if (!inst.userDni && inst.userId != null) {
    inst.userDni = String(inst.userId);
  }
});

module.exports = EntryPass;
