const { loadEnv } = require('../src/envLoader');
loadEnv();

const { createStore } = require('../src/db');
const { hashPin } = require('../src/auth');

async function seedAdmins() {
  const store = createStore();
  await store.init();
  const defaultPassword = (process.env.SEED_ADMIN_PASSWORD || '').trim();
  if (!defaultPassword) {
    throw new Error('SEED_ADMIN_PASSWORD must be set in environment before running seed_admins.js');
  }
  const primaryEmail = (process.env.SEED_ADMIN_EMAIL || 'info@owngo.in').trim();
  const primaryName = (process.env.SEED_ADMIN_NAME || 'Owngo Admin').trim();
  const defaults = [
    { email: primaryEmail, name: primaryName, pass: defaultPassword }
  ];
  for (const adm of defaults) {
    const saved = await store.upsertAdminAccount({
      email: adm.email,
      name: adm.name,
      passwordHash: hashPin(adm.pass),
      isActive: true
    });
    console.log(`Seeded admin: ${saved.email} (${saved.name})`);
  }
  const list = await store.listAdminAccounts();
  console.log(`Total admins in DB: ${list.length}`);
  await store.close();
}

seedAdmins().catch((err) => {
  console.error('Failed to seed admins:', err);
  process.exit(1);
});
