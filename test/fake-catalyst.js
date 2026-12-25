'use strict';

// A small local HTTP server that answers the Catalyst calls this repo makes, so the tests run the real @zcatalyst
// packages without a Catalyst project. It follows the rules that the code relies on: unique and mandatory columns,
// column lengths, numbers that come back as text, at most 300 rows per SELECT and per DELETE, at most five conditions.
// = ignores upper and lower case, a unique column does not. ROWIDs are not in the order of insertion.
// It is not a full Data Store.
//
// An UPDATE with a condition is not a lock, so this fake does not treat it as one: it finds its rows, waits, and then
// writes. An insert into a unique column has one winner.
const http = require('node:http');
const { setTimeout: sleep } = require('node:timers/promises');

const MAX_ROWS = 300;
const big = (v) => BigInt(v ?? 0);

const matches = (row, where) => where.every(([column, op, value]) => {
  if (typeof value === 'string') return op === '=' && String(row[column] ?? '').toLowerCase() === value.toLowerCase();
  const a = big(row[column]);
  return { '=': a === value, '>': a > value, '<': a < value, '>=': a >= value, '<=': a <= value }[op];
});

function pairs(text, separator, operators) {
  return text.split(separator).map((part) => {
    const c = new RegExp(`^(\\w+) (${operators}) (?:'([^']*)'|(\\d+))$`).exec(part);
    if (!c) throw new Error('The fake does not understand: ' + part);
    return [c[1], c[2], c[3] === undefined ? BigInt(c[4]) : c[3]];
  });
}
function conditions(text) {
  const list = pairs(text, ' AND ', '=|>=|<=|>|<');
  if (list.length > 5) throw new Error('More than five conditions');
  return list;
}

// Values come back as text, the way numbers do.
const asText = (row) => Object.fromEntries(Object.entries(row).map(([k, v]) => [k, String(v)]));

