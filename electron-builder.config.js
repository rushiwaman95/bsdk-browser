'use strict';
const brand = require('./brand.json');
// electron-builder fills in ${productName}, ${version} and ${ext} itself
const artifactName = '${productName}-${version}-portable.${ext}';

module.exports = {
  appId: brand.appId,
  productName: brand.name,
  // Shown by Windows (Task Manager, file properties)
  extraMetadata: { name: brand.slug, description: brand.name },
  icon: 'build/icon.png',
  directories: { output: 'dist' },
  files: ['src/**/*', 'brand.json', 'package.json'],
  extraResources: [{ from: 'resources/tor', to: 'tor' }],
  win: { icon: 'build/icon.png', target: ['portable'], artifactName },
  portable: { artifactName }
};
