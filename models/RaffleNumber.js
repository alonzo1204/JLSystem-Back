const { DataTypes, Model } = require("sequelize");
const sequelize = require("../db/connection");

class RaffleNumber extends Model {
  static associate(models) {
    RaffleNumber.belongsTo(models.User, {
      foreignKey: "userId",
      as: "user",
      onDelete: "SET NULL",
      onUpdate: "CASCADE",
    });

    RaffleNumber.belongsTo(models.Event, {
      foreignKey: "eventId",
      as: "event",
      onDelete: "CASCADE",
      onUpdate: "CASCADE",
    });
  }
}

RaffleNumber.init(
  {
    number: {
      type: DataTypes.STRING(20),
      allowNull: false,
    },

    code: {
      type: DataTypes.STRING(6),
      allowNull: true,
    },

    dni: {
      type: DataTypes.STRING(12),
      allowNull: true,
    },

    name: {
      type: DataTypes.STRING,
      allowNull: true,
    },

    email: {
      type: DataTypes.STRING,
      allowNull: true,
    },

    ticketIndex: {
      type: DataTypes.INTEGER,
      allowNull: true,
    },

    userId: {
      type: DataTypes.INTEGER,
      allowNull: true,
      references: {
        model: "Users",
        key: "id",
      },
    },

    eventId: {
      type: DataTypes.INTEGER,
      allowNull: false,
      references: {
        model: "Events",
        key: "id",
      },
    },

    sequence: {
      type: DataTypes.INTEGER,
      allowNull: true,
    },

    prefixIndex: {
      type: DataTypes.INTEGER,
      allowNull: true,
    },

    suffix: {
      type: DataTypes.INTEGER,
      allowNull: true,
    },

    blockNumber: {
      type: DataTypes.INTEGER,
      allowNull: true,
    },

    status: {
      type: DataTypes.ENUM(
        "AVAILABLE",
        "ASSIGNED",
        "VOID"
      ),
      allowNull: false,
      defaultValue: "AVAILABLE",
    },

    assignedAt: {
      type: DataTypes.DATE,
      allowNull: true,
    },

    voidedAt: {
      type: DataTypes.DATE,
      allowNull: true,
    },

    voidReason: {
      type: DataTypes.STRING(255),
      allowNull: true,
    },

    assignmentId: {
      type: DataTypes.UUID,
      allowNull: true,
    },
  },
  {
    sequelize,
    modelName: "RaffleNumber",
    tableName: "RaffleNumbers",
    underscored: false,
    timestamps: true,

    indexes: [
      {
        name: "raffle_numbers_event_number_unique",
        unique: true,
        fields: ["eventId", "number"],
      },
      {
        name: "raffle_numbers_event_sequence_unique",
        unique: true,
        fields: ["eventId", "sequence"],
      },
      {
        name: "raffle_numbers_event_status_index",
        fields: ["eventId", "status"],
      },
      {
        name: "raffle_numbers_event_user_index",
        fields: ["eventId", "userId"],
      },
      {
        name: "raffle_numbers_event_block_index",
        fields: ["eventId", "blockNumber"],
      },
      {
        name: "raffle_numbers_event_assignment_index",
        fields: ["eventId", "assignmentId"],
      },
    ],
  }
);

module.exports = RaffleNumber;