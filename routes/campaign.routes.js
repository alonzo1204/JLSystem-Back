const express = require("express");

const router = express.Router();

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