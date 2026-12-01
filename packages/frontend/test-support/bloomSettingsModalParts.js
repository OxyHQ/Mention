// The language 2.9.0 draws its settings rows from `@oxy.so/bloom/settings-modal/rows` and its fields
// from `/fields` (lean entries of the same components); a suite mocks the barrel,
// `@oxy.so/bloom/settings-modal`. Under Jest both entries are the barrel, so the suite's mock is
// what the language draws, as it was when the language imported the barrel.
module.exports = require('@oxy.so/bloom/settings-modal');
