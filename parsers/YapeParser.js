const ReceiptParser = require("./ReceiptParser");

class YapeParser extends ReceiptParser {

    parse() {

        const amount = this.extractAmount();

        const operationCode = this.extractOperationCode();

        const receiverName = this.extractReceiverName();

        const transactionDate = this.extractTransactionDate();

        return this.createTransaction({

            entity: "BCP",

            medium: "YAPE",

            amount,

            currency: "PEN",

            operationCode,

            receiverName,

            transactionDate

        });

    }

    extractAmount() {

        const patterns = [

            /S\/\s*([0-9]+(?:[.,][0-9]{2})?)/i,

            /S\/\.\s*([0-9]+(?:[.,][0-9]{2})?)/i

        ];

        for (const pattern of patterns) {

            const value = this.find(pattern);

            if (value) {

                return Number(
                    value.replace(",", ".")
                );

            }

        }

        return null;

    }

    extractOperationCode() {

        const patterns = [

            /(?:c[oó]digo|operaci[oó]n)\s*:?\s*([A-Za-z0-9]+)/i,

            /([A-Z0-9]{6,12})/

        ];

        for (const pattern of patterns) {

            const value = this.find(pattern);

            if (value) {
                return value;
            }

        }

        return null;

    }

    extractReceiverName() {

        const patterns = [

            /(?:para|a)\s+([A-ZÁÉÍÓÚÑ ]{5,})/i,

            /Recibiste de\s+([A-ZÁÉÍÓÚÑ ]+)/i

        ];

        for (const pattern of patterns) {

            const value = this.find(pattern);

            if (value) {
                return value.trim();
            }

        }

        return null;

    }

    extractTransactionDate() {

        return null;

    }

}

module.exports = YapeParser;