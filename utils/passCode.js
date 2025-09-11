'use strict';
const { customAlphabet } = require('nanoid');
const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // sin 0/O/1/I
const nanoid = customAlphabet(alphabet, 12);

/** Genera un code único tipo EVT-XXXX-XXXXXXXXXXXX con retry por colisión */
async function makeUniquePassCode(eventCode, EntryPass, t, maxTries = 6) {
  for (let i = 0; i < maxTries; i++) {
    const code = `${eventCode}-${nanoid()}`;
    const exists = await EntryPass.findOne({ where: { code }, transaction: t, lock: t.LOCK.UPDATE });
    if (!exists) return code;
  }
  throw new Error('Could not generate unique QR code (collision)');
}

module.exports = { makeUniquePassCode };
