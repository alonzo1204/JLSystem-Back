'use strict';

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  up: async (queryInterface, Sequelize) => {
    const t = await queryInterface.sequelize.transaction();
    try {
      // 1) Agregar columna si no existe (Postgres)
      await queryInterface.sequelize.query(`
        ALTER TABLE "Events"
        ADD COLUMN IF NOT EXISTS "qrEnabled" boolean NOT NULL DEFAULT true;
      `, { transaction: t });

      // 2) (Opcional) Backfill explícito si tu Postgres ignora el DEFAULT
      await queryInterface.sequelize.query(`
        UPDATE "Events" SET "qrEnabled" = true WHERE "qrEnabled" IS NULL;
      `, { transaction: t });

      // 3) Crear/actualizar función (por si la anterior existe sin columna)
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

      // 4) Crear trigger si no existe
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
      // Borrar trigger si existe
      await queryInterface.sequelize.query(`
        DO $$
        BEGIN
          IF to_regclass('"EntryPasses"') IS NOT NULL THEN
            IF EXISTS (
              SELECT 1 FROM pg_trigger WHERE tgname = 'trg_entrypasses_qr_guard'
            ) THEN
              DROP TRIGGER trg_entrypasses_qr_guard ON "EntryPasses";
            END IF;
          END IF;
        END $$;
      `, { transaction: t });

      // Borrar función si existe
      await queryInterface.sequelize.query(`
        DROP FUNCTION IF EXISTS ensure_event_qr_enabled();
      `, { transaction: t });

      // Quitar columna
      await queryInterface.sequelize.query(`
        ALTER TABLE "Events" DROP COLUMN IF EXISTS "qrEnabled";
      `, { transaction: t });

      await t.commit();
    } catch (err) {
      await t.rollback();
      throw err;
    }
  }
};
