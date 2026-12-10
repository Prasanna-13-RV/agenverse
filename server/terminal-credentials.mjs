import { createInterface } from 'node:readline';
import { Writable } from 'node:stream';

function question(rl, prompt) {
  return new Promise((resolve, reject) => {
    const closed = () => reject(new Error('Input cancelled.'));
    rl.once('close', closed);
    rl.question(prompt, (answer) => {
      rl.off('close', closed);
      resolve(answer);
    });
  });
}

export async function readCredentials(input, output) {
  if (!input.isTTY || !output.isTTY) {
    throw new Error('Run this command in an interactive terminal; do not pass credentials as arguments or pipe them.');
  }
  let silent = false;
  const display = new Writable({
    write(chunk, encoding, callback) {
      if (!silent) output.write(chunk, encoding);
      callback();
    },
  });
  const rl = createInterface({ input, output: display, terminal: true });
  rl.on('SIGINT', () => rl.close());
  try {
    const email = await question(rl, 'Worldline email: ');
    output.write('Firebase password (hidden): ');
    silent = true;
    let password;
    try { password = await question(rl, ''); }
    finally { silent = false; output.write('\n'); }
    if (!password) throw new Error('A Firebase password is required.');
    return { email, password };
  } finally {
    rl.close();
  }
}
