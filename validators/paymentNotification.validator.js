class PaymentNotificationValidator {

    validate(req, res, next) {

        const body = req.body;

        if (!body) {
            return res.status(400).json({
                success: false,
                message: "El cuerpo de la solicitud es obligatorio."
            });
        }

        if (!body.event_id) {
            return res.status(400).json({
                success: false,
                message: "event_id es obligatorio."
            });
        }

        if (!body.event_type) {
            return res.status(400).json({
                success: false,
                message: "event_type es obligatorio."
            });
        }

        if (!body.captured_at) {
            return res.status(400).json({
                success: false,
                message: "captured_at es obligatorio."
            });
        }

        if (!body.business) {
            return res.status(400).json({
                success: false,
                message: "business es obligatorio."
            });
        }

        if (!body.business.id) {
            return res.status(400).json({
                success: false,
                message: "business.id es obligatorio."
            });
        }

        if (!body.business.name) {
            return res.status(400).json({
                success: false,
                message: "business.name es obligatorio."
            });
        }

        if (!body.capturer) {
            return res.status(400).json({
                success: false,
                message: "capturer es obligatorio."
            });
        }

        if (!body.capturer.id) {
            return res.status(400).json({
                success: false,
                message: "capturer.id es obligatorio."
            });
        }

        if (!body.capturer.name) {
            return res.status(400).json({
                success: false,
                message: "capturer.name es obligatorio."
            });
        }

        if (!body.payment) {
            return res.status(400).json({
                success: false,
                message: "payment es obligatorio."
            });
        }

        if (!body.payment.entity) {
            return res.status(400).json({
                success: false,
                message: "payment.entity es obligatorio."
            });
        }

        if (!body.payment.medium) {
            return res.status(400).json({
                success: false,
                message: "payment.medium es obligatorio."
            });
        }

        if (!body.payment.profile) {
            return res.status(400).json({
                success: false,
                message: "payment.profile es obligatorio."
            });
        }

        if (body.payment.amount === undefined || body.payment.amount === null) {
            return res.status(400).json({
                success: false,
                message: "payment.amount es obligatorio."
            });
        }

        if (!body.payment.currency) {
            return res.status(400).json({
                success: false,
                message: "payment.currency es obligatorio."
            });
        }

        if (!body.payment.operation_code) {
            return res.status(400).json({
                success: false,
                message: "payment.operation_code es obligatorio."
            });
        }

        if (!body.origin) {
            return res.status(400).json({
                success: false,
                message: "origin es obligatorio."
            });
        }

        if (!body.status) {
            return res.status(400).json({
                success: false,
                message: "status es obligatorio."
            });
        }

        next();

    }

}

module.exports = new PaymentNotificationValidator();