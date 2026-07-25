const User = require("../models/user");
const OcrService = require("../services/OcrService");

class OcrWorker {

    constructor() {
        this.batchSize = 5;
    }

    async processPendingUsers() {

        const users = await User.findAll({

            where: {
                ocrStatus: "PENDING"
            },

            order: [
                ["createdAt", "ASC"]
            ],

            limit: this.batchSize

        });

        if (!users.length) {
            return;
        }

        console.log(`[OCR Worker] ${users.length} usuario(s) pendiente(s).`);

        for (const user of users) {

            try {

                await user.update({
                    ocrStatus: "PROCESSING",
                    ocrStartedAt: new Date()
                });

                await OcrService.execute(user);

                await user.update({

                    ocrStatus: "COMPLETED",

                    ocrFinishedAt: new Date(),

                    ocrError: null

                });

            } catch (error) {

                console.error(`[OCR Worker] User ${user.id}`, error);

                await user.update({

                    ocrStatus: "ERROR",

                    ocrAttempts: (user.ocrAttempts || 0) + 1,

                    ocrError: error.message,

                    ocrFinishedAt: new Date()

                });

            }

        }

    }

}

module.exports = new OcrWorker();