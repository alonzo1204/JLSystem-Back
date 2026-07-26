const paymentNotificationService =
    require("../services/paymentNotification.service");

const telegramService =
    require("../services/telegram.service");


class PaymentNotificationController {


    // =====================================================
    // RECIBIR NOTIFICACIÓN
    // =====================================================

    async receive(req, res) {

        try {

            // =============================================
            // 1. GUARDAR PAYMENT NOTIFICATION
            // =============================================

            const result =
                await paymentNotificationService.create(
                    req.body
                );


            // =============================================
            // 2. DUPLICADO
            // =============================================

            /*
             * Si event_id ya existía:
             *
             * - NO insertamos nuevamente.
             * - NO enviamos nuevamente Telegram.
             */

            if (!result.created) {

                console.log(
                    "ℹ️ PaymentNotification duplicada:",
                    result.notification?.event_id ||
                    result.notification?.eventId
                );


                return res
                    .status(200)
                    .json({

                        success: true,

                        duplicated: true,

                        message:
                            "La notificación ya había sido registrada.",

                        data:
                            result.notification

                    });

            }


            // =============================================
            // 3. TELEGRAM
            // =============================================

            /*
             * El pago YA fue guardado.
             *
             * Telegram es un sistema secundario.
             *
             * Si Telegram falla, NO debemos devolver 500
             * porque provocaríamos que el proveedor
             * reintente el PAYMENT_CAPTURED.
             */

            try {

                const telegramResult =
                    await telegramService
                        .sendPaymentNotification(
                            result.notification
                        );


                if (!telegramResult.success) {

                    console.warn(
                        "⚠️ PaymentNotification guardada pero Telegram no pudo enviarse."
                    );

                }

            } catch (telegramError) {

                console.error(
                    "⚠️ Error secundario Telegram:",
                    telegramError.message
                );

            }


            // =============================================
            // 4. RESPUESTA FINAL
            // =============================================

            return res
                .status(201)
                .json({

                    success: true,

                    duplicated: false,

                    message:
                        "Notificación registrada correctamente.",

                    data:
                        result.notification

                });


        } catch (error) {

            console.error(
                "❌ Error PaymentNotification.receive:",
                error
            );


            return res
                .status(500)
                .json({

                    success: false,

                    message:
                        "Error interno del servidor.",

                    error:
                        error.message

                });

        }

    }


    // =====================================================
    // BUSCAR POR EVENT ID
    // =====================================================

    async getByEventId(req, res) {

        try {

            const notification =
                await paymentNotificationService
                    .getByEventId(
                        req.params.event_id
                    );


            if (!notification) {

                return res
                    .status(404)
                    .json({

                        success: false,

                        message:
                            "No existe la notificación."

                    });

            }


            return res.json({

                success: true,

                data:
                    notification

            });


        } catch (error) {

            console.error(
                "❌ getByEventId:",
                error
            );


            return res
                .status(500)
                .json({

                    success: false,

                    message:
                        error.message

                });

        }

    }


    // =====================================================
    // PENDIENTES
    // =====================================================

    async getPending(req, res) {

        try {

            const data =
                await paymentNotificationService
                    .getPending();


            return res.json({

                success: true,

                total:
                    data.length,

                data

            });


        } catch (error) {

            console.error(
                "❌ getPending:",
                error
            );


            return res
                .status(500)
                .json({

                    success: false,

                    message:
                        error.message

                });

        }

    }

}


module.exports =
    new PaymentNotificationController();