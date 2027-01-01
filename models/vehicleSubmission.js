const { DataTypes } = require("sequelize");
const sequelize = require("../db/connection");

// Moto que un cliente pide publicar. Solo al aprobarla se crea el Vehicle que
// ve el público; aquí quedan los datos privados del vendedor.
const VehicleSubmission = sequelize.define(
  "VehicleSubmission",
  {
    clientId: {
      type: DataTypes.INTEGER,
      allowNull: false,
      references: { model: "Clients", key: "id" },
      onDelete: "CASCADE",
    },
    status: {
      type: DataTypes.STRING(20),
      allowNull: false,
      defaultValue: "PENDING",
      validate: { isIn: [["PENDING", "APPROVED", "REJECTED", "WITHDRAWN"]] },
    },
    // Sube con cada edición: el administrador solo resuelve la que tiene a la vista
    revision: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 1 },

    name: { type: DataTypes.STRING(120), allowNull: false },
    phone: { type: DataTypes.STRING(20), allowNull: false },
    brand: { type: DataTypes.STRING(60), allowNull: false },
    model: { type: DataTypes.STRING(80), allowNull: false },
    year: { type: DataTypes.INTEGER, allowNull: false },
    mileage: { type: DataTypes.INTEGER, allowNull: false },
    price: { type: DataTypes.DECIMAL(10, 2), allowNull: false },
    ownerCount: { type: DataTypes.INTEGER },
    district: { type: DataTypes.STRING(160), allowNull: false },
    paymentMethod: { type: DataTypes.STRING(40) },
    lastMaintenance: { type: DataTypes.DATEONLY },
    soat: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    technicalInspection: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    description: { type: DataTypes.TEXT },
    imgUrls: { type: DataTypes.ARRAY(DataTypes.TEXT), allowNull: false },

    rejectionReason: { type: DataTypes.STRING(500) },
    reviewedByAdminId: { type: DataTypes.INTEGER },
    reviewedAt: { type: DataTypes.DATE },
    // Vacío mientras el cliente no haya visto la respuesta en su perfil
    clientSeenAt: { type: DataTypes.DATE },
    vehicleId: {
      type: DataTypes.INTEGER,
      references: { model: "Vehicles", key: "id" },
      onDelete: "SET NULL",
    },
  },
  {
    tableName: "VehicleSubmissions",
    indexes: [
      { name: "ix_vehicle_submissions_status", fields: ["status", "id"] },
      { name: "ix_vehicle_submissions_client", fields: ["clientId"] },
    ],
  }
);

VehicleSubmission.associate = ({ Client, Vehicle }) => {
  VehicleSubmission.belongsTo(Client, { foreignKey: "clientId", as: "client" });
  VehicleSubmission.belongsTo(Vehicle, { foreignKey: "vehicleId", as: "vehicle" });
};

module.exports = VehicleSubmission;
