/**
 * Lints the GitHub Actions workflows in `.github/workflows` with actionlint.
 *
 * A YAML parse check is not enough: actionlint additionally understands the
 * workflow schema, so it reports a missing `runs-on`, an unknown job key, a
 * `needs:` pointing at a job that does not exist, and malformed `${{ }}`
 * expressions. Those are the mistakes that make a workflow fail on the runner
 * instead of in review, and a broken workflow is silent until it is needed.
 *
 * The npm distribution of actionlint is a WebAssembly build, so it is invoked
 * programmatically here rather than as a CLI. That keeps the check runnable with
 * no Go toolchain and no Docker.
 *
 * Usage: node scripts/lint-workflows.mjs
 */
import { createLinter } from 'actionlint';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const WORKFLOW_DIR = join(process.cwd(), '.github', 'workflows');

/**
 * Findings that are advisory rather than defects. `shellcheck` advice in
 * particular fires on patterns that are correct for the runner's shell but that
 * the embedded ShellCheck cannot model, and treating those as failures would
 * make this gate something people disable.
 */
const ADVISORY_KINDS = new Set(['shellcheck']);

/**
 * `vars` is a real GitHub Actions context (repository and environment variables),
 * but the bundled actionlint build is v1.6.22 and predates it, so any use of
 * `vars.AWS_REGION` is reported as `undefined variable "vars"`.
 *
 * The alternative would be to store the region and the instance id as secrets or
 * to hardcode them in the workflow, and both are worse than a documented
 * false positive: one misuses a masking feature for non-secret configuration, the
 * other puts infrastructure identifiers in the repository. Remove this exemption
 * when the linter is upgraded past the version that knows `vars`.
 */
const KNOWN_FALSE_POSITIVES = [
  { kind: 'expression', messagePrefix: 'undefined variable "vars"' },
];

function isKnownFalsePositive(finding) {
  const message = finding.message ?? '';
  return KNOWN_FALSE_POSITIVES.some(
    (known) => finding.kind === known.kind && message.startsWith(known.messagePrefix),
  );
}

async function main() {
  let files;
  try {
    files = readdirSync(WORKFLOW_DIR).filter((name) => /\.ya?ml$/.test(name));
  } catch (error) {
    console.error(`[fail] Cannot read ${WORKFLOW_DIR}: ${error.message}`);
    process.exit(1);
  }

  if (files.length === 0) {
    console.error('[fail] No workflow files found.');
    process.exit(1);
  }

  const lint = await createLinter();
  let failed = false;

  for (const name of files) {
    const absolute = join(WORKFLOW_DIR, name);
    const source = readFileSync(absolute, 'utf8');
    const findings = lint(source, `.github/workflows/${name}`) ?? [];

    if (findings.length === 0) {
      console.log(`[ ok ] ${name}`);
      continue;
    }

    for (const finding of findings) {
      if (ADVISORY_KINDS.has(finding.kind)) {
        console.log(`[warn] ${finding.file}:${finding.line}:${finding.column} ${finding.message}`);
        continue;
      }
      if (isKnownFalsePositive(finding)) {
        console.log(
          `[warn] ${finding.file}:${finding.line}:${finding.column} ${finding.message.split('.')[0]} (known false positive: bundled actionlint predates the \`vars\` context)`,
        );
        continue;
      }
      failed = true;
      console.error(
        `[fail] ${finding.file}:${finding.line}:${finding.column} (${finding.kind}) ${finding.message}`,
      );
    }
  }

  if (failed) {
    console.error('\nWorkflow lint failed. Fix the findings above before pushing.');
    process.exit(1);
  }

  console.log(`\nWorkflow lint passed for ${files.length} file(s).`);
}

main().catch((error) => {
  console.error(`[fail] ${error.message}`);
  process.exit(1);
});
