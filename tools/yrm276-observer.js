'use strict';

// Generate a separate app for supervised verification. Exclude existing drivers,
// dependencies, Flow cards, and the writable lock capability from this build.
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const out = path.resolve(process.argv[2]);
const app = require('../app.json');
const driver = app.drivers.find(d => d.id === 'YRM276');
fs.mkdirSync(out);
fs.mkdirSync(path.join(out, 'drivers/YRM276'), {recursive: true});
for (const file of ['assets', 'app.js', 'drivers/YRM276/assets',
  'drivers/YRM276/device.js', 'drivers/YRM276/driver.js']) {
  fs.cpSync(path.join(root, file), path.join(out, file), {recursive: true});
}
const dir = path.join(out, 'drivers/YRM276');
fs.renameSync(path.join(dir, 'device.js'), path.join(dir, 'base-device.js'));
fs.copyFileSync(path.join(__dirname, 'observer-session.js'), path.join(dir, 'device.js'));
driver.capabilities = ['yrm_secured', 'measure_battery', 'alarm_battery'];
const observer = {
  id: 'local.yrm276.observer', version: '0.1.7', sdk: 3, compatibility: '>=5.0.0',
  name: {en: 'YRM276 Observer'}, description: {en: 'Read secure lock and battery reports'},
  category: 'security', author: {name: 'YRM276 test build'}, images: app.images,
  capabilities: {
    yrm_secured: {type: 'boolean', title: {en: 'Reported secured'}, getable: true,
      setable: false, uiComponent: 'sensor', insights: false},
  },
  drivers: [driver],
};
fs.writeFileSync(path.join(out, 'app.json'), JSON.stringify(observer, null, 2));
