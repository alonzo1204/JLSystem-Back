const { DataTypes } = require("sequelize");
const sequelize = require("../db/connection");

// Importar modelos relacionados
const User = require("./user");
const Event = require("./event");

// Modelo Client
const Client = sequelize.define(
  "Client",
  {
    firstName: {
      type: DataTypes.STRING,
      allowNull: false,
    },
    lastName: {
      type: DataTypes.STRING,
      allowNull: false,
    },
    dni: {
      type: DataTypes.STRING(15),
      allowNull: false,
      unique: true,
    },
    email: {
      type: DataTypes.STRING,
      allowNull: false,
      unique: true,
      validate: {
        isEmail: true,
      },
    },
    phone: {
      type: DataTypes.STRING(20),
      allowNull: true,
    },
    password: {
      type: DataTypes.STRING,
      allowNull: false,
    },
    imageUrl: {
      type: DataTypes.STRING,
      allowNull: true,
    },
    isVerified: {
      type: DataTypes.BOOLEAN,
      defaultValue: false,
    },
    gender: {
      type: DataTypes.ENUM("M", "F", "Otro"),
      allowNull: true,
    },
    address: {
      type: DataTypes.STRING,
      allowNull: true,
    },
    birthday: {
      type: DataTypes.DATEONLY,
      allowNull: true,
    },
    notes: {
      type: DataTypes.TEXT,
      allowNull: true,
      defaultValue: "Notas del administrador para el cliente:",
    },
    isActive: {
      type: DataTypes.BOOLEAN,
      defaultValue: true,
    },
    deactivatedAt: {
      type: DataTypes.DATE,
      allowNull: true,
    },
    deactivationReason: {
      type: DataTypes.STRING(255),
      allowNull: true,
    }, 
    tempPasswordExpires: {
      type: DataTypes.DATE,
      allowNull: true,
    },
  },
  {
    timestamps: true,
  },


);

// Asociaciones
Client.hasMany(User, {
  foreignKey: "dni",
  sourceKey: "dni",
  constraints: false,
});

User.belongsTo(Client, {
  foreignKey: "dni",
  targetKey: "dni",
  constraints: false,
});

if (!User.associations.event) {
  User.belongsTo(Event, {
    foreignKey: "eventId",
    as: "event",
  });
}

module.exports = Client;
