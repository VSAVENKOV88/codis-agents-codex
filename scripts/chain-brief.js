'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { readText } = require('./chain-journal');
const canonical = fs.realpathSync.native;

const runIdPattern = /^[A-Za-z0-9_-][A-Za-z0-9._-]*$/;
const validId = id => typeof id === 'string' && runIdPattern.test(id);

function readBrief(file) {
  let fd;
  try { fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK); }
  catch (e) { if (e.code !== 'ENOENT') throw e; return null; }
  try {
    if (!fs.fstatSync(fd).isFile()) throw new Error(`not a regular brief: ${file}`);
    return fs.readFileSync(fd);
  } finally { fs.closeSync(fd); }
}

function jsonIfPresent(file) {
  try {
    const data = JSON.parse(readText(file));
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error(`invalid object in ${file}`);
    return data;
  } catch (e) { if (e.code !== 'ENOENT') throw e; return null; }
}

function registration(runDir, runId, key) {
  const tasksDir = path.join(runDir, 'tasks');
  const name = key + '.json';
  // The key is case-sensitive even when opening a path on this volume is not.
  let names;
  try { names = fs.readdirSync(tasksDir); }
  catch (e) { if (e.code !== 'ENOENT') throw e; return false; }
  if (!names.includes(name)) return false;
  const rec = jsonIfPresent(path.join(tasksDir, name));
  if (rec === null) return false;
  if (!['running', 'ended'].includes(rec?.state) || (rec.result != null && rec.result.task !== key)) {
    throw new Error(`invalid registration for ${runId}/${key}`);
  }
  return true;
}

function requestAddress(runs, runId, key) {
  const runDir = path.join(runs, runId);
  const req = jsonIfPresent(path.join(runDir, 'request.json'));
  const tasks = Array.isArray(req?.args?.tasks) ? req.args.tasks.filter(task => task?.key === key) : [];
  const shared = req?.args?.config?.sharedDir;
  if (req?.runId !== runId || tasks.length !== 1 || typeof shared !== 'string' || !path.isAbsolute(shared)
      || canonical(path.join(shared, 'runs')) !== runs) {
    throw new Error(`invalid request for ${runId}/${key}`);
  }
  const dir = tasks[0].dir || path.join(shared, key);
  if (typeof dir !== 'string' || !path.isAbsolute(dir)) throw new Error(`invalid brief directory for ${runId}/${key}`);
  let brief = path.join(dir, 'BRIEF.md');
  try { brief = canonical(brief); }
  catch (e) {
    if (e.code !== 'ENOENT') throw e;
    try { brief = path.join(canonical(dir), 'BRIEF.md'); }
    catch (e) { if (e.code !== 'ENOENT') throw e; }
  }
  return { runId, runDir, brief, host: req.host };
}

// The same admission decision governs lookup, publication and both reads around a claim.
function admission(dir, runId, req, done, selected) {
  const map = done.admission;
  if (map !== undefined) {
    const keys = req.args.tasks.map(t => t.key);
    if (req.runId !== runId || done.runId !== runId || !Array.isArray(done.results)
        || (req.admissionVersion !== undefined && req.admissionVersion !== 1)
        || map?.version !== 1 || !map.tasks || typeof map.tasks !== 'object' || Array.isArray(map.tasks) || Object.keys(map.tasks).length !== keys.length
        || done.results.length !== keys.length) throw new Error('invalid task admission');
    // A lookup by key verifies only that task. Whole-run handoff verifies every member.
    for (const key of keys) {
      if (selected !== undefined && key !== selected) continue;
      const rows = done.results.filter(r => r?.task === key);
      const state = map.tasks[key];
      if (rows.length !== 1 || !['held', 'refused'].includes(state)
          || (state === 'refused' && rows[0].status !== 'stopped')) throw new Error('unknown admission for ' + key);
      const registered = registration(dir, runId, key);
      if (registered !== (state === 'held')) throw new Error((registered ? 'unexpected' : 'missing') + ' registration for ' + runId + '/' + key);
    }
  } else if (req.profile || req.admissionVersion !== undefined) throw new Error('missing task admission');
  return map;
}

