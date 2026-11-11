// Rewrites git diff --no-index paths into repo-relative a/ b/ forms.
// stdin: the raw no-index diff; argv[2]: the repo-relative path.
import { readFileSync } from 'node:fs'
const [,, rel] = process.argv
const raw = readFileSync(0, 'utf8')
const out = []
for (const l of raw.split('\n')) {
  if (l.startsWith('diff --git')) out.push(`diff --git a/${rel} b/${rel}`)
  else if (l.startsWith('--- ')) out.push(`--- a/${rel}`)
  else if (l.startsWith('+++ ')) out.push(`+++ b/${rel}`)
  else out.push(l)
}
process.stdout.write(out.join('\n'))
