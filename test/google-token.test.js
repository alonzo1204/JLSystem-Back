// Solo se aceptan tokens de Google emitidos por nuestro proyecto de Firebase
const { test, beforeEach, afterEach, mock } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const axios = require("axios");
const google = require("./helpers/google");
const { verifySocialToken } = require("../services/firebaseToken.service");

let download;
beforeEach(() => {
  process.env.FIREBASE_PROJECT_ID = google.PROJECT;
  download = mock.method(axios, "get", google.certs);
});
afterEach(() => mock.restoreAll());

const rejects = (token, code) =>
  assert.rejects(verifySocialToken(token, "google"), (error) => {
    assert.equal(error.code, code, error.message);
    return true;
  });

test("sin claves de Google responde no disponible, no autoriza", async () => {
  download.mock.mockImplementation(async () => { throw new Error("sin red"); });
  await rejects(google.idToken(), "SOCIAL_LOGIN_UNAVAILABLE");
});

test("acepta un token válido y reutiliza las claves", async () => {
  const profile = await verifySocialToken(
    google.idToken({ claims: { email: "Ana@Example.com" } }),
    "google"
  );
  assert.deepEqual(
    [profile.provider, profile.providerUserId, profile.email],
    ["google", "g-1", "ana@example.com"]
  );
  await verifySocialToken(google.idToken(), "google");
  assert.equal(download.mock.callCount(), 1);
});

test("rechaza tokens falsos, ajenos o vencidos", async () => {
  const other = crypto.generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  }).privateKey;
  const part = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const [, payload] = google.idToken().split(".");
  const hs256 = (() => {
    const head = `${part({ alg: "HS256", kid: "k1" })}.${payload}`;
    return `${head}.${crypto.createHmac("sha256", google.publicKey).update(head).digest("base64url")}`;
  })();

  for (const token of [
    undefined, "", "x", {}, ["a"],
    google.idToken({ key: other }),
    hs256,
    `${part({ alg: "none", kid: "k1" })}.${payload}.`,
    google.idToken({ options: { audience: "otro-proyecto" } }),
    google.idToken({ options: { issuer: "https://securetoken.google.com/otro" } }),
    google.idToken({ options: { expiresIn: -60 } }),
    google.idToken({ options: { keyid: "inventada" } }),
    google.idToken({ options: { keyid: "constructor" } }),
    google.idToken({ provider: "facebook.com" }),
    google.idToken({ claims: { firebase: { sign_in_provider: "password", identities: {} } } }),
    google.idToken({ claims: { firebase: { sign_in_provider: "constructor", identities: {} } } }),
    google.idToken({ claims: { firebase: { sign_in_provider: "anonymous", identities: {} } } }),
  ]) {
    await rejects(token, "SOCIAL_TOKEN_INVALID");
  }
  assert.equal(download.mock.callCount(), 0, "una clave inventada no fuerza descargas");
});

test("exige correo verificado y proyecto configurado", async () => {
  await rejects(google.idToken({ claims: { email_verified: false } }), "SOCIAL_EMAIL_UNVERIFIED");
  await rejects(google.idToken({ claims: { email: undefined } }), "SOCIAL_EMAIL_UNVERIFIED");
  delete process.env.FIREBASE_PROJECT_ID;
  await rejects(google.idToken(), "SOCIAL_LOGIN_DISABLED");
});

test("el correo de Facebook nunca se da por verificado", async () => {
  const facebook = (claims) =>
    verifySocialToken(google.idToken({ provider: "facebook.com", claims }), "facebook");
  const profile = await facebook();
  assert.deepEqual(
    [profile.provider, profile.providerUserId, profile.email, profile.emailVerified],
    ["facebook", "g-1", "ana@example.com", false]
  );
  assert.equal((await facebook({ email: undefined })).email, null);
  await assert.rejects(verifySocialToken(google.idToken(), "facebook"), { code: "SOCIAL_TOKEN_INVALID" });
});