function evidence(runs, runId, key) {
  const dir = path.join(runs, runId);
  const held = registration(dir, runId, key);
  let req;
  try { req = jsonIfPresent(path.join(dir, 'request.json')); }
  catch (e) { if (held) throw e; }
  if (!held && !(Array.isArray(req?.args?.tasks) && req.args.tasks.some(t => t?.key === key))) {
    // A damaged request cannot erase independent evidence of this key. Ignore unrelated broken runs.
    const read = name => {
      try { return jsonIfPresent(path.join(dir, name)); } catch { return null; }
    };
    const saved = read('results.json');
    if (Object.hasOwn(saved?.admission?.tasks || {}, key)
        || (Array.isArray(saved?.results) && saved.results.some(row => row?.task === key))
        || Object.hasOwn(read('start-reply.json')?.tasks || {}, key)) {
      throw new Error('invalid request for ' + runId + '/' + key);
    }
    return null;
  }
  const done = jsonIfPresent(path.join(dir, 'results.json'));
  const map = done && req && admission(dir, runId, req, done, key);
  if (map?.tasks[key] === 'refused') return null;
  const address = requestAddress(runs, runId, key);
  if (held) return address;
  if (pointsTo(address, pointer(address.brief))) throw new Error('missing registration for ' + runId + '/' + key);
  return null;
}

function registered(runs, key, except) {
  const matches = [];
  for (const entry of fs.readdirSync(runs, { withFileTypes: true })) {
    if (!entry.isDirectory() || !validId(entry.name) || entry.name === except) continue;
    const candidate = evidence(runs, entry.name, key);
    if (candidate) matches.push(candidate);
  }
  return matches;
}

function snapshotChecksum({ runs, runId, key, predecessors }) {
  // The checksum detects damage to the snapshot in the start reply before it is used to infer order.
  return createHash('sha256').update(JSON.stringify([runs, runId, key, predecessors])).digest('hex');
}

function predecessors(runs, runId, key) {
  runs = canonical(runs);
  const proof = { runs, runId, key, predecessors: registered(runs, key, runId).map(row => row.runId) };
  return { ...proof, checksum: snapshotChecksum(proof) };
}

// Снимок нужен только при совмещении сценариев с брифом, куда публикуется квитанция.
function snapshotUseCases(task, dir, stepDir) {
  const source = typeof task.useCases === 'string' && task.useCases.trim();
  const brief = path.join(dir, 'BRIEF.md');
  if (!source || !path.isAbsolute(source) || path.normalize(source) !== source ||
      !fs.existsSync(source) || canonical(source) !== canonical(brief)) return null;
  const snapshot = path.join(stepDir, 'use-cases.md');
  fs.writeFileSync(snapshot, readText(source), { flag: 'wx', mode: 0o400 });
  return snapshot;
}

function matchesUseCasesSnapshot(snapshot, current) {
  const saved = readText(snapshot);
  if (saved === current) return true;
  const runDir = path.dirname(path.dirname(path.dirname(snapshot)));
  const prefix = saved && !saved.endsWith('\n') ? saved + '\n' : saved;
  const receipt = prefix + 'run: ' + path.basename(runDir) + ' ' + runDir + ' pid ';
  return current.startsWith(receipt) && /^\d+ host codex \d{4}-\d{2}-\d{2}\n$/.test(current.slice(receipt.length));
}

function pointer(brief) {
  const bytes = readBrief(brief);
  const last = bytes?.toString('utf8').split(/\r?\n/).findLast(line => line.startsWith('run:'));
  return { bytes, last, id: /^run:[ \t]+(\S+)/.exec(last || '')?.[1] };
}

function pointsTo(candidate, current) {
  if (current.id !== candidate.runId) return false;
  // A run directory can contain spaces. Its path runs up to the pid field.
  const details = /^run:[ \t]+\S+[ \t]+(.+)$/.exec(current.last)?.[1];
  const folder = details?.replace(/[ \t]+pid[ \t]+\d+(?:[ \t]+host[ \t]+.*)?[ \t]*$/, '');
  if (!folder || !path.isAbsolute(folder)) return false;
  try { return canonical(folder) === candidate.runDir; }
  catch (e) { if (e.code === 'ENOENT') return false; throw e; }
}

function withPublicationLock(runs, fn) {
  // flock belongs to the inherited open file description and remains held until Node closes it.
  const fd = fs.openSync(runs, 'r');
  try {
    const lock = spawnSync('perl', ['-e', 'use Fcntl qw(LOCK_EX); open(my $h, "<&=3") or die $!; flock($h, LOCK_EX) or die $!;'],
      { stdio: ['ignore', 'ignore', 'pipe', fd], encoding: 'utf8' });
    if (lock.status !== 0) throw new Error(`cannot lock brief publication: ${lock.error?.message || lock.stderr || lock.status}`);
    return fn();
  } finally { fs.closeSync(fd); }
}

