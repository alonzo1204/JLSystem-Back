const CampaignStorageService = require("./campaignStorage.service");

class CampaignLoggerService {

    static nextId(campaign) {

        if (!campaign.logs) {

            campaign.logs = [];

        }

        return campaign.logs.length + 1;

    }

    static write(campaign, type, title, message, extra = null) {

        if (!campaign.logs) {

            campaign.logs = [];

        }

        campaign.logs.push({

            id: this.nextId(campaign),

            time: new Date(),

            type,

            title,

            message,

            extra

        });

    }

    //------------------------------------
    // SYSTEM
    //------------------------------------

    static system(campaign, message, extra = null) {

        this.write(

            campaign,

            "SYSTEM",

            "Sistema",

            message,

            extra

        );

    }

    //------------------------------------
    // INFO
    //------------------------------------

    static info(campaign, message, extra = null) {

        this.write(

            campaign,

            "INFO",

            "Información",

            message,

            extra

        );

    }

    //------------------------------------
    // SMTP
    //------------------------------------

    static smtp(campaign, message, extra = null) {

        this.write(

            campaign,

            "SMTP",

            "SMTP",

            message,

            extra

        );

    }

    //------------------------------------
    // SUCCESS
    //------------------------------------

    static success(campaign, message, extra = null) {

        this.write(

            campaign,

            "SUCCESS",

            "Correcto",

            message,

            extra

        );

    }

    //------------------------------------
    // WARNING
    //------------------------------------

    static warning(campaign, message, extra = null) {

        this.write(

            campaign,

            "WARNING",

            "Advertencia",

            message,

            extra

        );

    }

    //------------------------------------
    // ERROR
    //------------------------------------

    static error(campaign, message, extra = null) {

        this.write(

            campaign,

            "ERROR",

            "Error",

            message,

            extra

        );

    }

    //------------------------------------
    // STATS
    //------------------------------------

    static stats(campaign, message, extra = null) {

        this.write(

            campaign,

            "STATS",

            "Estadísticas",

            message,

            extra

        );

    }

}

module.exports = CampaignLoggerService;

