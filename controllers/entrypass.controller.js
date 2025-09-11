"use strict";

const axios = require("axios");
const fs = require("fs");
const path = require("path");
const sequelize = require("../db/connection");
const Event = require("../models/event");
const EntryPass = require("../models/entryPass");
const { customAlphabet } = require("nanoid");
const QRCode = require("qrcode");
const PDFDocument = require("pdfkit");

const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // sin 0/O/1/I
const nanoid = customAlphabet(alphabet, 12);

function makeCode(eventCode) {
  return `${eventCode}-${nanoid(12)}`;
}

// Path determinista para que el front suba a Firebase
function buildStoragePath(eventCode, purchaseId, code, format = "svg") {
  const ec = (eventCode || "").replace(/[^A-Z0-9\-]/gi, "");
  return `public/entry-passes/${ec}/${purchaseId}/${code}.${format}`;
}

// --------- GENERACIÓN (para el front) ---------
/**
 * POST /api/entry-passes/generate
 * Body:
 *  - eventId: number (req)
 *  - quantity: number >=1 (req)
 *  - userId: number (req)  -> en tu flujo, es el ID de la transacción
 *  - purchaseId: number (opt) -> si no viene, usamos userId como agrupador/idempotencia
 *
 * Respuesta: { passes: [{... , storagePath}] }
 */
exports.generate = async (req, res, next) => {
  try {
    const { eventId, quantity, userId } = req.body || {};
    const purchaseId = req.body?.purchaseId ?? userId;
    const qty = Math.max(1, Number(quantity || 0));

    if (!eventId || !qty || !userId) {
      return res
        .status(400)
        .json({ message: "eventId, quantity y userId son requeridos" });
    }

    const event = await Event.findByPk(eventId);
    if (!event) return res.status(404).json({ message: "Event not found" });
    if (!event.qrEnabled)
      return res.status(409).json({ message: "QR not enabled for this event" });

    const eventCode = event.eventCode || `EVT-${event.id}`;

    const rows = await sequelize.transaction(async (t) => {
      // Idempotencia por purchaseId (== userId transacción si no se envía)
      const existing = await EntryPass.findAll({
        where: { purchaseId },
        transaction: t,
        lock: t.LOCK.UPDATE,
      });

      const need = Math.max(0, qty - existing.length);
      const created = [];

      for (let i = 0; i < need; i++) {
        // Evitar colisión improbable
        let code = makeCode(eventCode);
        for (let tries = 0; tries < 5; tries++) {
          const clash = await EntryPass.findOne({
            where: { code },
            transaction: t,
            lock: t.LOCK.UPDATE,
          });
          if (!clash) break;
          code = makeCode(eventCode);
        }

        const pass = await EntryPass.create(
          {
            eventId: event.id,
            userId,
            purchaseId,
            code,
            status: "UNUSED",
          },
          { transaction: t }
        );

        created.push(pass);
      }

      return [...existing, ...created];
    });

    const response = rows.map((p) => {
      const r = p.toJSON();
      r.storagePath = buildStoragePath(eventCode, purchaseId, p.code, "svg"); // el front sube aquí
      return r;
    });

    res.status(201).json({ passes: response });
  } catch (err) {
    next(err);
  }
};

// --------- GUARDAR URL DEL QR SUBIDO (Front->Back) ---------
/**
 * PATCH /api/entry-passes/:code/qr-url
 * Body: { qrUrl: string }
 * Query: ?force=1 para sobrescribir si ya hubiera una url
 */
exports.setQrUrl = async (req, res, next) => {
  try {
    const { code } = req.params;
    const { qrUrl } = req.body || {};
    const force = String(req.query.force || "0") === "1";

    if (!qrUrl) return res.status(400).json({ message: "qrUrl requerido" });

    const pass = await EntryPass.findOne({ where: { code } });
    if (!pass) return res.status(404).json({ message: "EntryPass not found" });

    if (pass.qrUrl && !force) {
      return res
        .status(409)
        .json({ message: "qrUrl ya existe; usa ?force=1 para sobrescribir" });
    }

    await pass.update({ qrUrl });
    res.json({ ok: true, code: pass.code, qrUrl: pass.qrUrl });
  } catch (err) {
    next(err);
  }
};

// --------- LISTADOS ---------
/** GET /api/entry-passes/by-purchase/:purchaseId */
exports.listByPurchase = async (req, res, next) => {
  try {
    const rows = await EntryPass.findAll({
      where: { purchaseId: req.params.purchaseId },
      order: [["id", "ASC"]],
    });
    res.json({ data: rows });
  } catch (e) {
    next(e);
  }
};

