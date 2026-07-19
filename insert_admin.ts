import { db } from './src/db/index.ts';
import { users } from './src/db/schema.ts';
import { eq } from 'drizzle-orm';

async function run() {
  const email = 'admin@pwms.com';
  const existing = await db.select().from(users).where(eq(users.email, email));
  if (existing.length === 0) {
    await db.insert(users).values({
      uid: 'pending', // will be updated on first login
      email,
      name: 'Admin',
      role: 'admin',
      status: 'active'
    });
    console.log('Inserted admin@pwms.com as admin');
  } else {
    await db.update(users).set({ role: 'admin' }).where(eq(users.email, email));
    console.log('Updated admin@pwms.com to admin');
  }
  process.exit(0);
}
run();
