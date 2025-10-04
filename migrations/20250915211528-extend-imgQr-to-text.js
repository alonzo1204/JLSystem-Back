// migrations/20250910-extend-imgQr-to-text.js
'use strict';
module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.changeColumn('Users', 'imgQr', {
      type: Sequelize.TEXT, allowNull: true,
      comment: 'Lista de URLs de PDF de tickets, separadas por coma'
    });
  },
  async down(queryInterface, Sequelize) {
    await queryInterface.changeColumn('Users', 'imgQr', {
      type: Sequelize.STRING(255), allowNull: true
    });
  }
};
