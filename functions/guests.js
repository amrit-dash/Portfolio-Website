/* Visitors by number. The browser keeps a random ID from here; only its owner and the server
   know it. A visitor who deletes it is a new guest with the next number.
   `guests/{id}` is one visitor, `stats/guests` holds the last number given out and the totals. */
const { FieldValue } = require('firebase-admin/firestore');

// Coming back after half an hour is a new visit.
const VISIT_GAP_MS = 30 * 60e3;
const ID = /^[A-Za-z0-9]{20}$/; // the shape of a Firestore ID
const ROBOT = /bot\b|crawl|spider|slurp|headless|lighthouse|preview|facebookexternalhit/i;
const isRobot = (userAgent) => !userAgent || ROBOT.test(userAgent);

/* Notes that a visitor is here: { id, number, visits, isNew, isVisit }, or null for one without
   a record. Only `mayAdd` gives out a new number. */
async function seeGuest({ db, id, type, geo = {}, source = null, mayAdd = false, now = Date.now() }) {
  const totals = db.doc('stats/guests');
  return db.runTransaction(async (tx) => {
    const known = ID.test(id || '') ? await tx.get(db.doc(`guests/${id}`)) : null;
    const place = geo.country ? { country: geo.country, region: geo.region || null, city: geo.city || null } : {};
    if (known && known.exists) {
      const was = known.data();
      const isVisit = type === 'view' && now - was.lastSeen.toMillis() > VISIT_GAP_MS;
      const visits = was.visits + (isVisit ? 1 : 0);
      tx.update(known.ref, {
        ...place, visits, lastSeen: new Date(now),
        ...(type === 'bot:chat' ? { chats: FieldValue.increment(1) } : {}),
      });
      if (isVisit) {
        tx.set(totals, { visits: FieldValue.increment(1), ...(was.visits === 1 ? { returning: FieldValue.increment(1) } : {}) }, { merge: true });
      }
      return { id: known.id, number: was.number, visits, isNew: false, isVisit };
    }
    if (!mayAdd) return null;
    const last = await tx.get(totals);
    const number = ((last.exists && last.data().last) || 0) + 1;
    const ref = db.collection('guests').doc();
    tx.set(ref, {
      number, visits: 1, chats: 0, firstSeen: new Date(now), lastSeen: new Date(now),
      country: null, region: null, city: null, ...place, source,
    });
    tx.set(totals, { last: number, visits: FieldValue.increment(1) }, { merge: true });
    return { id: ref.id, number, visits: 1, isNew: true, isVisit: true };
  });
}

async function guestNumber(db, id) {
  if (!ID.test(id || '')) return null;
  const snap = await db.doc(`guests/${id}`).get();
  return snap.exists ? snap.data().number : null;
}

module.exports = { seeGuest, guestNumber, isRobot, VISIT_GAP_MS };
