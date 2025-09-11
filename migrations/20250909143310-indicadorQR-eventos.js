/* 'use strict';

module.exports = {
  async up(queryInterface, Sequelize) {
    // Ajusta a 'qrEnabled' si tu modelo NO usa underscored
    await queryInterface.addColumn('Events', 'qrEnabled', {
      type: Sequelize.BOOLEAN,
      allowNull: false,
      defaultValue: false,
    });

    // Comentario (opcional)
    await queryInterface.sequelize.query(
      "COMMENT ON COLUMN Events.qrEnabled IS 'Permite emisión y validación de QR de acceso'"
    );
  },

  async down(queryInterface, Sequelize) {
    await queryInterface.removeColumn('Events', 'qrEnabled');
  }
};
 */


'use strict';

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up (queryInterface, Sequelize) {
    /**
     * Add altering commands here.
     *
     * Example:
     * await queryInterface.createTable('users', { id: Sequelize.INTEGER });
     */
  },

  async down (queryInterface, Sequelize) {
    /**
     * Add reverting commands here.
     *
     * Example:
     * await queryInterface.dropTable('users');
     */
  }
};
