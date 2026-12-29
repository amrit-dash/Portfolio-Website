// Firestore rules for the automation collections. Run: npm run test:automation:emu
const { test, before, after } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const {
  initializeTestEnvironment, assertSucceeds, assertFails,
} = require('@firebase/rules-unit-testing');
const {
  doc, collection, getDoc, getDocs, setDoc, updateDoc, deleteDoc, setLogLevel,
} = require('firebase/firestore');

// The denials under test are expected; without this the SDK prints each one.
setLogLevel('silent');

const OWNER_READABLE = ['workflows', 'workflow_runs', 'review_items', 'github_accounts', 'github_repos', 'guests'];
const SERVER_ONLY = ['server_secrets', 'agent_requests'];

let env, owner, stranger, signedOut;

before(async () => {
  env = await initializeTestEnvironment({
    projectId: 'demo-amritos',
    firestore: { rules: fs.readFileSync(path.join(__dirname, '../../firestore.rules'), 'utf8') },
  });
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async (ctx) => {
    for (const name of [...OWNER_READABLE, ...SERVER_ONLY]) {
      await setDoc(doc(ctx.firestore(), name, 'seed'), { v: 1 });
    }
  });
  const as = (uid, email) => env.authenticatedContext(uid, { email, email_verified: true }).firestore();
  owner = as('owner', 'amrit.dash60@gmail.com');
  stranger = as('stranger', 'someone@example.com');
  signedOut = env.unauthenticatedContext().firestore();
});

after(async () => { await env?.cleanup(); });

const writes = (db, name) => [
  () => setDoc(doc(db, name, 'created'), { v: 2 }),
  () => updateDoc(doc(db, name, 'seed'), { v: 2 }),
  () => deleteDoc(doc(db, name, 'seed')),
];

for (const name of OWNER_READABLE) {
  test(`${name}: owner can read`, async () => {
    await assertSucceeds(getDoc(doc(owner, name, 'seed')));
    await assertSucceeds(getDocs(collection(owner, name)));
  });
  test(`${name}: owner cannot write`, async () => {
    for (const write of writes(owner, name)) await assertFails(write());
  });
  test(`${name}: signed-out and other users cannot read`, async () => {
    for (const db of [signedOut, stranger]) {
      await assertFails(getDoc(doc(db, name, 'seed')));
      await assertFails(getDocs(collection(db, name)));
    }
  });
}

for (const name of SERVER_ONLY) {
  test(`${name}: nobody can read or write, the owner included`, async () => {
    for (const db of [owner, stranger, signedOut]) {
      await assertFails(getDoc(doc(db, name, 'seed')));
      await assertFails(getDocs(collection(db, name)));
      for (const write of writes(db, name)) await assertFails(write());
    }
  });
}
