"use strict";

const axios = require("axios");
const fs = require("fs");
const path = require("path");
const sequelize = require("../db/connection");
const Event = require("../models/event");
const EntryPass = require("../models/entryPass");
// ❌ QUITADO: const { customAlphabet } = require("nanoid");
const QRCode = require("qrcode");
const PDFDocument = require("pdfkit");

if (!EntryPass.associations.event) {
  EntryPass.belongsTo(Event, { as: "event", foreignKey: "eventId" });
}

// ===== Resolver modelo Users (users.js o user.js) =====
let UserModel = null;
try {
  UserModel = require("../models/users");
} catch {
  try {
    UserModel = require("../models/user");
  } catch {
    UserModel = null; // seguiremos pudiendo generar si mandan dni
  }
}

// ===== Utilidades =====
const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // sin 0/O/1/I

// --- Opción 2: import dinámico ESM para nanoid ---
let _customAlphabetFn = null; // cache de la función customAlphabet
async function nanoidOnce(length = 12) {
  if (!_customAlphabetFn) {
    const mod = await import("nanoid"); // carga ESM en CommonJS
    _customAlphabetFn = mod.customAlphabet;
  }
  const gen = _customAlphabetFn(alphabet, length);
  return gen();
}

async function makeCode(eventCode) {
  const id = await nanoidOnce(12);
  return `${eventCode}-${id}`;
}

// Path determinista para que el front suba a Firebase
function buildStoragePath(eventCode, ownerKey, code, format = "svg") {
  const ec = (eventCode || "").replace(/[^A-Z0-9\-]/gi, "");
  return `public/entry-passes/${ec}/${ownerKey}/${code}.${format}`;
}

function extractInnerSvg(svgString) {
  const start = svgString.indexOf(">") + 1;
  const end = svgString.lastIndexOf("</svg>");
  return svgString.slice(start, end);
}

// ====== GENERACIÓN (para el front) ======
/**
 * POST /api/entry-passes/generate
 * Body:
 *  - eventId: number (req)
 *  - quantity: number >=1 (req)
 *  - dni: string (opt si envías purchaseId o token con dni)
 *  - purchaseId: number (opt) -> en tu flujo anterior = Users.id (agrupador / idempotencia)
 *
 * Respuesta: { passes: [{... , storagePath}] }
 */