// --------- REDEEM / STATUS (puerta) ---------
/** GET /api/entry-passes/:code/status */
exports.status = async (req, res, next) => {
  try {
    const pass = await EntryPass.findOne({ where: { code: req.params.code } });
    if (!pass) return res.status(404).json({ ok: false, reason: "INVALID" });
    res.json({ ok: true, status: pass.status, usedAt: pass.usedAt });
  } catch (e) {
    next(e);
  }
};

/** POST /api/entry-passes/:code/redeem */
exports.redeem = async (req, res, next) => {
  const { code } = req.params;
  const staffId = req.user?.id || null; // tu middleware de auth debería setear req.user
  const deviceInfo = { ua: req.headers["user-agent"] || "" };

  try {
    await sequelize.transaction(async (t) => {
      const pass = await EntryPass.findOne({
        where: { code },
        transaction: t,
        lock: t.LOCK.UPDATE,
      });
      if (!pass) return res.status(404).json({ ok: false, reason: "INVALID" });
      if (pass.status === "VOID")
        return res.status(410).json({ ok: false, reason: "VOIDED" });
      if (pass.status === "USED")
        return res
          .status(409)
          .json({ ok: false, reason: "ALREADY_USED", usedAt: pass.usedAt });

      await pass.update(
        { status: "USED", usedAt: new Date(), usedBy: staffId, deviceInfo },
        { transaction: t }
      );
      res.json({ ok: true, code: pass.code, usedAt: pass.usedAt });
    });
  } catch (e) {
    next(e);
  }
};

// --------- QR SVG ROTULADO ---------
function extractInnerSvg(svgString) {
  const start = svgString.indexOf(">") + 1;
  const end = svgString.lastIndexOf("</svg>");
  return svgString.slice(start, end);
}

