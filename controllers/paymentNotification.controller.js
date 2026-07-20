const paymentNotificationService = require("../services/paymentNotification.service");

class PaymentNotificationController {

    async receive(req, res) {

        try {

            const result = await paymentNotificationService.create(req.body);

            if (!result.created) {

                return res.status(200).json({

                    success: true,

                    duplicated: true,

                    message: "La notificación ya había sido registrada.",

                    data: result.notification

                });

            }

            return res.status(201).json({

                success: true,

                duplicated: false,

                message: "Notificación registrada correctamente.",

                data: result.notification

            });

        } catch (error) {

            console.error(error);

            return res.status(500).json({

                success: false,

                message: "Error interno del servidor.",

                error: error.message

            });

        }

    }

    async getByEventId(req, res) {

        try {

            const notification =
                await paymentNotificationService.getByEventId(
                    req.params.event_id
                );

            if (!notification) {

                return res.status(404).json({

                    success: false,

                    message: "No existe la notificación."

                });

            }

            return res.json({

                success: true,

                data: notification

            });

        } catch (error) {

            return res.status(500).json({

                success: false,

                message: error.message

            });

        }

    }

    async getPending(req, res) {

        try {

            const data =
                await paymentNotificationService.getPending();

            return res.json({

                success: true,

                total: data.length,

                data

            });

        } catch (error) {

            return res.status(500).json({

                success: false,

                message: error.message

            });

        }

    }

}

module.exports = new PaymentNotificationController();