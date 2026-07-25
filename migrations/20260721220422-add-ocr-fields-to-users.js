'use strict';

module.exports = {
  async up(queryInterface, Sequelize) {

    await queryInterface.addColumn('Users', 'ocrStatus', {
      type: Sequelize.STRING(20),
      allowNull: false,
      defaultValue: 'PENDING',
    });

    await queryInterface.addColumn('Users', 'validationStatus', {
      type: Sequelize.STRING(30),
      allowNull: false,
      defaultValue: 'PENDING',
    });

    await queryInterface.addColumn('Users', 'paymentNotificationId', {
      type: Sequelize.INTEGER,
      allowNull: true,
    });

    await queryInterface.addColumn('Users', 'ocrTransaction', {
      type: Sequelize.JSONB,
      allowNull: true,
    });

    await queryInterface.addColumn('Users', 'ocrError', {
      type: Sequelize.TEXT,
      allowNull: true,
    });

    await queryInterface.addColumn('Users', 'ocrStartedAt', {
      type: Sequelize.DATE,
      allowNull: true,
    });

    await queryInterface.addColumn('Users', 'ocrFinishedAt', {
      type: Sequelize.DATE,
      allowNull: true,
    });

    await queryInterface.addColumn('Users', 'ocrAttempts', {
      type: Sequelize.INTEGER,
      allowNull: false,
      defaultValue: 0,
    });

    await queryInterface.addColumn("Users", "matchScore", {
      type: Sequelize.DECIMAL(5, 2),
      allowNull: true,
    });

    await queryInterface.addColumn("Users", "matchedAt", {
      type: Sequelize.DATE,
      allowNull: true,
    });

    // Índices
    await queryInterface.addIndex('Users', ['ocrStatus'], {
      name: 'ix_users_ocrStatus',
    });

    await queryInterface.addIndex('Users', ['validationStatus'], {
      name: 'ix_users_validationStatus',
    });

    await queryInterface.addIndex('Users', ['paymentNotificationId'], {
      name: 'ix_users_paymentNotificationId',
    });



  },

  async down(queryInterface) {

    await queryInterface.removeIndex('Users', 'ix_users_paymentNotificationId');
    await queryInterface.removeIndex('Users', 'ix_users_validationStatus');
    await queryInterface.removeIndex('Users', 'ix_users_ocrStatus');

    await queryInterface.removeColumn('Users', 'matchedAt');
    await queryInterface.removeColumn('Users', 'matchScore');
    await queryInterface.removeColumn('Users', 'ocrFinishedAt');
    await queryInterface.removeColumn('Users', 'ocrStartedAt');
    await queryInterface.removeColumn('Users', 'ocrAttempts');
    await queryInterface.removeColumn('Users', 'ocrError');
    await queryInterface.removeColumn('Users', 'ocrTransaction');
    await queryInterface.removeColumn('Users', 'paymentNotificationId');
    await queryInterface.removeColumn('Users', 'validationStatus');
    await queryInterface.removeColumn('Users', 'ocrStatus');
  }
};