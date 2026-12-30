const express = require("express");

const { verifyAdmin } = require("../middleware/auth");

const router = express.Router();

// Envía correos masivos y expone participantes: solo administradores
router.use(verifyAdmin);

const {

    startCampaign,

    getProgress,

    pauseCampaign,

    resumeCampaign,

    cancelCampaign

} = require("../controllers/campaign.controller");

router.post(
    "/start",
    startCampaign
);

router.get(
    "/progress",
    getProgress
);

router.post(
    "/pause",
    pauseCampaign
);

router.post(
    "/resume",
    resumeCampaign
);

router.post(
    "/cancel",
    cancelCampaign
);

module.exports = router;