const router = require("express").Router();
const ctrl = require("../controllers/event.controller");
const { verifyAdmin } = require("../middleware/auth");

//
// 🌐 RUTAS PÚBLICAS
//
router.get("/public-events", ctrl.findPublicList); // Lista de eventos visibles públicamente
router.get("/available-tickets/:id", ctrl.getAvailableTickets); // Tickets disponibles por ID de evento

//
// 🔐 RUTAS ADMIN (PROTEGIDAS)
//
router.get("/:id/user-ticket-summary", verifyAdmin, ctrl.getUserTicketSummary); // Obtener todos los eventos
router.get("/:id/user-ticket-summary/export", verifyAdmin, ctrl.exportUserTicketSummary);
router.get("/", verifyAdmin, ctrl.findAll); // Obtener todos los eventos
router.post("/", verifyAdmin, ctrl.create); // Crear nuevo evento
router.get("/:id", verifyAdmin, ctrl.findOne); // Obtener evento por ID
router.put("/:id", verifyAdmin, ctrl.update); // Actualizar evento
router.patch("/:id/image", verifyAdmin, ctrl.updateImage); // Cambiar solo el flyer
router.delete("/:id", verifyAdmin, ctrl.remove); // Eliminar evento

module.exports = router;
