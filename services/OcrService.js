const ImageDownloadService = require("./ImageDownloadService");
const ImagePreprocessor = require("../preprocessors/ImagePreprocessor");
const OcrEngine = require("./OcrEngine");
const ReceiptClassifier = require("./ReceiptClassifier");
const ParserFactory = require("./ParserFactory");
const TransactionMatcher = require("./TransactionMatcher");

class OcrService {

    async execute(user) {

        const imageBuffer = await this.downloadImage(user);

        const processedImage = await this.preprocessImage(imageBuffer);

        const ocrResult = await this.extractText(processedImage);

        const receiptType = await this.classifyReceipt(ocrResult);

        const transaction = await this.parseReceipt(
            receiptType,
            ocrResult
        );

        if (!transaction) {
            throw new Error("Transaction could not be parsed.");
        }

        if (transaction.amount == null) {
            throw new Error("Amount not found.");
        }

        if (!transaction.operationCode?.trim()) {
            throw new Error("Operation code not found.");
        }

        const notification = await this.findNotification(transaction);

        const matchResult = TransactionMatcher.match(

            transaction,
            notification

        );

        await this.updateUser(
            user,
            transaction,
            matchResult
        );

        return matchResult;

    }

    async downloadImage(user) {

        if (!user.paymentImage) {
            throw new Error("User has no payment image.");
        }

        return await ImageDownloadService.download(user.paymentImage);

    }

    async preprocessImage(imageBuffer) {

        return await ImagePreprocessor.process(imageBuffer);

    }

    async extractText(processedImage) {

        return await OcrEngine.extract(processedImage);

    }

    async classifyReceipt(ocrResult) {

        return ReceiptClassifier.classify(ocrResult);

    }

    async parseReceipt(receiptType, ocrResult) {

        const parser = ParserFactory.getParser(
            receiptType,
            ocrResult
        );

        if (!parser) {
            throw new Error(
                `No parser registered for receipt type: ${receiptType}`
            );
        }

        return parser.parse();

    }

    async findNotification(transaction) {
        throw new Error("findNotification() not implemented");
    }

    async updateUser(
        user,
        transaction,
        matchResult
    ) {
        throw new Error("updateUser() not implemented");
    }

}

module.exports = new OcrService();