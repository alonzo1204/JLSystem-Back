const PaymentNotification = require("../models/PaymentNotification");

class PaymentNotificationService {

    /**
     * Registra una nueva notificación.
     * Si el event_id ya existe, simplemente devuelve el registro existente.
     */
    async create(payload) {

        // Verificar duplicado (idempotencia)
        const existing = await PaymentNotification.findOne({
            where: {
                event_id: payload.event_id
            }
        });

        if (existing) {
            return {
                created: false,
                notification: existing
            };
        }

        const notification = await PaymentNotification.create({

            event_id: payload.event_id,

            event_type: payload.event_type,

            captured_at: payload.captured_at,

            business_id: payload.business?.id,

            business_name: payload.business?.name,

            capturer_id: payload.capturer?.id,

            capturer_name: payload.capturer?.name,

            entity: payload.payment?.entity,

            medium: payload.payment?.medium,

            profile: payload.payment?.profile,

            amount: payload.payment?.amount,

            currency: payload.payment?.currency,

            payer_name: payload.payment?.payer_name,

            operation_code: payload.payment?.operation_code,

            origin: payload.origin,

            status: payload.status,

            payload

        });

        return {

            created: true,

            notification

        };

    }

    async getByEventId(event_id) {

        return await PaymentNotification.findOne({

            where: {

                event_id

            }

        });

    }

    async getByOperationCode(operation_code) {

        return await PaymentNotification.findAll({

            where: {

                operation_code

            }

        });

    }

    async getPending() {

        return await PaymentNotification.findAll({

            where: {

                validation_status: "PENDING"

            },

            order: [["captured_at", "DESC"]]

        });

    }

    async markAsConsumed(id, reference = null) {

        return await PaymentNotification.update({

            is_consumed: true,

            consumed_at: new Date(),

            reference

        }, {

            where: {

                id

            }

        });

    }

    async updateValidationStatus(id, validation_status) {

        return await PaymentNotification.update({

            validation_status

        }, {

            where: {

                id

            }

        });

    }

}

module.exports = new PaymentNotificationService();