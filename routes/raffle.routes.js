const express = require("express");
const router = express.Router();
const raffleController = require("../controllers/raffleNumber.controller");
const {  verifyClientOrAdmin } = require("../middleware/auth");


// Generar números aleatorios para los usuarios de un evento
router.post("/generate-raffle-numbers", raffleController.generateRaffleNumbers);

// Consultar los números generados
router.get("/raffle-numbers", raffleController.getRaffleNumbers);
router.get(
  "/raffle-numbers/export",
  raffleController.exportSortedRaffleNumbersExcel
);

// Consultar los números generados x DNI
router.get("/by-dni", raffleController.getTicketsByDni);

// Consultar los números generados x DNI y los ordena x event
router.get(
  "/dni/:dni",
  verifyClientOrAdmin,
  raffleController.getTicketsByDniGrouped
);

router.get("/report/:eventId", raffleController.getRaffleReport);

module.exports = router;
