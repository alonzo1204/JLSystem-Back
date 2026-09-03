'use strict';

module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.addColumn(
      'Users',
      'subscriptionBenefitMode',
      {
        type: Sequelize.STRING(20),
        allowNull: false,
        defaultValue: 'AUTO',
      }
    );

    await queryInterface.addConstraint(
      'Users',
      {
        fields: ['subscriptionBenefitMode'],
        type: 'check',
        name: 'Users_subscriptionBenefitMode_check',
        where: {
          subscriptionBenefitMode: [
            'AUTO',
            'NONE',
            'FORCE',
          ],
        },
      }
    );
  },

  async down(queryInterface, Sequelize) {
    await queryInterface.removeConstraint(
      'Users',
      'Users_subscriptionBenefitMode_check'
    );

    await queryInterface.removeColumn(
      'Users',
      'subscriptionBenefitMode'
    );
  },
};