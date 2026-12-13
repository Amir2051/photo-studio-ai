import { createCameraCompanion } from './server.mjs';

const companion = createCameraCompanion();

try {
  await companion.listen();
} catch (error) {
  console.error('Could not start Minu Camera Companion:', error.message);
  process.exit(1);
}

console.log('Minu Camera Companion 0.1.0 listening only on 127.0.0.1:43820');
console.log('One-time Studio pairing code: ' + companion.pairingCode.match(/.{1,4}/g).join('-'));
console.log('Pair at https://studio.safenestt.com. This code expires in five minutes.');
if (process.argv.includes('--simulator')) console.log('Simulator enabled: one synthetic PTZ camera will appear after pairing.');

const stop = () => companion.close().finally(() => process.exit(0));
process.once('SIGINT', stop);
process.once('SIGTERM', stop);
