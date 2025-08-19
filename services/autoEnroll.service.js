// services/autoEnroll.service.js
const { Op } = require("sequelize");
const Client = require("../models/client");
const User = require("../models/user");
const Event = require("../models/event");
const Plan = require("../models/plan");
const Subscription = require("../models/subscription");

const genCode = () => Math.random().toString(36).slice(2, 8).toUpperCase();

/** Helpers **/
function pickLocation(c = {}) {
  // Escoge la mejor “dirección/ubicación” disponible del cliente
  const candidates = [
    c.address,
    c.location,
    c.address1,
    c.addressLine1,
    [c.street, c.city, c.district].filter(Boolean).join(", "),
  ]
    .map((v) => (typeof v === "string" ? v.trim() : ""))
    .filter(Boolean);

  return candidates[0] || "";
}

function eventUnitPrice(ev = {}) {
  // Ajusta estos nombres si tu modelo de Evento usa otro campo
  const priceLike =
    ev.price ?? ev.ticketPrice ?? ev.amount ?? ev.cost ?? ev.basePrice ?? 0;
  const n = Number(priceLike);
  return Number.isFinite(n) ? n : 0;
}

/**
 * Enrola a TODOS los suscriptores vigentes en un evento dado.
 */
async function autoEnrollSubscribersForEvent(eventId) {
  const event = await Event.findByPk(eventId);
  if (!event) return;
  if (!["subs_only", "subs_and_public"].includes(event.accessType)) return;

  const anchor =
    (event.autoEnrollAnchor || "event_start") === "now"
      ? new Date()
      : new Date(event.startDate);

  const subs = await Subscription.findAll({
    where: {
      startAt: { [Op.lte]: anchor },
      endAt: { [Op.gte]: anchor },
      status: { [Op.in]: ["active", "canceled_grace"] },
      paymentValidated: true,
    },
    include: [{ model: Client }, { model: Plan }],
  });
  if (!subs.length) return;

  const nowIso = new Date().toISOString();
  const ticketsForSub = Math.max(1, Number(event.ticketsPerSlot || 1));
  const unit = eventUnitPrice(event);
  const totalPerUser = unit * ticketsForSub;

  const rows = subs
    .map((s) => {
      const c = s.Client || {};
      if (!c || !c.dni) return null;

      return {
        firstName: c.firstName || "",
        lastName: c.lastName || "",
        dni: String(c.dni),
        phone: c.phone || "",
        location: pickLocation(c),

        amountPaid: totalPerUser, // 👈 precio del evento × tickets
        partialAmountPaid: 0,
        paymentImage: null,
        hasPaid: unit > 0, // 👈 marcado como pagado (beneficio de suscripción)

        status: true, // confirmado
        ticketsBought: ticketsForSub,
        code: genCode(),
        eventId: event.id,

        isSubscriber: true,
        isFromSubscription: true,
        subsUpdatedAt: new Date(),
        subIdSnapshot: s.id,
        autoNote: `Auto-inscrito por suscripción (plan: ${
          s.Plan?.code || s.Plan?.name || "—"
        }) el ${nowIso}. Evento: ${
          event.eventCode || event.id
        }. Precio: ${unit}`,

        createdAt: new Date(),
        updatedAt: new Date(),
      };
    })
    .filter(Boolean);

  if (!rows.length) return;

  // Requiere índice único (eventId, dni) para evitar duplicados
  await User.bulkCreate(rows, { ignoreDuplicates: true });
}

/**
 * Enrola a UN cliente en todos los eventos elegibles.
 */
async function autoEnrollSubscriberIntoEligibleEvents(clientId) {
  const client = await Client.findByPk(clientId);
  if (!client || !client.dni) return;

  const now = new Date();

  const sub = await Subscription.findOne({
    where: {
      clientId,
      paymentValidated: true,
      startAt: { [Op.lte]: now },
      endAt: { [Op.gte]: now },
      status: { [Op.in]: ["active", "canceled_grace"] },
    },
    include: [{ model: Plan }],
    order: [
      ["endAt", "DESC"],
      ["createdAt", "DESC"],
    ],
  });
  if (!sub) return;

  const events = await Event.findAll({
    where: {
      accessType: { [Op.in]: ["subs_only", "subs_and_public"] },
    },
  });
  if (!events.length) return;

  const nowIso = now.toISOString();
  const rows = [];

  for (const ev of events) {
    const anchor =
      (ev.autoEnrollAnchor || "event_start") === "now"
        ? now
        : new Date(ev.startDate);
    if (!(new Date(sub.startAt) <= anchor && anchor <= new Date(sub.endAt)))
      continue;

    const ticketsForSub = Math.max(1, Number(ev.ticketsPerSlot || 1));
    const unit = eventUnitPrice(ev);
    const totalPerUser = unit * ticketsForSub;

    rows.push({
      firstName: client.firstName || "",
      lastName: client.lastName || "",
      dni: String(client.dni),
      phone: client.phone || "",
      location: pickLocation(client),

      amountPaid: totalPerUser, // 👈 precio del evento × tickets
      partialAmountPaid: 0,
      paymentImage: null,
      hasPaid: unit > 0, // 👈 marcado como pagado

      status: true,
      ticketsBought: ticketsForSub,
      code: genCode(),
      eventId: ev.id,

      isSubscriber: true,
      isFromSubscription: true,
      subsUpdatedAt: now,
      subIdSnapshot: sub.id,
      autoNote: `Auto-inscrito por suscripción (plan: ${
        sub.Plan?.code || sub.Plan?.name || "—"
      }) el ${nowIso}. Evento: ${ev.eventCode || ev.id}. Precio: ${unit}`,

      createdAt: now,
      updatedAt: now,
    });
  }

  if (!rows.length) return;
  await User.bulkCreate(rows, { ignoreDuplicates: true });
}

module.exports = {
  autoEnrollSubscribersForEvent,
  autoEnrollSubscriberIntoEligibleEvents,
};
