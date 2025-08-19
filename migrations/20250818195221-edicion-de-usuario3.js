// migrations/XXXXXXXXXXXX-add-unique-index-users-event-subid.js
"use strict";

module.exports = {
  async up(queryInterface, Sequelize) {
    // índice NO único para búsquedas rápidas por (eventId, dni)
    try {
      await queryInterface.addIndex("Users", ["eventId", "dni"], {
        name: "ix_users_eventId_dni",
        unique: false,
      });
    } catch (e) {}

    // índice ÚNICO por (eventId, subIdSnapshot) para idempotencia de auto-enroll
    await queryInterface.addIndex("Users", ["eventId", "subIdSnapshot"], {
      name: "ux_users_eventId_subIdSnapshot",
      unique: true,
    });
  },

  async down(queryInterface, Sequelize) {
    try {
      await queryInterface.removeIndex("Users", "ux_users_eventId_subIdSnapshot");
    } catch (e) {}
    try {
      await queryInterface.removeIndex("Users", "ix_users_eventId_dni");
    } catch (e) {}
  },
};