exports.generate = async (req, res, next) => {
  try {
    const { eventId, quantity, purchaseId, dni } = req.body || {};
    const qty = Math.max(1, Number(quantity || 0));

    if (!eventId || !qty) {
      return res
        .status(400)
        .json({ message: "eventId y quantity son requeridos" });
    }

    // Resolver DNI
    let effectiveDni = (dni || "").toString().trim();
    console.log("[EntryPass.generate] body:", {
      eventId,
      quantity,
      purchaseId,
      dniBody: dni,
    });

    if (!effectiveDni && purchaseId) {
      // mapea purchaseId (Users.id) -> dni
      let UserModel = null;
      try {
        UserModel = require("../models/users");
      } catch {
        try {
          UserModel = require("../models/user");
        } catch {}
      }
      if (!UserModel)
        return res
          .status(500)
          .json({ message: "Modelo Users/User no disponible" });

      const u = await UserModel.findByPk(purchaseId, {
        attributes: ["id", "dni"],
      });
      if (!u)
        return res
          .status(404)
          .json({ message: "Usuario (purchaseId) no encontrado" });
      effectiveDni = (u.dni || "").toString().trim();
    }

    if (!effectiveDni) {
      effectiveDni =
        (req.me && req.me.dni) ||
        (req.user && (req.user.dni || req.user.document || req.user.doc)) ||
        "";
    }

    console.log("[EntryPass.generate] resolved:", { effectiveDni });

    if (!effectiveDni) {
      return res
        .status(400)
        .json({ message: "dni requerido (o purchaseId que mapee a Users.id)" });
    }

    // Evento
    const event = await Event.findByPk(eventId);
    if (!event) return res.status(404).json({ message: "Event not found" });
    if (!event.qrEnabled)
      return res.status(409).json({ message: "QR not enabled for this event" });
    const eventCode = event.eventCode || `EVT-${event.id}`;

    // Insert
    const rows = await sequelize.transaction(async (t) => {
      const whereIdem = purchaseId
        ? { purchaseId }
        : { eventId: event.id, userDni: effectiveDni };

      const existing = await EntryPass.findAll({
        where: whereIdem,
        transaction: t,
        lock: t.LOCK.UPDATE,
      });
      const need = Math.max(0, qty - existing.length);
      const created = [];

      // Guardar también en userId si el DNI es numérico (evitar violar FK)
      const dniIsNumeric = /^[0-9]+$/.test(effectiveDni);
      const userIdFromDni = dniIsNumeric ? Number(effectiveDni) : null;

      for (let i = 0; i < need; i++) {
        // ✅ usar nanoid con import dinámico (opción 2)
        let code = await makeCode(eventCode);

        // asegurar unicidad con reintentos
        for (let tries = 0; tries < 5; tries++) {
          const clash = await EntryPass.findOne({
            where: { code },
            transaction: t,
            lock: t.LOCK.UPDATE,
          });
          if (!clash) break;
          code = await makeCode(eventCode);
        }

        const payload = {
          eventId: event.id,
          userDni: effectiveDni,
          userId: userIdFromDni,
          purchaseId: purchaseId ?? null,
          code,
          status: "UNUSED",
        };

        console.log("[EntryPass.generate] create payload:", payload);

        const pass = await EntryPass.create(payload, { transaction: t });
        created.push(pass);
      }

      return [...existing, ...created];
    });

    const ownerKey = purchaseId ?? effectiveDni;
    const response = rows.map((p) => {
      const r = p.toJSON();
      r.storagePath = `public/entry-passes/${(
        event.eventCode || `EVT-${event.id}`
      ).replace(/[^A-Z0-9\-]/gi, "")}/${ownerKey}/${p.code}.svg`;
      return r;
    });

    res.status(201).json({ passes: response });
  } catch (err) {
    console.error("[EntryPass.generate] error:", err);
    next(err);
  }
};

// ====== GUARDAR URL DEL QR SUBIDO (Front->Back) ======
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

// ====== LISTADOS por purchaseId (retro-compatibilidad) ======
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

// ====== REDEEM / STATUS (puerta) ======
/** GET /api/entry-passes/:code/status */
exports.status = async (req, res, next) => {
  try {
    const pass = await EntryPass.findOne({
      where: { code: req.params.code },
      include: [
        {
          model: Event,
          as: "event",
          attributes: ["id", "name", "imageUrl"]
        }
      ]
    });

    if (!pass)
      return res.status(404).json({ ok: false, reason: "INVALID" });

    res.json({
      ok: true,
      status: pass.status,
      usedAt: pass.usedAt,
      event: pass.event
        ? {
            id: pass.event.id,
            name: pass.event.name,
            imageUrl: pass.event.imageUrl,
          }
        : null,
    });
  } catch (e) {
    next(e);
  }
};

/** POST /api/entry-passes/:code/redeem */
exports.redeem = async (req, res, next) => {
  const { code } = req.params;
  const staffId = req.user?.id || null;
  const deviceInfo = { ua: req.headers["user-agent"] || "" };

  try {
    await sequelize.transaction(async (t) => {
      const pass = await EntryPass.findOne({
        where: { code },
        include: [
          {
            model: Event,
            as: "event",
            attributes: ["id", "name", "imageUrl"]
          }
        ],
        transaction: t,
        lock: t.LOCK.UPDATE,
      });

      if (!pass)
        return res.status(404).json({ ok: false, reason: "INVALID" });

      if (pass.status === "VOID")
        return res.status(410).json({ ok: false, reason: "VOIDED" });

      if (pass.status === "USED")
        return res.status(409).json({
          ok: false,
          reason: "ALREADY_USED",
          usedAt: pass.usedAt,
          event: pass.event
            ? {
                id: pass.event.id,
                name: pass.event.name,
                imageUrl: pass.event.imageUrl,
              }
            : null,
        });

      await pass.update(
        {
          status: "USED",
          usedAt: new Date(),
          usedBy: staffId,
          deviceInfo,
        },
        { transaction: t }
      );

      res.json({
        ok: true,
        code: pass.code,
        usedAt: pass.usedAt,
        event: pass.event
          ? {
              id: pass.event.id,
              name: pass.event.name,
              imageUrl: pass.event.imageUrl,
            }
          : null,
      });
    });
  } catch (e) {
    next(e);
  }
};

