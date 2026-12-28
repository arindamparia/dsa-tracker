const https = require('https');

const HOST = 'algotracker.xyz';
const KEY = 'f1d2c3b4a5e64f7a8b9c0d1e2f3a4b5c';
const KEY_LOCATION = `https://${HOST}/${KEY}.txt`;

const URL_LIST = [
  `https://${HOST}/`,
  `https://${HOST}/welcome`,
  `https://${HOST}/features`,
  `https://${HOST}/topics`,
  `https://${HOST}/companies`,
  `https://${HOST}/blind-75`,
  `https://${HOST}/spaced-repetition`,
];

const body = JSON.stringify({
  host: HOST,
  key: KEY,
  keyLocation: KEY_LOCATION,
  urlList: URL_LIST,
});

const req = https.request(
  'https://api.indexnow.org/indexnow',
  {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': Buffer.byteLength(body),
    },
  },
  (res) => {
    let data = '';
    res.on('data', (chunk) => { data += chunk; });
    res.on('end', () => {
      if (res.statusCode >= 200 && res.statusCode < 300) {
        console.log(`✅ IndexNow submitted ${URL_LIST.length} URLs (HTTP ${res.statusCode})`);
      } else {
        console.error(`❌ IndexNow failed (HTTP ${res.statusCode}): ${data}`);
      }
    });
  }
);

req.on('error', (e) => {
  console.error(`❌ IndexNow request error: ${e.message}`);
});

req.write(body);
req.end();
