'use strict';

module.exports = {
  up: async (queryInterface, Sequelize) => {
    const t = await queryInterface.sequelize.transaction();
    try {
      // 1) Función que valida qrEnabled del evento
      await queryInterface.sequelize.query(`
        CREATE OR REPLACE FUNCTION ensure_event_qr_enabled() RETURNS trigger
        LANGUAGE plpgsql AS $$
        BEGIN
          PERFORM 1
          FROM "Events" e
          WHERE e.id = NEW."eventId" AND e."qrEnabled" = true;

          IF NOT FOUND THEN
            RAISE EXCEPTION 'QR is disabled for event %', NEW."eventId" USING ERRCODE='P0001';
          END IF;

          RETURN NEW;
        END;
        $$;
      `, { transaction: t });

      // 2) Crear el trigger solo si existe la tabla EntryPasses
      await queryInterface.sequelize.query(`
        DO $$
        BEGIN
          IF to_regclass('"EntryPasses"') IS NOT NULL THEN
            IF NOT EXISTS (
              SELECT 1 FROM pg_trigger WHERE tgname = 'trg_entrypasses_qr_guard'
            ) THEN
              CREATE TRIGGER trg_entrypasses_qr_guard
              BEFORE INSERT OR UPDATE OF "eventId" ON "EntryPasses"
              FOR EACH ROW
              EXECUTE FUNCTION ensure_event_qr_enabled();
            END IF;
          END IF;
        END $$;
      `, { transaction: t });

      await t.commit();
    } catch (err) {
      await t.rollback();
      throw err;
    }
  },

  down: async (queryInterface, Sequelize) => {
    const t = await queryInterface.sequelize.transaction();
    try {
      // Elimina el trigger si existe
      await queryInterface.sequelize.query(`
        DO $$
        BEGIN
          IF to_regclass('"EntryPasses"') IS NOT NULL THEN
            IF EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trg_entrypasses_qr_guard') THEN
              DROP TRIGGER trg_entrypasses_qr_guard ON "EntryPasses";
            END IF;
          END IF;
        END $$;
      `, { transaction: t });

      // Elimina la función (si no la usa nada más)
      await queryInterface.sequelize.query(`
        DROP FUNCTION IF EXISTS ensure_event_qr_enabled();
      `, { transaction: t });

      await t.commit();
    } catch (err) {
      await t.rollback();
      throw err;
    }
  }
};