// ====== QR SVG ROTULADO ======
/** GET /api/entry-passes/:code/qr.svg  (título + QR + código) */
exports.qrSvgLabeled = async (req, res, next) => {
  try {
    const { code } = req.params;
    const pass = await EntryPass.findOne({ where: { code } });
    if (!pass) return res.status(404).send("QR not found");

    // ---------- DEBUG LOGS ----------
    console.log("[QR] qrSvgLabeled -> code:", code);
    console.log(
      "[QR] pass.id/eventId/status:",
      pass.id,
      pass.eventId,
      pass.status
    );

    const rawSvg = await QRCode.toString(pass.code, {
      type: "svg",
      errorCorrectionLevel: "M",
      margin: 0,
      width: 512, // tamaño “real” del QR
    });

    console.log("[QR] rawSvg.head:", rawSvg.slice(0, 120).replace(/\s+/g, " "));
    console.log("[QR] rawSvg.tail:", rawSvg.slice(-120).replace(/\s+/g, " "));

    const cleaned = rawSvg
      .replace(/^\uFEFF/, "")
      .replace(/<\?xml[^>]*>/i, "")
      .replace(/<!DOCTYPE[^>]*>/i, "");

    const PAD = 24,
      TITLE_H = 32,
      GAP = 10,
      QR_SIZE = 512,
      CODE_H = 24,
      BOT_PAD = 24;
    const W = QR_SIZE + PAD * 2;
    const H = PAD + TITLE_H + GAP + QR_SIZE + GAP + CODE_H + BOT_PAD;
    const title = "QR ÚNICO — NO COMPARTAS";

    // anidar el SVG completo posicionándolo con x/y
    const nestedSvg = cleaned.replace(
      /<svg\b([^>]*)>/i,
      (m, attrs) =>
        `<svg ${attrs} x="${PAD}" y="${
          PAD + TITLE_H + GAP
        }" width="${QR_SIZE}" height="${QR_SIZE}">`
    );

    const wrapper = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
  <defs>
    <style>
      .title { font: 600 18px system-ui, -apple-system, Segoe UI, Roboto, Arial; fill: #111; letter-spacing: .5px; }
      .code  { font: 500 14px ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace; fill: #222; }
    </style>
  </defs>
  <rect x="0" y="0" width="${W}" height="${H}" fill="#fff"/>
  <text class="title" x="${W / 2}" y="${
      PAD + 22
    }" text-anchor="middle">${title}</text>
  ${nestedSvg}
  <text class="code" x="${W / 2}" y="${
      PAD + TITLE_H + GAP + QR_SIZE + GAP + 16
    }" text-anchor="middle">${pass.code}</text>
</svg>`;

    res.set("Content-Type", "image/svg+xml; charset=utf-8");
    res.set("Cache-Control", "no-store");
    console.log("[QR] wrapper.length:", wrapper.length, "bytes");
    res.status(200).send(wrapper);
  } catch (e) {
    console.error("[QR] qrSvgLabeled ERROR:", e);
    next(e);
  }
};

// ====== PDF (1 página y multi-página) ======
async function drawTicketPage(doc, pass, event, logoBuf) {
  const w = doc.page.width,
    h = doc.page.height;
  const M = 24; // margen
  let y = M;

  // 1) Logo centrado
  if (logoBuf) {
    const LOGO_W = 72;
    doc.image(logoBuf, (w - LOGO_W) / 2, y, { width: LOGO_W });
    y += LOGO_W + 10;
  }

  // 2) Título
  const title = "QR ÚNICO — NO COMPARTAS";
  doc.font("Helvetica-Bold").fontSize(14).fillColor("#111");
  const tH = doc.heightOfString(title, { width: w - 2 * M, align: "center" });
  doc.text(title, M, y, { width: w - 2 * M, align: "center" });
  y += tH + 8;

  // 3) Nombre del evento
  let eH = 0;
  if (event?.name) {
    doc.font("Helvetica").fontSize(11).fillColor("#444");
    eH = doc.heightOfString(event.name, { width: w - 2 * M, align: "center" });
    doc.text(event.name, M, y, { width: w - 2 * M, align: "center" });
    y += eH + 12;
  } else {
    y += 8;
  }

  // 4) QR y cálculo de alturas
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

  const gapAfterQr = 10;
  const bottomReserve = M + footerH;
  const maxQrByWidth = w - 2 * M;
  const maxQrByHeight = h - y - bottomReserve - codeH - gapAfterQr;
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

  // 5) Código
  doc
    .font("Courier-Bold")
    .fontSize(12)
    .fillColor("#111")
    .text(pass.code, M, y, { width: w - 2 * M, align: "center" });

  // 6) Footer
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

// =================== "MIS TICKETS" (DNI-first) ===================
// GET /api/entry-passes/me
exports.meList = async (req, res) => {
  const dni = req.me?.dni || req.query?.dni;
  if (!dni) return res.status(401).json({ error: "dni requerido" });

  const eventId = req.query.eventId ? Number(req.query.eventId) : undefined;
  const status = req.query.status ? String(req.query.status) : undefined;

  const passes = await EntryPass.findAll({
    where: {
      userDni: dni,
      ...(eventId ? { eventId } : {}),
      ...(status ? { status } : {}),
    },
    order: [["createdAt", "DESC"]],
    include: [
      {
        model: Event,
        as: "event",
        attributes: [
          "id",
          "name",
          "eventCode",
          "imageUrl",
          "startDate",
          "endDate",
          "price",
        ],
      },
    ],
  });

  res.json({
    data: passes.map((p) => ({
      id: p.id,
      eventId: p.eventId,
      userDni: p.userDni,
      purchaseId: p.purchaseId,
      code: p.code,
      status: p.status,
      storagePath: p.storagePath,
      qrUrl: p.qrUrl,
      createdAt: p.createdAt,
      event: p.event
        ? {
            id: p.event.id,
            name: p.event.name,
            eventCode: p.event.eventCode,
            imageUrl: p.event.imageUrl,
            startDate: p.event.startDate,
            endDate: p.event.endDate,
            price: p.event.price,
          }
        : null,
    })),
    total: passes.length,
  });
};

// GET /api/entry-passes/me/:code/qr.svg
exports.meQrSvg = async (req, res, next) => {
  try {
    const dni = req.me?.dni || req.query?.dni;
    const code = req.params.code;
    if (!dni) return res.status(401).send("dni requerido");

    const pass = await EntryPass.findOne({ where: { code, userDni: dni } });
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

// GET /api/entry-passes/me/:code/ticket.pdf?download=0
exports.meTicketPdf = async (req, res, next) => {
  try {
    const dni = req.me?.dni || req.query?.dni;
    const code = req.params.code;
    if (!dni) return res.status(401).send("dni requerido");

    const pass = await EntryPass.findOne({ where: { code, userDni: dni } });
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

// GET /api/entry-passes/me/tickets.pdf?download=0
exports.meTicketsPdf = async (req, res, next) => {
  try {
    const dni = req.me?.dni || req.query?.dni;
    if (!dni) return res.status(401).send("dni requerido");

    const where = { userDni: dni };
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

// ===== Logo loader (URL pública o ruta local) =====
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
  } catch {
    // si falla, seguimos sin logo
  }
  _logoBuf = null;
  return _logoBuf;
}
