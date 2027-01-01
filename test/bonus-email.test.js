// Plantilla real del aviso de bonus, con un transporte que no envía nada.
const { test, mock } = require("node:test");
const assert = require("node:assert/strict");
const nodemailer = require("nodemailer");

const sendMail = mock.fn(async () => ({}));
mock.method(nodemailer, "createTransport", () => ({ sendMail }));
const {
  sendSubscriptionBonusEmail,
  sendSubscriptionEmail,
  sendRaffleTicketsEmail,
  sendEntryQrEmail,
} = require("../utils/emailHelper");

test("ninguna plantilla inserta HTML ni enlaces ajenos", async () => {
  const evil = '<img src=x onerror="x">';
  await sendSubscriptionEmail(
    { email: "a@example.com", firstName: evil, lastName: evil },
    { name: evil },
    { startAt: new Date(), endAt: new Date(), receiptImageUrl: "javascript:alert(1)" }
  );
  assert.equal(
    await sendRaffleTicketsEmail({
      emails: ["a@example.com"], fullName: evil, dni: evil, eventName: evil, tickets: [evil],
    }),
    true
  );
  await sendEntryQrEmail({
    to: "a@example.com", email: "a@example.com", fullName: evil, eventName: evil,
    customMessage: evil, tickets: [{ number: evil, pdfUrl: "javascript:alert(1)" }],
  });
  assert.equal(sendMail.mock.callCount(), 3);
  for (const call of sendMail.mock.calls) {
    assert.doesNotMatch(call.arguments[0].html, /<img src=x|javascript:/);
  }
  sendMail.mock.resetCalls();
});

test("informa evento, cantidad, números y cómo consultarlos; escapa el HTML", async () => {
  await sendSubscriptionBonusEmail({
    email: "a@example.com",
    fullName: "<b>Ana</b>",
    eventName: "Gran\r\nSorteo",
    bonusTickets: 2,
    tickets: ["A-100", "A-101"],
  });
  const mail = sendMail.mock.calls[0].arguments[0];
  assert.equal(mail.to, "a@example.com");
  assert.equal(mail.subject, "🎁 Recibiste 2 ticket(s) adicionales - Gran Sorteo");
  assert.match(mail.html, /A-100/);
  assert.match(mail.html, /profile\?tab=tickets/);
  assert.doesNotMatch(mail.html, /<b>Ana/);
});

test("sin números todavía, y propaga el fallo del proveedor", async () => {
  sendMail.mock.mockImplementationOnce(async () => {
    throw new Error("sin conexión");
  }, sendMail.mock.callCount());
  const data = { email: "a@example.com", fullName: "Ana", eventName: "X", bonusTickets: 1 };
  await assert.rejects(sendSubscriptionBonusEmail(data), /sin conexión/);
  await sendSubscriptionBonusEmail(data);
  assert.match(sendMail.mock.calls.at(-1).arguments[0].html, /se asignarán cuando/);
});

test("la suscripción muestra las fechas en hora de Perú", async () => {
  sendMail.mock.resetCalls();
  await sendSubscriptionEmail(
    { email: "a@example.com", firstName: "Ana", lastName: "Ruiz" },
    { name: "Plan" },
    { startAt: "2027-01-21T02:00:00Z", endAt: "2027-02-20T02:00:00Z" }
  );
  const { html } = sendMail.mock.calls[0].arguments[0];
  assert.match(html, /20\/0?1\/2027/);
  assert.match(html, /19\/0?2\/2027/);
});
