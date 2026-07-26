class TelegramService {

    constructor() {
        this.botToken = process.env.TELEGRAM_BOT_TOKEN;
        this.chatId = process.env.TELEGRAM_CHAT_ID;
    }


    // =====================================================
    // UTILIDADES
    // =====================================================

    escapeHtml(value) {

        if (
            value === undefined ||
            value === null
        ) {
            return "-";
        }

        return String(value)
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;");

    }


    getValue(object, ...keys) {

        for (const key of keys) {

            if (
                object &&
                object[key] !== undefined &&
                object[key] !== null
            ) {
                return object[key];
            }

        }

        return null;
    }


    formatDate(value) {

        if (!value) {
            return "-";
        }

        try {

            return new Intl.DateTimeFormat(
                "es-PE",
                {
                    timeZone: "America/Lima",
                    year: "numeric",
                    month: "2-digit",
                    day: "2-digit",
                    hour: "2-digit",
                    minute: "2-digit",
                    second: "2-digit"
                }
            ).format(new Date(value));

        } catch (error) {

            return String(value);

        }

    }


    formatAmount(value) {

        const amount = Number(value);

        if (Number.isNaN(amount)) {
            return "0.00";
        }

        return amount.toFixed(2);
    }


    // =====================================================
    // ENVÍO BASE A TELEGRAM
    // =====================================================

    async sendMessage(message) {

        if (
            !this.botToken ||
            !this.chatId
        ) {

            console.warn(
                "⚠️ Telegram no configurado."
            );

            return {
                success: false,
                reason: "TELEGRAM_NOT_CONFIGURED"
            };

        }


        const url =
            `https://api.telegram.org/bot${this.botToken}/sendMessage`;


        try {

            const response = await fetch(
                url,
                {
                    method: "POST",

                    headers: {
                        "Content-Type": "application/json"
                    },

                    body: JSON.stringify({

                        chat_id: this.chatId,

                        text: message,

                        parse_mode: "HTML",

                        disable_web_page_preview: true

                    })

                }
            );


            const result =
                await response.json();


            if (
                !response.ok ||
                !result.ok
            ) {

                console.error(
                    "❌ Telegram rechazó el mensaje:",
                    result
                );

                return {
                    success: false,
                    data: result
                };

            }


            console.log(
                "📲 Telegram PaymentNotification enviado"
            );


            return {
                success: true,
                data: result
            };


        } catch (error) {

            console.error(
                "❌ Error conectando con Telegram:",
                error.message
            );


            return {
                success: false,
                error: error.message
            };

        }

    }


    // =====================================================
    // PAYMENT NOTIFICATION
    // =====================================================

    async sendPaymentNotification(notification) {

        if (!notification) {

            console.error(
                "❌ Telegram recibió una notificación vacía."
            );

            return {
                success: false
            };

        }


        /*
         * Soportamos tanto:
         *
         * event_id
         * como
         * eventId
         *
         * por si Sequelize está usando underscored.
         */

        const eventId =
            this.getValue(
                notification,
                "event_id",
                "eventId"
            );


        const eventType =
            this.getValue(
                notification,
                "event_type",
                "eventType"
            );


        const capturedAt =
            this.getValue(
                notification,
                "captured_at",
                "capturedAt"
            );


        const businessName =
            this.getValue(
                notification,
                "business_name",
                "businessName"
            );


        const capturerName =
            this.getValue(
                notification,
                "capturer_name",
                "capturerName"
            );


        const entity =
            this.getValue(
                notification,
                "entity"
            );


        const medium =
            this.getValue(
                notification,
                "medium"
            );


        const profile =
            this.getValue(
                notification,
                "profile"
            );


        const amount =
            this.getValue(
                notification,
                "amount"
            );


        const currency =
            this.getValue(
                notification,
                "currency"
            );


        const payerName =
            this.getValue(
                notification,
                "payer_name",
                "payerName"
            );


        const operationCode =
            this.getValue(
                notification,
                "operation_code",
                "operationCode"
            );


        const origin =
            this.getValue(
                notification,
                "origin"
            );


        const status =
            this.getValue(
                notification,
                "status"
            );


        const validationStatus =
            this.getValue(
                notification,
                "validation_status",
                "validationStatus"
            );


        // =================================================
        // ICONO SEGÚN MEDIO
        // =================================================

        let paymentIcon = "💰";

        const mediumUpper =
            String(medium || "").toUpperCase();


        if (mediumUpper.includes("YAPE")) {

            paymentIcon = "💜";

        } else if (
            mediumUpper.includes("PLIN")
        ) {

            paymentIcon = "💚";

        }


        // =================================================
        // MENSAJE
        // =================================================

        const message = `
${paymentIcon} <b>NUEVO PAGO RECIBIDO</b>

━━━━━━━━━━━━━━━━━━

💰 <b>Monto:</b> S/ ${this.formatAmount(amount)}

👤 <b>Pagador:</b>
${this.escapeHtml(payerName)}

🔢 <b>Operación:</b>
<code>${this.escapeHtml(operationCode)}</code>

━━━━━━━━━━━━━━━━━━

🏦 <b>Entidad:</b> ${this.escapeHtml(entity)}
📲 <b>Medio:</b> ${this.escapeHtml(medium)}
💳 <b>Perfil:</b> ${this.escapeHtml(profile)}
💵 <b>Moneda:</b> ${this.escapeHtml(currency)}

🕐 <b>Fecha:</b>
${this.escapeHtml(this.formatDate(capturedAt))}

━━━━━━━━━━━━━━━━━━

🏢 <b>Negocio:</b> ${this.escapeHtml(businessName)}
📱 <b>Capturador:</b> ${this.escapeHtml(capturerName)}

📡 <b>Origen:</b> ${this.escapeHtml(origin)}
📌 <b>Estado:</b> ${this.escapeHtml(status)}
🔍 <b>Validación:</b> ${this.escapeHtml(validationStatus)}

🆔 <b>Event ID:</b>
<code>${this.escapeHtml(eventId)}</code>

⚙️ <b>Evento:</b> ${this.escapeHtml(eventType)}
        `.trim();


        return this.sendMessage(message);

    }

}


module.exports =
    new TelegramService();