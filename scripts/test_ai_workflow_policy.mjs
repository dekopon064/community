// Parse executable fields, not workflow display names or comments.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { load } from 'js-yaml';

const workflows = new URL('../.github/workflows/', import.meta.url);
const retired = new Set(['manual-ai-10799.yml', 'manual-ai-queue.yml', 'manual-ai-canary.yml']);
const blocked = "github.ref == 'refs/heads/main' && false";
const aiCommand = /--(?:run-ai|ai-only)\b|run_(?:one_off_ai_\w+|\w+_program_ai|reclassified_content_ai|seoul_ai_correction|chatgpt_plan_probe|pc_worker)\.py|ingest\.(?:ai_worker|ai_provider|ai_chatgpt_plan|ai_claude)|(?:ANTHROPIC|OPENAI)_API_KEY|AI_PROVIDER/;

function check(name, file) {
  if (retired.has(name)) {
    assert.deepEqual(Object.keys(file.on), ['workflow_dispatch'], name);
    assert.deepEqual(Object.keys(file.jobs), ['ai'], name);
    assert.equal(file.jobs.ai.if, blocked, name);
    assert.ok(aiCommand.test(JSON.stringify(file.jobs.ai)), name);
    return;
  }
  // No other workflow should have a live provider entry point, even on dispatch.
  const commands = [file.env, ...Object.values(file.jobs).map(job => [
    job.env, job.uses, job.with, job.secrets,
    ...(job.steps ?? []).map(({ run, uses, env, with: inputs }) => [run, uses, env, inputs]),
  ])];
  assert.doesNotMatch(JSON.stringify(commands), aiCommand, name);
}

const names = readdirSync(workflows).filter(name => /\.ya?ml$/i.test(name));
for (const name of retired) assert.ok(names.includes(name), name);
for (const name of names) check(name, load(readFileSync(new URL(name, workflows), 'utf8')));

const scheduled = run => ({ on: { schedule: [{ cron: '0 1 * * *' }] }, jobs: { example: { steps: [{ run }] } } });
check('local-check.yml', scheduled('npm run test:quick'));
assert.throws(() => check('unsafe.yml', scheduled('python scripts/run_ingest_architecture.py --ai-only --execute --ai-limit 1')), assert.AssertionError);
assert.throws(() => check('manual-ai-queue.yml', { on: { workflow_dispatch: null }, jobs: { ai: { if: 'true', steps: [{run:'python scripts/run_one_off_ai_10799.py --execute'}] } } }), assert.AssertionError);
console.log('PASS workflow policy:', names.length, 'files, 3 retired AI jobs; normal offline schedules allowed');
