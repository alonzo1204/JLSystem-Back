"use strict";

const TABLE = { tableName: "Events", schema: "public" };
// Si tu tabla es en minúsculas: { tableName: "events", schema: "public" }
// O si usas otro schema: { tableName: "Events", schema: "tu_schema" }

module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.addColumn(TABLE, "accessType", {
      type: Sequelize.STRING(20),
      allowNull: false,
      defaultValue: "public", // 'public' | 'subs_and_public' | 'subs_only'
    });

    await queryInterface.addColumn(TABLE, "autoEnrollAnchor", {
      type: Sequelize.STRING(20),
      allowNull: false,
      defaultValue: "event_start", // 'event_start' | 'now'
    });
  },

  async down(queryInterface) {
    await queryInterface.removeColumn(TABLE, "autoEnrollAnchor");
    await queryInterface.removeColumn(TABLE, "accessType");
  },
};
