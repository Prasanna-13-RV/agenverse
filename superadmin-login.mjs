import { loadEnv } from 'vite';
import { KeylessOfficeAuth } from './server/keyless-auth.mjs';
import { readCredentials } from './server/terminal-credentials.mjs';

for (const [key, value] of Object.entries(loadEnv('production', process.cwd(), ''))) {
  if (process.env[key] === undefined) process.env[key] = value;
}

async function main() {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    throw new Error('Run this command in an interactive terminal; do not pass credentials as arguments or pipe them.');
  }
  const service = new KeylessOfficeAuth({
    projectId: process.env.AGENVERSE_FIREBASE_PROJECT_ID,
    apiKey: process.env.AGENVERSE_FIREBASE_WEB_API_KEY,
    adminUid: process.env.AGENVERSE_FIREBASE_ADMIN_UID,
    officeId: process.env.AGENVERSE_FIREBASE_OFFICE_ID,
  });
  const { email, password } = await readCredentials(process.stdin, process.stdout);
  const result = await service.bootstrapSuperAdmin(email, password);
  console.log(result.created ? 'Super-admin record created.' : 'Super-admin record already matches this account.');
}

try {
  await main();
} catch (error) {
  if (['auth/invalid-credential', 'auth/wrong-password', 'auth/user-not-found', 'auth/user-disabled'].includes(error.code)) {
    console.error('Sign-in failed: invalid credentials or disabled account.');
  } else if (error.code === 'permission-denied') {
    console.error('Firestore denied the request. Publish the updated rules with the matching office ID and super-admin UID.');
  } else {
    console.error(`Super-admin setup failed: ${error.message}`);
  }
  process.exitCode = 1;
}