async function startFake(schema) {
  const tables = Object.fromEntries(Object.keys(schema).map((name) => [name, []]));
  let counter = 0;
  // Like the real ones: larger than a safe JavaScript integer, and a later row can have a smaller one.
  const nextId = () => String(17000000000000000n + BigInt(counter++ ^ 5));
  const fake = { tables, calls: [], jobs: [], before: null, after: null, jitterMs: 0 };

  function problem(table, row, existing, batch) {
    for (const [column, value] of Object.entries(row)) {
      if (column === 'ROWID') continue;
      const rule = schema[table][column];
      if (!rule) return [400, `No column ${column}`, 'INVALID_INPUT'];
      if (rule.type === 'BigInt' && !/^-?\d{1,19}$/.test(String(value))) return [400, `${column} must be a number`, 'INVALID_INPUT'];
      if (rule.max && String(value).length > rule.max) return [400, `${column} is too long`, 'INVALID_INPUT'];
      if (rule.unique && [...tables[table], ...batch].some((other) => other !== existing && other[column] === String(value))) {
        return [409, `Duplicate value for ${column}`, 'DUPLICATE_VALUE'];
      }
    }
    if (!existing) for (const [column, rule] of Object.entries(schema[table])) {
      if (rule.mandatory && (row[column] === undefined || row[column] === '')) return [403, `${column} is mandatory`, 'MANDATORY_MISSING'];
    }
    return null;
  }

  async function query(sql) {
    const table = /(?:FROM|UPDATE) (\w+)/.exec(sql)?.[1];
    if (!tables[table]) return [400, 'No such table', 'ZCQL QUERY ERROR'];
    let m = /^UPDATE \w+ SET (.+) WHERE (.+)$/.exec(sql);
    if (m) {
      const values = asText(Object.fromEntries(pairs(m[1], ', ', '=').map(([column, , value]) => [column, value])));
      const found = tables[table].filter((row) => matches(row, conditions(m[2])));
      await sleep(20);
      for (const row of found) Object.assign(row, values);
      return [200, found.map((row) => ({ [table]: { ROWID: row.ROWID, ...values } }))];
    }
    m = /^DELETE FROM \w+ WHERE (.+)$/.exec(sql);
    if (m) {
      const gone = new Set(tables[table].filter((row) => matches(row, conditions(m[1]))).slice(0, MAX_ROWS));
      tables[table] = tables[table].filter((row) => !gone.has(row));
      return [200, [{ [table]: { DELETED_ROWS_COUNT: String(gone.size) } }]];
    }
    m = /^SELECT (.+?) FROM \w+ WHERE (.+?)(?: ORDER BY (\w+) ASC)?(?: LIMIT (\d+))?$/.exec(sql);
    if (!m) throw new Error('The fake does not understand: ' + sql);
    const [, columns, where, order, limit = MAX_ROWS] = m;
    if (Number(limit) > MAX_ROWS) return [400, 'Too many rows asked for', 'ZCQL QUERY ERROR'];
    const rows = tables[table].filter((row) => matches(row, conditions(where)));
    if (order) rows.sort((a, b) => (big(a[order]) < big(b[order]) ? -1 : 1));
    return [200, rows.slice(0, Number(limit)).map((row) => ({
      [table]: Object.fromEntries(columns.split(', ').map((c) => {
        if (c !== 'ROWID' && !schema[table][c]) throw new Error('No column ' + c);
        return [c, row[c] ?? null];
      }))
    }))];
  }

  function answer(method, path, body) {
    if (path === '/query') return query(body.query);
    if (path === '/job_scheduling/job') {
      if (!/^.{1,20}$/.test(body.job_name)) return [400, { error_code: 'INVALID_INPUT', message: 'job_name should be within 1-20 char length' }];
      fake.jobs.push(body);
      return [200, { job_id: nextId(), job_meta_details: body }];
    }
    const [, table] = /^\/table\/(\w+)\/row$/.exec(path) || [];
    if (!tables[table]) return [404, 'No such table', 'INVALID_ID'];
    if (method === 'PATCH') {
      const [input] = body;
      const existing = tables[table].find((row) => row.ROWID === String(input.ROWID));
      if (!existing) return [200, []];
      return problem(table, input, existing, []) || [200, [Object.assign(existing, asText(input))]];
    }
    if (body.length > MAX_ROWS) return [400, 'Too many rows', 'INVALID_INPUT'];
    // All rows or none.
    const added = [];
    for (const input of body) {
      const bad = problem(table, input, undefined, added);
      if (bad) return bad;
      added.push({ ...asText(input), ROWID: nextId() });
    }
    tables[table].push(...added);
    return [201, added];
  }

  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const raw = Buffer.concat(chunks).toString();
    const call = { method: req.method, path: req.url.replace('/baas/v1/project/1', ''), headers: req.headers, raw };
    fake.calls.push(call);
    if (fake.jitterMs) await sleep(Math.random() * fake.jitterMs);
    // Tests use these to break, refuse or delay a call before it is applied, or to lose the reply after it is.
    let result = fake.before && await fake.before(call);
    if (result === 'drop') return req.socket.destroy();
    if (!Array.isArray(result)) {
      try { result = await answer(req.method, call.path, raw && JSON.parse(raw)); } catch (err) { result = [400, err.message]; }
    }
    if (fake.after && await fake.after(call, result) === 'drop') return req.socket.destroy();
    if (fake.jitterMs) await sleep(Math.random() * fake.jitterMs);
    const [status, data, code = 'FAKE_ERROR'] = result;
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(status < 300 ? { status: 'success', data }
      : { status: 'failure', data: { error_code: code, message: data } }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  // The SDK reads this variable for its API address when the request does not carry one.
  process.env.X_ZOHO_CATALYST_CONSOLE_URL = `http://127.0.0.1:${server.address().port}`;
  fake.stop = () => { server.closeAllConnections(); server.close(); };
  fake.reset = () => {
    for (const name of Object.keys(tables)) tables[name] = [];
    fake.calls.length = fake.jobs.length = 0;
    fake.before = fake.after = null;
    fake.jitterMs = 0;
  };
  // The headers Catalyst puts on a request or a job context for a caller who is not signed in.
  fake.catalystHeaders = {
    'x-zc-projectid': '1', 'x-zc-project-key': 'k', 'x-zc-environment': 'Development',
    'x-zc-admin-cred-type': 'token', 'x-zc-admin-cred-token': 'fake-admin-token', 'x-zc-user-type': 'user'
  };
  return fake;
}

module.exports = { startFake };
