'use strict';
// Only the coordinator ledger can authorize an entry point.
const fs = require('fs');
const path = require('path');
const { createHash } = require('crypto');
const stages = ['tester', 'review', 'train'];
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const sort = x => Array.isArray(x) ? x.map(sort) : x && typeof x === 'object'
  ? Object.fromEntries(Object.keys(x).sort().map(k => [k, sort(x[k])])) : x;
function inputs(t, ctx, cfg, git) {
  try {
    const read = file => {
      if (!fs.lstatSync(file).isFile()) throw Error('Expected regular file');
      return fs.readFileSync(file, 'utf8');
    };
    const local = name => path.join(ctx.dir, name);
    const { start, prior, restartOf, restartToken, restartReceipt, infrastructureReview, codexFacts, resumeAt, resumeSince, head, ...task } = t;
    if (task.mode === 'light' || task.useCasesFirst) return null;
    // A first analysis produces its matrix during the run. The report binds its content.
    if (task.analystFirst === true) {
      delete task.analystFirst;
      task.analysis = local('analyst.md');
    }
    const briefText = read(local('BRIEF.md'));
    const brief = briefText.split(/\r?\n/).filter(line =>
      !/^run: \S+ .+ pid \d+ host codex \d{4}-\d\d-\d\d$/.test(line)).join('\n').trimEnd();
    const snapshot = codexFacts?.useCasesSnapshot;
    if (snapshot && (read(task.useCases.trim()) !== briefText ||
        !require('./chain-brief').matchesUseCasesSnapshot(snapshot, briefText))) return null;
    const files = [task.analysis === local('analyst.md') ? null : task.analysis, task.useCases, ...[task.spec || []].flat()].filter(Boolean);
    const base = task.base ? git(ctx.wt, 'rev-parse', '--verify', 'refs/heads/' + task.base) : '';
    const digest = hash(sort([require('../package.json').version, cfg, task, brief, files.map(file => snapshot && file === task.useCases ? brief : read(file)), base]));
    const reports = {};
    for (const name of ['prog', 'test', 'review', 'review-sec', 'analyst']) {
      const file = local(name + '.md');
      if (fs.existsSync(file)) {
        const data = read(file);
        if (data.trim()) reports[name] = hash(data);
      }
    }
    return { digest, reports, needsMatrix: task.analysis === local('analyst.md'), security: !!task.security,
      clean: !git(ctx.wt, 'status', '--porcelain=v1', '--untracked-files=all', '--ignore-submodules=none'),
      head: git(ctx.wt, 'rev-parse', 'HEAD') };
  } catch { return null; }
}

// Workflow rejections are local to an analysis. The immutable ledger counts the entire task.
function capture(result, head, before, after, count, analyzed = false) {
  const restricted = count >= 2;
  if (restricted && (!analyzed || result?.infrastructureStage !== 'tester' ||
      !after?.reports?.analyst || !Number.isSafeInteger(result.counts?.rejections) ||
      result.counts.rejections < 0 || result.counts.rejections > count)) return null;
  const at = result?.infrastructureStage;
  // The workflow confirms HEAD after successful cleanup. leftovers lists completed removals.
  if (!before || !after?.clean || before.digest !== after.digest || !stages.includes(at)
      || (result.recovery && result.recovery.state !== 'clean')
      || result.status !== 'stopped' || result.signal || result.decisionRequired
      || result.confirmedHead !== head || after.head !== head || !result.counts || (!restricted && result.counts.rejections !== count)
      || (after.needsMatrix && !after.reports.analyst) || !after.reports.prog || !after.reports.test || (at === 'train' && (!after.reports.review
        || (after.security && !after.reports['review-sec']) || result.train?.verdict !== 'environment'))) return null;
  return { at, head, digest: hash(after), counts: result.counts, ledgerCount: count };
}

function choose(r, t, head, proof, coordinated = false) {
  const p = r.continuation;
  const restricted = r.count >= 2;
  const admitted = r.count < 3 ? r.state === 'idle' : coordinated || r.state === 'approved' && r.testerApproval === p?.digest;
  if (!p || !admitted || (restricted && (p.at !== 'tester' || p.ledgerCount !== r.count))
      || r.run !== t.restartOf || !proof?.clean
      || t.resumeAt || t.head || t.priorReason || t.analystFirst || t.useCasesFirst || t.mode === 'light'
      || !stages.includes(p.at) || p.at !== r.infrastructure?.stage || p.head !== head || head !== r.head
      || p.digest !== hash(proof) || (!restricted && p.counts?.rejections !== r.count)) return null;
  return { resumeAt: p.at, head, resumeSince: head, prior: p.counts,
    codexFacts: { ...t.codexFacts, continued: true } };
}
module.exports = { inputs, capture, choose };