/** GET /api/entry-passes/:code/qr.svg  (título + QR + código) */
exports.qrSvgLabeled = async (req, res, next) => {
  try {
    const { code } = req.params;
    const pass = await EntryPass.findOne({ where: { code } });
    if (!pass) return res.status(404).send("QR not found");

    const rawSvg = await QRCode.toString(pass.code, {
      type: "svg",
      errorCorrectionLevel: "M",
      margin: 0,
      width: 512,
    });

    const PAD = 24,
      TITLE_H = 32,
      GAP = 10,
      QR_SIZE = 512,
      CODE_H = 24,
      BOT_PAD = 24;
    const W = QR_SIZE + PAD * 2;
    const H = PAD + TITLE_H + GAP + QR_SIZE + GAP + CODE_H + BOT_PAD;
    const title = "QR ÚNICO — NO COMPARTAS";
    const inner = extractInnerSvg(rawSvg);

    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
  <defs>
    <style>
      .title { font: 600 18px system-ui, -apple-system, Segoe UI, Roboto, Arial; fill: #111; letter-spacing: 0.5px; }
      .code  { font: 500 14px ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", monospace; fill: #222; }
    </style>
  </defs>
  <rect x="0" y="0" width="${W}" height="${H}" fill="#fff" />
  <text class="title" x="${W / 2}" y="${
      PAD + 22
    }" text-anchor="middle">${title}</text>
  <g transform="translate(${PAD}, ${PAD + TITLE_H + GAP})">${inner}</g>
  <text class="code" x="${W / 2}" y="${
      PAD + TITLE_H + GAP + QR_SIZE + GAP + 16
    }" text-anchor="middle">${pass.code}</text>
</svg>`;

    res.set("Content-Type", "image/svg+xml");
    res.set("Cache-Control", "no-store");
    return res.status(200).send(svg);
  } catch (e) {
    next(e);
  }
};

// --------- PDF (1 página y multi-página) ---------
async function drawTicketPage(doc, pass, event, logoBuf) {
  const w = doc.page.width,
    h = doc.page.height;
  const M = 24; // margen
  let y = M;

  // 1) Logo centrado
  if (logoBuf) {
    const LOGO_W = 72; // 64–96 si quieres más/menos
    doc.image(logoBuf, (w - LOGO_W) / 2, y, { width: LOGO_W });
    y += LOGO_W + 10;
  }

  // 2) Título
  const title = "QR ÚNICO — NO COMPARTAS";
  doc.font("Helvetica-Bold").fontSize(14).fillColor("#111");
  const tH = doc.heightOfString(title, { width: w - 2 * M, align: "center" });
  doc.text(title, M, y, { width: w - 2 * M, align: "center" });
  y += tH + 8;

  // 3) Nombre del evento (auto-wrap y más aire)
  let eH = 0;
  if (event?.name) {
    doc.font("Helvetica").fontSize(11).fillColor("#444");
    eH = doc.heightOfString(event.name, { width: w - 2 * M, align: "center" });
    doc.text(event.name, M, y, { width: w - 2 * M, align: "center" });
    y += eH + 12;
  } else {
    y += 8;
  }

  // 4) Calculamos el tamaño MÁXIMO del QR según el alto que queda
  doc.font("Courier-Bold").fontSize(12);
  const codeH = doc.heightOfString(pass.code, {
    width: w - 2 * M,
    align: "center",
  });

  let footerH = 0;
  if (event?.endDate) {
    doc.font("Helvetica").fontSize(9);
    footerH =
      doc.heightOfString(`Evento válido hasta: ${event.endDate}`, {
        width: w - 2 * M,
        align: "center",
      }) + 6;
  }

  const gapAfterQr = 10; // espacio QR -> código
  const bottomReserve = M + footerH; // margen inferior + footer (si hay)
  const maxQrByWidth = w - 2 * M;
  const maxQrByHeight = h - y - bottomReserve - codeH - gapAfterQr;

  // El QR ocupa lo que quepa verticalmente (y nunca más que el ancho disponible)
  const qrSize = Math.max(120, Math.min(maxQrByWidth, maxQrByHeight));
  const qrX = (w - qrSize) / 2;

  const buf = await QRCode.toBuffer(pass.code, {
    type: "png",
    errorCorrectionLevel: "M",
    margin: 1,
    width: qrSize,
  });
  doc.image(buf, qrX, y, { width: qrSize });
  y += qrSize + gapAfterQr;

  // 5) Código centrado
  doc
    .font("Courier-Bold")
    .fontSize(12)
    .fillColor("#111")
    .text(pass.code, M, y, { width: w - 2 * M, align: "center" });

  // 6) Footer (opcional) pegado al borde inferior
  if (event?.endDate) {
    doc
      .font("Helvetica")
      .fontSize(9)
      .fillColor("#666")
      .text(`Evento válido hasta: ${event.endDate}`, M, h - M - 14, {
        width: w - 2 * M,
        align: "center",
      });
  }
}

/** GET /api/entry-passes/:code/ticket.pdf */
exports.ticketPdf = async (req, res, next) => {
  try {
    const { code } = req.params;
    const pass = await EntryPass.findOne({ where: { code } });
    if (!pass) return res.status(404).send("Ticket not found");

    const event = await Event.findByPk(pass.eventId);
    const logoBuf = await loadLogoBuffer();

    const doc = new PDFDocument({
      size: "A6",
      margin: 24,
      info: { Title: `Ticket ${code}` },
    });
    const download =
      String(req.query.download || "1") === "1" ? "attachment" : "inline";
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader(
      "Content-Disposition",
      `${download}; filename="ticket-${code}.pdf"`
    );
    doc.pipe(res);

    await drawTicketPage(doc, pass, event, logoBuf);
    doc.end();
  } catch (e) {
    next(e);
  }
};

/** GET /api/entry-passes/by-purchase/:purchaseId/tickets.pdf */
exports.purchaseTicketsPdf = async (req, res, next) => {
  try {
    const { purchaseId } = req.params;
    const passes = await EntryPass.findAll({
      where: { purchaseId },
      order: [["id", "ASC"]],
    });
    if (!passes.length) return res.status(404).send("Tickets not found");

    const event = await Event.findByPk(passes[0].eventId);
    const logoBuf = await loadLogoBuffer();

    const doc = new PDFDocument({
      size: "A6",
      margin: 24,
      info: { Title: `Tickets ${purchaseId}` },
    });
    const download =
      String(req.query.download || "1") === "1" ? "attachment" : "inline";
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader(
      "Content-Disposition",
      `${download}; filename="tickets-${purchaseId}.pdf"`
    );
    doc.pipe(res);

    for (let i = 0; i < passes.length; i++) {
      if (i > 0) doc.addPage();
      await drawTicketPage(doc, passes[i], event, logoBuf);
    }
    doc.end();
  } catch (e) {
    next(e);
  }
};

// =================== "MIS TICKETS" (sin cambios de schema) ===================
// Asumimos que verifyClient setea req.user.id = purchaseId (tu userId de transacción).

/** GET /api/entry-passes/me */
exports.meList = async (req, res, next) => {
  try {
    const purchaseId = req.user?.id;
    if (!purchaseId) return res.status(401).json({ message: "unauthorized" });

    const where = { purchaseId };
    if (req.query.eventId) where.eventId = Number(req.query.eventId);
    if (req.query.status) where.status = String(req.query.status).toUpperCase();

    const rows = await EntryPass.findAll({
      where,
      order: [["createdAt", "DESC"]],
    });
    res.json({ data: rows });
  } catch (e) {
    next(e);
  }
};

/** GET /api/entry-passes/me/:code/qr.svg */
exports.meQrSvg = async (req, res, next) => {
  try {
    const purchaseId = req.user?.id;
    const code = req.params.code;
    if (!purchaseId) return res.status(401).send("unauthorized");

    const pass = await EntryPass.findOne({ where: { code, purchaseId } });
    if (!pass) return res.status(404).send("Not found");

    const rawSvg = await QRCode.toString(pass.code, {
      type: "svg",
      errorCorrectionLevel: "M",
      margin: 0,
      width: 512,
    });
    const PAD = 24,
      TITLE_H = 32,
      GAP = 10,
      QR_SIZE = 512,
      CODE_H = 24,
      BOT_PAD = 24;
    const W = QR_SIZE + PAD * 2,
      H = PAD + TITLE_H + GAP + QR_SIZE + GAP + CODE_H + BOT_PAD;
    const inner = extractInnerSvg(rawSvg);
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
      <defs><style>.title{font:600 18px system-ui;fill:#111}.code{font:500 14px ui-monospace;fill:#222}</style></defs>
      <rect width="${W}" height="${H}" fill="#fff"/>
      <text class="title" x="${W / 2}" y="${
      PAD + 22
    }" text-anchor="middle">QR ÚNICO — NO COMPARTAS</text>
      <g transform="translate(${PAD}, ${PAD + TITLE_H + GAP})">${inner}</g>
      <text class="code" x="${W / 2}" y="${
      PAD + TITLE_H + GAP + QR_SIZE + GAP + 16
    }" text-anchor="middle">${pass.code}</text>
    </svg>`;
    res.set("Content-Type", "image/svg+xml");
    res.send(svg);
  } catch (e) {
    next(e);
  }
};

