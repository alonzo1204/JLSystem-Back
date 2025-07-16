"use strict";

module.exports = {
  up: async (queryInterface, Sequelize) => {
    await queryInterface.addColumn("Vehicles", "description", {
      type: Sequelize.TEXT,
      allowNull: true, // o false si deseas forzarlo
    });
  },

  down: async (queryInterface, Sequelize) => {
    await queryInterface.removeColumn("Vehicles", "description");
  },
};
