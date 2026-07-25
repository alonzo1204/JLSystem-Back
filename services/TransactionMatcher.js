const SimilarityService = require("./SimilarityService");

class TransactionMatcher {

    match(transaction, notification) {

        const result = {
            matched: false,
            score: 0,
            maxScore: 100,
            details: [],
            failures: []
        };

        // ==========================
        // VALIDACIONES OBLIGATORIAS
        // ==========================

        const amountOk = this.compareAmount(transaction, notification, result);
        const receiverOk = this.compareReceiver(transaction, notification, result);

        // Si alguno de estos falla, el pago nunca será válido
        if (!amountOk || !receiverOk) {

            result.matched = false;

            return result;

        }

        // ==========================
        // CAMPOS PONDERADOS
        // ==========================

        result.score += 25; // monto obligatorio
        result.score += 20; // destinatario obligatorio

        result.score += this.compareOperation(transaction, notification, result);
        result.score += this.compareEntity(transaction, notification, result);
        result.score += this.compareMedium(transaction, notification, result);
        result.score += this.compareDate(transaction, notification, result);

        result.matched = result.score >= 90;

        return result;

    }

    compareOperation(tx, notification, result) {

        if (!tx.operationCode || !notification.operationCode)
            return 0;

        const similarity = SimilarityService.similarity(
            tx.operationCode,
            notification.operationCode
        );

        if (similarity >= 0.96) {

            result.details.push({
                field: "operationCode",
                score: 35,
                similarity
            });

            return 35;

        }

        result.failures.push({
            field: "operationCode",
            similarity
        });

        return 0;

    }

    compareAmount(tx, notification, result) {

        if (tx.amount == null || notification.amount == null) {

            result.failures.push({
                field: "amount"
            });

            return false;

        }

        const amount1 = Number(tx.amount);
        const amount2 = Number(notification.amount);

        if (amount1 === amount2) {

            result.details.push({
                field: "amount",
                score: 25
            });

            return true;

        }

        result.failures.push({
            field: "amount",
            expected: amount2,
            received: amount1
        });

        return false;

    }

    compareReceiver(tx, notification, result) {

        if (!tx.receiverName || !notification.receiverName) {

            result.failures.push({
                field: "receiver"
            });

            return false;

        }

        const similarity = SimilarityService.similarity(
            tx.receiverName,
            notification.receiverName
        );

        if (similarity >= 0.92) {

            result.details.push({
                field: "receiver",
                score: 20,
                similarity
            });

            return true;

        }

        result.failures.push({
            field: "receiver",
            similarity
        });

        return false;

    }

    compareEntity(tx, notification, result) {

        if (!tx.entity || !notification.entity)
            return 0;

        if (tx.entity === notification.entity) {

            result.details.push({
                field: "entity",
                score: 5
            });

            return 5;

        }

        result.failures.push({
            field: "entity"
        });

        return 0;

    }

    compareMedium(tx, notification, result) {

        if (!tx.medium || !notification.medium)
            return 0;

        if (tx.medium === notification.medium) {

            result.details.push({
                field: "medium",
                score: 5
            });

            return 5;

        }

        result.failures.push({
            field: "medium"
        });

        return 0;

    }

    compareDate(tx, notification, result) {

        if (!tx.transactionDate || !notification.transactionDate)
            return 0;

        const txDate = new Date(tx.transactionDate);
        const ntDate = new Date(notification.transactionDate);

        const diffMinutes = Math.abs(txDate - ntDate) / 60000;

        if (diffMinutes <= 5) {

            result.details.push({
                field: "date",
                score: 10,
                differenceMinutes: diffMinutes
            });

            return 10;

        }

        result.failures.push({
            field: "date",
            differenceMinutes: diffMinutes
        });

        return 0;

    }

}

module.exports = new TransactionMatcher();