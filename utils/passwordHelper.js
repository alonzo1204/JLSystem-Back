const { randomInt } = require("node:crypto");

exports.generateTempPassword = () => {
    const chars = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789";
    let pass = "";
    for (let i = 0; i < 10; i++) {
      pass += chars.charAt(randomInt(chars.length));
    }
    return pass;
  };
  