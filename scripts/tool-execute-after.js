#!/usr/bin/env bun
// Post-execution hook (tool.execute.after): lints a modified source file with
// ESLint. Stateless payload contract: the attempt budget is plugin-owned —
// the owflow block of the stdin payload carries { attempt, maxAttempts }.
// On violations the script prints an [ESLint Verification (Attempt N/M)]
// report and exits 1; the dispatcher classifies soft vs hard per the
// configured retry budget. A clean lint exits 0 so the dispatcher's success
// recording re-arms the budget. No state is written anywhere.

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const DEFAULT_ATTEMPT = 1;
const DEFAULT_MAX_ATTEMPTS = 3;
const SUPPORTED_EXTENSIONS = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs']);
const IGNORED_PATH_SEGMENTS = ['/node_modules/', '/dist/', '/.owflow/', '/.git/', '/scripts/'];

const parseInputData = (raw) => {
  if (!raw || raw.trim().length === 0) {
    return {};
  }
  try {
    return JSON.parse(raw);
  } catch {
    return {};
  }
};

// The dispatcher injects the plugin-owned attempt context per hook entry;
// standalone invocations without an owflow block fall back to attempt 1/3.
const resolveOwflowAttempt = (data) => {
  const owflow = data?.owflow;
  const attempt = Number.isSafeInteger(owflow?.attempt) && owflow.attempt > 0 ? owflow.attempt : DEFAULT_ATTEMPT;
  const maxAttempts = Number.isSafeInteger(owflow?.maxAttempts) && owflow.maxAttempts > 0 ? owflow.maxAttempts : DEFAULT_MAX_ATTEMPTS;
  return { attempt, maxAttempts };
};

const resolveInvocation = () => {
  // argv[2] is the target file and argv[3] the raw JSON payload; a JSON-shaped
  // argv[2] means the hook was invoked without a target file.
  let argumentFile = process.argv[2] || '';
  let rawInput = process.argv[3] || '';
  if (argumentFile.trimStart().startsWith('{')) {
    rawInput = argumentFile;
    argumentFile = '';
  }
  if (rawInput === '' && !process.stdin.isTTY) {
    try {
      rawInput = fs.readFileSync(0, 'utf8');
    } catch {
      // No piped payload available.
    }
  }
  return { argumentFile: argumentFile.trim(), rawInput };
};

const resolveTargetFile = (argumentFile, data) => {
  if (argumentFile !== '') {
    return argumentFile;
  }
  const toolArguments = data.args || data.context?.args || data.tool_input || data.context?.tool_input || data;
  const candidate = [
    toolArguments.filePath,
    toolArguments.file_path,
    toolArguments.file,
    toolArguments.path,
    data.filePath,
    data.file_path,
    data.file,
    data.path,
  ].find((value) => typeof value === 'string');
  return typeof candidate === 'string' ? candidate.trim() : '';
};

const isEligibleSourceFile = (canonicalPath) => {
  const extension = path.extname(canonicalPath).toLowerCase();
  return fs.existsSync(canonicalPath) && SUPPORTED_EXTENSIONS.has(extension) && IGNORED_PATH_SEGMENTS.every((segment) => !canonicalPath.includes(segment));
};

const runEslintOnFile = (repositoryRoot, canonicalPath) => {
  const configPath = path.resolve(repositoryRoot, 'eslint.config.mjs');
  const eslintArguments = fs.existsSync(configPath) ? ['x', 'eslint', '-c', configPath, canonicalPath] : ['x', 'eslint', canonicalPath];
  const result = spawnSync(process.execPath, eslintArguments, { encoding: 'utf8', cwd: repositoryRoot });
  const output = `${result.stdout || ''}\n${result.stderr || ''}`.trim();
  return { status: result.status, output };
};

const handleLintResult = (lintContext) => {
  const { canonicalPath, eslintResult, owflow } = lintContext;
  if (eslintResult.status === 0) {
    process.exit(0);
  }
  console.log(
    `[ESLint Verification (Attempt ${owflow.attempt}/${owflow.maxAttempts})]:\n` +
      `${eslintResult.output}\n\n` +
      `Hint: Fix the linting violations above in ${path.basename(canonicalPath)} to adhere to project standards.`,
  );
  process.exit(1);
};

const main = () => {
  const { argumentFile, rawInput } = resolveInvocation();
  const data = parseInputData(rawInput);
  const targetFile = resolveTargetFile(argumentFile, data);
  if (targetFile === '') {
    process.exit(0);
  }
  const canonicalPath = path.resolve(process.cwd(), targetFile);
  if (!isEligibleSourceFile(canonicalPath)) {
    process.exit(0);
  }
  handleLintResult({
    canonicalPath,
    owflow: resolveOwflowAttempt(data),
    eslintResult: runEslintOnFile(process.cwd(), canonicalPath),
  });
};

main();
