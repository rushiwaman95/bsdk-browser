'use strict';
const fs = require('node:fs');
const brand = require('../brand.json');

const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'));
pkg.name = brand.slug;          // valid npm name, so the "Invalid name" error can't come back
pkg.description = brand.name;   // shown by Windows for the launcher
fs.writeFileSync('package.json', JSON.stringify(pkg, null, 2) + '\n');
console.log('package.json synced with brand.json');
