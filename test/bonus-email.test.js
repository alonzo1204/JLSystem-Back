// Plantilla real del aviso de bonus, con un transporte que no envía nada.
const { test, mock } = require("node:test");
const assert = require("node:assert/strict");
const nodemailer = require("nodemailer");

const sendMail = mock.fn(async () => ({}));
mock.method(nodemailer, "createTransport", () => ({ sendMail }));
const { sendSubscriptionBonusEmail } = require("../utils/emailHelper");

test("informa evento, cantidad, números y cómo consultarlos; escapa el HTML", async () => {
  await sendSubscriptionBonusEmail({
    emails: ["a@example.com", "b@example.com"],
    fullName: "<b>Ana</b>",
    eventName: "Gran\r\nSorteo",
    bonusTickets: 2,
    tickets: ["A-100", "A-101"],
  });
  const mail = sendMail.mock.calls[0].arguments[0];
  assert.equal(mail.to, "a@example.com,b@example.com");
  assert.equal(mail.subject, "🎁 Recibiste 2 ticket(s) adicionales - Gran Sorteo");
  assert.match(mail.html, /A-100/);
  assert.match(mail.html, /con tu DNI/);
  assert.doesNotMatch(mail.html, /<b>Ana/);
});

test("sin números todavía, y propaga el fallo del proveedor", async () => {
  sendMail.mock.mockImplementationOnce(async () => {
    throw new Error("sin conexión");
  }, sendMail.mock.callCount());
  const data = { emails: ["a@example.com"], fullName: "Ana", eventName: "X", bonusTickets: 1 };
  await assert.rejects(sendSubscriptionBonusEmail(data), /sin conexión/);
  await sendSubscriptionBonusEmail(data);
  assert.match(sendMail.mock.calls.at(-1).arguments[0].html, /se asignarán cuando/);
});
