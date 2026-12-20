// prints non-2xx API bodies when DEBUG_API=1
const Test = require('supertest/lib/test');
const end = Test.prototype.end;
Test.prototype.end = function (fn) { return end.call(this, (err, res) => { if (process.env.DEBUG_API && res && res.status >= 400) console.log('HTTP', res.status, this.method, this.url, JSON.stringify(res.body)); fn && fn(err, res); }); };
