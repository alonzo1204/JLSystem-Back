'use strict';

module.exports = {
  async up(queryInterface, Sequelize) {
    // Tabla por defecto pluralizada: "Subscriptions"
    await queryInterface.addColumn('Subscriptions', 'receiptImageUrl', {
      type: Sequelize.STRING(2048),
      allowNull: true,
      comment: 'URL del comprobante de pago para esta suscripción',
    });
    // Opcional: si usabas otro nombre antes, puedes mantener ambos unos sprints y luego limpiar
    // await queryInterface.addColumn('Subscriptions', 'paymentImageUrl', { ... });
  },

  async down(queryInterface, Sequelize) {
    await queryInterface.removeColumn('Subscriptions', 'receiptImageUrl');
    // await queryInterface.removeColumn('Subscriptions', 'paymentImageUrl');
  }
};
