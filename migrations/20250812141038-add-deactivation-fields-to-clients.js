'use strict';

async function resolveClientsTable(queryInterface) {
  // Detecta si existe "Clients" (CamelCase) o "clients" (minúscula)
  const candidates = [
    { schema: 'public', tableName: 'Clients' },
    { schema: 'public', tableName: 'clients' },
    'Clients',
    'clients',
  ];

  for (const candidate of candidates) {
    try {
      await queryInterface.describeTable(candidate);
      return candidate;
    } catch (e) {
      // sigue probando
    }
  }
  throw new Error('No se encontró la tabla Clients/clients en el schema público.');
}

module.exports = {
  async up(queryInterface, Sequelize) {
    const table = await resolveClientsTable(queryInterface);

    await queryInterface.sequelize.transaction(async (t) => {
      // 1) isActive: añadir temporalmente allowNull para no romper existentes
      await queryInterface.addColumn(
        table,
        'isActive',
        {
          type: Sequelize.BOOLEAN,
          allowNull: true,     // temporal
          defaultValue: true,
        },
        { transaction: t }
      );

      // 2) Normaliza registros existentes
      await queryInterface.bulkUpdate(
        table,
        { isActive: true },
        { isActive: null },
        { transaction: t }
      );

      // 3) Refuerza NOT NULL
      await queryInterface.changeColumn(
        table,
        'isActive',
        {
          type: Sequelize.BOOLEAN,
          allowNull: false,
          defaultValue: true,
        },
        { transaction: t }
      );

      // 4) deactivatedAt
      await queryInterface.addColumn(
        table,
        'deactivatedAt',
        {
          type: Sequelize.DATE,
          allowNull: true,
        },
        { transaction: t }
      );

      // 5) deactivationReason
      await queryInterface.addColumn(
        table,
        'deactivationReason',
        {
          type: Sequelize.STRING(255),
          allowNull: true,
        },
        { transaction: t }
      );

      // 6) Índice por isActive
      await queryInterface.addIndex(
        table,
        ['isActive'],
        { name: 'clients_isActive_idx', transaction: t }
      );
    });
  },

  async down(queryInterface, Sequelize) {
    const table = await resolveClientsTable(queryInterface);

    await queryInterface.sequelize.transaction(async (t) => {
      try {
        await queryInterface.removeIndex(table, 'clients_isActive_idx', { transaction: t });
      } catch (_) {}
      await queryInterface.removeColumn(table, 'deactivationReason', { transaction: t });
      await queryInterface.removeColumn(table, 'deactivatedAt', { transaction: t });
      await queryInterface.removeColumn(table, 'isActive', { transaction: t });
    });
  }
};
