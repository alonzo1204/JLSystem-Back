const express = require("express");
const router = express.Router();
const subCtrl = require("../controllers/subscription.controller");
const { verifyAdmin, verifyClientOrAdmin } = require("../middleware/auth");
const { validateReceipt } = require("../validators/identity.validator");

// Evento actual que admite retroactividad (solo admin). Antes de "/:id".
const retroactiveEvent = require("../controllers/retroactiveEvent.controller");
router.get("/retroactive-event",    verifyAdmin, retroactiveEvent.get);
router.put("/retroactive-event",    verifyAdmin, retroactiveEvent.set);   // { eventId }
router.delete("/retroactive-event", verifyAdmin, retroactiveEvent.clear);

// Administración de beneficios (solo admin). Antes de "/:id".
router.use("/benefits", require("./subscriptionBenefits.routes"));

// Crear suscripción (cliente o admin)
router.post("/", verifyClientOrAdmin, validateReceipt, subCtrl.create);

// Ver activa e historial por cliente (cliente dueño o admin)
router.get("/client/:id/active", verifyClientOrAdmin, subCtrl.getActiveByClient);
router.get("/client/:id",        verifyClientOrAdmin, subCtrl.listByClient);

// --------- NUEVOS (ADMIN) ---------
router.get("/",           verifyAdmin, subCtrl.listAll);                    // ?status=active|canceled|expired&q=texto&limit=50&offset=0
router.get("/active-clients",    verifyAdmin, subCtrl.listClientsWithSubscriptions); // ?status=true
router.get("/pending-clients",    verifyAdmin, subCtrl.listClientsWithPendingSubscriptions); 
router.post("/:id/validate-payment", verifyAdmin, subCtrl.validatePayment);
router.get("/canceled",   verifyAdmin, subCtrl.listCanceled);

router.put("/:id",        verifyClientOrAdmin, validateReceipt, subCtrl.update); // editar
router.delete("/:id",     verifyAdmin, subCtrl.destroy); // eliminar (solo admin)

// Acciones admin ya existentes
router.post("/:id/cancel", verifyClientOrAdmin, subCtrl.cancel);
router.post("/:id/renew",  verifyClientOrAdmin, validateReceipt, subCtrl.renew);

module.exports = router;