function writePointer(brief, content, line) {
  if (content !== null) brief = canonical(brief);
  const mode = content === null ? 0o666 : fs.statSync(brief).mode & 0o777;
  const temp = `${brief}.${randomUUID()}.tmp`;
  const fd = fs.openSync(temp, 'wx', mode);
  try {
    try {
      if (content !== null) fs.fchmodSync(fd, mode);
      const separator = content?.length && content[content.length - 1] !== 10 ? '\n' : '';
      fs.writeFileSync(fd, Buffer.concat([content || Buffer.alloc(0), Buffer.from(separator + line + '\n')]));
      fs.fsyncSync(fd);
    } finally { fs.closeSync(fd); }
    fs.renameSync(temp, brief);
  } finally {
    try { fs.unlinkSync(temp); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  }
}

function publishOne(runs, receipt, key, lockOf) {
  const id = receipt.runId;
  const proof = receipt.briefs?.[key];
  if (proof?.runs !== runs || proof.runId !== id || proof.key !== key || !Array.isArray(proof.predecessors)
      || !proof.predecessors.every(validId) || proof.predecessors.includes(id)
      || proof.checksum !== snapshotChecksum(proof)) {
    throw new Error('missing or invalid predecessor snapshot');
  }
  const candidates = registered(runs, key);
  const own = candidates.find(row => row.runId === id);
  if (!own || /[\r\n]/.test(own.runDir) || !['codex', 'claude'].includes(own.host)) throw new Error('accepted task registration is missing or invalid');
  const actual = new Set(candidates.map(row => row.runId));
  if (proof.predecessors.some(prior => !actual.has(prior))) throw new Error('a predecessor registration is missing');
  const prior = new Set(proof.predecessors);
  const lock = lockOf(runs, key);
  const newer = candidates.filter(row => row.runId !== id && !prior.has(row.runId)).map(row => row.runId);
  if (lock && lock.runId !== id && !newer.includes(lock.runId)) newer.push(lock.runId);
  if (lock?.runId === id && lock.pid !== receipt.pid) throw new Error('task lock does not match start reply');
  if (newer.length) throw new Error(`publication conflicts with run(s): ${newer.join(', ')}`);

  for (const row of candidates) {
    if (row.brief !== own.brief && pointsTo(row, pointer(row.brief))) {
      throw new Error(`run ${row.runId} is current in another brief: ${row.brief}`);
    }
  }
  const current = pointer(own.brief);
  if (pointsTo(own, current)) return 'unchanged';
  if (current.last && (!current.id || !validId(current.id) || current.id === id)) {
    throw new Error(`invalid run line in ${own.brief}`);
  }
  if (current.last) {
    // An older writer may have left a line for a task that was refused before registration.
    let previous = candidates.find(row => row.runId === current.id);
    if (!previous) {
      previous = requestAddress(runs, current.id, key);
      const load = name => jsonIfPresent(path.join(previous.runDir, name));
      if (admission(previous.runDir, current.id, load('request.json'), load('results.json'))?.tasks[key] !== 'refused')
        throw new Error('unconfirmed prior registration');
    }
    if (previous.brief !== own.brief || !pointsTo(previous, current)) {
      throw new Error(`unverified run line for ${current.id} in ${own.brief}`);
    }
  }
  writePointer(own.brief, current.bytes, `run: ${id} ${own.runDir} pid ${receipt.pid} host ${own.host} ${new Date().toISOString().slice(0, 10)}`);
  return 'published';
}

function publish(runs, receipt, lockOf) {
  if (!validId(receipt?.runId) || !Number.isInteger(receipt.pid) || receipt.pid <= 1
      || typeof receipt.runDir !== 'string' || !receipt.tasks || typeof receipt.tasks !== 'object'
      || Array.isArray(receipt.tasks) || !Object.keys(receipt.tasks).length
      || !Object.values(receipt.tasks).every(state => typeof state === 'string' && state.length)
      || canonical(receipt.runDir) !== path.join(runs, receipt.runId)) {
    throw new Error('invalid start reply');
  }
  const result = { published: [], unchanged: [], refused: [], diagnostics: [] };
  withPublicationLock(runs, () => {
    for (const [key, state] of Object.entries(receipt.tasks)) {
      if (state !== 'held') {
        result.refused.push({ key, reason: state });
        continue;
      }
      try {
        result[publishOne(runs, receipt, key, lockOf)].push(key);
      } catch (e) { result.diagnostics.push({ key, reason: e.message }); }
    }
  });
  return result;
}

module.exports = { snapshotUseCases, matchesUseCasesSnapshot, registered, admission, evidence, pointsTo, pointer, predecessors, publish, registration, requestAddress, validId };
