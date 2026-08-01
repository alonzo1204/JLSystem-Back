const { DataTypes } = require("sequelize");
const sequelize = require("../db/connection");
const Client = require("./client");
const Plan = require("./plan");

const Subscription = sequelize.define(
  "Subscription",
  {
    status: {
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

    startAt: {
      type: DataTypes.DATE,
      allowNull: false,
    },

    endAt: {
      type: DataTypes.DATE,
      allowNull: false,
    },

    autoRenew: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: true,
    },

    canceledAt: {
      type: DataTypes.DATE,
      allowNull: true,
    },

    notes: {
      type: DataTypes.TEXT,
      allowNull: true,
    },

    paymentValidated: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: false,
    },

    receiptImageUrl: {
      type: DataTypes.STRING(2048),
      allowNull: true,
    },

    // =====================================================
    // BENEFICIO DE DUPLICIDAD
    // =====================================================

    /**
     * Cantidad máxima de eventos donde puede aplicar la duplicidad.
     *
     * Mensual: 1
     * Trimestral: 3
     * Semestral: 6
     * Anual: 12
     */
    duplicationLimit: {
      type: DataTypes.INTEGER,
      allowNull: false,
      defaultValue: 0,
      validate: {
        min: 0,
        max: 12,
      },
    },

    /**
     * Cantidad de duplicidades activas consumidas.
     *
     * No cuenta registros REVERTED.
     */
    duplicationUsed: {
      type: DataTypes.INTEGER,
      allowNull: false,
      defaultValue: 0,
      validate: {
        min: 0,
        max: 12,
      },
    },

    /**
     * Historial completo de duplicaciones.
     *
     * Ejemplo:
     * [
     *   {
     *     usageNumber: 1,
     *     eventId: 31,
     *     originalUserId: 504,
     *     bonusUserId: 721,
     *     ticketsDuplicated: 1,
     *     status: "APPLIED",
     *     appliedAt: "2026-08-01T04:30:00.000Z",
     *     revertedAt: null,
     *     revertedReason: null
     *   }
     * ]
     */
    duplicationLog: {
      type: DataTypes.JSONB,
      allowNull: false,
      defaultValue: [],
      validate: {
        isValidDuplicationLog(value) {
          if (!Array.isArray(value)) {
            throw new Error("duplicationLog debe ser un arreglo");
          }
        },
      },
    },

    /**
     * Fecha del último uso activo del beneficio.
     */
    lastDuplicationAt: {
      type: DataTypes.DATE,
      allowNull: true,
    },
  },
  {
    timestamps: true,
    indexes: [
      {
        fields: ["clientId"],
      },
      {
        fields: ["planId"],
      },
      {
        fields: ["status"],
      },
    ],
  }
);

// Asociaciones
Client.hasMany(Subscription, {
  foreignKey: "clientId",
  as: "subscriptions",
});

Subscription.belongsTo(Client, {
  foreignKey: "clientId",
  as: "client",
});

Plan.hasMany(Subscription, {
  foreignKey: "planId",
  as: "subscriptions",
});

Subscription.belongsTo(Plan, {
  foreignKey: "planId",
  as: "plan",
});

module.exports = Subscription;