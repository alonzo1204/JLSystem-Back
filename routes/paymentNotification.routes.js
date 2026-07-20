const express = require("express");

const router = express.Router();

const paymentNotificationController = require("../controllers/paymentNotification.controller");
const paymentNotificationValidator = require("../validators/paymentNotification.validator");

const {
    verifyApiKey,
    verifyAdmin
} = require("../middleware/auth");

// Recibe las notificaciones de PayCap
router.post(
    "/paycap",
    verifyApiKey,
    paymentNotificationValidator.validate,
    paymentNotificationController.receive
);

// Consulta una notificación por event_id
router.get(
    "/event/:event_id",
    verifyAdmin,
    paymentNotificationController.getByEventId
);

// Lista las notificaciones pendientes
router.get(
    "/pending",
    verifyAdmin,
    paymentNotificationController.getPending
);

module.exports = router;