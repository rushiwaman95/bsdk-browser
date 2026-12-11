'use strict';
const fs = require('node:fs');
const sharp = require('sharp');

(async () => {
  const svg = 'src/assets/icon.svg';
  if (!fs.existsSync(svg)) throw new Error('Missing ' + svg);
  fs.mkdirSync('build', { recursive: true });

  const render = size => sharp(svg, { density: 512 })
    .resize(size, size, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
    .png();

  await render(512).toFile('build/icon.png');       // used for the exe icon
  await render(256).toFile('src/assets/icon.png');  // used for the window/taskbar icon
  console.log('Icons generated from', svg);
})().catch(err => { console.error(err); process.exit(1); });
