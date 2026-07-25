const axios = require("axios");

class ImageDownloadService {

    async download(url) {

        if (!url) {
            throw new Error("Image URL is required.");
        }

        try {

            const response = await axios.get(url, {

                responseType: "arraybuffer",

                timeout: 30000,

                maxContentLength: 20 * 1024 * 1024,
                maxBodyLength: 20 * 1024 * 1024

            });

            const contentType = response.headers["content-type"];

            if (!contentType?.startsWith("image/")) {
                throw new Error("Downloaded file is not an image.");
            }

            return Buffer.from(response.data);

        } catch (error) {

            throw new Error(`Unable to download image: ${error.message}`);

        }

    }

}

module.exports = new ImageDownloadService();