/** GET /api/entry-passes/me/:code/ticket.pdf?download=0 */
exports.meTicketPdf = async (req, res, next) => {
  try {
    const purchaseId = req.user?.id;
    const code = req.params.code;
    if (!purchaseId) return res.status(401).send("unauthorized");

    const pass = await EntryPass.findOne({ where: { code, purchaseId } });
    if (!pass) return res.status(404).send("Not found");

    const event = await Event.findByPk(pass.eventId);
    const logoBuf = await loadLogoBuffer();

    const doc = new PDFDocument({
      size: "A6",
      margin: 24,
      info: { Title: `Ticket ${code}` },
    });
    const download =
      String(req.query.download || "1") === "1" ? "attachment" : "inline";
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader(
      "Content-Disposition",
      `${download}; filename="ticket-${code}.pdf"`
    );
    doc.pipe(res);
    await drawTicketPage(doc, pass, event, logoBuf);
    doc.end();
  } catch (e) {
    next(e);
  }
};

/** GET /api/entry-passes/me/tickets.pdf?download=0 */
exports.meTicketsPdf = async (req, res, next) => {
  try {
    const purchaseId = req.user?.id;
    if (!purchaseId) return res.status(401).send("unauthorized");

    const where = { purchaseId };
    if (req.query.eventId) where.eventId = Number(req.query.eventId);

    const passes = await EntryPass.findAll({ where, order: [["id", "ASC"]] });
    if (!passes.length) return res.status(404).send("No tickets");

    const event = await Event.findByPk(passes[0].eventId);
    const logoBuf = await loadLogoBuffer();

    const doc = new PDFDocument({
      size: "A6",
      margin: 24,
      info: { Title: `Mis Tickets` },
    });
    const download =
      String(req.query.download || "1") === "1" ? "attachment" : "inline";
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader(
      "Content-Disposition",
      `${download}; filename="mis-tickets.pdf"`
    );
    doc.pipe(res);

    for (let i = 0; i < passes.length; i++) {
      if (i > 0) doc.addPage();
      await drawTicketPage(doc, passes[i], event, logoBuf);
    }
    doc.end();
  } catch (e) {
    next(e);
  }
};

// --------- Logo loader (URL pública o ruta local) ---------
let _logoBuf = undefined; // cache simple
async function loadLogoBuffer() {
  if (_logoBuf !== undefined) return _logoBuf;

  const url = process.env.JL_LOGO_URL;
  const file = process.env.JL_LOGO_PATH;

  try {
    if (url && /^https?:\/\//i.test(url)) {
      const resp = await axios.get(url, { responseType: "arraybuffer" });
      _logoBuf = Buffer.from(resp.data);
      return _logoBuf;
    }
    if (file) {
      _logoBuf = fs.readFileSync(path.resolve(file));
      return _logoBuf;
    }
  } catch (_) {
    // si falla, seguimos sin logo
  }
  _logoBuf = null;
  return _logoBuf;
}
