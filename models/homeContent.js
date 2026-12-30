const { DataTypes } = require("sequelize");
const sequelize = require("../db/connection");

// Fila única (id = 1): imágenes y eventos que se muestran en el home público
module.exports = sequelize.define(
  "HomeContent",
  {
    id: {
      type: DataTypes.INTEGER,
      primaryKey: true,
      autoIncrement: false,
      validate: { isIn: [[1]] },
    },
    bannerDesktopUrl: { type: DataTypes.TEXT, allowNull: false },
    bannerMobileUrl: { type: DataTypes.TEXT, allowNull: false },
    galleryImages: { type: DataTypes.JSONB, allowNull: false, defaultValue: [] },
    eventIds: { type: DataTypes.JSONB, allowNull: false, defaultValue: [] },
    updatedByAdminId: { type: DataTypes.INTEGER, allowNull: true },
  },
  { tableName: "HomeContents" }
);
