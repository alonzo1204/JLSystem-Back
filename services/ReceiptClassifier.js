class ReceiptClassifier {

    classify(ocrResult) {

        if (!ocrResult || !ocrResult.text) {
            throw new Error("Invalid OCR result.");
        }

        const text = ocrResult.text
            .normalize("NFD")
            .replace(/[\u0300-\u036f]/g, "")
            .toUpperCase();

        // Yape
        if (
            text.includes("YAPE") ||
            text.includes("HAS RECIBIDO UN PAGO") ||
            text.includes("TE ENVIO")
        ) {
            return "YAPE";
        }

        // Plin
        if (
            text.includes("PLIN")
        ) {
            return "PLIN";
        }

        // BCP
        if (
            text.includes("BANCO DE CREDITO") ||
            text.includes("BCP")
        ) {
            return "BCP";
        }

        // BBVA
        if (
            text.includes("BBVA")
        ) {
            return "BBVA";
        }

        // Interbank
        if (
            text.includes("INTERBANK")
        ) {
            return "INTERBANK";
        }

        // Scotiabank
        if (
            text.includes("SCOTIABANK")
        ) {
            return "SCOTIABANK";
        }

        // Banco de la Nación
        if (
            text.includes("BANCO DE LA NACION")
        ) {
            return "BANCO_NACION";
        }

        return "UNKNOWN";

    }

}

module.exports = new ReceiptClassifier();