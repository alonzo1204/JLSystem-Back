const YapeParser = require("../parsers/YapeParser");
// const PlinParser = require("../parsers/PlinParser");
// const BcpParser = require("../parsers/BcpParser");
// const BbvaParser = require("../parsers/BbvaParser");
// const InterbankParser = require("../parsers/InterbankParser");
// const ScotiabankParser = require("../parsers/ScotiabankParser");
// const BancoNacionParser = require("../parsers/BancoNacionParser");

class ParserFactory {

    getParser(receiptType, ocrResult) {

        switch (receiptType) {

            case "YAPE":
                return new YapeParser(ocrResult);

            // case "PLIN":
            //     return new PlinParser(ocrResult);

            // case "BCP":
            //     return new BcpParser(ocrResult);

            // case "BBVA":
            //     return new BbvaParser(ocrResult);

            // case "INTERBANK":
            //     return new InterbankParser(ocrResult);

            // case "SCOTIABANK":
            //     return new ScotiabankParser(ocrResult);

            // case "BANCO_NACION":
            //     return new BancoNacionParser(ocrResult);

            default:
                return null;

        }

    }

}

module.exports = new ParserFactory();