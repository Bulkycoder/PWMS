import { getOrCreateUser } from './src/db/users.ts';
async function run() {
  try {
    await getOrCreateUser('some_uid', 'admin@pwms.com', 'Admin');
    console.log('Success');
  } catch (err) {
    console.error('Error:', err.message);
  }
  process.exit(0);
}
run();
