// Emite tokens como los de Firebase, con una clave propia de la prueba
const crypto = require("node:crypto");
const jwt = require("jsonwebtoken");

const PROJECT = "proyecto-prueba";
const { privateKey, publicKey } = crypto.generateKeyPairSync("rsa", {
  modulusLength: 2048,
  publicKeyEncoding: { type: "spki", format: "pem" },
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
});

const certs = async () => ({
  data: { k1: publicKey },
  headers: { "cache-control": "public, max-age=3600" },
});

function idToken({ uid = "g-1", provider = "google.com", claims = {}, options = {}, key = privateKey } = {}) {
  return jwt.sign(
    {
      email: "ana@example.com",
      email_verified: true,
      name: "Ana María Prueba",
      picture: "https://lh3.googleusercontent.com/a/x",
      firebase: {
        sign_in_provider: provider,
        identities: { [provider]: [uid] },
      },
      ...claims,
    },
    key,
    {
      algorithm: "RS256",
      keyid: "k1",
      subject: "firebase-uid",
      audience: PROJECT,
      issuer: `https://securetoken.google.com/${PROJECT}`,
      expiresIn: "1h",
      ...options,
    }
  );
}

module.exports = { PROJECT, certs, idToken, publicKey };
