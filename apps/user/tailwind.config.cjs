const path = require('node:path');
const base = require('../../packages/ui/tailwind.config.cjs');
const here = (p) => path.join(__dirname, p).replace(/\\/g, '/');

module.exports = {
  ...base,
  content: [
    here('src/**/*.{tsx,ts,jsx,js}'), here('index.html'),
    here('../../packages/ui/components/**/*.{tsx,ts,jsx,js}'),
  ],
};
