// Copies the static web app into www/, the folder Capacitor packages into the APK.
import { cpSync, rmSync, mkdirSync } from 'node:fs';

const files = ['index.html', 'manifest.webmanifest', 'sw.js', 'css', 'js', 'icons', 'vendor'];
rmSync('www', { recursive: true, force: true });
mkdirSync('www');
for (const f of files) cpSync(f, `www/${f}`, { recursive: true });
console.log('Web app copied to www/');
