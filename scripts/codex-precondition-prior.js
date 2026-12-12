'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { isDeepStrictEqual: same } = require('node:util');
const CJ = require('./chain-journal');
const CB = require('./chain-brief');

const LEGACY = '0.4.83';
const COUNTERS = ['testerReds', 'trainReds', 'rejections'];
const ANALYSTS = ['tester-red', 'rejection', 'train-red'];
const EARLY_FIELDS = ['task', 'status', 'why', 'problems', 'questions', 'kind', 'stopHead'];
const read = (dir, name) => CJ.readJsonSafe(path.join(dir, name + '.json'));

function zeroStepEnd(journal, runId) {
  return journal.runId === runId && journal.seq === 1 && journal.torn.length === 0 && journal.snapshot !== 'differs' &&
    journal.state.steps === 0 && journal.state.head === null && journal.state.counts === null &&
    journal.state.ended?.status === 'stopped' && journal.state.ended.counts === undefined;
}

// В 0.4.83 ранний отказ записывал end без counts. Восстанавливаем prior из исходного запроса
// только для этого формата и только если журнал доказывает, что цепочка не начала ни одного шага.
function legacyPreconditionPrior(dir, key, expected, req = read(dir, 'request'), done = read(dir, 'results')) {
  const runId = path.basename(dir);
  if (!expected.profile || !expected.head || !CB.validId(runId) || !CB.validId(key) ||
      req?.host !== 'codex' || req.profile !== expected.profile || req.coordinatorVersion !== 1 ||
      req.pluginVersion !== LEGACY || req.runId !== runId || done?.runId !== runId || done.exitCode !== 3 ||
      done.admission?.tasks?.[key] !== 'held') return null;
  try {
    const row = done.results.find(x => x?.task === key);
    if (row?.status !== 'stopped' || row.why !== 'preconditions' || row.stopHead !== expected.head ||
        Object.keys(row).some(k => !EARLY_FIELDS.includes(k)) || !Array.isArray(row.problems) ||
        !row.problems.length || !same(row.problems, row.questions)) return null;
    const runs = fs.realpathSync.native(path.dirname(dir));
    const source = CB.requestAddress(runs, runId, key);
    if (source.runDir !== fs.realpathSync.native(dir) || !CB.admission(source.runDir, runId, req, done, key)) return null;
    const registered = read(source.runDir, 'tasks/' + key);
    const launch = read(source.runDir, 'run');
    if (registered?.state !== 'ended' || !same(registered.result, row) ||
        launch?.runId !== runId || launch.host !== 'codex' || launch.pluginVersion !== LEGACY ||
        !Array.isArray(launch.tasks) || !launch.tasks.includes(key)) return null;
    const task = req.args.tasks.find(t => t.key === key);
    if (task.branch !== expected.branch || fs.realpathSync.native(path.resolve(req.args.config.worktreeRoot, task.wt)) !==
        fs.realpathSync.native(expected.wt)) return null;
    const journalDir = path.join(source.runDir, 'journal', key);
    if (fs.realpathSync.native(journalDir) !== journalDir || !zeroStepEnd(CJ.readJournal(source.runDir, key), runId)) return null;
    const prior = Object.hasOwn(task, 'prior') ? task.prior : {};
    if (!prior || typeof prior !== 'object' || Array.isArray(prior) ||
        !Object.entries(prior).every(([k, v]) => COUNTERS.includes(k) ? Number.isInteger(v) && v >= 0 :
          k === 'analyst' ? ANALYSTS.includes(v) : k === 'mechanism' && v === true) ||
        (task.mode === 'light' && prior.testerReds > 0)) return null;
    // При импорте одного прошлого отказа допуск мог дописать rejections после сохранения запроса.
    if (expected.count === 1 && !prior.rejections &&
        !expected.diagnoses?.some(d => d.successor === runId) &&
        !expected.stopDecisions?.some(d => d.successor === runId)) return null;
    return prior;
  } catch {
    return null;
  }
}

module.exports = { zeroStepEnd, legacyPreconditionPrior };
