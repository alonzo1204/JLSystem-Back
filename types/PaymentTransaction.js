class PaymentTransaction {

    constructor({

        entity = null,

        medium = null,

        amount = null,

        currency = "PEN",

        operationCode = null,

        payerName = null,

        receiverName = null,

        profile = null,

        transactionDate = null,

        rawText = null

    } = {}) {

        this.entity = entity;

        this.medium = medium;

        this.amount = amount;

        this.currency = currency;

        this.operationCode = operationCode;

        this.payerName = payerName;

        this.receiverName = receiverName;

        this.profile = profile;

        this.transactionDate = transactionDate;

        this.rawText = rawText;

    }

}

module.exports = PaymentTransaction;