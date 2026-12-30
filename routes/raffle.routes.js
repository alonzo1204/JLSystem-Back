const express = require("express");
const router = express.Router();

const raffleController = require(
  "../controllers/raffleNumber.controller"
);

const {
  verifyClientOrAdmin,
  verifyAdmin,
} = require("../middleware/auth");
const { lookupLimiter } = require("../middleware/rateLimit");
const { verifyDniOwner } = require("../middleware/ownership");


// ======================================================
// SISTEMA LEGACY
// ======================================================

// Generar números aleatorios para los usuarios de un evento
router.post(
  "/generate-raffle-numbers",
  verifyAdmin,
  raffleController.generateRaffleNumbers
);

// Consultar los números generados (incluye datos de los compradores)
router.get(
  "/raffle-numbers",
  verifyAdmin,
  raffleController.getRaffleNumbers
);

// Exportar números generados
router.get(
  "/raffle-numbers/export",
  verifyAdmin,
  raffleController.exportSortedRaffleNumbersExcel
);

// Consultar números por DNI
router.get(
  "/by-dni",
  lookupLimiter,
  raffleController.getTicketsByDni
);

// Consultar números por DNI agrupados por evento
router.get(
  "/dni/:dni",
  verifyClientOrAdmin,
  verifyDniOwner,
  raffleController.getTicketsByDniGrouped
);

// Reporte por evento
router.get(
  "/report/:eventId",
  verifyAdmin,
  raffleController.getRaffleReport
);


// ======================================================
// NUEVO SISTEMA: POOL INCREMENTAL
// ======================================================

// Generar el siguiente bloque de 2,000 tickets
router.post(
  "/events/:eventId/generate-block",
  verifyAdmin,
  raffleController.generateRaffleBlock
);

// Consultar resumen del pool
router.get(
  "/events/:eventId/pool-summary",
  verifyClientOrAdmin,
  raffleController.getRafflePoolSummary
);


module.exports = router;