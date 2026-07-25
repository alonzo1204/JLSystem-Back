const PaymentTransaction = require("../types/PaymentTransaction");

const OperationExtractor = require("../services/OperationExtractor");
const AmountExtractor = require("../services/AmountExtractor");
const DateExtractor = require("../services/DateExtractor");
const ReceiverExtractor = require("../services/ReceiverExtractor");
const EntityExtractor = require("../services/EntityExtractor");
const MediumExtractor = require("../services/MediumExtractor");

class ReceiptParser {

    constructor(ocrResult) {

        this.ocr = ocrResult;

        this.text = ocrResult?.text || "";

        this.extracted = {

            operation: OperationExtractor.extract(this.ocr),

            amount: AmountExtractor.extract(this.ocr),

            date: DateExtractor.extract(this.ocr),

            receiver: ReceiverExtractor.extract(this.ocr),

            entity: EntityExtractor.extract(this.ocr),

            medium: MediumExtractor.extract(this.ocr)

        };

    }

    parse() {

        throw new Error("parse() must be implemented.");

    }

    buildTransaction(data = {}) {

        return new PaymentTransaction({

            entity: this.extracted.entity?.entity ?? null,

            medium: this.extracted.medium?.medium ?? null,

            amount: this.extracted.amount?.value ?? null,

            currency: "PEN",

            operationCode: this.extracted.operation?.value ?? null,

            receiverName: this.extracted.receiver?.value ?? null,

            transactionDate: this.extracted.date?.iso ?? null,

            rawText: this.text,

            ...data

        });

    }

    exists(text) {

        return this.text
            .toLowerCase()
            .includes(text.toLowerCase());

    }

    find(regex) {

        const match = this.text.match(regex);

        return match
            ? match[1].trim()
            : null;

    }

}

module.exports = ReceiptParser;